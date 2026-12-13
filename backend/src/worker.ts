import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import {
  AuditLogDoc,
  col,
  ExternalContactDoc,
  IncidentDoc,
  ResponderAssignmentDoc,
  SafeJourneyDoc,
  SosSessionDoc,
  TelemetryPointDoc,
  TrustedContactDoc,
  UserDoc,
} from './db.js';
import {
  computeBearingDegrees,
  computeCentroid,
  computeEtaSeconds,
  Coordinates,
  formatOfflineSmsPayload,
  haversineMeters,
} from './domain/geo.js';
import {
  ActiveIncidentCandidate,
  findMatchingIncident,
} from './domain/clustering.js';
import { emitToCoordinators, emitToUser } from './realtime.js';
import {
  AlertPhoneTarget,
  buildVoiceTwimlUrl,
  dispatchSimultaneousAlerts,
} from './services/twilioDispatcher.js';

export interface PendingTwilioDispatch {
  sessionId: string;
  ownerUserId: string;
  smsBody: string;
  twimlUrl: string;
  targets: AlertPhoneTarget[];
}

export interface SimTraceConfig {
  sessionId: string;
  userId: string;
  waypoints: Coordinates[];
  waypointIndex: number;
  batteryPct: number;
  speedMps: number;
}

const activeSimTraces = new Map<string, SimTraceConfig>();

export function registerSimTrace(trace: SimTraceConfig): void {
  activeSimTraces.set(trace.sessionId, trace);
}

export function unregisterSimTrace(sessionId: string): void {
  activeSimTraces.delete(sessionId);
}

export function clearAllSimTraces(): void {
  activeSimTraces.clear();
}

export function getActiveSimTraceIds(): string[] {
  return Array.from(activeSimTraces.keys());
}

async function assignOrCreateIncident(
  sessionId: string,
  lat: number,
  lng: number
): Promise<{ incidentId: string; code: string; isNew: boolean }> {
  const incidents = await col<IncidentDoc>('incidents');
  const sosSessions = await col<SosSessionDoc>('sos_sessions');

  const activeIncRows = await incidents.find({ status: 'ACTIVE' }).toArray();
  const candidates: ActiveIncidentCandidate[] = activeIncRows.map((r) => ({
    id: r.id,
    centroid: { lat: r.centroid_lat, lng: r.centroid_lng },
    updatedAtMs: new Date(r.updated_at).getTime(),
    activeAlertCount: r.active_alert_count,
  }));

  const match = findMatchingIncident(
    { lat, lng },
    Date.now(),
    candidates,
    config.clusterRadiusMeters,
    config.clusterWindowSeconds
  );

  let incidentId: string;
  let code: string;
  let isNew = false;

  if (match) {
    incidentId = match.incidentId;
    const matchedRow = activeIncRows.find((r) => r.id === incidentId)!;
    code = matchedRow.code;
  } else {
    isNew = true;
    code = `INC-${Math.floor(1000 + Math.random() * 9000)}`;
    incidentId = randomUUID();
    const now = new Date();
    await incidents.insertOne({
      _id: incidentId,
      id: incidentId,
      code,
      centroid_lat: lat,
      centroid_lng: lng,
      radius_meters: config.clusterRadiusMeters,
      active_alert_count: 1,
      status: 'ACTIVE',
      created_at: now,
      updated_at: now,
    });
  }

  await sosSessions.updateOne(
    { id: sessionId },
    { $set: { incident_id: incidentId, updated_at: new Date() } }
  );

  await refreshIncidentMetrics(incidentId);
  return { incidentId, code, isNew };
}

