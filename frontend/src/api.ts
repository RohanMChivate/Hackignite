import { io, Socket } from 'socket.io-client';
import {
  CitizenSosSession,
  DemoAccount,
  IncidentClusterView,
  ResponderAlert,
  SafeJourney,
  TrustedContact,
  UserProfile,
} from './types';

export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
export const WS_URL = import.meta.env.VITE_WS_URL || 'http://localhost:4000';

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${API_URL}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function createScopedSocket(token: string): Socket {
  return io(WS_URL, {
    auth: { token },
    transports: ['websocket', 'polling'],
  });
}

function normalizeActiveSession(raw: Record<string, unknown> | null): CitizenSosSession | null {
  if (!raw) return null;
  const rawTelemetry = (raw.telemetry as Array<Record<string, unknown>> | undefined) ?? [];
  const rawAssigns = (raw.assignments as Array<Record<string, unknown>> | undefined) ?? [];

  return {
    id: String(raw.id),
    userId: String(raw.user_id ?? raw.userId ?? ''),
    incidentId: (raw.incident_id as string | null) ?? null,
    incident: null,
    status: raw.status as CitizenSosSession['status'],
    triggerSource: String(raw.trigger_source ?? raw.triggerSource ?? 'MANUAL'),
    escalationTimeoutSec: Number(raw.escalation_timeout_sec ?? raw.escalationTimeoutSec ?? 20),
    armingExpiresAt: String(raw.arming_expires_at ?? raw.armingExpiresAt ?? new Date().toISOString()),
    escalateAt: (raw.escalate_at as string | null) ?? (raw.escalateAt as string | null) ?? null,
    escalatedAt: (raw.escalated_at as string | null) ?? (raw.escalatedAt as string | null) ?? null,
    acknowledgedAt: (raw.acknowledged_at as string | null) ?? null,
    enRouteAt: (raw.en_route_at as string | null) ?? null,
    resolvedAt: (raw.resolved_at as string | null) ?? null,
    sharingStoppedAt: (raw.sharing_stopped_at as string | null) ?? null,
    lastLat: (raw.last_lat as number | null) ?? (raw.lastLat as number | null) ?? null,
    lastLng: (raw.last_lng as number | null) ?? (raw.lastLng as number | null) ?? null,
    lastBattery: (raw.last_battery_pct as number | null) ?? (raw.lastBattery as number | null) ?? null,
    lastSpeedMps: (raw.last_speed_mps as number | null) ?? null,
    lastHeadingDeg: (raw.last_heading_deg as number | null) ?? null,
    offlineSmsPayload: (raw.offlineSmsPayload as string | null) ?? null,
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
    trajectory: rawTelemetry.map((t) => ({
      lat: Number(t.lat),
      lng: Number(t.lng),
      batteryPct: Number(t.battery_pct ?? t.batteryPct ?? 80),
      speedMps: Number(t.speed_mps ?? 0),
      headingDeg: Number(t.heading_deg ?? 0),
      recordedAt: String(t.recorded_at ?? t.recordedAt ?? new Date().toISOString()),
    })),
    responders: rawAssigns.map((a) => ({
      id: String(a.id),
      responderUserId: String(a.responder_user_id ?? a.responderUserId ?? ''),
      tierNotified: (a.tier ?? a.tierNotified ?? 'primary') as 'primary' | 'secondary',
      status: a.status as CitizenSosSession['responders'][number]['status'],
      distanceMeters: (a.distanceMeters as number | null) ?? null,
      etaSeconds: (a.etaSeconds as number | null) ?? null,
      responderLat: (a.last_lat as number | null) ?? (a.responderLat as number | null) ?? null,
      responderLng: (a.last_lng as number | null) ?? (a.responderLng as number | null) ?? null,
      acknowledgedAt: (a.acknowledged_at as string | null) ?? null,
      enRouteAt: (a.en_route_at as string | null) ?? null,
      resolvedAt: (a.resolved_at as string | null) ?? null,
      fullName: String(a.full_name ?? a.fullName ?? 'Responder'),
      phone: String(a.phone ?? ''),
      avatarColor: String(a.avatar_color ?? a.avatarColor ?? '#3b82f6'),
    })),
  };
}

