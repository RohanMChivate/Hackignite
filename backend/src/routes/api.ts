import { Router, Response } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, authenticateUser, requireAuth } from '../auth.js';
import { config } from '../config.js';
import { withServiceDb, withUserRlsContext } from '../db.js';
import {
  computeEtaSeconds,
  formatOfflineSmsPayload,
  haversineMeters,
} from '../domain/geo.js';
import {
  deriveAggregateSessionStatus,
  ResponderActionStatus,
  SosStatus,
} from '../domain/stateMachine.js';
import { emitToCoordinators, emitToUser } from '../realtime.js';
import {
  clearAllSimTraces,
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
    const accounts = await withServiceDb(async (client) => {
      const r = await client.query<{
        id: string;
        email: string;
        full_name: string;
        role: string;
        avatar_color: string;
      }>(
        `SELECT id, email, full_name, role, avatar_color
         FROM users
         ORDER BY role ASC, full_name ASC`
      );
      return r.rows.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.full_name,
        role: u.role,
        avatarColor: u.avatar_color,
      }));
    });
    res.json({ accounts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load demo accounts' });
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

apiRouter.post('/auth/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid credentials format' });
    return;
  }
  try {
    const auth = await authenticateUser(parsed.data.email, parsed.data.password);
    if (!auth) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    res.json(auth);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Login failed' });
  }
});

apiRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const data = await withUserRlsContext(u.sub, u.role, async (client) => {
      const userRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
        phone: string;
        role: string;
        avatar_color: string;
        last_lat: number | null;
        last_lng: number | null;
      }>(
        `SELECT id, email, full_name, phone, role, avatar_color, last_lat, last_lng
         FROM users WHERE id = $1`,
        [u.sub]
      );

      const contactsRes = await client.query<{
        id: string;
        contact_user_id: string;
        tier: 'primary' | 'secondary';
        relationship: string;
        full_name: string;
        email: string;
        phone: string;
        avatar_color: string;
      }>(
        `SELECT tc.id, tc.contact_user_id, tc.tier, tc.relationship,
                cu.full_name, cu.email, COALESCE(tc.override_phone, cu.phone) AS phone, cu.avatar_color
         FROM trusted_contacts tc
         JOIN users cu ON cu.id = tc.contact_user_id
         WHERE tc.owner_user_id = $1
         ORDER BY tc.tier ASC, cu.full_name ASC`,
        [u.sub]
      );

      const externalRes = await client.query<{
        id: string;
        full_name: string;
        phone: string;
        tier: 'primary' | 'secondary';
        relationship: string;
      }>(
        `SELECT id, full_name, phone, tier, relationship
         FROM external_contacts
         WHERE owner_user_id = $1
         ORDER BY tier ASC, full_name ASC`,
        [u.sub]
      );

      return {
        user: userRes.rows[0]
          ? {
              id: userRes.rows[0].id,
              email: userRes.rows[0].email,
              fullName: userRes.rows[0].full_name,
              phone: userRes.rows[0].phone,
              role: userRes.rows[0].role,
              avatarColor: userRes.rows[0].avatar_color,
              lastLat: userRes.rows[0].last_lat,
              lastLng: userRes.rows[0].last_lng,
            }
          : null,
        trustedContacts: contactsRes.rows.map((c) => ({
          id: c.id,
          contactUserId: c.contact_user_id,
          tier: c.tier,
          relationship: c.relationship,
          fullName: c.full_name,
          email: c.email,
          phone: c.phone,
          avatarColor: c.avatar_color,
        })),
        externalContacts: externalRes.rows.map((e) => ({
          id: e.id,
          fullName: e.full_name,
          phone: e.phone,
          tier: e.tier,
          relationship: e.relationship,
        })),
      };
    });
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load profile' });
  }
});

apiRouter.get('/users/directory', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const users = await withUserRlsContext(u.sub, u.role, async (client) => {
      const r = await client.query<{
        id: string;
        full_name: string;
        email: string;
        role: string;
        avatar_color: string;
      }>(
        `SELECT id, full_name, email, role, avatar_color
         FROM users
         WHERE id <> $1
         ORDER BY full_name ASC`,
        [u.sub]
      );
      return r.rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        role: row.role,
        avatarColor: row.avatar_color,
      }));
    });
    res.json({ users });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load directory' });
  }
});

const contactSchema = z.object({
  contactUserId: z.string().uuid(),
  tier: z.enum(['primary', 'secondary']),
  relationship: z.string().min(1).max(60),
  overridePhone: z.string().min(5).max(25).optional(),
});

apiRouter.post('/contacts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const parsed = contactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid contact payload' });
    return;
  }
  try {
    const contact = await withUserRlsContext(u.sub, u.role, async (client) => {
      const r = await client.query<{
        id: string;
        contact_user_id: string;
        tier: string;
        relationship: string;
        override_phone: string | null;
      }>(
        `INSERT INTO trusted_contacts (owner_user_id, contact_user_id, tier, relationship, override_phone)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (owner_user_id, contact_user_id)
         DO UPDATE SET tier = EXCLUDED.tier,
                       relationship = EXCLUDED.relationship,
                       override_phone = COALESCE(EXCLUDED.override_phone, trusted_contacts.override_phone)
         RETURNING id, contact_user_id, tier, relationship, override_phone`,
        [
          u.sub,
          parsed.data.contactUserId,
          parsed.data.tier,
          parsed.data.relationship,
          parsed.data.overridePhone ?? null,
        ]
      );
      return r.rows[0];
    });
    res.status(201).json({ contact });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: 'Could not save trusted contact' });
  }
});