export async function refreshIncidentMetrics(incidentId: string): Promise<void> {
  const sosSessions = await col<SosSessionDoc>('sos_sessions');
  const incidents = await col<IncidentDoc>('incidents');

  const activeSessions = await sosSessions
    .find({
      incident_id: incidentId,
      status: { $in: ['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'] },
    })
    .toArray();

  if (activeSessions.length === 0) {
    await incidents.updateOne(
      { id: incidentId },
      { $set: { active_alert_count: 0, status: 'RESOLVED', updated_at: new Date() } }
    );
    return;
  }

  const coords: Coordinates[] = activeSessions
    .filter((r) => r.last_lat !== null && r.last_lng !== null)
    .map((r) => ({ lat: r.last_lat!, lng: r.last_lng! }));

  const centroid = coords.length > 0 ? computeCentroid(coords) : null;
  const update: Partial<IncidentDoc> = {
    active_alert_count: activeSessions.length,
    status: 'ACTIVE',
    updated_at: new Date(),
  };
  if (centroid) {
    update.centroid_lat = centroid.lat;
    update.centroid_lng = centroid.lng;
  }

  await incidents.updateOne({ id: incidentId }, { $set: update });
}

export async function activateSosSession(sessionId: string): Promise<void> {
  const sosSessions = await col<SosSessionDoc>('sos_sessions');
  const trustedContacts = await col<TrustedContactDoc>('trusted_contacts');
  const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
  const auditLogs = await col<AuditLogDoc>('audit_logs');

  const session = await sosSessions.findOne({ id: sessionId });
  if (!session || session.status !== 'ARMING') return;

  const now = new Date();
  const escalateAt = new Date(now.getTime() + session.escalation_timeout_sec * 1000);

  await sosSessions.updateOne(
    { id: sessionId },
    {
      $set: {
        status: 'ACTIVE',
        escalate_at: escalateAt,
        updated_at: now,
      },
    }
  );

  const primaryContacts = await trustedContacts
    .find({ owner_user_id: session.user_id, tier: 'primary' })
    .toArray();

  for (const contact of primaryContacts) {
    await assignments.updateOne(
      { sos_session_id: sessionId, responder_user_id: contact.contact_user_id },
      {
        $setOnInsert: {
          _id: randomUUID(),
          id: randomUUID(),
          sos_session_id: sessionId,
          responder_user_id: contact.contact_user_id,
          tier: 'primary',
          status: 'NOTIFIED',
          notified_at: now,
          acknowledged_at: null,
          en_route_at: null,
          updated_at: now,
        },
      },
      { upsert: true }
    );
  }

  const lat = session.last_lat ?? 15.3647;
  const lng = session.last_lng ?? 75.124;
  const cluster = await assignOrCreateIncident(sessionId, lat, lng);

  const logId = randomUUID();
  await auditLogs.insertOne({
    _id: logId,
    id: logId,
    sos_session_id: sessionId,
    actor_user_id: session.user_id,
    event_type: 'SOS_ACTIVATED',
    detail: {
      incidentId: cluster.incidentId,
      incidentCode: cluster.code,
      primaryCount: primaryContacts.length,
    },
    created_at: now,
  });

  emitToUser(session.user_id, 'sos:activated', {
    sessionId,
    status: 'ACTIVE',
    escalateAt: escalateAt.toISOString(),
    incidentCode: cluster.code,
  });

  for (const contact of primaryContacts) {
    emitToUser(contact.contact_user_id, 'sos:alert_received', {
      sessionId,
      citizenId: session.user_id,
      tier: 'primary',
      status: 'ACTIVE',
      lat,
      lng,
    });
  }

  emitToCoordinators('incident:updated', {
    incidentId: cluster.incidentId,
    code: cluster.code,
  });

  void fireTwilioDispatchForTier({
    sessionId,
    ownerUserId: session.user_id,
    lat,
    lng,
    batteryPct: session.last_battery_pct ?? 85,
    tier: 'primary',
    incidentCode: cluster.code,
  });
}

