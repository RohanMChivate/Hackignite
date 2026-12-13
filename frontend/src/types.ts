export type UserRole = 'citizen' | 'responder' | 'coordinator';

export type SosStatus =
  | 'ARMING'
  | 'ACTIVE'
  | 'ESCALATED'
  | 'ACKNOWLEDGED'
  | 'EN_ROUTE'
  | 'RESOLVED'
  | 'CANCELLED';

export type ResponderActionStatus = 'NOTIFIED' | 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED';

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  role: UserRole;
  avatarColor: string;
  lastLat: number | null;
  lastLng: number | null;
}

export interface DemoAccount {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  avatarColor: string;
}

export interface TrustedContact {
  id: string;
  contactUserId: string;
  tier: 'primary' | 'secondary';
  relationship: string;
  fullName: string;
  email: string;
  phone: string;
  avatarColor: string;
}

export interface TelemetryPoint {
  lat: number;
  lng: number;
  batteryPct: number;
  speedMps: number;
  headingDeg: number;
  recordedAt: string;
}

export interface SessionResponder {
  id: string;
  responderUserId: string;
  tierNotified: 'primary' | 'secondary';
  status: ResponderActionStatus;
  distanceMeters: number | null;
  etaSeconds: number | null;
  responderLat: number | null;
  responderLng: number | null;
  acknowledgedAt: string | null;
  enRouteAt: string | null;
  resolvedAt: string | null;
  fullName: string;
  phone: string;
  avatarColor: string;
}

export interface IncidentSummary {
  id: string;
  code: string;
  centroidLat: number;
  centroidLng: number;
  radiusMeters?: number;
  activeAlertCount: number;
  status?: string;
}

export interface DispatchLogEntry {
  targetName: string;
  phone: string;
  tier: 'primary' | 'secondary';
  channel: 'SMS' | 'CALL';
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  providerSid: string | null;
  detail: string;
}

export interface CitizenSosSession {
  id: string;
  userId: string;
  incidentId: string | null;
  incident: IncidentSummary | null;
  status: SosStatus;
  triggerSource: string;
  escalationTimeoutSec: number;
  armingExpiresAt: string;
  escalateAt: string | null;
  escalatedAt: string | null;
  acknowledgedAt: string | null;
  enRouteAt: string | null;
  resolvedAt: string | null;
  sharingStoppedAt: string | null;
  lastLat: number | null;
  lastLng: number | null;
  lastBattery: number | null;
  lastSpeedMps: number | null;
  lastHeadingDeg: number | null;
  offlineSmsPayload: string | null;
  createdAt: string;
  dispatchLogs?: DispatchLogEntry[];
  trajectory: TelemetryPoint[];
  responders: SessionResponder[];
}

export interface ResponderAlert {
  sessionId: string;
  userId: string;
  ownerName: string;
  ownerPhone: string;
  ownerColor: string;
  myTier: 'primary' | 'secondary';
  status: SosStatus;
  assignmentStatus: ResponderActionStatus;
  triggerSource: string;
  escalatedAt: string | null;
  isSharingLive: boolean;
  lastLat: number | null;
  lastLng: number | null;
  lastBattery: number | null;
  lastSpeedMps: number | null;
  lastHeadingDeg: number | null;
  distanceMeters: number | null;
  etaSeconds: number | null;
  createdAt: string;
  incident: IncidentSummary | null;
  trajectory: TelemetryPoint[];
}

export interface IncidentClusterView {
  id: string;
  code: string;
  centroidLat: number;
  centroidLng: number;
  radiusMeters: number;
  activeAlertCount: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  authorizedAlerts: Array<{
    sessionId: string;
    userId: string;
    userName: string;
    avatarColor: string;
    status: SosStatus;
    escalated: boolean;
    lat: number | null;
    lng: number | null;
    batteryPct: number | null;
  }>;
  redactedAlertCount: number;
}

export interface SafeJourney {
  id: string;
  destinationLabel: string;
  durationSeconds: number;
  dueAt: string;
  status: 'ACTIVE' | 'CHECKED_IN' | 'TRIGGERED_SOS' | 'CANCELLED';
  triggeredSessionId?: string | null;
}
