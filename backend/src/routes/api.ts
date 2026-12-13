import { Router, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authenticateUser, AuthenticatedRequest, requireAuth } from '../auth.js';
import { config } from '../config.js';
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
} from '../db.js';
import {
  computeBearingDegrees,
  computeEtaSeconds,
  formatOfflineSmsPayload,
  haversineMeters,
} from '../domain/geo.js';
import { canCancelArmingSession } from '../domain/stateMachine.js';
import { emitToCoordinators, emitToUser } from '../realtime.js';
import {
  activateSosSession,
  clearAllSimTraces,
  escalateSosSession,
  getAuthorizedLiveReceivers,
  refreshIncidentMetrics,
  registerSimTrace,
  unregisterSimTrace,
  updateAssignmentDistances,
} from '../worker.js';

export const apiRouter = Router();

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'pulseguard-backend', timestamp: new Date().toISOString() });
});

apiRouter.get('/auth/demo-accounts', async (_req, res) => {
  try {
    const users = await col<UserDoc>('users');
    const rows = await users
      .find({}, { projection: { id: 1, email: 1, full_name: 1, role: 1, avatar_color: 1, phone: 1 } })
      .sort({ role: 1, full_name: 1 })
      .toArray();
    res.json({
      accounts: rows.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        role: r.role,
        avatarColor: r.avatar_color,
        phone: r.phone,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

apiRouter.post('/auth/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid login payload' });
    return;
  }
  const result = await authenticateUser(parsed.data.email, parsed.data.password);
  if (!result) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }
  res.json(result);
});

apiRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.user!.sub;
    const users = await col<UserDoc>('users');
    const trustedContacts = await col<TrustedContactDoc>('trusted_contacts');
    const externalContacts = await col<ExternalContactDoc>('external_contacts');

    const u = await users.findOne({ id: userId });
    if (!u) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const tcRows = await trustedContacts.find({ owner_user_id: userId }).toArray();
    const contactUserIds = tcRows.map((c) => c.contact_user_id);
    const contactUsers = await users.find({ id: { $in: contactUserIds } }).toArray();
    const userMap = new Map(contactUsers.map((cu) => [cu.id, cu]));

    const contacts = tcRows
      .map((tc) => {
        const cu = userMap.get(tc.contact_user_id);
        if (!cu) return null;
        return {
          id: tc.id,
          contactUserId: tc.contact_user_id,
          tier: tc.tier,
          relationship: tc.relationship,
          fullName: cu.full_name,
          email: cu.email,
          phone: tc.override_phone || cu.phone,
          overridePhone: tc.override_phone,
          avatarColor: cu.avatar_color,
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .sort((a, b) => a.tier.localeCompare(b.tier) || a.fullName.localeCompare(b.fullName));

    const extRows = await externalContacts
      .find({ owner_user_id: userId })
      .sort({ tier: 1, created_at: -1 })
      .toArray();

    res.json({
      user: {
        id: u.id,
        email: u.email,
        fullName: u.full_name,
        phone: u.phone,
        role: u.role,
        avatarColor: u.avatar_color,
        lastLat: u.last_lat,
        lastLng: u.last_lng,
      },
      trustedContacts: contacts,
      externalContacts: extRows.map((e) => ({
        id: e.id,
        fullName: e.full_name,
        phone: e.phone,
        tier: e.tier,
        relationship: e.relationship,
        createdAt: e.created_at,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/users/directory', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const users = await col<UserDoc>('users');
    const rows = await users
      .find({ id: { $ne: req.user!.sub } })
      .sort({ full_name: 1 })
      .toArray();
    res.json({
      users: rows.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.full_name,
        role: u.role,
        phone: u.phone,
        avatarColor: u.avatar_color,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const contactSchema = z.object({
  contactUserId: z.string().uuid(),
  tier: z.enum(['primary', 'secondary']),
  relationship: z.string().min(1).max(80).default('Trusted Contact'),
  overridePhone: z.string().max(30).optional().nullable(),
});

apiRouter.post('/contacts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = contactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid contact payload' });
    return;
  }
  const userId = req.user!.sub;
  if (parsed.data.contactUserId === userId) {
    res.status(400).json({ error: 'Cannot add yourself as a trusted contact' });
    return;
  }

  try {
    const trustedContacts = await col<TrustedContactDoc>('trusted_contacts');
    const id = randomUUID();
    await trustedContacts.updateOne(
      { owner_user_id: userId, contact_user_id: parsed.data.contactUserId },
      {
        $set: {
          tier: parsed.data.tier,
          relationship: parsed.data.relationship,
          override_phone: parsed.data.overridePhone || null,
        },
        $setOnInsert: {
          _id: id,
          id,
          owner_user_id: userId,
          contact_user_id: parsed.data.contactUserId,
          created_at: new Date(),
        },
      },
      { upsert: true }
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const externalContactSchema = z.object({
  fullName: z.string().min(1).max(80),
  phone: z.string().min(5).max(30),
  tier: z.enum(['primary', 'secondary']).default('primary'),
  relationship: z.string().min(1).max(80).default('Trusted Contact'),
});

apiRouter.post('/external-contacts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = externalContactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid external contact payload' });
    return;
  }
  try {
    const externalContacts = await col<ExternalContactDoc>('external_contacts');
    const id = randomUUID();
    const doc: ExternalContactDoc = {
      _id: id,
      id,
      owner_user_id: req.user!.sub,
      full_name: parsed.data.fullName.trim(),
      phone: parsed.data.phone.trim(),
      tier: parsed.data.tier,
      relationship: parsed.data.relationship.trim(),
      created_at: new Date(),
    };
    await externalContacts.insertOne(doc);
    res.status(201).json({
      contact: {
        id: doc.id,
        fullName: doc.full_name,
        phone: doc.phone,
        tier: doc.tier,
        relationship: doc.relationship,
        createdAt: doc.created_at,
      },
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.delete('/external-contacts/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const externalContacts = await col<ExternalContactDoc>('external_contacts');
    await externalContacts.deleteOne({ id: String(req.params.id), owner_user_id: req.user!.sub });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.delete('/contacts/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const trustedContacts = await col<TrustedContactDoc>('trusted_contacts');
    await trustedContacts.deleteOne({ id: String(req.params.id), owner_user_id: req.user!.sub });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const triggerSosSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  batteryPct: z.number().int().min(0).max(100).default(82),
  escalationTimeoutSec: z.number().int().min(5).max(600).default(config.defaultEscalationSeconds),
  immediate: z.boolean().default(false),
  simulateMovement: z.boolean().default(true),
});

apiRouter.post('/sos/trigger', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = triggerSosSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid SOS trigger payload' });
    return;
  }

  const userId = req.user!.sub;
  const { lat, lng, batteryPct, escalationTimeoutSec, immediate, simulateMovement } = parsed.data;

  try {
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const telemetry = await col<TelemetryPointDoc>('telemetry_points');
    const users = await col<UserDoc>('users');
    const auditLogs = await col<AuditLogDoc>('audit_logs');

    const existing = await sosSessions.findOne({
      user_id: userId,
      status: { $in: ['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'] },
    });

    if (existing) {
      res.status(409).json({
        error: 'An active SOS session already exists',
        sessionId: existing.id,
        status: existing.status,
      });
      return;
    }

    const now = new Date();
    const armingExpiresAt = immediate
      ? now
      : new Date(now.getTime() + config.armingCountdownSeconds * 1000);
    const sessionId = randomUUID();

    await sosSessions.insertOne({
      _id: sessionId,
      id: sessionId,
      user_id: userId,
      incident_id: null,
      status: 'ARMING',
      trigger_source: 'MANUAL',
      escalation_timeout_sec: escalationTimeoutSec,
      arming_expires_at: armingExpiresAt,
      escalate_at: null,
      escalated_at: null,
      acknowledged_at: null,
      en_route_at: null,
      resolved_at: null,
      cancelled_at: null,
      sharing_stopped_at: null,
      last_lat: lat,
      last_lng: lng,
      last_battery_pct: batteryPct,
      created_at: now,
      updated_at: now,
    });

    const tpId = randomUUID();
    await telemetry.insertOne({
      _id: tpId,
      id: tpId,
      sos_session_id: sessionId,
      user_id: userId,
      lat,
      lng,
      accuracy_m: 8,
      battery_pct: batteryPct,
      is_simulated: false,
      recorded_at: now,
    });

    await users.updateOne({ id: userId }, { $set: { last_lat: lat, last_lng: lng } });

    const logId = randomUUID();
    await auditLogs.insertOne({
      _id: logId,
      id: logId,
      sos_session_id: sessionId,
      actor_user_id: userId,
      event_type: 'SOS_ARMING',
      detail: { immediate, escalationTimeoutSec },
      created_at: now,
    });

    if (immediate) {
      await activateSosSession(sessionId);
    }

    if (simulateMovement) {
      registerSimTrace({
        sessionId,
        userId,
        batteryPct,
        speedMps: 1.8,
        waypointIndex: 0,
        waypoints: [
          { lat: lat + 0.00025, lng: lng + 0.0002 },
          { lat: lat + 0.00052, lng: lng + 0.00045 },
          { lat: lat + 0.00078, lng: lng + 0.00032 },
          { lat: lat + 0.00095, lng: lng + 0.00012 },
          { lat: lat + 0.00068, lng: lng - 0.00015 },
          { lat: lat + 0.00035, lng: lng - 0.00005 },
        ],
      });
    }

    const updated = await sosSessions.findOne({ id: sessionId });
    res.status(201).json({
      session: updated,
      offlineSmsPayload: formatOfflineSmsPayload({
        userName: (await users.findOne({ id: userId }))?.full_name ?? 'Citizen',
        lat,
        lng,
        batteryPct,
        timestampIso: now.toISOString(),
        sessionCode: sessionId.slice(0, 8),
      }),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/sos/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const sessionId = String(req.params.id);
  const userId = req.user!.sub;
  try {
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const auditLogs = await col<AuditLogDoc>('audit_logs');

    const session = await sosSessions.findOne({ id: sessionId, user_id: userId });
    if (!session) {
      res.status(404).json({ error: 'SOS session not found' });
      return;
    }
    if (!canCancelArmingSession(session.status)) {
      res.status(400).json({ error: `Cannot cancel session in status ${session.status}` });
      return;
    }

    const now = new Date();
    await sosSessions.updateOne(
      { id: sessionId },
      { $set: { status: 'CANCELLED', cancelled_at: now, updated_at: now } }
    );
    const logId = randomUUID();
    await auditLogs.insertOne({
      _id: logId,
      id: logId,
      sos_session_id: sessionId,
      actor_user_id: userId,
      event_type: 'SOS_CANCELLED',
      detail: {},
      created_at: now,
    });
    unregisterSimTrace(sessionId);
    res.json({ ok: true, status: 'CANCELLED' });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const telemetrySchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().positive().optional(),
  batteryPct: z.number().int().min(0).max(100).optional(),
  isSimulated: z.boolean().default(false),
});

apiRouter.post('/sos/:id/telemetry', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = telemetrySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid telemetry payload' });
    return;
  }

  const sessionId = String(req.params.id);
  const userId = req.user!.sub;
  const { lat, lng, accuracyM, batteryPct, isSimulated } = parsed.data;

  try {
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const telemetry = await col<TelemetryPointDoc>('telemetry_points');
    const users = await col<UserDoc>('users');

    const session = await sosSessions.findOne({ id: sessionId, user_id: userId });
    if (!session) {
      res.status(404).json({ error: 'SOS session not found' });
      return;
    }
    if (['RESOLVED', 'CANCELLED'].includes(session.status) || session.sharing_stopped_at) {
      res.status(400).json({ error: 'Live sharing is already stopped for this session' });
      return;
    }

    const now = new Date();
    const tpId = randomUUID();
    await telemetry.insertOne({
      _id: tpId,
      id: tpId,
      sos_session_id: sessionId,
      user_id: userId,
      lat,
      lng,
      accuracy_m: accuracyM ?? 8,
      battery_pct: batteryPct ?? null,
      is_simulated: isSimulated,
      recorded_at: now,
    });

    await sosSessions.updateOne(
      { id: sessionId },
      {
        $set: {
          last_lat: lat,
          last_lng: lng,
          last_battery_pct: batteryPct ?? session.last_battery_pct,
          updated_at: now,
        },
      }
    );

    await users.updateOne({ id: userId }, { $set: { last_lat: lat, last_lng: lng } });

    if (session.incident_id) {
      await refreshIncidentMetrics(session.incident_id);
      emitToCoordinators('incident:updated', { incidentId: session.incident_id });
    }

    const receivers = await getAuthorizedLiveReceivers(sessionId);
    const distances = await updateAssignmentDistances(sessionId, lat, lng);

    for (const rId of receivers) {
      const dist = distances.find((d) => d.responderId === rId);
      emitToUser(rId, 'telemetry:update', {
        sessionId,
        lat,
        lng,
        batteryPct,
        distanceMeters: dist?.distanceMeters,
        etaSeconds: dist?.etaSeconds,
        bearingDeg: dist?.bearingDeg,
        recordedAt: now.toISOString(),
      });
    }

    res.status(201).json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/sos/:id/stop-sharing', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const sessionId = String(req.params.id);
  const userId = req.user!.sub;
  try {
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
    const auditLogs = await col<AuditLogDoc>('audit_logs');

    const session = await sosSessions.findOne({ id: sessionId, user_id: userId });
    if (!session) {
      res.status(404).json({ error: 'SOS session not found' });
      return;
    }

    const now = new Date();
    const newStatus = 'RESOLVED';

    await sosSessions.updateOne(
      { id: sessionId },
      {
        $set: {
          status: newStatus,
          resolved_at: session.resolved_at ?? now,
          sharing_stopped_at: now,
          updated_at: now,
        },
      }
    );

    const activeAssigns = await assignments
      .find({ sos_session_id: sessionId, status: { $ne: 'RELEASED' } })
      .toArray();
    await assignments.updateMany(
      { sos_session_id: sessionId },
      { $set: { status: 'RELEASED', updated_at: now } }
    );

    const logId = randomUUID();
    await auditLogs.insertOne({
      _id: logId,
      id: logId,
      sos_session_id: sessionId,
      actor_user_id: userId,
      event_type: 'SHARING_STOPPED',
      detail: {},
      created_at: now,
    });

    if (session.incident_id) {
      await refreshIncidentMetrics(session.incident_id);
      emitToCoordinators('incident:updated', { incidentId: session.incident_id });
    }

    unregisterSimTrace(sessionId);

    for (const a of activeAssigns) {
      emitToUser(a.responder_user_id, 'sos:revoked', { sessionId });
    }

    res.json({ ok: true, status: newStatus });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/sos/my-active', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.sub;
  try {
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const telemetry = await col<TelemetryPointDoc>('telemetry_points');
    const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
    const users = await col<UserDoc>('users');
    const incidents = await col<IncidentDoc>('incidents');

    const session = await sosSessions.findOne(
      {
        user_id: userId,
        status: { $in: ['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'] },
      },
      { sort: { created_at: -1 } }
    );

    if (!session) {
      res.json({ session: null });
      return;
    }

    const inc = session.incident_id
      ? await incidents.findOne({ id: session.incident_id })
      : null;

    const tpRows = await telemetry
      .find({ sos_session_id: session.id })
      .sort({ recorded_at: -1 })
      .limit(30)
      .toArray();

    const assignRows = await assignments
      .find({ sos_session_id: session.id })
      .sort({ tier: 1, notified_at: 1 })
      .toArray();
    const responderUsers = await users
      .find({ id: { $in: assignRows.map((a) => a.responder_user_id) } })
      .toArray();
    const rMap = new Map(responderUsers.map((u) => [u.id, u]));

    const formattedAssignments = assignRows.map((a) => {
      const ru = rMap.get(a.responder_user_id);
      const dist =
        ru?.last_lat != null && ru?.last_lng != null && session.last_lat != null && session.last_lng != null
          ? Math.round(haversineMeters({ lat: ru.last_lat, lng: ru.last_lng }, { lat: session.last_lat, lng: session.last_lng }))
          : null;
      return {
        id: a.id,
        responder_user_id: a.responder_user_id,
        tier: a.tier,
        status: a.status,
        notified_at: a.notified_at,
        acknowledged_at: a.acknowledged_at,
        en_route_at: a.en_route_at,
        full_name: ru?.full_name ?? 'Responder',
        phone: ru?.phone ?? '',
        avatar_color: ru?.avatar_color ?? '#3b82f6',
        last_lat: ru?.last_lat ?? null,
        last_lng: ru?.last_lng ?? null,
        distanceMeters: dist,
        etaSeconds: dist !== null ? computeEtaSeconds(dist, 4.5) : null,
      };
    });

    const auditLogs = await col<AuditLogDoc>('audit_logs');
    const dispatchRows = await auditLogs
      .find({ sos_session_id: session.id, event_type: 'TWILIO_DISPATCH' })
      .sort({ created_at: 1 })
      .toArray();
    const dispatchLogs = dispatchRows.flatMap(
      (r) => ((r.detail as { results?: unknown[] })?.results ?? [])
    );

    res.json({
      session: {
        ...session,
        incident_code: inc?.code ?? null,
        telemetry: tpRows.reverse(),
        assignments: formattedAssignments,
        dispatchLogs,
        offlineSmsPayload:
          session.last_lat !== null && session.last_lng !== null
            ? formatOfflineSmsPayload({
                userName: (await users.findOne({ id: userId }))?.full_name ?? 'Citizen',
                lat: session.last_lat,
                lng: session.last_lng,
                batteryPct: session.last_battery_pct ?? 80,
                timestampIso: new Date(session.updated_at).toISOString(),
                sessionCode: session.id.slice(0, 8),
              })
            : null,
      },
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/responder/alerts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.sub;
  try {
    const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const users = await col<UserDoc>('users');
    const incidents = await col<IncidentDoc>('incidents');
    const telemetry = await col<TelemetryPointDoc>('telemetry_points');

    const myAssigns = await assignments
      .find({ responder_user_id: userId, status: { $ne: 'RELEASED' } })
      .toArray();

    const responderUser = await users.findOne({ id: userId });
    const alerts: Array<Record<string, unknown>> = [];

    for (const a of myAssigns) {
      const s = await sosSessions.findOne({ id: a.sos_session_id });
      if (!s || !['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(s.status)) {
        continue;
      }
      const citizen = await users.findOne({ id: s.user_id });
      const inc = s.incident_id ? await incidents.findOne({ id: s.incident_id }) : null;
      const tpRows = await telemetry
        .find({ sos_session_id: s.id })
        .sort({ recorded_at: -1 })
        .limit(20)
        .toArray();

      const distanceMeters =
        responderUser?.last_lat != null &&
        responderUser?.last_lng != null &&
        s.last_lat != null &&
        s.last_lng != null
          ? Math.round(
              haversineMeters(
                { lat: responderUser.last_lat, lng: responderUser.last_lng },
                { lat: s.last_lat, lng: s.last_lng }
              )
            )
          : null;

      const bearingDeg =
        responderUser?.last_lat != null &&
        responderUser?.last_lng != null &&
        s.last_lat != null &&
        s.last_lng != null
          ? computeBearingDegrees(
              { lat: responderUser.last_lat, lng: responderUser.last_lng },
              { lat: s.last_lat, lng: s.last_lng }
            )
          : null;

      alerts.push({
        assignmentId: a.id,
        assignmentTier: a.tier,
        assignmentStatus: a.status,
        sessionId: s.id,
        sessionStatus: s.status,
        triggerSource: s.trigger_source,
        lastLat: s.last_lat,
        lastLng: s.last_lng,
        lastBatteryPct: s.last_battery_pct,
        createdAt: s.created_at,
        escalateAt: s.escalate_at,
        escalatedAt: s.escalated_at,
        citizenId: s.user_id,
        citizenName: citizen?.full_name ?? 'Citizen',
        citizenPhone: citizen?.phone ?? '',
        citizenAvatarColor: citizen?.avatar_color ?? '#ef4444',
        incidentCode: inc?.code ?? null,
        distanceMeters,
        etaSeconds: distanceMeters !== null ? computeEtaSeconds(distanceMeters, 4.5) : null,
        bearingDeg,
        telemetry: tpRows.reverse(),
      });
    }

    res.json({ alerts });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const responderActionSchema = z.object({
  action: z.enum(['acknowledge', 'en_route', 'resolve']),
});

apiRouter.post(
  '/responder/alerts/:sessionId/action',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const parsed = responderActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid responder action' });
      return;
    }

    const sessionId = String(req.params.sessionId);
    const responderId = req.user!.sub;
    const { action } = parsed.data;

    try {
      const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
      const sosSessions = await col<SosSessionDoc>('sos_sessions');
      const auditLogs = await col<AuditLogDoc>('audit_logs');

      const assignment = await assignments.findOne({
        sos_session_id: sessionId,
        responder_user_id: responderId,
      });

      if (!assignment || assignment.status === 'RELEASED') {
        res.status(403).json({ error: 'Not authorized for this SOS session' });
        return;
      }

      const session = await sosSessions.findOne({ id: sessionId });
      if (!session) {
        res.status(404).json({ error: 'Session not found' });
        return;
      }

      const now = new Date();
      let newSessionStatus = session.status;

      if (action === 'acknowledge') {
        if (['ACTIVE', 'ESCALATED'].includes(session.status)) {
          newSessionStatus = 'ACKNOWLEDGED';
          await sosSessions.updateOne(
            { id: sessionId },
            { $set: { status: 'ACKNOWLEDGED', acknowledged_at: now, updated_at: now } }
          );
        }
        await assignments.updateOne(
          { id: assignment.id },
          { $set: { status: 'ACKNOWLEDGED', acknowledged_at: now, updated_at: now } }
        );
      } else if (action === 'en_route') {
        if (['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED'].includes(session.status)) {
          newSessionStatus = 'EN_ROUTE';
          await sosSessions.updateOne(
            { id: sessionId },
            { $set: { status: 'EN_ROUTE', en_route_at: now, updated_at: now } }
          );
        }
        await assignments.updateOne(
          { id: assignment.id },
          {
            $set: {
              status: 'EN_ROUTE',
              acknowledged_at: assignment.acknowledged_at ?? now,
              en_route_at: now,
              updated_at: now,
            },
          }
        );
      } else if (action === 'resolve') {
        if (!['RESOLVED', 'CANCELLED'].includes(session.status)) {
          newSessionStatus = 'RESOLVED';
          await sosSessions.updateOne(
            { id: sessionId },
            {
              $set: {
                status: 'RESOLVED',
                resolved_at: now,
                sharing_stopped_at: now,
                updated_at: now,
              },
            }
          );
        }
        await assignments.updateMany(
          { sos_session_id: sessionId },
          { $set: { status: 'RELEASED', updated_at: now } }
        );
        if (session.incident_id) {
          await refreshIncidentMetrics(session.incident_id);
          emitToCoordinators('incident:updated', { incidentId: session.incident_id });
        }
        unregisterSimTrace(sessionId);
      }

      const logId = randomUUID();
      await auditLogs.insertOne({
        _id: logId,
        id: logId,
        sos_session_id: sessionId,
        actor_user_id: responderId,
        event_type: `RESPONDER_${action.toUpperCase()}`,
        detail: {},
        created_at: now,
      });

      emitToUser(session.user_id, 'sos:status_changed', {
        sessionId,
        status: newSessionStatus,
        responderId,
        action,
      });

      res.json({ ok: true, status: newSessionStatus });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  }
);

apiRouter.get('/incidents', requireAuth, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const incidents = await col<IncidentDoc>('incidents');
    const rows = await incidents.find().sort({ updated_at: -1 }).limit(20).toArray();
    res.json({
      incidents: rows.map((r) => ({
        id: r.id,
        code: r.code,
        centroidLat: r.centroid_lat,
        centroidLng: r.centroid_lng,
        radiusMeters: r.radius_meters,
        activeAlertCount: r.active_alert_count,
        status: r.status,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.get('/journeys/active', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.sub;
  try {
    const journeys = await col<SafeJourneyDoc>('safe_journeys');
    const row = await journeys.findOne(
      { user_id: userId, status: 'ACTIVE' },
      { sort: { created_at: -1 } }
    );
    res.json({ journey: row || null });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const journeySchema = z.object({
  destinationLabel: z.string().min(1).max(120),
  expectedMinutes: z.number().min(0.1).max(240),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

apiRouter.post('/journeys', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const parsed = journeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid journey payload' });
    return;
  }

  const userId = req.user!.sub;
  const { destinationLabel, expectedMinutes, lat, lng } = parsed.data;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expectedMinutes * 60 * 1000);

  try {
    const journeys = await col<SafeJourneyDoc>('safe_journeys');
    await journeys.updateMany(
      { user_id: userId, status: 'ACTIVE' },
      { $set: { status: 'CANCELLED', updated_at: now } }
    );

    const id = randomUUID();
    const doc: SafeJourneyDoc = {
      _id: id,
      id,
      user_id: userId,
      destination_label: destinationLabel,
      expected_minutes: Math.max(1, Math.round(expectedMinutes)),
      expires_at: expiresAt,
      status: 'ACTIVE',
      last_lat: lat ?? null,
      last_lng: lng ?? null,
      created_at: now,
      updated_at: now,
    };
    await journeys.insertOne(doc);
    res.status(201).json({ journey: doc });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/journeys/:id/check-in', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.sub;
  const journeyId = String(req.params.id);
  try {
    const journeys = await col<SafeJourneyDoc>('safe_journeys');
    await journeys.updateOne(
      { id: journeyId, user_id: userId },
      { $set: { status: 'COMPLETED', updated_at: new Date() } }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/sim/spawn-cluster', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const lat = Number(req.body?.lat) || 15.3652;
  const lng = Number(req.body?.lng) || 75.1246;
  const timeoutSec = Number(req.body?.escalationTimeoutSec) || 20;

  try {
    const users = await col<UserDoc>('users');
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const telemetry = await col<TelemetryPointDoc>('telemetry_points');

    const citizens = await users
      .find({ email: { $in: ['aarav@demo.pulse', 'diya@demo.pulse'] } })
      .toArray();

    const createdIds: string[] = [];
    const now = new Date();

    for (let i = 0; i < citizens.length; i++) {
      const c = citizens[i];
      const existing = await sosSessions.findOne({
        user_id: c.id,
        status: { $in: ['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'] },
      });
      if (existing) {
        createdIds.push(existing.id);
        continue;
      }

      const ptLat = lat + (i === 0 ? 0 : 0.0008);
      const ptLng = lng + (i === 0 ? 0 : 0.0006);
      const sessionId = randomUUID();

      await sosSessions.insertOne({
        _id: sessionId,
        id: sessionId,
        user_id: c.id,
        incident_id: null,
        status: 'ARMING',
        trigger_source: 'SIMULATION',
        escalation_timeout_sec: timeoutSec,
        arming_expires_at: now,
        escalate_at: null,
        escalated_at: null,
        acknowledged_at: null,
        en_route_at: null,
        resolved_at: null,
        cancelled_at: null,
        sharing_stopped_at: null,
        last_lat: ptLat,
        last_lng: ptLng,
        last_battery_pct: 76 - i * 9,
        created_at: now,
        updated_at: now,
      });

      const tpId = randomUUID();
      await telemetry.insertOne({
        _id: tpId,
        id: tpId,
        sos_session_id: sessionId,
        user_id: c.id,
        lat: ptLat,
        lng: ptLng,
        accuracy_m: 7,
        battery_pct: 76 - i * 9,
        is_simulated: true,
        recorded_at: now,
      });

      await activateSosSession(sessionId);
      registerSimTrace({
        sessionId,
        userId: c.id,
        batteryPct: 76 - i * 9,
        speedMps: 1.5,
        waypointIndex: 0,
        waypoints: [
          { lat: ptLat + 0.0002, lng: ptLng + 0.00015 },
          { lat: ptLat + 0.0004, lng: ptLng + 0.00025 },
          { lat: ptLat + 0.00015, lng: ptLng + 0.00005 },
        ],
      });
      createdIds.push(sessionId);
    }

    res.json({ ok: true, sessionIds: createdIds });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/sim/fast-forward-escalation', requireAuth, async (_req, res: Response) => {
  try {
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const active = await sosSessions.find({ status: 'ACTIVE' }).toArray();
    for (const s of active) {
      await escalateSosSession(s.id);
    }
    res.json({ ok: true, escalatedCount: active.length });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

apiRouter.post('/sim/reset', requireAuth, async (_req, res: Response) => {
  try {
    clearAllSimTraces();
    const assignments = await col<ResponderAssignmentDoc>('responder_assignments');
    const telemetry = await col<TelemetryPointDoc>('telemetry_points');
    const auditLogs = await col<AuditLogDoc>('audit_logs');
    const sosSessions = await col<SosSessionDoc>('sos_sessions');
    const incidents = await col<IncidentDoc>('incidents');
    const journeys = await col<SafeJourneyDoc>('safe_journeys');
    const users = await col<UserDoc>('users');

    await Promise.all([
      assignments.deleteMany({}),
      telemetry.deleteMany({}),
      auditLogs.deleteMany({}),
      sosSessions.deleteMany({}),
      incidents.deleteMany({}),
      journeys.deleteMany({}),
    ]);

    const allUsers = await users.find().toArray();
    for (const u of allUsers) {
      emitToUser(u.id, 'system:reset', {});
    }
    emitToCoordinators('incident:updated', { reset: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
