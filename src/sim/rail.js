// Stadtbahn: Gleise mit Fahrplan und ihre Querungen mit dem Straßennetz.
// Ein Gleis ist eine Linie in Fahrtrichtung mit Höhe je Punkt: 0 ebenerdig, -1 Tunnel, 1 Brücke, dazwischen Rampe.
import { dist, pointAt, project, turnAngle } from './geometry.js';

export const LEVEL_HEIGHT = 6; // Höhenunterschied zwischen Straße und Tunnel oder Brücke in m
export const TRAIN_WIDTH = 2.65;
const CLEAR = 0.8; // ab diesem Höhenanteil passt der Verkehr unter oder über dem Gleis durch
const ACCEL = 1, SIDE_ACCEL = 0.8, STEP = 1;
const NEAR = 2.6; // halbe Breite von Zug und Auto mit etwas Sicherheitsabstand

/** Ecken abrunden (Chaikin), die Höhe läuft mit. */
function smooth3(pts, rounds = 2) {
  for (let r = 0; r < rounds; r++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const mix = (t) => pts[i].map((v, k) => v + (pts[i + 1][k] - v) * t);
      if (i > 0) out.push(mix(0.25));
      if (i < pts.length - 2) out.push(mix(0.75));
    }
    out.push(pts.at(-1));
    pts = out;
  }
  return pts;
}

/** Glatte Gleislinie mit Weglängen und Höhen. */
export function railLine(geometry, z = []) {
  const raw = geometry.map((p, i) => [p[0], p[1], z[i] ?? 0]).filter((p, i, a) => !i || dist(a[i - 1], p) > 0.05);
  if (raw.length < 2) raw.push([raw[0][0] + 0.1, raw[0][1], raw[0][2]]);
  const pts = smooth3(raw), cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  return { pts, cum, len: cum.at(-1) };
}
export function heightAt(line, s) {
  const { pts, cum } = line;
  let i = 1;
  while (i < pts.length - 1 && cum[i] < s) i++;
  const f = Math.max(0, Math.min(1, (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
  return pts[i - 1][2] + (pts[i][2] - pts[i - 1][2]) * f;
}
/** Kurvenradius bei s, gemessen über 16 m. */
const radiusAt = (line, s) => {
  const a = Math.max(0.1, s - 8), b = Math.min(line.len - 0.1, s + 8);
  const turn = Math.abs(turnAngle(pointAt(line.pts, line.cum, a).angle, pointAt(line.pts, line.cum, b).angle));
  return turn > 0.01 ? (b - a) / turn : Infinity;
};
/** Engster Radius und größte Steigung in Prozent. */
export function railLimits(line) {
  let radius = Infinity, grade = 0;
  for (let s = 0; s < line.len; s += 3) {
    radius = Math.min(radius, radiusAt(line, s));
    grade = Math.max(grade, (Math.abs(heightAt(line, Math.min(line.len, s + 10)) - heightAt(line, s)) * LEVEL_HEIGHT * 100) / Math.min(10, Math.max(1, line.len - s)));
  }
  return { radius, grade };
}

/** Fahrplan eines ungestörten Zuges: Zeit und Ort der Zugspitze. */
function timetable(line, speed, stops, trainLength, dwell) {
  const n = Math.ceil(line.len / STEP), ds = line.len / n, v = [];
  for (let i = 0; i <= n; i++) v.push(Math.max(3, Math.min(speed, Math.sqrt(SIDE_ACCEL * radiusAt(line, i * ds)))));
  const halts = new Map(); // Index der Zugspitze beim Halt
  for (const st of stops) halts.set(Math.max(1, Math.min(n, Math.round(Math.min(line.len, st.s + trainLength / 2) / ds))), st);
  for (const i of halts.keys()) v[i] = 0;
  for (let i = 1; i <= n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] ** 2 + 2 * ACCEL * ds));
  for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * ACCEL * ds));
  const knots = [[0, 0]];
  let t = 0;
  for (let i = 1; i <= n; i++) {
    t += (2 * ds) / Math.max(0.2, v[i - 1] + v[i]);
    knots.push([t, i * ds]);
    if (halts.has(i)) { t += halts.get(i).dwell ?? dwell; knots.push([t, i * ds]); }
  }
  t += trainLength / Math.max(5, v[n]); // ausfahren, bis auch das Zugende weg ist
  knots.push([t, line.len + trainLength]);
  return knots;
}
/** Wert der Spalte `to` an der Stelle x der Spalte `from`. last: bei Halten der späteste Zeitpunkt. */
function lookup(knots, x, from, last = false) {
  let lo = 0, hi = knots.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (last ? knots[m][from] <= x : knots[m][from] < x) lo = m; else hi = m; }
  const a = knots[lo], b = knots[hi], w = b[from] - a[from];
  return a[1 - from] + (b[1 - from] - a[1 - from]) * (w > 1e-9 ? Math.max(0, Math.min(1, (x - a[from]) / w)) : last ? 1 : 0);
}