const externalContactSchema = z.object({
  fullName: z.string().min(1).max(80),
  phone: z.string().min(5).max(25),
  tier: z.enum(['primary', 'secondary']),
  relationship: z.string().min(1).max(60).default('Phone Contact'),
});

apiRouter.post('/external-contacts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const parsed = externalContactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid phone contact payload' });
    return;
  }
  try {
    const contact = await withUserRlsContext(u.sub, u.role, async (client) => {
      const r = await client.query<{
        id: string;
        full_name: string;
        phone: string;
        tier: string;
        relationship: string;
      }>(
        `INSERT INTO external_contacts (owner_user_id, full_name, phone, tier, relationship)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, full_name, phone, tier, relationship`,
        [
          u.sub,
          parsed.data.fullName,
          parsed.data.phone,
          parsed.data.tier,
          parsed.data.relationship,
        ]
      );
      return r.rows[0];
    });
    res.status(201).json({ contact });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: 'Could not save phone contact' });
  }
});

apiRouter.delete('/external-contacts/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    await withUserRlsContext(u.sub, u.role, async (client) => {
      await client.query(
        `DELETE FROM external_contacts WHERE id = $1 AND owner_user_id = $2`,
        [req.params.id, u.sub]
      );
    });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to remove phone contact' });
  }
});

apiRouter.delete('/contacts/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    await withUserRlsContext(u.sub, u.role, async (client) => {
      await client.query(
        `DELETE FROM trusted_contacts WHERE id = $1 AND owner_user_id = $2`,
        [req.params.id, u.sub]
      );
    });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to remove contact' });
  }
});

const triggerSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  batteryPct: z.number().int().min(0).max(100).default(84),
  escalationTimeoutSec: z.number().int().min(5).max(300).optional(),
  simulateMovement: z.boolean().optional(),
});

