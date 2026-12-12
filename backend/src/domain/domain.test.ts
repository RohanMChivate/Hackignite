import { describe, expect, it } from 'vitest';
import {
  computeCentroid,
  computeEtaSeconds,
  formatOfflineSmsPayload,
  haversineMeters,
} from './geo.js';
import {
  findMatchingIncident,
  shouldSendIncidentPushNotification,
} from './clustering.js';
import {
  canCancelArmingSession,
  canResponderReadLiveTelemetry,
  canResponderSeeSession,
  deriveAggregateSessionStatus,
} from './stateMachine.js';

describe('Geo & Offline SMS Fallback', () => {
  it('computes accurate Haversine distance between nearby campus coordinates', () => {
    const aarav = { lat: 15.3647, lng: 75.124 };
    const diya = { lat: 15.3658, lng: 75.125 };
    const dist = haversineMeters(aarav, diya);
    expect(dist).toBeGreaterThan(130);
    expect(dist).toBeLessThan(190);
  });

  it('computes ETA and centroid accurately', () => {
    expect(computeEtaSeconds(10)).toBe(0);
    expect(computeEtaSeconds(500, 10)).toBe(50);
    const c = computeCentroid([
      { lat: 15.364, lng: 75.124 },
      { lat: 15.366, lng: 75.126 },
    ]);
    expect(c.lat).toBeCloseTo(15.365, 5);
    expect(c.lng).toBeCloseTo(75.125, 5);
  });

  it('formats compact offline SMS fallback payload with map link', () => {
    const sms = formatOfflineSmsPayload({
      userName: 'Aarav Mehta',
      lat: 15.3647,
      lng: 75.124,
      batteryPct: 42,
      timestampIso: '2026-12-12T10:15:30.000Z',
      sessionCode: 'SIM',
    });
    expect(sms).toContain('SOS [SIM]');
    expect(sms).toContain('Bat:42%');
    expect(sms).toContain('https://maps.google.com/?q=15.36470,75.12400');
  });
});

describe('Multi-User Spatiotemporal Clustering', () => {
  it('groups nearby simultaneous alerts within radius & time window', () => {
    const now = Date.now();
    const match = findMatchingIncident(
      { lat: 15.3658, lng: 75.125 },
      now,
      [
        {
          id: 'inc-1',
          centroid: { lat: 15.3647, lng: 75.124 },
          updatedAtMs: now - 30_000,
          activeAlertCount: 1,
        },
      ],
      350,
      300
    );
    expect(match).not.toBeNull();
    expect(match?.incidentId).toBe('inc-1');
  });

  it('does not group alerts outside time window or radius', () => {
    const now = Date.now();
    const farMatch = findMatchingIncident(
      { lat: 15.40, lng: 75.15 },
      now,
      [
        {
          id: 'inc-1',
          centroid: { lat: 15.3647, lng: 75.124 },
          updatedAtMs: now - 10_000,
          activeAlertCount: 1,
        },
      ],
      350,
      300
    );
    expect(farMatch).toBeNull();

    const staleMatch = findMatchingIncident(
      { lat: 15.365, lng: 75.1242 },
      now,
      [
        {
          id: 'inc-1',
          centroid: { lat: 15.3647, lng: 75.124 },
          updatedAtMs: now - 600_000,
          activeAlertCount: 1,
        },
      ],
      350,
      300
    );
    expect(staleMatch).toBeNull();
  });

  it('prevents redundant incident notifications while keeping tracking independent', () => {
    const seen = new Set<string>();
    expect(shouldSendIncidentPushNotification(seen, 'inc-1')).toBe(true);
    expect(shouldSendIncidentPushNotification(seen, 'inc-1')).toBe(false);
    expect(shouldSendIncidentPushNotification(seen, 'inc-2')).toBe(true);
  });
});

describe('Strict Access Scoping & SOS State Machine', () => {
  it('hides ARMING and CANCELLED sessions from all responders', () => {
    expect(
      canResponderSeeSession(
        { status: 'ARMING', escalatedAt: null, sharingStoppedAt: null },
        'primary'
      )
    ).toBe(false);
    expect(
      canResponderSeeSession(
        { status: 'CANCELLED', escalatedAt: null, sharingStoppedAt: null },
        'primary'
      )
    ).toBe(false);
    expect(canCancelArmingSession('ARMING')).toBe(true);
    expect(canCancelArmingSession('ACTIVE')).toBe(false);
  });

  it('locks out secondary contacts until escalation occurs', () => {
    const preEscalation = {
      status: 'ACTIVE' as const,
      escalatedAt: null,
      sharingStoppedAt: null,
    };
    expect(canResponderSeeSession(preEscalation, 'primary')).toBe(true);
    expect(canResponderSeeSession(preEscalation, 'secondary')).toBe(false);
    expect(canResponderReadLiveTelemetry(preEscalation, 'secondary')).toBe(false);

    const postEscalation = {
      status: 'ESCALATED' as const,
      escalatedAt: '2026-12-12T10:00:20.000Z',
      sharingStoppedAt: null,
    };
    expect(canResponderSeeSession(postEscalation, 'secondary')).toBe(true);
    expect(canResponderReadLiveTelemetry(postEscalation, 'secondary')).toBe(true);
  });

  it('revokes live telemetry immediately when sharing stops or session resolves', () => {
    expect(
      canResponderReadLiveTelemetry(
        {
          status: 'ACKNOWLEDGED',
          escalatedAt: null,
          sharingStoppedAt: '2026-12-12T10:05:00.000Z',
        },
        'primary'
      )
    ).toBe(false);

    expect(
      canResponderReadLiveTelemetry(
        { status: 'RESOLVED', escalatedAt: null, sharingStoppedAt: null },
        'primary'
      )
    ).toBe(false);
  });

  it('derives aggregate session status independently from responder actions', () => {
    expect(deriveAggregateSessionStatus('ACTIVE', ['NOTIFIED'], false)).toBe('ACTIVE');
    expect(deriveAggregateSessionStatus('ACTIVE', ['NOTIFIED', 'ACKNOWLEDGED'], true)).toBe(
      'ACKNOWLEDGED'
    );
    expect(deriveAggregateSessionStatus('ACKNOWLEDGED', ['EN_ROUTE', 'NOTIFIED'], false)).toBe(
      'EN_ROUTE'
    );
    expect(deriveAggregateSessionStatus('EN_ROUTE', ['RESOLVED', 'RESOLVED'], false)).toBe(
      'RESOLVED'
    );
  });
});