/** Gleise und Querungen ins Laufzeitmodell einbauen. */
export function compileRails(net, edges, conns) {
  const tracks = new Map(), paths = [...[...edges.values()].flatMap((e) => e.lanes), ...conns.values()];
  for (const p of paths) p.rails = [];
  for (const r of net.rails ?? []) {
    const line = railLine(r.geometry, r.z);
    const stops = (r.stops ?? []).map((s) => ({ ...s, ...project([s.x, s.y], line.pts) })).sort((a, b) => a.s - b.s);
    const t = { ...r, ...line, stops, zones: [], sig: JSON.stringify([r.geometry, r.z, r.stops, r.speedKmh]) };
    tracks.set(r.id, t);
    const cells = new Map(), C = 8, key = (x, y) => `${Math.floor(x / C)},${Math.floor(y / C)}`;
    const samples = Array.from({ length: Math.ceil(t.len) + 1 }, (_, i) => { const s = Math.min(t.len, i), p = pointAt(t.pts, t.cum, s); return { s, x: p.x, y: p.y, a: p.angle, z: heightAt(t, s) }; });
    for (const q of samples) for (const dx of [-C, 0, C]) for (const dy of [-C, 0, C]) { const k = key(q.x + dx, q.y + dy); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(q); }
    for (const p of paths) crossings(t, p, (x, y) => cells.get(key(x, y)));
  }
  for (const p of paths) p.rails.sort((a, b) => a.in - b.in);
  return { tracks, sites: groupSites([...tracks.values()].flatMap((t) => t.zones)) };
}

export const levelOf = (p) => (p.kind === 'lane' ? p.edge.level ?? 0 : (p.fromEdge.level ?? 0) === (p.toEdge.level ?? 0) ? p.fromEdge.level ?? 0 : 0);

function crossings(t, p, near) {
  const n = Math.max(1, Math.ceil(p.len)), level = levelOf(p);
  let zone = null, side = 0;
  const close = () => {
    if (zone && (zone.crosses || zone.min < 1.2)) {
      const { crosses, min, ...z } = zone, m = pointAt(p.pts, p.cum, (z.in + z.out) / 2);
      const made = { ...z, track: t, path: p, x: m.x, y: m.y, long: z.out - z.in > 25, closed: false, since: -Infinity };
      p.rails.push(made); t.zones.push(made);
    }
    zone = null;
  };
  for (let i = 0; i <= n; i++) {
    const s = (p.len * i) / n, q = pointAt(p.pts, p.cum, s);
    let best = null, bd = NEAR;
    for (const c of near(q.x, q.y) ?? []) { const d = Math.hypot(c.x - q.x, c.y - q.y); if (d < bd) { bd = d; best = c; } }
    if (!best || Math.abs(best.z - level) >= CLEAR) { close(); side = 0; continue; }
    const now = Math.sign((q.x - best.x) * -Math.sin(best.a) + (q.y - best.y) * Math.cos(best.a));
    zone ??= { in: s, out: s, tin: best.s, tout: best.s, first: best.s, last: best.s, min: bd, crosses: false, ramp: false };
    if (side && now && now !== side) zone.crosses = true;
    if (now) side = now;
    zone.out = s; zone.last = best.s; zone.min = Math.min(zone.min, bd);
    zone.tin = Math.min(zone.tin, best.s); zone.tout = Math.max(zone.tout, best.s);
    if (Math.abs(best.z - level) > 0.05) zone.ramp = true;
  }
  close();
}

/** Querungen, die dicht beieinander liegen, zu einer Stelle zusammenfassen. */
function groupSites(zones) {
  const sites = [];
  for (const z of zones) {
    const hit = sites.filter((s) => s.zones.some((o) => Math.hypot(o.x - z.x, o.y - z.y) < 18));
    const site = hit[0] ?? { zones: [] };
    for (const h of hit.slice(1)) { site.zones.push(...h.zones); sites.splice(sites.indexOf(h), 1); }
    site.zones.push(z);
    if (!hit.length) sites.push(site);
  }
  for (const s of sites) {
    const names = new Map();
    for (const z of s.zones) for (const e of z.path.kind === 'lane' ? [z.path.edge] : [z.path.fromEdge, z.path.toEdge]) if (e.name) names.set(e.name, (names.get(e.name) ?? 0) + (e.rank ?? 1) + 1);
    s.name = [...names].sort((a, b) => b[1] - a[1]).slice(0, 2).map((x) => x[0]).join(' / ') || 'Straße ohne Namen';
    s.x = s.zones.reduce((a, z) => a + z.x, 0) / s.zones.length; s.y = s.zones.reduce((a, z) => a + z.y, 0) / s.zones.length;
    s.ramp = s.zones.some((z) => z.ramp);
    s.id = `${Math.round(s.x)},${Math.round(s.y)}`;
  }
  return sites.sort((a, b) => b.zones.length - a.zones.length);
}

