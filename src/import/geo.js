// Lokale ebene Koordinaten in Metern (x Ost, y Nord) um einen Ursprung.
const R = 6378137;
const RAD = Math.PI / 180;

export function projector(origin) {
  const k = Math.cos(origin.lat * RAD);
  return {
    toXY: (lat, lon) => [(lon - origin.lon) * RAD * R * k, (lat - origin.lat) * RAD * R],
    toLatLon: (x, y) => [origin.lat + y / (RAD * R), origin.lon + x / (RAD * R * k)],
  };
}

export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function lineLength(pts) {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += dist(pts[i - 1], pts[i]);
  return sum;
}

export function pointSegmentDistance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return dist(p, [a[0] + t * dx, a[1] + t * dy]);
}

/** Punkt in Entfernung d vom Anfang der Linie. */
export function pointAlong(pts, d) {
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1], pts[i]);
    if (d <= l && l > 0) {
      const t = d / l;
      return [pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])];
    }
    d -= l;
  }
  return pts[pts.length - 1];
}

/** Fahrtrichtung (Bogenmaß) auf den ersten bzw. letzten `d` Metern. */
export function startHeading(pts, d = 15) {
  const q = pointAlong(pts, d);
  return Math.atan2(q[1] - pts[0][1], q[0] - pts[0][0]);
}
export function endHeading(pts, d = 15) {
  return startHeading([...pts].reverse(), d) + Math.PI;
}

/** Winkeldifferenz in Grad, links positiv, im Bereich (-180, 180]. */
export function turnAngle(from, to) {
  let a = ((to - from) / RAD) % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}