function normalizeResponderAlerts(rows: Array<Record<string, unknown>>): ResponderAlert[] {
  return rows.map((r) => {
    const rawTelemetry = (r.telemetry as Array<Record<string, unknown>> | undefined) ?? [];
    const status = String(r.sessionStatus ?? r.status ?? 'ACTIVE') as ResponderAlert['status'];
    const isSharingLive = ['ACTIVE', 'ESCALATED', 'ACKNOWLEDGED', 'EN_ROUTE'].includes(status);
    return {
      sessionId: String(r.sessionId),
      userId: String(r.citizenId ?? r.userId ?? ''),
      ownerName: String(r.citizenName ?? r.ownerName ?? 'Citizen'),
      ownerPhone: String(r.citizenPhone ?? r.ownerPhone ?? ''),
      ownerColor: String(r.citizenAvatarColor ?? r.ownerColor ?? '#ef4444'),
      myTier: (r.assignmentTier ?? r.myTier ?? 'primary') as 'primary' | 'secondary',
      status,
      assignmentStatus: String(r.assignmentStatus ?? 'NOTIFIED') as ResponderAlert['assignmentStatus'],
      triggerSource: String(r.triggerSource ?? 'MANUAL'),
      escalatedAt: (r.escalatedAt as string | null) ?? null,
      isSharingLive,
      lastLat: (r.lastLat as number | null) ?? null,
      lastLng: (r.lastLng as number | null) ?? null,
      lastBattery: (r.lastBatteryPct as number | null) ?? (r.lastBattery as number | null) ?? null,
      lastSpeedMps: null,
      lastHeadingDeg: null,
      distanceMeters: (r.distanceMeters as number | null) ?? null,
      etaSeconds: (r.etaSeconds as number | null) ?? null,
      createdAt: String(r.createdAt ?? new Date().toISOString()),
      incident: r.incidentCode
        ? {
            id: String(r.incidentCode),
            code: String(r.incidentCode),
            centroidLat: Number(r.lastLat ?? 15.3647),
            centroidLng: Number(r.lastLng ?? 75.124),
            activeAlertCount: 1,
          }
        : null,
      trajectory: rawTelemetry.map((t) => ({
        lat: Number(t.lat),
        lng: Number(t.lng),
        batteryPct: Number(t.battery_pct ?? t.batteryPct ?? 80),
        speedMps: Number(t.speed_mps ?? 0),
        headingDeg: Number(t.heading_deg ?? 0),
        recordedAt: String(t.recorded_at ?? t.recordedAt ?? new Date().toISOString()),
      })),
    };
  });
}

function normalizeJourney(raw: Record<string, unknown> | null): SafeJourney | null {
  if (!raw) return null;
  return {
    id: String(raw.id),
    destinationLabel: String(raw.destination_label ?? raw.destinationLabel ?? 'Destination'),
    durationSeconds: Number(raw.expected_minutes ?? 15) * 60,
    dueAt: String(raw.expires_at ?? raw.dueAt ?? new Date().toISOString()),
    status: String(raw.status ?? 'ACTIVE') as SafeJourney['status'],
  };
}