/** Vollständige Bahneinstellungen für dieses Netz. Alle Vorgaben sind Annahmen. */
export function completeRail(rails, given = {}) {
  const r = { trainLength: 40, dwell: 25, lead: 15, estimated: true, ...given, tracks: {} };
  (rails ?? []).forEach((t, i) => {
    const old = given.tracks?.[t.id], headway = old?.headway ?? t.headway ?? 600;
    r.tracks[t.id] = { headway, offset: old?.offset ?? Math.round((i % 2 ? 0.45 : 0) * headway) };
  });
  return r;
}

/** Fährt die Züge und sperrt die Querungen. */
export class RailTraffic {
  constructor() { this.trains = []; this.tables = new Map(); }

  load(rt, settings, time) {
    const old = this.tables;
    this.rt = rt; this.settings = settings; this.tables = new Map();
    for (const t of rt.tracks.values()) {
      const own = settings.tracks[t.id];
      const key = `${t.sig}|${settings.trainLength}|${settings.dwell}|${own.headway}|${own.offset}`, before = old.get(t.id);
      const same = before?.key === key;
      const knots = same ? before.knots : timetable(t, t.speedKmh / 3.6, t.stops, settings.trainLength, settings.dwell);
      this.tables.set(t.id, { key, knots, next: same ? before.next : this.populate(t, knots, own, time) });
      for (const tr of this.trains) if (same && tr.track.id === t.id) tr.track = t;
    }
    this.trains = this.trains.filter((tr) => rt.tracks.get(tr.track.id) === tr.track);
    this.gates(time);
  }

  /** Züge einsetzen, die laut Takt gerade unterwegs wären. Liefert die Zeit der nächsten Einfahrt. */
  populate(t, knots, { headway, offset }, time) {
    this.trains = this.trains.filter((x) => x.track.id !== t.id);
    if (!(headway > 0)) return Infinity;
    const next = offset + Math.ceil((time - offset) / headway) * headway;
    for (let at = next - headway; time - at < knots.at(-1)[0]; at -= headway) this.trains.push({ track: t, tau: time - at, s: lookup(knots, time - at, 0), held: 0, delay: 0 });
    return next;
  }

  /** Querungen schließen, sobald ein Zug in weniger als `lead` Sekunden da ist, und öffnen, wenn er durch ist. */
  gates(time) {
    const L = this.settings.trainLength;
    for (const t of this.rt.tracks.values()) {
      const { knots } = this.tables.get(t.id), mine = this.trains.filter((x) => x.track === t);
      for (const z of t.zones) {
        z.train = mine.find((x) => x.s - L <= z.tout + 1 && (x.s >= z.tin - 1 || lookup(knots, z.tin, 1) - x.tau < this.settings.lead)) ?? null;
        const closed = !!z.train;
        if (closed && !z.closed) z.since = time;
        z.closed = closed;
      }
    }
  }

  /** Freie Strecke vor dem Zug: bis zum vorausfahrenden Zug oder zu einem Auto auf dem Gleis. */
  free(tr) {
    const L = this.settings.trainLength;
    let gap = Infinity;
    for (const o of this.trains) if (o !== tr && o.track === tr.track && o.s > tr.s) gap = Math.min(gap, o.s - L - tr.s - 10);
    for (const z of tr.track.zones) {
      if (z.tout < tr.s - 1 || z.tin > tr.s + 60) continue;
      const along = z.long && z.last > z.first; // Straße und Gleis laufen gemeinsam: Zug folgt dem Auto
      if (!along && z.tin < tr.s - 1) continue;
      for (const o of z.path.occ) {
        const tail = o.s - o.v.length;
        if (o.s <= z.in || tail >= z.out) continue;
        const at = along ? z.first + ((tail - z.in) / (z.out - z.in)) * (z.last - z.first) : z.tin;
        if (!along || at > tr.s - 1) gap = Math.min(gap, at - tr.s);
      }
    }
    return gap;
  }

  step(dt, time, metrics) {
    for (const t of this.rt.tracks.values()) {
      const tab = this.tables.get(t.id), { headway } = this.settings.tracks[t.id];
      if (time >= tab.next) { this.trains.push({ track: t, tau: 0, s: 0, held: 0, delay: 0 }); tab.next += headway; }
    }
    const gone = [];
    for (const tr of this.trains) {
      const { knots } = this.tables.get(tr.track.id);
      const rate = Math.max(0, Math.min(1, (this.free(tr) - 2) / 25));
      const s0 = tr.s;
      tr.tau += dt * rate; tr.s = lookup(knots, tr.tau, 0);
      tr.held = rate < 0.1 ? tr.held + dt : 0;
      tr.delay += dt * (1 - rate);
      tr.speed = (tr.s - s0) / dt;
      if (tr.tau >= knots.at(-1)[0]) { gone.push(tr); metrics.train(tr.track.id, tr.tau + tr.delay, tr.delay); }
    }
    if (gone.length) this.trains = this.trains.filter((x) => !gone.includes(x));
    this.gates(time);
    for (const site of this.rt.sites) metrics.site(site, site.zones.some((z) => z.closed), dt);
  }

  /** Fahrzeit eines ungestörten Zuges durch den Ausschnitt in Sekunden. */
  runTime(id) { return this.tables.get(id).knots.at(-1)[0]; }
}