async function collectTierPhoneTargets(
  ownerUserId: string,
  tier: 'primary' | 'secondary'
): Promise<AlertPhoneTarget[]> {
  const trustedContacts = await col<TrustedContactDoc>('trusted_contacts');
  const externalContacts = await col<ExternalContactDoc>('external_contacts');
  const users = await col<UserDoc>('users');

  const [tcList, ecList] = await Promise.all([
    trustedContacts.find({ owner_user_id: ownerUserId, tier }).toArray(),
    externalContacts.find({ owner_user_id: ownerUserId, tier }).toArray(),
  ]);

  const userIds = tcList.map((t) => t.contact_user_id);
  const contactUsers =
    userIds.length > 0 ? await users.find({ id: { $in: userIds } }).toArray() : [];
  const uMap = new Map(contactUsers.map((u) => [u.id, u]));

  const targets: AlertPhoneTarget[] = ecList.map((e) => ({
    fullName: e.full_name,
    phone: e.phone,
    tier,
  }));

  for (const tc of tcList) {
    const cu = uMap.get(tc.contact_user_id);
    const phone = tc.override_phone || cu?.phone;
    if (phone) {
      targets.push({
        fullName: cu?.full_name ?? 'Trusted Contact',
        phone,
        tier,
      });
    }
  }

  return targets;
}

async function fireTwilioDispatchForTier(params: {
  sessionId: string;
  ownerUserId: string;
  lat: number;
  lng: number;
  batteryPct: number;
  tier: 'primary' | 'secondary';
  incidentCode: string;
}): Promise<void> {
  try {
    const targets = await collectTierPhoneTargets(params.ownerUserId, params.tier);
    if (targets.length === 0) return;

    const users = await col<UserDoc>('users');
    const owner = await users.findOne({ id: params.ownerUserId });
    const ownerName = owner?.full_name ?? 'Citizen';

    const baseSms = formatOfflineSmsPayload({
      userName: ownerName,
      lat: params.lat,
      lng: params.lng,
      batteryPct: params.batteryPct,
      timestampIso: new Date().toISOString(),
      sessionCode: params.incidentCode,
    });
    const smsBody = params.tier === 'secondary' ? `[ESCALATED] ${baseSms}` : baseSms;

    const twimlUrl = buildVoiceTwimlUrl({
      userName: ownerName,
      batteryPct: params.batteryPct,
      escalated: params.tier === 'secondary',
    });

    const results = await dispatchSimultaneousAlerts({
      targets,
      smsBody,
      twimlUrl,
      twilio: config.twilio,
    });

    const auditLogs = await col<AuditLogDoc>('audit_logs');
    const logId = randomUUID();
    await auditLogs.insertOne({
      _id: logId,
      id: logId,
      sos_session_id: params.sessionId,
      actor_user_id: params.ownerUserId,
      event_type: 'TWILIO_DISPATCH',
      detail: { results },
      created_at: new Date(),
    });

    emitToUser(params.ownerUserId, 'sos:updated', {
      sessionId: params.sessionId,
      twilioDispatchCount: results.length,
    });
  } catch (err) {
    console.error('[worker:twilioDispatch]', err);
  }
}

export async function escalateSosSession(sessionId: string): Promise<void> {
  const sosSessions = await col<SosSessionDoc>('sos_sessions');
  const trustedContacts = await col<TrustedContactDoc>('trusted_contacts');
  const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
  const auditLogs = await col<AuditLogDoc>('audit_logs');

  const session = await sosSessions.findOne({ id: sessionId });
  if (!session || session.status !== 'ACTIVE') return;

  const now = new Date();
  await sosSessions.updateOne(
    { id: sessionId },
    { $set: { status: 'ESCALATED', escalated_at: now, updated_at: now } }
  );

  const secondaryContacts = await trustedContacts
    .find({ owner_user_id: session.user_id, tier: 'secondary' })
    .toArray();

  for (const contact of secondaryContacts) {
    await assignments.updateOne(
      { sos_session_id: sessionId, responder_user_id: contact.contact_user_id },
      {
        $setOnInsert: {
          _id: randomUUID(),
          id: randomUUID(),
          sos_session_id: sessionId,
          responder_user_id: contact.contact_user_id,
          tier: 'secondary',
          status: 'NOTIFIED',
          notified_at: now,
          acknowledged_at: null,
          en_route_at: null,
          updated_at: now,
        },
      },
      { upsert: true }
    );
  }

  const logId = randomUUID();
  await auditLogs.insertOne({
    _id: logId,
    id: logId,
    sos_session_id: sessionId,
    actor_user_id: null,
    event_type: 'SOS_ESCALATED',
    detail: { secondaryCount: secondaryContacts.length },
    created_at: now,
  });

  emitToUser(session.user_id, 'sos:escalated', {
    sessionId,
    status: 'ESCALATED',
    escalatedAt: now.toISOString(),
  });

  for (const contact of secondaryContacts) {
    emitToUser(contact.contact_user_id, 'sos:alert_received', {
      sessionId,
      citizenId: session.user_id,
      tier: 'secondary',
      status: 'ESCALATED',
      lat: session.last_lat,
      lng: session.last_lng,
    });
  }

  void fireTwilioDispatchForTier({
    sessionId,
    ownerUserId: session.user_id,
    lat: session.last_lat ?? 15.3647,
    lng: session.last_lng ?? 75.124,
    batteryPct: session.last_battery_pct ?? 85,
    tier: 'secondary',
    incidentCode: 'ESC',
  });
}
export async function getAuthorizedLiveReceivers(
  sessionId: string
): Promise<string[]> {
  const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
  const rows = await assignments
    .find({ sos_session_id: sessionId, status: { $ne: 'RELEASED' } })
    .toArray();
  return rows.map((r) => r.responder_user_id);
}

