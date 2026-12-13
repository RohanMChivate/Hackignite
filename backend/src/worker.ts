import { PoolClient } from 'pg';
import { config } from './config.js';
import { withServiceDb } from './db.js';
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

/**
 * Assigns a newly activated SOS session to an existing nearby active incident
 * or creates a new incident, then updates the incident centroid & alert count.
 */
async function assignOrCreateIncident(
  client: PoolClient,
  sessionId: string,
  lat: number,
  lng: number
): Promise<{ incidentId: string; code: string; isNew: boolean }> {
  const activeIncRes = await client.query<{
    id: string;
    code: string;
    centroid_lat: number;
    centroid_lng: number;
    active_alert_count: number;
    updated_at: Date;
  }>(
    `SELECT id, code, centroid_lat, centroid_lng, active_alert_count, updated_at
     FROM incidents
     WHERE status = 'ACTIVE'`
  );

  const candidates: ActiveIncidentCandidate[] = activeIncRes.rows.map((r) => ({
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
    const matchedRow = activeIncRes.rows.find((r) => r.id === incidentId)!;
    code = matchedRow.code;
    await client.query(
      `UPDATE sos_sessions SET incident_id = $1, updated_at = NOW() WHERE id = $2`,
      [incidentId, sessionId]
    );
  } else {
    isNew = true;
    code = `INC-${Math.floor(1000 + Math.random() * 9000)}`;
    const ins = await client.query<{ id: string }>(
      `INSERT INTO incidents (code, centroid_lat, centroid_lng, radius_meters, active_alert_count, status)
       VALUES ($1, $2, $3, $4, 1, 'ACTIVE')
       RETURNING id`,
      [code, lat, lng, config.clusterRadiusMeters]
    );
    incidentId = ins.rows[0].id;
    await client.query(
      `UPDATE sos_sessions SET incident_id = $1, updated_at = NOW() WHERE id = $2`,
      [incidentId, sessionId]
    );
  }

  await refreshIncidentMetrics(client, incidentId);
  return { incidentId, code, isNew };
}

/**
 * Recomputes centroid, active alert count, and overall status for an incident.
 */
export async function refreshIncidentMetrics(
  client: PoolClient,
  incidentId: string
): Promise<void> {
  const membersRes = await client.query<{
    id: string;
    last_lat: number | null;
    last_lng: number | null;
    status: string;
  }>(
    `SELECT id, last_lat, last_lng, status
     FROM sos_sessions
     WHERE incident_id = $1
       AND status IN ('ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE')`,
    [incidentId]
  );

  if (membersRes.rowCount === 0) {
    await client.query(
      `UPDATE incidents
       SET active_alert_count = 0, status = 'RESOLVED', updated_at = NOW()
       WHERE id = $1`,
      [incidentId]
    );
    return;
  }

  const coords = membersRes.rows
    .filter((r) => r.last_lat !== null && r.last_lng !== null)
    .map((r) => ({ lat: r.last_lat!, lng: r.last_lng! }));

  if (coords.length > 0) {
    const centroid = computeCentroid(coords);
    await client.query(
      `UPDATE incidents
       SET centroid_lat = $1, centroid_lng = $2, active_alert_count = $3, status = 'ACTIVE', updated_at = NOW()
       WHERE id = $4`,
      [centroid.lat, centroid.lng, membersRes.rowCount, incidentId]
    );
  } else {
    await client.query(
      `UPDATE incidents
       SET active_alert_count = $1, status = 'ACTIVE', updated_at = NOW()
       WHERE id = $2`,
      [membersRes.rowCount, incidentId]
    );
  }
}

/**
 * Creates responder_assignments for a specific tier ('primary' or 'secondary').
 */
async function createTierAssignments(
  client: PoolClient,
  sessionId: string,
  ownerUserId: string,
  ownerLat: number,
  ownerLng: number,
  tier: 'primary' | 'secondary'
): Promise<
  Array<{
    responderUserId: string;
    tier: 'primary' | 'secondary';
    distanceMeters: number | null;
    etaSeconds: number | null;
  }>
> {
  const contactsRes = await client.query<{
    contact_user_id: string;
    last_lat: number | null;
    last_lng: number | null;
  }>(
    `SELECT tc.contact_user_id, u.last_lat, u.last_lng
     FROM trusted_contacts tc
     JOIN users u ON u.id = tc.contact_user_id
     WHERE tc.owner_user_id = $1 AND tc.tier = $2`,
    [ownerUserId, tier]
  );

  const created: Array<{
    responderUserId: string;
    tier: 'primary' | 'secondary';
    distanceMeters: number | null;
    etaSeconds: number | null;
  }> = [];

  for (const c of contactsRes.rows) {
    let dist: number | null = null;
    let eta: number | null = null;
    if (c.last_lat !== null && c.last_lng !== null) {
      dist = Math.round(
        haversineMeters({ lat: c.last_lat, lng: c.last_lng }, { lat: ownerLat, lng: ownerLng })
      );
      eta = computeEtaSeconds(dist);
    }

    await client.query(
      `INSERT INTO responder_assignments
         (session_id, responder_user_id, tier_notified, status, responder_lat, responder_lng, distance_meters, eta_seconds)
       VALUES ($1, $2, $3, 'NOTIFIED', $4, $5, $6, $7)
       ON CONFLICT (session_id, responder_user_id) DO NOTHING`,
      [sessionId, c.contact_user_id, tier, c.last_lat, c.last_lng, dist, eta]
    );

    created.push({
      responderUserId: c.contact_user_id,
      tier,
      distanceMeters: dist,
      etaSeconds: eta,
    });
  }

  return created;
}

async function collectTierPhoneTargets(
  client: PoolClient,
  ownerUserId: string,
  tier: 'primary' | 'secondary'
): Promise<AlertPhoneTarget[]> {
  const tcRes = await client.query<{ full_name: string; phone: string }>(
    `SELECT cu.full_name, COALESCE(tc.override_phone, cu.phone) AS phone
     FROM trusted_contacts tc
     JOIN users cu ON cu.id = tc.contact_user_id
     WHERE tc.owner_user_id = $1 AND tc.tier = $2`,
    [ownerUserId, tier]
  );

  const ecRes = await client.query<{ full_name: string; phone: string }>(
    `SELECT full_name, phone
     FROM external_contacts
     WHERE owner_user_id = $1 AND tier = $2`,
    [ownerUserId, tier]
  );

  return [
    ...ecRes.rows.map((r) => ({ fullName: r.full_name, phone: r.phone, tier })),
    ...tcRes.rows.map((r) => ({ fullName: r.full_name, phone: r.phone, tier })),
  ];
}

/**
 * Transitions an ARMING session into ACTIVE, clusters it into an incident,
 * and creates initial primary responder assignments.
 */
export async function activateSosSession(
  client: PoolClient,
  sessionId: string
): Promise<{
  ownerUserId: string;
  incidentId: string;
  incidentCode: string;
  notifiedResponders: string[];
  pendingDispatch: PendingTwilioDispatch;
} | null> {
  const sesRes = await client.query<{
    id: string;
    user_id: string;
    status: string;
    last_lat: number | null;
    last_lng: number | null;
    last_battery: number | null;
    escalation_timeout_sec: number;
    offline_sms_payload: string | null;
    full_name: string;
  }>(
    `SELECT s.id, s.user_id, s.status, s.last_lat, s.last_lng, s.last_battery,
            s.escalation_timeout_sec, s.offline_sms_payload, u.full_name
     FROM sos_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.id = $1 AND s.status = 'ARMING'
     FOR UPDATE OF s`,
    [sessionId]
  );

  if (sesRes.rowCount === 0) return null;
  const s = sesRes.rows[0];
  const lat = s.last_lat ?? 15.3647;
  const lng = s.last_lng ?? 75.124;
  const bat = s.last_battery ?? 85;

  await client.query(
    `UPDATE sos_sessions
     SET status = 'ACTIVE',
         escalate_at = NOW() + ($2 * INTERVAL '1 second'),
         updated_at = NOW()
     WHERE id = $1`,
    [sessionId, s.escalation_timeout_sec]
  );

  const incident = await assignOrCreateIncident(client, sessionId, lat, lng);
  const assigned = await createTierAssignments(
    client,
    sessionId,
    s.user_id,
    lat,
    lng,
    'primary'
  );
  const primaryTargets = await collectTierPhoneTargets(client, s.user_id, 'primary');
  const smsBody =
    s.offline_sms_payload ||
    formatOfflineSmsPayload({
      userName: s.full_name,
      lat,
      lng,
      batteryPct: bat,
      timestampIso: new Date().toISOString(),
      sessionCode: incident.code,
    });

  await client.query(
    `INSERT INTO audit_logs (session_id, actor_user_id, event_type, details)
     VALUES ($1, $2, 'SOS_ACTIVATED', $3::jsonb)`,
    [
      sessionId,
      s.user_id,
      JSON.stringify({
        incidentId: incident.incidentId,
        incidentCode: incident.code,
        primaryNotifiedCount: assigned.length,
        primaryPhoneTargetsCount: primaryTargets.length,
      }),
    ]
  );

  return {
    ownerUserId: s.user_id,
    incidentId: incident.incidentId,
    incidentCode: incident.code,
    notifiedResponders: assigned.map((a) => a.responderUserId),
    pendingDispatch: {
      sessionId,
      ownerUserId: s.user_id,
      smsBody,
      twimlUrl: buildVoiceTwimlUrl({ userName: s.full_name, batteryPct: bat, escalated: false }),
      targets: primaryTargets,
    },
  };
}

/**
 * Escalates an unacknowledged ACTIVE session to secondary trusted contacts.
 */
export async function escalateSosSession(
  client: PoolClient,
  sessionId: string
): Promise<{
  ownerUserId: string;
  incidentId: string | null;
  secondaryResponders: string[];
  pendingDispatch: PendingTwilioDispatch;
} | null> {
  const sesRes = await client.query<{
    id: string;
    user_id: string;
    incident_id: string | null;
    status: string;
    last_lat: number | null;
    last_lng: number | null;
    last_battery: number | null;
    offline_sms_payload: string | null;
    full_name: string;
  }>(
    `SELECT s.id, s.user_id, s.incident_id, s.status, s.last_lat, s.last_lng,
            s.last_battery, s.offline_sms_payload, u.full_name
     FROM sos_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.id = $1
       AND s.status = 'ACTIVE'
       AND s.escalated_at IS NULL
     FOR UPDATE OF s`,
    [sessionId]
  );

  if (sesRes.rowCount === 0) return null;
  const s = sesRes.rows[0];
  const lat = s.last_lat ?? 15.3647;
  const lng = s.last_lng ?? 75.124;
  const bat = s.last_battery ?? 85;

  await client.query(
    `UPDATE sos_sessions
     SET status = 'ESCALATED',
         escalated_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [sessionId]
  );

  const assigned = await createTierAssignments(
    client,
    sessionId,
    s.user_id,
    lat,
    lng,
    'secondary'
  );
  const secondaryTargets = await collectTierPhoneTargets(client, s.user_id, 'secondary');
  const smsBody =
    s.offline_sms_payload ||
    formatOfflineSmsPayload({
      userName: s.full_name,
      lat,
      lng,
      batteryPct: bat,
      timestampIso: new Date().toISOString(),
      sessionCode: 'ESC',
    });

  await client.query(
    `INSERT INTO audit_logs (session_id, actor_user_id, event_type, details)
     VALUES ($1, $2, 'SOS_ESCALATED', $3::jsonb)`,
    [
      sessionId,
      s.user_id,
      JSON.stringify({
        secondaryNotifiedCount: assigned.length,
        secondaryPhoneTargetsCount: secondaryTargets.length,
      }),
    ]
  );

  return {
    ownerUserId: s.user_id,
    incidentId: s.incident_id,
    secondaryResponders: assigned.map((a) => a.responderUserId),
    pendingDispatch: {
      sessionId,
      ownerUserId: s.user_id,
      smsBody: `[ESCALATED] ${smsBody}`,
      twimlUrl: buildVoiceTwimlUrl({ userName: s.full_name, batteryPct: bat, escalated: true }),
      targets: secondaryTargets,
    },
  };
}

/**
 * Fetches authorized responders currently allowed to receive live telemetry for a session.
 */
export async function getAuthorizedLiveReceivers(
  client: PoolClient,
  sessionId: string
): Promise<string[]> {
  const res = await client.query<{ contact_user_id: string }>(
    `SELECT DISTINCT tc.contact_user_id
     FROM sos_sessions s
     JOIN trusted_contacts tc ON tc.owner_user_id = s.user_id
     WHERE s.id = $1
       AND s.sharing_stopped_at IS NULL
       AND s.status IN ('ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE')
       AND (tc.tier = 'primary' OR (tc.tier = 'secondary' AND s.escalated_at IS NOT NULL))`,
    [sessionId]
  );
  return res.rows.map((r) => r.contact_user_id);
}

/**
 * Updates distance/ETA for all responder assignments attached to a session after a GPS ping.
 */
export async function updateAssignmentDistances(
  client: PoolClient,
  sessionId: string,
  userLat: number,
  userLng: number
): Promise<void> {
  const rows = await client.query<{
    id: string;
    responder_lat: number | null;
    responder_lng: number | null;
  }>(
    `SELECT id, responder_lat, responder_lng
     FROM responder_assignments
     WHERE session_id = $1 AND status <> 'RESOLVED'`,
    [sessionId]
  );

  for (const r of rows.rows) {
    if (r.responder_lat !== null && r.responder_lng !== null) {
      const dist = Math.round(
        haversineMeters(
          { lat: r.responder_lat, lng: r.responder_lng },
          { lat: userLat, lng: userLng }
        )
      );
      const eta = computeEtaSeconds(dist);
      await client.query(
        `UPDATE responder_assignments
         SET distance_meters = $1, eta_seconds = $2, updated_at = NOW()
         WHERE id = $3`,
        [dist, eta, r.id]
      );
    }
  }
}

async function runWorkerTick(): Promise<void> {
  const notifications: Array<{ userId: string; event: string; payload: unknown }> = [];
  const pendingDispatches: PendingTwilioDispatch[] = [];
  let notifyCoordinator = false;

  try {
    await withServiceDb(async (client) => {
      // 1. Activate expired ARMING sessions
      const armingRes = await client.query<{ id: string }>(
        `SELECT id FROM sos_sessions
         WHERE status = 'ARMING' AND arming_expires_at <= NOW()`
      );
      for (const row of armingRes.rows) {
        const res = await activateSosSession(client, row.id);
        if (res) {
          notifyCoordinator = true;
          pendingDispatches.push(res.pendingDispatch);
          notifications.push({
            userId: res.ownerUserId,
            event: 'sos:updated',
            payload: { sessionId: row.id, status: 'ACTIVE', incidentCode: res.incidentCode },
          });
          for (const respId of res.notifiedResponders) {
            notifications.push({
              userId: respId,
              event: 'responder:alert',
              payload: {
                sessionId: row.id,
                incidentId: res.incidentId,
                incidentCode: res.incidentCode,
                tier: 'primary',
              },
            });
          }
        }
      }

      // 2. Escalate unacknowledged ACTIVE sessions
      const escalateRes = await client.query<{ id: string }>(
        `SELECT id FROM sos_sessions
         WHERE status = 'ACTIVE'
           AND escalated_at IS NULL
           AND escalate_at IS NOT NULL
           AND escalate_at <= NOW()`
      );
      for (const row of escalateRes.rows) {
        const res = await escalateSosSession(client, row.id);
        if (res) {
          notifyCoordinator = true;
          pendingDispatches.push(res.pendingDispatch);
          notifications.push({
            userId: res.ownerUserId,
            event: 'sos:updated',
            payload: { sessionId: row.id, status: 'ESCALATED' },
          });
          for (const respId of res.secondaryResponders) {
            notifications.push({
              userId: respId,
              event: 'responder:alert',
              payload: {
                sessionId: row.id,
                incidentId: res.incidentId,
                tier: 'secondary',
                escalated: true,
              },
            });
          }
        }
      }

      // 3. Auto-trigger SOS for expired Safe-Journey check-in timers
      const journeyRes = await client.query<{
        id: string;
        user_id: string;
        destination_label: string;
        last_lat: number | null;
        last_lng: number | null;
        last_battery: number | null;
      }>(
        `SELECT sj.id, sj.user_id, sj.destination_label,
                COALESCE(sj.last_lat, u.last_lat, 15.3647) AS last_lat,
                COALESCE(sj.last_lng, u.last_lng, 75.1240) AS last_lng,
                COALESCE(sj.last_battery, 80) AS last_battery,
                u.full_name
         FROM safe_journeys sj
         JOIN users u ON u.id = sj.user_id
         WHERE sj.status = 'ACTIVE' AND sj.due_at <= NOW()
         FOR UPDATE OF sj`
      );

      for (const j of journeyRes.rows as Array<{
        id: string;
        user_id: string;
        destination_label: string;
        last_lat: number;
        last_lng: number;
        last_battery: number;
        full_name: string;
      }>) {
        const smsPayload = formatOfflineSmsPayload({
          userName: j.full_name,
          lat: j.last_lat,
          lng: j.last_lng,
          batteryPct: j.last_battery,
          timestampIso: new Date().toISOString(),
          sessionCode: 'JRN',
        });

        const ins = await client.query<{ id: string }>(
          `INSERT INTO sos_sessions
             (user_id, status, trigger_source, escalation_timeout_sec, arming_expires_at,
              last_lat, last_lng, last_battery, last_speed_mps, last_heading_deg, offline_sms_payload)
           VALUES ($1, 'ARMING', 'JOURNEY_TIMER', $2, NOW(), $3, $4, $5, 0, 0, $6)
           RETURNING id`,
          [
            j.user_id,
            config.defaultEscalationSeconds,
            j.last_lat,
            j.last_lng,
            j.last_battery,
            smsPayload,
          ]
        );
        const sessionId = ins.rows[0].id;

        await client.query(
          `INSERT INTO telemetry_points (session_id, lat, lng, battery_pct, speed_mps, heading_deg)
           VALUES ($1, $2, $3, $4, 0, 0)`,
          [sessionId, j.last_lat, j.last_lng, j.last_battery]
        );

        await client.query(
          `UPDATE safe_journeys
           SET status = 'TRIGGERED_SOS', triggered_session_id = $1, updated_at = NOW()
           WHERE id = $2`,
          [sessionId, j.id]
        );

        const activated = await activateSosSession(client, sessionId);
        if (activated) {
          notifyCoordinator = true;
          pendingDispatches.push(activated.pendingDispatch);
          notifications.push({
            userId: activated.ownerUserId,
            event: 'sos:updated',
            payload: {
              sessionId,
              status: 'ACTIVE',
              triggerSource: 'JOURNEY_TIMER',
              destinationLabel: j.destination_label,
            },
          });
          for (const respId of activated.notifiedResponders) {
            notifications.push({
              userId: respId,
              event: 'responder:alert',
              payload: {
                sessionId,
                incidentId: activated.incidentId,
                incidentCode: activated.incidentCode,
                tier: 'primary',
              },
            });
          }
        }
      }

      // 4. Advance any simulated movement traces
      for (const [sessionId, trace] of activeSimTraces.entries()) {
        const sCheck = await client.query<{
          status: string;
          sharing_stopped_at: Date | null;
          incident_id: string | null;
          last_lat: number | null;
          last_lng: number | null;
          full_name: string;
        }>(
          `SELECT s.status, s.sharing_stopped_at, s.incident_id, s.last_lat, s.last_lng, u.full_name
           FROM sos_sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.id = $1`,
          [sessionId]
        );

        if (
          sCheck.rowCount === 0 ||
          sCheck.rows[0].sharing_stopped_at !== null ||
          !['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(sCheck.rows[0].status)
        ) {
          activeSimTraces.delete(sessionId);
          continue;
        }

        const nextIdx = (trace.waypointIndex + 1) % trace.waypoints.length;
        const prev = trace.waypoints[trace.waypointIndex];
        const next = trace.waypoints[nextIdx];
        const heading = Math.round(computeBearingDegrees(prev, next));
        trace.waypointIndex = nextIdx;
        trace.batteryPct = Math.max(5, trace.batteryPct - 1);

        const smsPayload = formatOfflineSmsPayload({
          userName: sCheck.rows[0].full_name,
          lat: next.lat,
          lng: next.lng,
          batteryPct: trace.batteryPct,
          timestampIso: new Date().toISOString(),
          sessionCode: sessionId.slice(0, 4).toUpperCase(),
        });

        await client.query(
          `INSERT INTO telemetry_points (session_id, lat, lng, battery_pct, speed_mps, heading_deg)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [sessionId, next.lat, next.lng, trace.batteryPct, trace.speedMps, heading]
        );

        await client.query(
          `UPDATE sos_sessions
           SET last_lat = $1, last_lng = $2, last_battery = $3,
               last_speed_mps = $4, last_heading_deg = $5,
               offline_sms_payload = $6, updated_at = NOW()
           WHERE id = $7`,
          [
            next.lat,
            next.lng,
            trace.batteryPct,
            trace.speedMps,
            heading,
            smsPayload,
            sessionId,
          ]
        );

        await updateAssignmentDistances(client, sessionId, next.lat, next.lng);

        if (sCheck.rows[0].incident_id) {
          await refreshIncidentMetrics(client, sCheck.rows[0].incident_id);
          notifyCoordinator = true;
        }

        const receivers = await getAuthorizedLiveReceivers(client, sessionId);
        notifications.push({
          userId: trace.userId,
          event: 'telemetry:update',
          payload: {
            sessionId,
            lat: next.lat,
            lng: next.lng,
            batteryPct: trace.batteryPct,
            speedMps: trace.speedMps,
            headingDeg: heading,
          },
        });
        for (const rId of receivers) {
          notifications.push({
            userId: rId,
            event: 'telemetry:update',
            payload: {
              sessionId,
              lat: next.lat,
              lng: next.lng,
              batteryPct: trace.batteryPct,
              speedMps: trace.speedMps,
              headingDeg: heading,
            },
          });
        }
      }
    });

    for (const n of notifications) {
      emitToUser(n.userId, n.event, n.payload);
    }
    if (notifyCoordinator) {
      emitToCoordinators('incidents:updated', { ts: Date.now() });
    }

    // Fire simultaneous Twilio SMS & Voice Calls outside DB transaction locks
    if (pendingDispatches.length > 0) {
      await Promise.all(
        pendingDispatches.map(async (job) => {
          if (job.targets.length === 0) return;
          const results = await dispatchSimultaneousAlerts({
            targets: job.targets,
            smsBody: job.smsBody,
            twimlUrl: job.twimlUrl,
            twilio: config.twilio,
          });
          await withServiceDb(async (client) => {
            await client.query(
              `INSERT INTO audit_logs (session_id, actor_user_id, event_type, details)
               VALUES ($1, $2, 'TWILIO_DISPATCH', $3::jsonb)`,
              [job.sessionId, job.ownerUserId, JSON.stringify({ results })]
            );
          });
          emitToUser(job.ownerUserId, 'sos:updated', {
            sessionId: job.sessionId,
            twilioDispatchCount: results.length,
          });
        })
      );
    }
  } catch (err) {
    console.error('[WorkerTickError]', err);
  }
}

let workerTimer: NodeJS.Timeout | null = null;

export function startBackgroundWorker(): void {
  if (workerTimer) return;
  workerTimer = setInterval(() => {
    void runWorkerTick();
  }, 1500);
}

export function stopBackgroundWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
