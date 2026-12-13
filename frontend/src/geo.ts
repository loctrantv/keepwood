/** Geodesic helpers for live parcel drawing feedback (matches backend/internal/geo approximation). */

export type LngLat = [number, number];

const DEG_KM = 111.32;

/** Approximate polygon area in hectares for an open or closed ring of [lng, lat] points. */
export function ringAreaHa(pts: LngLat[]): number {
  if (pts.length < 3) return 0;
  let lat = 0;
  for (const p of pts) lat += p[1];
  lat /= pts.length;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  const deg2 = Math.abs(s) / 2;
  const km2 = deg2 * DEG_KM * DEG_KM * Math.cos((lat * Math.PI) / 180);
  return Math.round(km2 * 100 * 100) / 100;
}

/** Approximate distance in km between two [lng, lat] points (Haversine). */
export function segmentKm(a: LngLat, b: LngLat): number {
  const R = 6371.0088;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Perimeter in km for a polygon ring (closed when pts.length >= 3). */
export function ringPerimeterKm(pts: LngLat[]): number {
  if (pts.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += segmentKm(pts[i], pts[i + 1]);
  if (pts.length >= 3) total += segmentKm(pts[pts.length - 1], pts[0]);
  return total;
}

/** Format coordinate nicely: 10.4821° N, 106.9134° E */
export function fmtCoord(lng: number, lat: number): string {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lng >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}° ${ns}, ${Math.abs(lng).toFixed(4)}° ${ew}`;
}