export async function updateAssignmentDistances(
  sessionId: string,
  citizenLat: number,
  citizenLng: number
): Promise<Array<{ responderId: string; distanceMeters: number; etaSeconds: number; bearingDeg: number }>> {
  const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
  const users = await col<UserDoc>('users');

  const rows = await assignments
    .find({ sos_session_id: sessionId, status: { $ne: 'RELEASED' } })
    .toArray();

  const results: Array<{
    responderId: string;
    distanceMeters: number;
    etaSeconds: number;
    bearingDeg: number;
  }> = [];

  for (const r of rows) {
    const u = await users.findOne({ id: r.responder_user_id });
    if (!u || u.last_lat === null || u.last_lng === null) continue;
    const distanceMeters = Math.round(
      haversineMeters({ lat: u.last_lat, lng: u.last_lng }, { lat: citizenLat, lng: citizenLng })
    );
    const etaSeconds = computeEtaSeconds(distanceMeters, 4.5);
    const bearingDeg = computeBearingDegrees(
      { lat: u.last_lat, lng: u.last_lng },
      { lat: citizenLat, lng: citizenLng }
    );
    results.push({
      responderId: r.responder_user_id,
      distanceMeters,
      etaSeconds,
      bearingDeg,
    });
  }
  return results;
}

async function processTimers(): Promise<void> {
  const sosSessions = await col<SosSessionDoc>('sos_sessions');
  const journeys = await col<SafeJourneyDoc>('safe_journeys');
  const users = await col<UserDoc>('users');
  const auditLogs = await col<AuditLogDoc>('audit_logs');
  const now = new Date();

  // 1. Activate ARMING sessions whose 5s cancel guard expired
  const armingDue = await sosSessions
    .find({ status: 'ARMING', arming_expires_at: { $lte: now } })
    .toArray();
  for (const s of armingDue) {
    await activateSosSession(s.id);
  }

  // 2. Escalate ACTIVE sessions whose timeout expired
  const escalateDue = await sosSessions
    .find({ status: 'ACTIVE', escalate_at: { $lte: now } })
    .toArray();
  for (const s of escalateDue) {
    await escalateSosSession(s.id);
  }

  // 3. Auto-trigger SOS for expired Safe Journeys
  const expiredJourneys = await journeys
    .find({ status: 'ACTIVE', expires_at: { $lte: now } })
    .toArray();

  for (const j of expiredJourneys) {
    await journeys.updateOne(
      { id: j.id },
      { $set: { status: 'EXPIRED_SOS', updated_at: now } }
    );

    const existingSos = await sosSessions.findOne({
      user_id: j.user_id,
      status: { $in: ['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'] },
    });
    if (existingSos) continue;

    const u = await users.findOne({ id: j.user_id });
    const lat = j.last_lat ?? u?.last_lat ?? 15.3647;
    const lng = j.last_lng ?? u?.last_lng ?? 75.124;

    const sessionId = randomUUID();
    await sosSessions.insertOne({
      _id: sessionId,
      id: sessionId,
      user_id: j.user_id,
      incident_id: null,
      status: 'ARMING',
      trigger_source: 'JOURNEY_TIMER',
      escalation_timeout_sec: config.defaultEscalationSeconds,
      arming_expires_at: now,
      escalate_at: null,
      escalated_at: null,
      acknowledged_at: null,
      en_route_at: null,
      resolved_at: null,
      cancelled_at: null,
      sharing_stopped_at: null,
      last_lat: lat,
      last_lng: lng,
      last_battery_pct: 78,
      created_at: now,
      updated_at: now,
    });

    const logId = randomUUID();
    await auditLogs.insertOne({
      _id: logId,
      id: logId,
      sos_session_id: sessionId,
      actor_user_id: j.user_id,
      event_type: 'JOURNEY_EXPIRED_SOS',
      detail: { journeyId: j.id, destination: j.destination_label },
      created_at: now,
    });

    await activateSosSession(sessionId);
  }
}