apiRouter.post('/sos/trigger', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const parsed = triggerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid SOS trigger payload' });
    return;
  }

  const timeoutSec = parsed.data.escalationTimeoutSec ?? config.defaultEscalationSeconds;
  try {
    const created = await withUserRlsContext(u.sub, u.role, async (client) => {
      // Prevent duplicate concurrent active/arming sessions for same user
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM sos_sessions
         WHERE user_id = $1 AND status IN ('ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE')
         LIMIT 1`,
        [u.sub]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        return { conflictId: existing.rows[0].id };
      }

      const userRow = await client.query<{ full_name: string }>(
        `SELECT full_name FROM users WHERE id = $1`,
        [u.sub]
      );
      const userName = userRow.rows[0]?.full_name || 'Citizen';
      const smsPayload = formatOfflineSmsPayload({
        userName,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        batteryPct: parsed.data.batteryPct,
        timestampIso: new Date().toISOString(),
        sessionCode: 'SOS',
      });

      const ins = await client.query<{
        id: string;
        status: string;
        arming_expires_at: Date;
        escalation_timeout_sec: number;
      }>(
        `INSERT INTO sos_sessions
           (user_id, status, trigger_source, escalation_timeout_sec, arming_expires_at,
            last_lat, last_lng, last_battery, last_speed_mps, last_heading_deg, offline_sms_payload)
         VALUES ($1, 'ARMING', 'MANUAL', $2, NOW() + ($3 * INTERVAL '1 second'),
                 $4, $5, $6, 1.4, 45, $7)
         RETURNING id, status, arming_expires_at, escalation_timeout_sec`,
        [
          u.sub,
          timeoutSec,
          config.armingCountdownSeconds,
          parsed.data.lat,
          parsed.data.lng,
          parsed.data.batteryPct,
          smsPayload,
        ]
      );

      const session = ins.rows[0];
      await client.query(
        `INSERT INTO telemetry_points (session_id, lat, lng, battery_pct, speed_mps, heading_deg)
         VALUES ($1, $2, $3, $4, 1.4, 45)`,
        [session.id, parsed.data.lat, parsed.data.lng, parsed.data.batteryPct]
      );

      return { session, smsPayload };
    });

    if ('conflictId' in created) {
      res.status(409).json({ error: 'An SOS session is already active', sessionId: created.conflictId });
      return;
    }

    if (parsed.data.simulateMovement) {
      registerSimTrace({
        sessionId: created.session.id,
        userId: u.sub,
        batteryPct: parsed.data.batteryPct,
        speedMps: 2.4,
        waypointIndex: 0,
        waypoints: [
          { lat: parsed.data.lat, lng: parsed.data.lng },
          { lat: parsed.data.lat + 0.00045, lng: parsed.data.lng + 0.00035 },
          { lat: parsed.data.lat + 0.00085, lng: parsed.data.lng + 0.00072 },
          { lat: parsed.data.lat + 0.0012, lng: parsed.data.lng + 0.0004 },
          { lat: parsed.data.lat + 0.00075, lng: parsed.data.lng - 0.00015 },
        ],
      });
    }

    res.status(201).json({
      sessionId: created.session.id,
      status: created.session.status,
      armingExpiresAt: created.session.arming_expires_at,
      escalationTimeoutSec: created.session.escalation_timeout_sec,
      offlineSmsPayload: created.smsPayload,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to trigger SOS' });
  }
});

apiRouter.post('/sos/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const sessionId = String(req.params.id);
  try {
    const result = await withUserRlsContext(u.sub, u.role, async (client) => {
      const upd = await client.query<{ id: string }>(
        `UPDATE sos_sessions
         SET status = 'CANCELLED', cancelled_at = NOW(), sharing_stopped_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND user_id = $2 AND status = 'ARMING'
         RETURNING id`,
        [sessionId, u.sub]
      );
      return upd.rowCount ?? 0;
    });

    if (result === 0) {
      res.status(409).json({
        error: 'Session can only be cancelled during the 5-second arming window. Use Stop Sharing / Resolve instead.',
      });
      return;
    }

    unregisterSimTrace(sessionId);
    emitToUser(u.sub, 'sos:updated', { sessionId, status: 'CANCELLED' });
    res.json({ ok: true, status: 'CANCELLED' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to cancel SOS' });
  }
});

const telemetrySchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  batteryPct: z.number().int().min(0).max(100),
  speedMps: z.number().min(0).max(100).default(1.2),
  headingDeg: z.number().min(0).max(360).default(0),
});

apiRouter.post('/sos/:id/telemetry', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const sessionId = String(req.params.id);
  const parsed = telemetrySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid telemetry payload' });
    return;
  }

  try {
    const out = await withUserRlsContext(u.sub, u.role, async (client) => {
      const sRes = await client.query<{
        id: string;
        incident_id: string | null;
        status: string;
        sharing_stopped_at: Date | null;
      }>(
        `SELECT id, incident_id, status, sharing_stopped_at
         FROM sos_sessions
         WHERE id = $1 AND user_id = $2`,
        [sessionId, u.sub]
      );
      if (sRes.rowCount === 0) return { error: 'Not found', code: 404 as const };
      const s = sRes.rows[0];
      if (s.sharing_stopped_at || !['ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(s.status)) {
        return { error: 'Sharing is stopped for this session', code: 409 as const };
      }

      const userRow = await client.query<{ full_name: string }>(
        `SELECT full_name FROM users WHERE id = $1`,
        [u.sub]
      );
      const smsPayload = formatOfflineSmsPayload({
        userName: userRow.rows[0]?.full_name || 'Citizen',
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        batteryPct: parsed.data.batteryPct,
        timestampIso: new Date().toISOString(),
        sessionCode: sessionId.slice(0, 4).toUpperCase(),
      });

      await client.query(
        `INSERT INTO telemetry_points (session_id, lat, lng, battery_pct, speed_mps, heading_deg)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          sessionId,
          parsed.data.lat,
          parsed.data.lng,
          parsed.data.batteryPct,
          parsed.data.speedMps,
          parsed.data.headingDeg,
        ]
      );

      await client.query(
        `UPDATE sos_sessions
         SET last_lat = $1, last_lng = $2, last_battery = $3,
             last_speed_mps = $4, last_heading_deg = $5,
             offline_sms_payload = $6, updated_at = NOW()
         WHERE id = $7`,
        [
          parsed.data.lat,
          parsed.data.lng,
          parsed.data.batteryPct,
          parsed.data.speedMps,
          parsed.data.headingDeg,
          smsPayload,
          sessionId,
        ]
      );

      return { incidentId: s.incident_id, smsPayload };
    });

    if ('error' in out && out.code) {
      res.status(out.code).json({ error: out.error });
      return;
    }

    const receivers = await withServiceDb(async (client) => {
      await updateAssignmentDistances(client, sessionId, parsed.data.lat, parsed.data.lng);
      if (out.incidentId) {
        await refreshIncidentMetrics(client, out.incidentId);
      }
      return getAuthorizedLiveReceivers(client, sessionId);
    });

    for (const rId of receivers) {
      emitToUser(rId, 'telemetry:update', {
        sessionId,
        ...parsed.data,
      });
    }
    if (out.incidentId) {
      emitToCoordinators('incidents:updated', { ts: Date.now() });
    }

    res.json({ ok: true, offlineSmsPayload: out.smsPayload });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to record telemetry' });
  }
});

