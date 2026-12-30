// Kleine Geometriehelfer. Koordinaten in Metern, x nach Osten, y nach Norden.

export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function cumulative(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  return cum;
}

/** Punkt und Richtung auf einem Linienzug bei Bogenlänge s (auch außerhalb verlängert). */
export function pointAt(pts, cum, s) {
  let i = 1;
  while (i < pts.length - 1 && cum[i] < s) i++;
  const len = cum[i] - cum[i - 1] || 1e-9;
  const f = (s - cum[i - 1]) / len;
  const a = pts[i - 1], b = pts[i];
  return {
    x: a[0] + (b[0] - a[0]) * f,
    y: a[1] + (b[1] - a[1]) * f,
    angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
  };
}

export function clean(pts) {
  const out = [pts[0]];
  for (const p of pts.slice(1)) if (dist(out[out.length - 1], p) > 0.05) out.push(p);
  if (out.length < 2) out.push([pts[0][0] + 0.1, pts[0][1]]);
  return out;
}

/** Teilstück zwischen den Bogenlängen s0 und s1. */
export function slice(pts, s0, s1) {
  const cum = cumulative(pts);
  const at = (s) => { const p = pointAt(pts, cum, s); return [p.x, p.y]; };
  return clean([at(s0), ...pts.filter((_, i) => cum[i] > s0 && cum[i] < s1), at(s1)]);
}

/** Paralleler Linienzug, d Meter nach rechts versetzt (negativ = links). */
export function offsetRight(pts, d) {
  if (!d) return pts.map((p) => [...p]);
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dir = (u, v) => { const l = dist(u, v) || 1; return [(v[0] - u[0]) / l, (v[1] - u[1]) / l]; };
    const d1 = i ? dir(a, p) : dir(p, b);
    const d2 = i < pts.length - 1 ? dir(p, b) : d1;
    let nx = d1[1] + d2[1], ny = -(d1[0] + d2[0]);
    const l = Math.hypot(nx, ny) || 1;
    nx /= l; ny /= l;
    const k = Math.max(0.5, nx * d1[1] - ny * d1[0]); // Gehrung, begrenzt
    return [p[0] + (nx * d) / k, p[1] + (ny * d) / k];
  });
}

/** Weicher Bogen von a (Richtung ha) nach b (Richtung hb). */
export function curve(a, ha, b, hb) {
  const da = [Math.cos(ha), Math.sin(ha)], db = [Math.cos(hb), Math.sin(hb)];
  const cross = da[0] * db[1] - da[1] * db[0];
  const D = dist(a, b);
  let c1, c2;
  const t = cross ? ((b[0] - a[0]) * db[1] - (b[1] - a[1]) * db[0]) / cross : -1;
  const u = cross ? ((b[0] - a[0]) * da[1] - (b[1] - a[1]) * da[0]) / cross : 1;
  if (Math.abs(cross) > 0.2 && t > 0 && u < 0 && t < 3 * D) {
    const c = [a[0] + da[0] * t, a[1] + da[1] * t]; // quadratische Bézierkurve, als kubische geschrieben
    c1 = [a[0] + (c[0] - a[0]) * (2 / 3), a[1] + (c[1] - a[1]) * (2 / 3)];
    c2 = [b[0] + (c[0] - b[0]) * (2 / 3), b[1] + (c[1] - b[1]) * (2 / 3)];
  } else {
    c1 = [a[0] + (da[0] * D) / 3, a[1] + (da[1] * D) / 3];
    c2 = [b[0] - (db[0] * D) / 3, b[1] - (db[1] * D) / 3];
  }
  const n = Math.max(2, Math.ceil(D / 1.5)), pts = [];
  for (let i = 0; i <= n; i++) {
    const q = i / n, p = 1 - q;
    pts.push([0, 1].map((k) => p ** 3 * a[k] + 3 * p * p * q * c1[k] + 3 * p * q * q * c2[k] + q ** 3 * b[k]));
  }
  return clean(pts);
}

/** Winkeldifferenz b - a im Bereich (-pi, pi]; positiv = nach links. */
export function turnAngle(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Rundet die Ecken eines Linienzugs ab (Chaikin). Anfang und Ende bleiben. */
export function smooth(pts, rounds = 3) {
  for (let r = 0; r < rounds; r++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], mix = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (i > 0) out.push(mix(0.25));
      if (i < pts.length - 2) out.push(mix(0.75));
    }
    out.push(pts.at(-1));
    pts = out;
  }
  return clean(pts);
}

/** Engster Kurvenradius, gemessen über Bögen von etwa 6 m. */
export function minRadius(pts) {
  const cum = cumulative(pts), len = cum.at(-1), w = Math.min(6, len / 2);
  let max = 0;
  for (let s = 0.5; s + w < len; s += 1) max = Math.max(max, Math.abs(turnAngle(pointAt(pts, cum, s).angle, pointAt(pts, cum, s + w).angle)));
  return max ? w / max : Infinity;
}

/** Nächster Punkt auf einem Linienzug: Weglänge s bis dorthin und Abstand d. */
export function project(p, pts) {
  let best = { s: 0, d: dist(p, pts[0]) }, len = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], dx = pts[i][0] - a[0], dy = pts[i][1] - a[1], l = Math.hypot(dx, dy);
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (l * l || 1)));
    const d = dist(p, [a[0] + dx * t, a[1] + dy * t]);
    if (d < best.d) best = { s: len + l * t, d };
    len += l;
  }
  return best;
}

export const distToLine = (p, pts) => (pts.length ? project(p, pts).d : Infinity);
