export interface Coordinates {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6371000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Calculates great-circle distance in meters between two GPS coordinates. */
export function haversineMeters(a: Coordinates, b: Coordinates): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Calculates compass bearing in degrees [0, 360) from `from` to `to`. */
export function computeBearingDegrees(from: Coordinates, to: Coordinates): number {
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const brng = toDeg(Math.atan2(y, x));
  return (brng + 360) % 360;
}

/** Estimates responder ETA in seconds based on distance and assumed response speed. */
export function computeEtaSeconds(
  distanceMeters: number,
  speedMps = 8.33
): number {
  if (distanceMeters <= 15) return 0;
  const safeSpeed = Math.max(1.5, speedMps);
  return Math.max(10, Math.round(distanceMeters / safeSpeed));
}

/** Computes geographic centroid of a non-empty list of coordinates. */
export function computeCentroid(points: Coordinates[]): Coordinates {
  if (points.length === 0) {
    throw new Error('Cannot compute centroid of empty point list');
  }
  let sumLat = 0;
  let sumLng = 0;
  for (const p of points) {
    sumLat += p.lat;
    sumLng += p.lng;
  }
  return {
    lat: Number((sumLat / points.length).toFixed(6)),
    lng: Number((sumLng / points.length).toFixed(6)),
  };
}

/** Formats a compact offline SMS fallback payload with last-known coordinates & map link. */
export function formatOfflineSmsPayload(params: {
  userName: string;
  lat: number;
  lng: number;
  batteryPct: number;
  timestampIso: string;
  sessionCode: string;
}): string {
  const latStr = params.lat.toFixed(5);
  const lngStr = params.lng.toFixed(5);
  const timeShort = params.timestampIso.slice(11, 19) + 'Z';
  return `SOS [${params.sessionCode}] ${params.userName} needs help! GPS:${latStr},${lngStr} Bat:${params.batteryPct}% @${timeShort} https://maps.google.com/?q=${latStr},${lngStr}`;
}