apiRouter.post('/sos/:id/stop-sharing', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const sessionId = String(req.params.id);
  try {
    const sessionInfo = await withUserRlsContext(u.sub, u.role, async (client) => {
      const upd = await client.query<{ id: string; incident_id: string | null }>(
        `UPDATE sos_sessions
         SET status = 'RESOLVED',
             resolved_at = COALESCE(resolved_at, NOW()),
             sharing_stopped_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND user_id = $2 AND status <> 'CANCELLED'
         RETURNING id, incident_id`,
        [sessionId, u.sub]
      );
      return upd.rows[0] || null;
    });

    if (!sessionInfo) {
      res.status(404).json({ error: 'SOS session not found' });
      return;
    }

    unregisterSimTrace(sessionId);

    const notified = await withServiceDb(async (client) => {
      await client.query(
        `UPDATE responder_assignments
         SET status = 'RESOLVED', resolved_at = COALESCE(resolved_at, NOW()), updated_at = NOW()
         WHERE session_id = $1 AND status <> 'RESOLVED'`,
        [sessionId]
      );
      if (sessionInfo.incident_id) {
        await refreshIncidentMetrics(client, sessionInfo.incident_id);
      }
      const r = await client.query<{ responder_user_id: string }>(
        `SELECT responder_user_id FROM responder_assignments WHERE session_id = $1`,
        [sessionId]
      );
      return r.rows.map((x) => x.responder_user_id);
    });

    emitToUser(u.sub, 'sos:updated', { sessionId, status: 'RESOLVED', sharingStopped: true });
    for (const rId of notified) {
      emitToUser(rId, 'sos:updated', { sessionId, status: 'RESOLVED', sharingStopped: true });
    }
    emitToCoordinators('incidents:updated', { ts: Date.now() });

    res.json({ ok: true, status: 'RESOLVED' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to stop sharing' });
  }
});

apiRouter.get('/sos/my-active', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const payload = await withUserRlsContext(u.sub, u.role, async (client) => {
      const sRes = await client.query<{
        id: string;
        user_id: string;
        incident_id: string | null;
        status: SosStatus;
        trigger_source: string;
        escalation_timeout_sec: number;
        arming_expires_at: Date;
        escalate_at: Date | null;
        escalated_at: Date | null;
        acknowledged_at: Date | null;
        en_route_at: Date | null;
        resolved_at: Date | null;
        sharing_stopped_at: Date | null;
        last_lat: number | null;
        last_lng: number | null;
        last_battery: number | null;
        last_speed_mps: number | null;
        last_heading_deg: number | null;
        offline_sms_payload: string | null;
        created_at: Date;
      }>(
        `SELECT id, user_id, incident_id, status, trigger_source, escalation_timeout_sec,
                arming_expires_at, escalate_at, escalated_at, acknowledged_at, en_route_at,
                resolved_at, sharing_stopped_at, last_lat, last_lng, last_battery,
                last_speed_mps, last_heading_deg, offline_sms_payload, created_at
         FROM sos_sessions
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [u.sub]
      );

      if (sRes.rowCount === 0) return { session: null };
      const s = sRes.rows[0];

      const trajRes = await client.query<{
        lat: number;
        lng: number;
        battery_pct: number;
        speed_mps: number;
        heading_deg: number;
        recorded_at: Date;
      }>(
        `SELECT lat, lng, battery_pct, speed_mps, heading_deg, recorded_at
         FROM telemetry_points
         WHERE session_id = $1
         ORDER BY recorded_at ASC`,
        [s.id]
      );

      const assignRes = await client.query<{
        id: string;
        responder_user_id: string;
        tier_notified: 'primary' | 'secondary';
        status: ResponderActionStatus;
        distance_meters: number | null;
        eta_seconds: number | null;
        responder_lat: number | null;
        responder_lng: number | null;
        acknowledged_at: Date | null;
        en_route_at: Date | null;
        resolved_at: Date | null;
        full_name: string;
        phone: string;
        avatar_color: string;
      }>(
        `SELECT ra.id, ra.responder_user_id, ra.tier_notified, ra.status,
                ra.distance_meters, ra.eta_seconds, ra.responder_lat, ra.responder_lng,
                ra.acknowledged_at, ra.en_route_at, ra.resolved_at,
                u.full_name, u.phone, u.avatar_color
         FROM responder_assignments ra
         JOIN users u ON u.id = ra.responder_user_id
         WHERE ra.session_id = $1
         ORDER BY ra.tier_notified ASC, u.full_name ASC`,
        [s.id]
      );

      let incident: {
        id: string;
        code: string;
        centroidLat: number;
        centroidLng: number;
        activeAlertCount: number;
      } | null = null;
      if (s.incident_id) {
        const incRes = await client.query<{
          id: string;
          code: string;
          centroid_lat: number;
          centroid_lng: number;
          active_alert_count: number;
        }>(
          `SELECT id, code, centroid_lat, centroid_lng, active_alert_count
           FROM incidents WHERE id = $1`,
          [s.incident_id]
        );
        if (incRes.rows[0]) {
          incident = {
            id: incRes.rows[0].id,
            code: incRes.rows[0].code,
            centroidLat: incRes.rows[0].centroid_lat,
            centroidLng: incRes.rows[0].centroid_lng,
            activeAlertCount: incRes.rows[0].active_alert_count,
          };
        }
      }

      const dispatchRes = await client.query<{
        details: { results?: unknown[] };
      }>(
        `SELECT details
         FROM audit_logs
         WHERE session_id = $1 AND event_type = 'TWILIO_DISPATCH'
         ORDER BY created_at ASC`,
        [s.id]
      );
      const dispatchLogs = dispatchRes.rows.flatMap((r) => r.details?.results ?? []);

      return {
        session: {
          id: s.id,
          userId: s.user_id,
          incidentId: s.incident_id,
          incident,
          status: s.status,
          triggerSource: s.trigger_source,
          escalationTimeoutSec: s.escalation_timeout_sec,
          armingExpiresAt: s.arming_expires_at,
          escalateAt: s.escalate_at,
          escalatedAt: s.escalated_at,
          acknowledgedAt: s.acknowledged_at,
          enRouteAt: s.en_route_at,
          resolvedAt: s.resolved_at,
          sharingStoppedAt: s.sharing_stopped_at,
          lastLat: s.last_lat,
          lastLng: s.last_lng,
          lastBattery: s.last_battery,
          lastSpeedMps: s.last_speed_mps,
          lastHeadingDeg: s.last_heading_deg,
          offlineSmsPayload: s.offline_sms_payload,
          createdAt: s.created_at,
          dispatchLogs,
          trajectory: trajRes.rows.map((t) => ({
            lat: t.lat,
            lng: t.lng,
            batteryPct: t.battery_pct,
            speedMps: t.speed_mps,
            headingDeg: t.heading_deg,
            recordedAt: t.recorded_at,
          })),
          responders: assignRes.rows.map((a) => ({
            id: a.id,
            responderUserId: a.responder_user_id,
            tierNotified: a.tier_notified,
            status: a.status,
            distanceMeters: a.distance_meters,
            etaSeconds: a.eta_seconds,
            responderLat: a.responder_lat,
            responderLng: a.responder_lng,
            acknowledgedAt: a.acknowledged_at,
            enRouteAt: a.en_route_at,
            resolvedAt: a.resolved_at,
            fullName: a.full_name,
            phone: a.phone,
            avatarColor: a.avatar_color,
          })),
        },
      };
    });
    res.json(payload);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load SOS session' });
  }
});

// =========================================================================
// RESPONDER ENDPOINTS (STRICTLY RLS SCOPED)
// =========================================================================

apiRouter.get('/responder/alerts', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const alerts = await withUserRlsContext(u.sub, u.role, async (client) => {
      // RLS on `sos_sessions` strictly filters out ARMING, CANCELLED, unauthorized users,
      // and pre-escalation sessions for secondary contacts!
      const sRes = await client.query<{
        id: string;
        user_id: string;
        incident_id: string | null;
        status: SosStatus;
        trigger_source: string;
        escalated_at: Date | null;
        sharing_stopped_at: Date | null;
        last_lat: number | null;
        last_lng: number | null;
        last_battery: number | null;
        last_speed_mps: number | null;
        last_heading_deg: number | null;
        created_at: Date;
        owner_name: string;
        owner_phone: string;
        owner_color: string;
        my_tier: 'primary' | 'secondary';
        assignment_status: ResponderActionStatus | null;
        distance_meters: number | null;
        eta_seconds: number | null;
        incident_code: string | null;
        incident_centroid_lat: number | null;
        incident_centroid_lng: number | null;
        incident_active_count: number | null;
      }>(
        `SELECT s.id, s.user_id, s.incident_id, s.status, s.trigger_source,
                s.escalated_at, s.sharing_stopped_at, s.last_lat, s.last_lng,
                s.last_battery, s.last_speed_mps, s.last_heading_deg, s.created_at,
                u.full_name AS owner_name, u.phone AS owner_phone, u.avatar_color AS owner_color,
                tc.tier AS my_tier,
                ra.status AS assignment_status, ra.distance_meters, ra.eta_seconds,
                inc.code AS incident_code, inc.centroid_lat AS incident_centroid_lat,
                inc.centroid_lng AS incident_centroid_lng, inc.active_alert_count AS incident_active_count
         FROM sos_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN trusted_contacts tc ON tc.owner_user_id = s.user_id AND tc.contact_user_id = $1
         LEFT JOIN responder_assignments ra ON ra.session_id = s.id AND ra.responder_user_id = $1
         LEFT JOIN incidents inc ON inc.id = s.incident_id
         WHERE s.user_id <> $1
         ORDER BY s.created_at DESC`,
        [u.sub]
      );

      const results = [];
      for (const row of sRes.rows) {
        // RLS on `telemetry_points` returns 0 rows if sharing stopped or session resolved
        const trajRes = await client.query<{
          lat: number;
          lng: number;
          battery_pct: number;
          speed_mps: number;
          heading_deg: number;
          recorded_at: Date;
        }>(
          `SELECT lat, lng, battery_pct, speed_mps, heading_deg, recorded_at
           FROM telemetry_points
           WHERE session_id = $1
           ORDER BY recorded_at ASC`,
          [row.id]
        );

        const isSharingLive =
          row.sharing_stopped_at === null &&
          ['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(row.status);

        results.push({
          sessionId: row.id,
          userId: row.user_id,
          ownerName: row.owner_name,
          ownerPhone: row.owner_phone,
          ownerColor: row.owner_color,
          myTier: row.my_tier,
          status: row.status,
          assignmentStatus: row.assignment_status ?? 'NOTIFIED',
          triggerSource: row.trigger_source,
          escalatedAt: row.escalated_at,
          isSharingLive,
          // Strictly redact last coordinates once sharing has stopped!
          lastLat: isSharingLive ? row.last_lat : null,
          lastLng: isSharingLive ? row.last_lng : null,
          lastBattery: isSharingLive ? row.last_battery : null,
          lastSpeedMps: isSharingLive ? row.last_speed_mps : null,
          lastHeadingDeg: isSharingLive ? row.last_heading_deg : null,
          distanceMeters: row.distance_meters,
          etaSeconds: row.eta_seconds,
          createdAt: row.created_at,
          incident: row.incident_id
            ? {
                id: row.incident_id,
                code: row.incident_code,
                centroidLat: row.incident_centroid_lat,
                centroidLng: row.incident_centroid_lng,
                activeAlertCount: row.incident_active_count,
              }
            : null,
          trajectory: trajRes.rows.map((t) => ({
            lat: t.lat,
            lng: t.lng,
            batteryPct: t.battery_pct,
            speedMps: t.speed_mps,
            headingDeg: t.heading_deg,
            recordedAt: t.recorded_at,
          })),
        });
      }
      return results;
    });

    res.json({ alerts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load responder alerts' });
  }
});

const responderStatusSchema = z.object({
  status: z.enum(['ACKNOWLEDGED', 'EN_ROUTE', 'RESOLVED']),
  responderLat: z.number().min(-90).max(90).optional(),
  responderLng: z.number().min(-180).max(180).optional(),
});

apiRouter.post(
  '/responder/alerts/:sessionId/status',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    const u = req.user!;
    const sessionId = String(req.params.sessionId);
    const parsed = responderStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid responder status payload' });
      return;
    }

    try {
      // Step 1: Verify under RLS that this responder actually has access & an assignment
      const visible = await withUserRlsContext(u.sub, u.role, async (client) => {
        const check = await client.query<{
          session_id: string;
          owner_user_id: string;
          session_status: SosStatus;
          escalated_at: Date | null;
          last_lat: number | null;
          last_lng: number | null;
          assignment_id: string | null;
        }>(
          `SELECT s.id AS session_id, s.user_id AS owner_user_id, s.status AS session_status,
                  s.escalated_at, s.last_lat, s.last_lng, ra.id AS assignment_id
           FROM sos_sessions s
           LEFT JOIN responder_assignments ra
             ON ra.session_id = s.id AND ra.responder_user_id = $2
           WHERE s.id = $1 AND s.user_id <> $2`,
          [sessionId, u.sub]
        );
        return check.rows[0] || null;
      });

      if (!visible || !visible.assignment_id) {
        res.status(403).json({ error: 'Access denied: responder is not authorized for this active alert' });
        return;
      }

      // Step 2: Update assignment + aggregate session status cleanly
      const result = await withServiceDb(async (client) => {
        const userGeo = await client.query<{ last_lat: number | null; last_lng: number | null }>(
          `SELECT last_lat, last_lng FROM users WHERE id = $1`,
          [u.sub]
        );
        const rLat = parsed.data.responderLat ?? userGeo.rows[0]?.last_lat ?? null;
        const rLng = parsed.data.responderLng ?? userGeo.rows[0]?.last_lng ?? null;

        if (parsed.data.responderLat !== undefined && parsed.data.responderLng !== undefined) {
          await client.query(`UPDATE users SET last_lat = $1, last_lng = $2 WHERE id = $3`, [
            rLat,
            rLng,
            u.sub,
          ]);
        }

        let dist: number | null = null;
        let eta: number | null = null;
        if (
          rLat !== null &&
          rLng !== null &&
          visible.last_lat !== null &&
          visible.last_lng !== null
        ) {
          dist = Math.round(
            haversineMeters({ lat: rLat, lng: rLng }, { lat: visible.last_lat, lng: visible.last_lng })
          );
          eta = computeEtaSeconds(dist);
        }

        await client.query(
          `UPDATE responder_assignments
           SET status = $1,
               responder_lat = COALESCE($2, responder_lat),
               responder_lng = COALESCE($3, responder_lng),
               distance_meters = COALESCE($4, distance_meters),
               eta_seconds = COALESCE($5, eta_seconds),
               acknowledged_at = CASE WHEN $1 IN ('ACKNOWLEDGED','EN_ROUTE','RESOLVED') THEN COALESCE(acknowledged_at, NOW()) ELSE acknowledged_at END,
               en_route_at = CASE WHEN $1 = 'EN_ROUTE' THEN COALESCE(en_route_at, NOW()) ELSE en_route_at END,
               resolved_at = CASE WHEN $1 = 'RESOLVED' THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
               updated_at = NOW()
           WHERE id = $6`,
          [parsed.data.status, rLat, rLng, dist, eta, visible.assignment_id]
        );

        const allAssignRes = await client.query<{ status: ResponderActionStatus }>(
          `SELECT status FROM responder_assignments WHERE session_id = $1`,
          [sessionId]
        );
        const nextSessionStatus = deriveAggregateSessionStatus(
          visible.session_status,
          allAssignRes.rows.map((x) => x.status),
          Boolean(visible.escalated_at)
        );

        const stopSharing = nextSessionStatus === 'RESOLVED';
        await client.query(
          `UPDATE sos_sessions
           SET status = $1,
               acknowledged_at = CASE WHEN $1 IN ('ACKNOWLEDGED','EN_ROUTE','RESOLVED') THEN COALESCE(acknowledged_at, NOW()) ELSE acknowledged_at END,
               en_route_at = CASE WHEN $1 = 'EN_ROUTE' THEN COALESCE(en_route_at, NOW()) ELSE en_route_at END,
               resolved_at = CASE WHEN $1 = 'RESOLVED' THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
               sharing_stopped_at = CASE WHEN $2 THEN COALESCE(sharing_stopped_at, NOW()) ELSE sharing_stopped_at END,
               updated_at = NOW()
           WHERE id = $3`,
          [nextSessionStatus, stopSharing, sessionId]
        );

        if (stopSharing) {
          unregisterSimTrace(sessionId);
          const incRow = await client.query<{ incident_id: string | null }>(
            `SELECT incident_id FROM sos_sessions WHERE id = $1`,
            [sessionId]
          );
          if (incRow.rows[0]?.incident_id) {
            await refreshIncidentMetrics(client, incRow.rows[0].incident_id);
          }
        }

        await client.query(
          `INSERT INTO audit_logs (session_id, actor_user_id, event_type, details)
           VALUES ($1, $2, $3, $4::jsonb)`,
          [
            sessionId,
            u.sub,
            `RESPONDER_${parsed.data.status}`,
            JSON.stringify({ distanceMeters: dist, etaSeconds: eta, nextSessionStatus }),
          ]
        );

        return { nextSessionStatus, dist, eta };
      });

      emitToUser(visible.owner_user_id, 'sos:updated', {
        sessionId,
        status: result.nextSessionStatus,
        responderUserId: u.sub,
        responderStatus: parsed.data.status,
        distanceMeters: result.dist,
        etaSeconds: result.eta,
      });
      emitToCoordinators('incidents:updated', { ts: Date.now() });

      res.json({
        ok: true,
        assignmentStatus: parsed.data.status,
        sessionStatus: result.nextSessionStatus,
        distanceMeters: result.dist,
        etaSeconds: result.eta,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Failed to update responder status' });
    }
  }
);

// =========================================================================
// MULTI-USER INCIDENT COORDINATION VIEW (STRICT RLS SCOPED)
// =========================================================================

apiRouter.get('/incidents', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const incidents = await withUserRlsContext(u.sub, u.role, async (client) => {
      const incRes = await client.query<{
        id: string;
        code: string;
        centroid_lat: number;
        centroid_lng: number;
        radius_meters: number;
        active_alert_count: number;
        status: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT id, code, centroid_lat, centroid_lng, radius_meters,
                active_alert_count, status, created_at, updated_at
         FROM incidents
         ORDER BY updated_at DESC`
      );

      const out = [];
      for (const inc of incRes.rows) {
        // RLS on sos_sessions ensures we ONLY retrieve individual alerts authorized for this caller!
        const sesRes = await client.query<{
          id: string;
          user_id: string;
          status: SosStatus;
          last_lat: number | null;
          last_lng: number | null;
          last_battery: number | null;
          sharing_stopped_at: Date | null;
          escalated_at: Date | null;
          full_name: string;
          avatar_color: string;
        }>(
          `SELECT s.id, s.user_id, s.status, s.last_lat, s.last_lng, s.last_battery,
                  s.sharing_stopped_at, s.escalated_at, u.full_name, u.avatar_color
           FROM sos_sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.incident_id = $1
             AND s.status NOT IN ('CANCELLED', 'ARMING')
           ORDER BY s.created_at ASC`,
          [inc.id]
        );

        const authorizedAlerts = sesRes.rows.map((s) => {
          const isLive =
            s.sharing_stopped_at === null &&
            ['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(s.status);
          return {
            sessionId: s.id,
            userId: s.user_id,
            userName: s.full_name,
            avatarColor: s.avatar_color,
            status: s.status,
            escalated: Boolean(s.escalated_at),
            lat: isLive ? s.last_lat : null,
            lng: isLive ? s.last_lng : null,
            batteryPct: isLive ? s.last_battery : null,
          };
        });

        out.push({
          id: inc.id,
          code: inc.code,
          centroidLat: inc.centroid_lat,
          centroidLng: inc.centroid_lng,
          radiusMeters: inc.radius_meters,
          activeAlertCount: inc.active_alert_count,
          status: inc.status,
          createdAt: inc.created_at,
          updatedAt: inc.updated_at,
          authorizedAlerts,
          redactedAlertCount: Math.max(0, inc.active_alert_count - authorizedAlerts.length),
        });
      }
      return out;
    });

    res.json({ incidents });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load incidents' });
  }
});