export const api = {
  getDemoAccounts: () => apiFetch<{ accounts: DemoAccount[] }>('/api/auth/demo-accounts'),
  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  getMe: (token: string) =>
    apiFetch<{ user: UserProfile; trustedContacts: TrustedContact[] }>('/api/me', {}, token),
  getDirectory: (token: string) =>
    apiFetch<{ users: DemoAccount[] }>('/api/users/directory', {}, token),
  saveContact: (
    token: string,
    payload: { contactUserId: string; tier: 'primary' | 'secondary'; relationship: string }
  ) =>
    apiFetch('/api/contacts', { method: 'POST', body: JSON.stringify(payload) }, token),
  deleteContact: (token: string, contactId: string) =>
    apiFetch(`/api/contacts/${contactId}`, { method: 'DELETE' }, token),

  // Citizen SOS
  getMyActiveSos: async (token: string) => {
    const res = await apiFetch<{ session: Record<string, unknown> | null }>(
      '/api/sos/my-active',
      {},
      token
    );
    return { session: normalizeActiveSession(res.session) };
  },
  triggerSos: (
    token: string,
    payload: {
      lat: number;
      lng: number;
      batteryPct: number;
      escalationTimeoutSec?: number;
      simulateMovement?: boolean;
    }
  ) =>
    apiFetch<{
      sessionId: string;
      status: string;
      armingExpiresAt: string;
      escalationTimeoutSec: number;
      offlineSmsPayload: string;
    }>('/api/sos/trigger', { method: 'POST', body: JSON.stringify(payload) }, token),
  cancelSos: (token: string, sessionId: string) =>
    apiFetch(`/api/sos/${sessionId}/cancel`, { method: 'POST' }, token),
  pushTelemetry: (
    token: string,
    sessionId: string,
    payload: { lat: number; lng: number; batteryPct: number; speedMps?: number; headingDeg?: number }
  ) =>
    apiFetch<{ ok: boolean; offlineSmsPayload: string }>(
      `/api/sos/${sessionId}/telemetry`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),
  stopSharingSos: (token: string, sessionId: string) =>
    apiFetch(`/api/sos/${sessionId}/stop-sharing`, { method: 'POST' }, token),

  // Responder
  getResponderAlerts: async (token: string) => {
    const res = await apiFetch<{ alerts: Array<Record<string, unknown>> }>(
      '/api/responder/alerts',
      {},
      token
    );
    return { alerts: normalizeResponderAlerts(res.alerts || []) };
  },
  updateResponderStatus: (
    token: string,
    sessionId: string,
    payload: {
      status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED';
      responderLat?: number;
      responderLng?: number;
    }
  ) => {
    const action =
      payload.status === 'ACKNOWLEDGED'
        ? 'acknowledge'
        : payload.status === 'EN_ROUTE'
        ? 'en_route'
        : 'resolve';
    return apiFetch(
      `/api/responder/alerts/${sessionId}/action`,
      { method: 'POST', body: JSON.stringify({ action }) },
      token
    );
  },

  // Incidents
  getIncidents: async (token: string) => {
    const res = await apiFetch<{ incidents: IncidentClusterView[] }>('/api/incidents', {}, token);
    return {
      incidents: (res.incidents || []).map((i) => ({
        ...i,
        authorizedAlerts: i.authorizedAlerts ?? [],
        redactedAlertCount: i.redactedAlertCount ?? 0,
      })),
    };
  },

  // Safe Journeys
  getActiveJourney: async (token: string) => {
    const res = await apiFetch<{ journey: Record<string, unknown> | null }>(
      '/api/journeys/active',
      {},
      token
    );
    return { journey: normalizeJourney(res.journey) };
  },
  startJourney: async (
    token: string,
    payload: {
      destinationLabel: string;
      durationSeconds: number;
      lat: number;
      lng: number;
      batteryPct: number;
    }
  ) => {
    const res = await apiFetch<{ journey: Record<string, unknown> }>(
      '/api/journeys',
      {
        method: 'POST',
        body: JSON.stringify({
          destinationLabel: payload.destinationLabel,
          expectedMinutes: Math.max(0.25, payload.durationSeconds / 60),
          lat: payload.lat,
          lng: payload.lng,
        }),
      },
      token
    );
    return { journey: normalizeJourney(res.journey)! };
  },
  checkInJourney: (token: string, journeyId: string) =>
    apiFetch(`/api/journeys/${journeyId}/check-in`, { method: 'POST' }, token),

  // Simulation Harness
  simSpawnCluster: (token: string, escalationTimeoutSec = 15) =>
    apiFetch(
      '/api/sim/spawn-cluster',
      { method: 'POST', body: JSON.stringify({ escalationTimeoutSec }) },
      token
    ),
  simFastForwardEscalation: (token: string) =>
    apiFetch('/api/sim/fast-forward-escalation', { method: 'POST' }, token),
  simReset: (token: string) => apiFetch('/api/sim/reset', { method: 'POST' }, token),
};
