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
  getMyActiveSos: (token: string) =>
    apiFetch<{ session: CitizenSosSession | null }>('/api/sos/my-active', {}, token),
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
  getResponderAlerts: (token: string) =>
    apiFetch<{ alerts: ResponderAlert[] }>('/api/responder/alerts', {}, token),
  updateResponderStatus: (
    token: string,
    sessionId: string,
    payload: {
      status: 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED';
      responderLat?: number;
      responderLng?: number;
    }
  ) =>
    apiFetch(
      `/api/responder/alerts/${sessionId}/status`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  // Incidents
  getIncidents: (token: string) =>
    apiFetch<{ incidents: IncidentClusterView[] }>('/api/incidents', {}, token),

  // Safe Journeys
  getActiveJourney: (token: string) =>
    apiFetch<{ journey: SafeJourney | null }>('/api/journeys/active', {}, token),
  startJourney: (
    token: string,
    payload: {
      destinationLabel: string;
      durationSeconds: number;
      lat: number;
      lng: number;
      batteryPct: number;
    }
  ) => apiFetch<{ journey: SafeJourney }>('/api/journeys', { method: 'POST', body: JSON.stringify(payload) }, token),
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
