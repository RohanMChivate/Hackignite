export type SosStatus =
  | 'ARMING'
  | 'ACTIVE'
  | 'ESCALATED'
  | 'ACKNOWLEDGED'
  | 'EN_ROUTE'
  | 'RESOLVED'
  | 'CANCELLED';

export type ContactTier = 'primary' | 'secondary';
export type ResponderActionStatus = 'NOTIFIED' | 'ACKNOWLEDGED' | 'EN_ROUTE' | 'RESOLVED';

export interface SessionVisibilityInput {
  status: SosStatus;
  escalatedAt: Date | string | null;
  sharingStoppedAt: Date | string | null;
}

const LIVE_SHARING_STATUSES = new Set<SosStatus>([
  'ACTIVE',
  'ESCALATED',
  'ACKNOWLEDGED',
  'EN_ROUTE',
]);

/**
 * Mirrors PostgreSQL RLS `sos_select_policy` for responder visibility.
 * - ARMING and CANCELLED sessions are strictly hidden from all responders.
 * - Secondary contacts cannot see the session until escalation occurs (`escalatedAt` non-null).
 */
export function canResponderSeeSession(
  session: SessionVisibilityInput,
  tier: ContactTier | null
): boolean {
  if (!tier) return false;
  if (session.status === 'ARMING' || session.status === 'CANCELLED') {
    return false;
  }
  if (tier === 'secondary' && !session.escalatedAt) {
    return false;
  }
  return true;
}

/**
 * Mirrors PostgreSQL RLS `telemetry_select_policy` for live coordinate/battery streaming.
 * Revoked immediately upon `sharingStoppedAt` or transition to RESOLVED/CANCELLED.
 */
export function canResponderReadLiveTelemetry(
  session: SessionVisibilityInput,
  tier: ContactTier | null
): boolean {
  if (!canResponderSeeSession(session, tier)) {
    return false;
  }
  if (session.sharingStoppedAt !== null) {
    return false;
  }
  return LIVE_SHARING_STATUSES.has(session.status);
}

/**
 * Validates whether a session can be cancelled during the 5-second accidental-cancellation guard.
 */
export function canCancelArmingSession(status: SosStatus): boolean {
  return status === 'ARMING';
}

/**
 * Computes the overall SOS session status from all independent responder assignments
 * while preserving `ESCALATED` history via `escalatedAt`.
 */
export function deriveAggregateSessionStatus(
  currentStatus: SosStatus,
  assignmentStatuses: ResponderActionStatus[],
  isEscalated: boolean
): SosStatus {
  if (currentStatus === 'RESOLVED' || currentStatus === 'CANCELLED' || currentStatus === 'ARMING') {
    return currentStatus;
  }
  if (assignmentStatuses.includes('EN_ROUTE')) {
    return 'EN_ROUTE';
  }
  if (assignmentStatuses.includes('ACKNOWLEDGED')) {
    return 'ACKNOWLEDGED';
  }
  if (assignmentStatuses.length > 0 && assignmentStatuses.every((s) => s === 'RESOLVED')) {
    return 'RESOLVED';
  }
  return isEscalated ? 'ESCALATED' : 'ACTIVE';
}