// =========================================================================
// SAFE-JOURNEY CHECK-IN TIMER (OPTIONAL EXTENSION)
// =========================================================================

apiRouter.get('/journeys/active', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const journey = await withUserRlsContext(u.sub, u.role, async (client) => {
      const r = await client.query<{
        id: string;
        destination_label: string;
        duration_seconds: number;
        due_at: Date;
        status: string;
        triggered_session_id: string | null;
      }>(
        `SELECT id, destination_label, duration_seconds, due_at, status, triggered_session_id
         FROM safe_journeys
         WHERE user_id = $1 AND status = 'ACTIVE'
         ORDER BY created_at DESC
         LIMIT 1`,
        [u.sub]
      );
      return r.rows[0]
        ? {
            id: r.rows[0].id,
            destinationLabel: r.rows[0].destination_label,
            durationSeconds: r.rows[0].duration_seconds,
            dueAt: r.rows[0].due_at,
            status: r.rows[0].status,
            triggeredSessionId: r.rows[0].triggered_session_id,
          }
        : null;
    });
    res.json({ journey });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch safe journey' });
  }
});

const journeySchema = z.object({
  destinationLabel: z.string().min(1).max(120),
  durationSeconds: z.number().int().min(10).max(14400),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  batteryPct: z.number().int().min(0).max(100).default(85),
});

