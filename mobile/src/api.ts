import Constants from 'expo-constants';
import { io, Socket } from 'socket.io-client';
import {
  CitizenSosSession,
  DemoAccount,
  ExternalContact,
  IncidentClusterView,
  ResponderAlert,
  SafeJourney,
  TrustedContact,
  UserProfile,
} from './types';

export const DEFAULT_BACKEND_URL = 'http://10.184.206.66:4000';

export function detectDefaultServerUrl(): string {
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as unknown as { manifest2?: { extra?: { expoClient?: { hostUri?: string } } } })
      ?.manifest2?.extra?.expoClient?.hostUri;
  if (hostUri) {
    const host = hostUri.split(':')[0];
    if (host && host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.exp.direct')) {
      return `http://${host}:4000`;
    }
  }
  return DEFAULT_BACKEND_URL;
}

export async function apiFetch<T>(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'bypass-tunnel-reminder': 'true',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${cleanBase}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function createScopedSocket(baseUrl: string, token: string): Socket {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return io(cleanBase, {
    auth: { token },
    transports: ['websocket', 'polling'],
    extraHeaders: { 'bypass-tunnel-reminder': 'true' },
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
    incidentCode: (raw.incident_code as string | null) ?? null,
    incident: null,
    status: raw.status as CitizenSosSession['status'],
    triggerSource: String(raw.trigger_source ?? raw.triggerSource ?? 'MANUAL'),
    escalationTimeoutSec: Number(raw.escalation_timeout_sec ?? raw.escalationTimeoutSec ?? 20),
    armingExpiresAt: String(raw.arming_expires_at ?? raw.armingExpiresAt ?? new Date().toISOString()),
    escalateAt: (raw.escalate_at as string | null) ?? (raw.escalateAt as string | null) ?? null,
    escalatedAt: (raw.escalated_at as string | null) ?? (raw.escalatedAt as string | null) ?? null,
    sharingStoppedAt: (raw.sharing_stopped_at as string | null) ?? null,
    lastLat: (raw.last_lat as number | null) ?? (raw.lastLat as number | null) ?? null,
    lastLng: (raw.last_lng as number | null) ?? (raw.lastLng as number | null) ?? null,
    lastBattery: (raw.last_battery_pct as number | null) ?? (raw.lastBattery as number | null) ?? null,
    offlineSmsPayload: (raw.offlineSmsPayload as string | null) ?? null,
    createdAt: String(raw.created_at ?? raw.createdAt ?? new Date().toISOString()),
    trajectory: rawTelemetry.map((t) => ({
      lat: Number(t.lat),
      lng: Number(t.lng),
      batteryPct: Number(t.battery_pct ?? t.batteryPct ?? 80),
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
      distanceMeters: (r.distanceMeters as number | null) ?? null,
      etaSeconds: (r.etaSeconds as number | null) ?? null,
      createdAt: String(r.createdAt ?? new Date().toISOString()),
      incidentCode: (r.incidentCode as string | null) ?? null,
      trajectory: rawTelemetry.map((t) => ({
        lat: Number(t.lat),
        lng: Number(t.lng),
        batteryPct: Number(t.battery_pct ?? t.batteryPct ?? 80),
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
    expectedMinutes: Number(raw.expected_minutes ?? raw.expectedMinutes ?? 15),
    expiresAt: String(raw.expires_at ?? raw.expiresAt ?? new Date().toISOString()),
    status: String(raw.status ?? 'ACTIVE') as SafeJourney['status'],
  };
}

export const mobileApi = {
  getDemoAccounts: (baseUrl: string) =>
    apiFetch<{ accounts: DemoAccount[] }>(baseUrl, '/api/auth/demo-accounts'),

  login: (baseUrl: string, email: string, password: string) =>
    apiFetch<{ token: string; user: UserProfile }>(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  getMe: (baseUrl: string, token: string) =>
    apiFetch<{
      user: UserProfile;
      trustedContacts: TrustedContact[];
      externalContacts: ExternalContact[];
    }>(baseUrl, '/api/me', {}, token),

  getDirectory: (baseUrl: string, token: string) =>
    apiFetch<{ users: DemoAccount[] }>(baseUrl, '/api/users/directory', {}, token),

  saveContact: (
    baseUrl: string,
    token: string,
    payload: {
      contactUserId: string;
      tier: 'primary' | 'secondary';
      relationship: string;
      overridePhone?: string;
    }
  ) =>
    apiFetch(baseUrl, '/api/contacts', { method: 'POST', body: JSON.stringify(payload) }, token),

  deleteContact: (baseUrl: string, token: string, contactId: string) =>
    apiFetch(baseUrl, `/api/contacts/${contactId}`, { method: 'DELETE' }, token),

  saveExternalContact: (
    baseUrl: string,
    token: string,
    payload: {
      fullName: string;
      phone: string;
      tier: 'primary' | 'secondary';
      relationship: string;
    }
  ) =>
    apiFetch(
      baseUrl,
      '/api/external-contacts',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  deleteExternalContact: (baseUrl: string, token: string, id: string) =>
    apiFetch(baseUrl, `/api/external-contacts/${id}`, { method: 'DELETE' }, token),

  getMyActiveSos: async (baseUrl: string, token: string) => {
    const res = await apiFetch<{ session: Record<string, unknown> | null }>(
      baseUrl,
      '/api/sos/my-active',
      {},
      token
    );
    return { session: normalizeActiveSession(res.session) };
  },

  triggerSos: (
    baseUrl: string,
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
    }>(baseUrl, '/api/sos/trigger', { method: 'POST', body: JSON.stringify(payload) }, token),

  cancelSos: (baseUrl: string, token: string, sessionId: string) =>
    apiFetch(baseUrl, `/api/sos/${sessionId}/cancel`, { method: 'POST' }, token),

  pushTelemetry: (
    baseUrl: string,
    token: string,
    sessionId: string,
    payload: {
      lat: number;
      lng: number;
      batteryPct: number;
      speedMps?: number;
      headingDeg?: number;
    }
  ) =>
    apiFetch<{ ok: boolean }>(
      baseUrl,
      `/api/sos/${sessionId}/telemetry`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  stopSharingSos: (baseUrl: string, token: string, sessionId: string) =>
    apiFetch(baseUrl, `/api/sos/${sessionId}/stop-sharing`, { method: 'POST' }, token),

  getResponderAlerts: async (baseUrl: string, token: string) => {
    const res = await apiFetch<{ alerts: Array<Record<string, unknown>> }>(
      baseUrl,
      '/api/responder/alerts',
      {},
      token
    );
    return { alerts: normalizeResponderAlerts(res.alerts || []) };
  },

  updateResponderStatus: (
    baseUrl: string,
    token: string,
    sessionId: string,
    status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED'
  ) => {
    const action =
      status === 'ACKNOWLEDGED'
        ? 'acknowledge'
        : status === 'EN_ROUTE'
        ? 'en_route'
        : 'resolve';
    return apiFetch(
      baseUrl,
      `/api/responder/alerts/${sessionId}/action`,
      { method: 'POST', body: JSON.stringify({ action }) },
      token
    );
  },

  getIncidents: (baseUrl: string, token: string) =>
    apiFetch<{ incidents: IncidentClusterView[] }>(baseUrl, '/api/incidents', {}, token),

  getActiveJourney: async (baseUrl: string, token: string) => {
    const res = await apiFetch<{ journey: Record<string, unknown> | null }>(
      baseUrl,
      '/api/journeys/active',
      {},
      token
    );
    return { journey: normalizeJourney(res.journey) };
  },

  startJourney: async (
    baseUrl: string,
    token: string,
    payload: {
      destinationLabel: string;
      expectedMinutes: number;
      lat: number;
      lng: number;
    }
  ) => {
    const res = await apiFetch<{ journey: Record<string, unknown> }>(
      baseUrl,
      '/api/journeys',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    );
    return { journey: normalizeJourney(res.journey)! };
  },

  checkInJourney: (baseUrl: string, token: string, journeyId: string) =>
    apiFetch(baseUrl, `/api/journeys/${journeyId}/check-in`, { method: 'POST' }, token),

  simSpawnCluster: (baseUrl: string, token: string, escalationTimeoutSec = 15) =>
    apiFetch(
      baseUrl,
      '/api/sim/spawn-cluster',
      { method: 'POST', body: JSON.stringify({ escalationTimeoutSec }) },
      token
    ),

  simFastForwardEscalation: (baseUrl: string, token: string) =>
    apiFetch(baseUrl, '/api/sim/fast-forward-escalation', { method: 'POST' }, token),

  simReset: (baseUrl: string, token: string) =>
    apiFetch(baseUrl, '/api/sim/reset', { method: 'POST' }, token),
};