async function processSimulations(): Promise<void> {
  if (activeSimTraces.size === 0) return;
  const sosSessions = await col<SosSessionDoc>('sos_sessions');
  const telemetry = await col<TelemetryPointDoc>('telemetry_points');
  const users = await col<UserDoc>('users');

  for (const [sessionId, trace] of activeSimTraces.entries()) {
    const session = await sosSessions.findOne({ id: sessionId });
    if (
      !session ||
      ['RESOLVED', 'CANCELLED'].includes(session.status) ||
      session.sharing_stopped_at !== null
    ) {
      activeSimTraces.delete(sessionId);
      continue;
    }

    const pt = trace.waypoints[trace.waypointIndex % trace.waypoints.length];
    trace.waypointIndex += 1;
    trace.batteryPct = Math.max(5, trace.batteryPct - 1);
    const now = new Date();

    const tpId = randomUUID();
    await telemetry.insertOne({
      _id: tpId,
      id: tpId,
      sos_session_id: sessionId,
      user_id: trace.userId,
      lat: pt.lat,
      lng: pt.lng,
      accuracy_m: 6,
      battery_pct: trace.batteryPct,
      is_simulated: true,
      recorded_at: now,
    });

    await sosSessions.updateOne(
      { id: sessionId },
      {
        $set: {
          last_lat: pt.lat,
          last_lng: pt.lng,
          last_battery_pct: trace.batteryPct,
          updated_at: now,
        },
      }
    );

    await users.updateOne(
      { id: trace.userId },
      { $set: { last_lat: pt.lat, last_lng: pt.lng } }
    );

    if (session.incident_id) {
      await refreshIncidentMetrics(session.incident_id);
      emitToCoordinators('incident:updated', { incidentId: session.incident_id });
    }

    const receivers = await getAuthorizedLiveReceivers(sessionId);
    const distances = await updateAssignmentDistances(sessionId, pt.lat, pt.lng);

    emitToUser(trace.userId, 'telemetry:update', {
      sessionId,
      lat: pt.lat,
      lng: pt.lng,
      batteryPct: trace.batteryPct,
      recordedAt: now.toISOString(),
    });

    for (const rId of receivers) {
      const dist = distances.find((d) => d.responderId === rId);
      emitToUser(rId, 'telemetry:update', {
        sessionId,
        lat: pt.lat,
        lng: pt.lng,
        batteryPct: trace.batteryPct,
        distanceMeters: dist?.distanceMeters,
        etaSeconds: dist?.etaSeconds,
        bearingDeg: dist?.bearingDeg,
        recordedAt: now.toISOString(),
      });
    }
  }
}

let timerHandle: NodeJS.Timeout | null = null;
let simHandle: NodeJS.Timeout | null = null;

export function startBackgroundWorker(): void {
  if (timerHandle) return;
  timerHandle = setInterval(() => {
    void processTimers().catch((err) => console.error('[worker:timers]', err));
  }, 1000);
  simHandle = setInterval(() => {
    void processSimulations().catch((err) => console.error('[worker:sim]', err));
  }, 2500);
}

export function stopBackgroundWorker(): void {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
  if (simHandle) {
    clearInterval(simHandle);
    simHandle = null;
  }
}
