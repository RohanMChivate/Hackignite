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
  return 'https://bumpy-results-raise.loca.lt';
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

  getMyActiveSos: (baseUrl: string, token: string) =>
    apiFetch<{ session: CitizenSosSession | null }>(baseUrl, '/api/sos/my-active', {}, token),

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
    apiFetch<{ ok: boolean; offlineSmsPayload: string }>(
      baseUrl,
      `/api/sos/${sessionId}/telemetry`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  stopSharingSos: (baseUrl: string, token: string, sessionId: string) =>
    apiFetch(baseUrl, `/api/sos/${sessionId}/stop-sharing`, { method: 'POST' }, token),

  getResponderAlerts: (baseUrl: string, token: string) =>
    apiFetch<{ alerts: ResponderAlert[] }>(baseUrl, '/api/responder/alerts', {}, token),

  updateResponderStatus: (
    baseUrl: string,
    token: string,
    sessionId: string,
    payload: {
      status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED';
      responderLat?: number;
      responderLng?: number;
    }
  ) =>
    apiFetch(
      baseUrl,
      `/api/responder/alerts/${sessionId}/status`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  getIncidents: (baseUrl: string, token: string) =>
    apiFetch<{ incidents: IncidentClusterView[] }>(baseUrl, '/api/incidents', {}, token),

  getActiveJourney: (baseUrl: string, token: string) =>
    apiFetch<{ journey: SafeJourney | null }>(baseUrl, '/api/journeys/active', {}, token),

  startJourney: (
    baseUrl: string,
    token: string,
    payload: {
      destinationLabel: string;
      durationSeconds: number;
      lat: number;
      lng: number;
      batteryPct: number;
    }
  ) =>
    apiFetch<{ journey: SafeJourney }>(
      baseUrl,
      '/api/journeys',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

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