apiRouter.post('/journeys', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  const parsed = journeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid safe journey payload' });
    return;
  }
  try {
    const journey = await withUserRlsContext(u.sub, u.role, async (client) => {
      await client.query(
        `UPDATE safe_journeys SET status = 'CANCELLED', updated_at = NOW()
         WHERE user_id = $1 AND status = 'ACTIVE'`,
        [u.sub]
      );
      const r = await client.query<{
        id: string;
        destination_label: string;
        duration_seconds: number;
        due_at: Date;
        status: string;
      }>(
        `INSERT INTO safe_journeys (user_id, destination_label, duration_seconds, due_at, last_lat, last_lng, last_battery)
         VALUES ($1, $2, $3, NOW() + ($3 * INTERVAL '1 second'), $4, $5, $6)
         RETURNING id, destination_label, duration_seconds, due_at, status`,
        [
          u.sub,
          parsed.data.destinationLabel,
          parsed.data.durationSeconds,
          parsed.data.lat,
          parsed.data.lng,
          parsed.data.batteryPct,
        ]
      );
      return r.rows[0];
    });
    res.status(201).json({
      journey: {
        id: journey.id,
        destinationLabel: journey.destination_label,
        durationSeconds: journey.duration_seconds,
        dueAt: journey.due_at,
        status: journey.status,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to start safe journey' });
  }
});

apiRouter.post('/journeys/:id/check-in', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const u = req.user!;
  try {
    const count = await withUserRlsContext(u.sub, u.role, async (client) => {
      const r = await client.query(
        `UPDATE safe_journeys SET status = 'CHECKED_IN', updated_at = NOW()
         WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
        [req.params.id, u.sub]
      );
      return r.rowCount ?? 0;
    });
    if (count === 0) {
      res.status(404).json({ error: 'Active journey not found' });
      return;
    }
    res.json({ ok: true, status: 'CHECKED_IN' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to confirm arrival' });
  }
});

// =========================================================================
// JUDGE / SIMULATION HARNESS ENDPOINTS
// =========================================================================

apiRouter.post('/sim/spawn-cluster', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const escalationTimeoutSec = Number(req.body?.escalationTimeoutSec || 15);
  try {
    const spawned = await withServiceDb(async (client) => {
      // Clear any previous simulation sessions for Aarav & Diya so demo is repeatable
      const targetEmails = ['aarav@demo.pulse', 'diya@demo.pulse'];
      const usersRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
      }>(`SELECT id, email, full_name FROM users WHERE email = ANY($1::text[])`, [targetEmails]);

      const aarav = usersRes.rows.find((r) => r.email === 'aarav@demo.pulse');
      const diya = usersRes.rows.find((r) => r.email === 'diya@demo.pulse');
      if (!aarav || !diya) throw new Error('Seeded demo users missing');

      const configs = [
        {
          user: aarav,
          battery: 72,
          waypoints: [
            { lat: 15.3647, lng: 75.124 },
            { lat: 15.3651, lng: 75.1244 },
            { lat: 15.3655, lng: 75.1247 },
            { lat: 15.3659, lng: 75.1243 },
          ],
        },
        {
          user: diya,
          battery: 48,
          // ~155m away from Aarav -> clusters into the same Incident!
          waypoints: [
            { lat: 15.3658, lng: 75.125 },
            { lat: 15.3654, lng: 75.1253 },
            { lat: 15.365, lng: 75.1249 },
            { lat: 15.3646, lng: 75.1245 },
          ],
        },
      ];

      const createdIds: Array<{ sessionId: string; userId: string; userName: string }> = [];

      for (const cfg of configs) {
        // Close any lingering sessions for this demo user
        await client.query(
          `UPDATE sos_sessions
           SET status = 'RESOLVED', sharing_stopped_at = COALESCE(sharing_stopped_at, NOW()), updated_at = NOW()
           WHERE user_id = $1 AND status IN ('ARMING', 'ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE')`,
          [cfg.user.id]
        );

        const p0 = cfg.waypoints[0];
        const smsPayload = formatOfflineSmsPayload({
          userName: cfg.user.full_name,
          lat: p0.lat,
          lng: p0.lng,
          batteryPct: cfg.battery,
          timestampIso: new Date().toISOString(),
          sessionCode: 'SIM',
        });

        const ins = await client.query<{ id: string }>(
          `INSERT INTO sos_sessions
             (user_id, status, trigger_source, escalation_timeout_sec, arming_expires_at,
              last_lat, last_lng, last_battery, last_speed_mps, last_heading_deg, offline_sms_payload)
           VALUES ($1, 'ARMING', 'SIMULATION', $2, NOW(), $3, $4, $5, 2.3, 40, $6)
           RETURNING id`,
          [cfg.user.id, escalationTimeoutSec, p0.lat, p0.lng, cfg.battery, smsPayload]
        );
        const sessionId = ins.rows[0].id;
        await client.query(
          `INSERT INTO telemetry_points (session_id, lat, lng, battery_pct, speed_mps, heading_deg)
           VALUES ($1, $2, $3, $4, 2.3, 40)`,
          [sessionId, p0.lat, p0.lng, cfg.battery]
        );

        registerSimTrace({
          sessionId,
          userId: cfg.user.id,
          waypoints: cfg.waypoints,
          waypointIndex: 0,
          batteryPct: cfg.battery,
          speedMps: 2.3,
        });

        createdIds.push({ sessionId, userId: cfg.user.id, userName: cfg.user.full_name });
      }

      return createdIds;
    });

    emitToCoordinators('incidents:updated', { ts: Date.now() });
    res.status(201).json({
      ok: true,
      message: 'Spawned 2 nearby simulated SOS alerts (activating immediately via worker)',
      spawned,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to spawn simulated cluster' });
  }
});

apiRouter.post('/sim/fast-forward-escalation', requireAuth, async (_req, res) => {
  try {
    const count = await withServiceDb(async (client) => {
      const r = await client.query(
        `UPDATE sos_sessions
         SET escalate_at = NOW(), updated_at = NOW()
         WHERE status = 'ACTIVE' AND escalated_at IS NULL`
      );
      return r.rowCount ?? 0;
    });
    res.json({ ok: true, fastForwardedCount: count });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fast-forward escalation' });
  }
});

apiRouter.post('/sim/reset', requireAuth, async (_req, res) => {
  try {
    clearAllSimTraces();
    await withServiceDb(async (client) => {
      await client.query(`DELETE FROM audit_logs`);
      await client.query(`DELETE FROM safe_journeys`);
      await client.query(`DELETE FROM responder_assignments`);
      await client.query(`DELETE FROM telemetry_points`);
      await client.query(`DELETE FROM sos_sessions`);
      await client.query(`DELETE FROM incidents`);
    });
    emitToCoordinators('incidents:updated', { ts: Date.now() });
    res.json({ ok: true, message: 'All demo SOS sessions, incidents, and journeys reset' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to reset simulation state' });
  }
});
