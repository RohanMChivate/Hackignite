import { Coordinates, computeCentroid, haversineMeters } from './geo.js';

export interface ActiveIncidentCandidate {
  id: string;
  centroid: Coordinates;
  updatedAtMs: number;
  activeAlertCount: number;
}

export interface ClusterMatch {
  incidentId: string;
  distanceMeters: number;
}

/**
 * Finds the nearest active incident within `radiusMeters` and `windowSeconds`.
 * Returns null if no existing incident qualifies (a new incident should be created).
 */
export function findMatchingIncident(
  point: Coordinates,
  eventTimestampMs: number,
  incidents: ActiveIncidentCandidate[],
  radiusMeters: number,
  windowSeconds: number
): ClusterMatch | null {
  const windowMs = windowSeconds * 1000;
  let best: ClusterMatch | null = null;

  for (const inc of incidents) {
    if (Math.abs(eventTimestampMs - inc.updatedAtMs) > windowMs) {
      continue;
    }
    const dist = haversineMeters(point, inc.centroid);
    if (dist <= radiusMeters) {
      if (!best || dist < best.distanceMeters) {
        best = { incidentId: inc.id, distanceMeters: dist };
      }
    }
  }

  return best;
}

/**
 * Computes updated incident representative location from all active member sessions.
 */
export function recomputeIncidentCentroid(memberCoords: Coordinates[]): Coordinates {
  return computeCentroid(memberCoords);
}

/**
 * Determines whether a push/chime notification should be emitted for an incident
 * so responders receive one non-redundant incident alert banner while each user's
 * individual SOS request & acknowledgment tracking remains independent.
 */
export function shouldSendIncidentPushNotification(
  notifiedIncidentIds: Set<string>,
  incidentId: string | null
): boolean {
  if (!incidentId) return true;
  if (notifiedIncidentIds.has(incidentId)) {
    return false;
  }
  notifiedIncidentIds.add(incidentId);
  return true;
}
