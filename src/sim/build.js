// Bauen wie in Cities Skylines: Straßen zeichnen, anschließen und abreißen, Gleise neu verlegen, Tunnel und Brücken.
// Jede Funktion verändert die übergebene Netzdatei (und wo nötig das Szenario) direkt.
import { cumulative, dist, offsetRight, pointAt, project, slice } from './geometry.js';
import { defaultConnections, isJoint, movementKey } from './network.js';
import { LEVEL_HEIGHT, railLimits, railLine } from './rail.js';

const round = (p) => p.map((x) => Math.round(x * 100) / 100);
const lengthOf = (pts) => cumulative(pts).at(-1);
const edgeOf = (net, id) => net.edges.find((e) => e.id === id);
const nodeOf = (net, id) => net.nodes.find((n) => n.id === id);
const freeId = (taken, prefix) => { const ids = new Set(taken.map((x) => x.id)); let i = 1; while (ids.has(`${prefix}${i}`)) i++; return `${prefix}${i}`; };
export const MAX_GRADE = 8.5; // steilste Strecke der Stuttgarter Stadtbahn in Prozent
const RAMP = Math.ceil(LEVEL_HEIGHT / 0.07); // Rampenlänge bei 7 % Steigung
const TRACK_GAP = 1.6; // halber Abstand der beiden Gleise

// ---- Straßen ----

/** Straße samt Gegenrichtung am Punkt `at` teilen. Liefert den Knoten dort, am Straßenende den vorhandenen. */
export function splitRoad(net, scenario, edgeId, at) {
  const e = edgeOf(net, edgeId), s = project(at, e.geometry).s, len = lengthOf(e.geometry), margin = Math.min(8, len / 3);
  if (s < margin) return e.from;
  if (s > len - margin) return e.to;
  const p = pointAt(e.geometry, cumulative(e.geometry), s), id = freeId(net.nodes, 'x');
  net.nodes.push({ id, x: round([p.x])[0], y: round([p.y])[0], kind: 'passthrough', control: 'none', boundary: false, osmNodes: [], estimated: [] });
  const r = e.reverse && edgeOf(net, e.reverse);
  /** Das Stück bis zum neuen Knoten bekommt eine neue ID, das Ende mit seinen Abbiegespuren behält die alte. */
  const cut = (x) => {
    const at = project([p.x, p.y], x.geometry).s, whole = x.geometry, total = lengthOf(whole);
    const first = { ...structuredClone(x), id: freeId(net.edges, `${x.id}_`), to: id, laneTurns: null, approach: 'none', geometry: slice(whole, 0, at).map(round) };
    delete first.noConnections;
    Object.assign(x, { from: id, geometry: slice(whole, at, total).map(round) });
    for (const y of [first, x]) y.length = round([lengthOf(y.geometry)])[0];
    net.edges.push(first);
    for (const c of net.connections ?? []) if (c.to === x.id) { c.to = first.id; c.id = `${c.from}#${c.fromLane}>${c.to}#${c.toLane}`; }
    for (const f of scenario?.signals?.[first.from]?.phases ?? []) f.movements = f.movements.map((m) => { const [a, b] = m.split('>'); return b === x.id ? movementKey(a, first.id) : m; });
    return first;
  };
  const e1 = cut(e), r1 = r ? cut(r) : null;
  if (r) { e1.reverse = r.id; r.reverse = e1.id; e.reverse = r1.id; r1.reverse = e.id; }
  return id;
}

/** Neue Straßen an einem Knoten anschließen: Abbiegen, Vorfahrt und Ampel ergänzen. */
function connect(net, scenario, nodeId, fresh) {
  const node = nodeOf(net, nodeId), inc = net.edges.filter((e) => e.to === nodeId), old = inc.filter((e) => !fresh.has(e.id));
  for (const f of old) {
    if (!f.noConnections && !(net.connections ?? []).some((c) => c.from === f.id)) continue; // wird ohnehin automatisch gebildet
    net.connections.push(...defaultConnections(net, nodeId, [f.id]).filter((c) => fresh.has(c.to)));
    delete f.noConnections;
  }
  if (node.kind === 'end' && old.length) node.kind = 'passthrough';
  if (isJoint(net, nodeId) && node.control !== 'signal') return;
  const incoming = inc.filter((e) => fresh.has(e.id));
  if (node.kind !== 'end') node.kind = 'junction';
  if (node.control === 'signal') {
    for (const e of incoming) e.approach = 'signal';
    const p = scenario?.signals?.[nodeId];
    if (!p) return;
    if (p.estimated) { delete scenario.signals[nodeId]; return; } // neu schätzen
    for (const e of net.edges.filter((x) => x.from === nodeId && fresh.has(x.id))) for (const f of old) {
      if (!net.connections.some((c) => c.from === f.id && c.to === e.id)) continue;
      for (const ph of p.phases) if (ph.movements.some((m) => m.startsWith(`${f.id}>`))) ph.movements.push(movementKey(f.id, e.id));
    }
    for (const e of incoming) p.phases.push({ name: e.name || 'Neue Straße', green: 12, movements: [...new Set(defaultConnections(net, nodeId, [e.id]).map((c) => movementKey(c.from, c.to)))] });
  } else if (node.control === 'right_before_left') for (const e of incoming) e.approach = 'right_before_left';
  else {
    // Wer schon da war, behält die Vorfahrt.
    const first = node.control !== 'priority';
    node.control = 'priority';
    for (const e of incoming) e.approach = old.length ? 'yield' : 'priority';
    if (first) for (const e of old) e.approach = 'priority';
  }
}

/** Schnittpunkt zweier Strecken als Anteil auf der ersten oder null. */
function hit(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], k = rx * sy - ry * sx;
  if (Math.abs(k) < 1e-9) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / k, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / k;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * Straße bauen. points: [{ at: [x, y], snap: { type: 'node' | 'edge', id } | null }].
 * Ebenerdige Straßen bekommen an jeder gekreuzten Straße eine Kreuzung, Tunnel und Brücken nur an den Enden.
 */
export function addRoad(net, scenario, points, { lanes = 1, oneway = false, speedKmh = 50, level = 0, name = '' } = {}) {
  points = points.filter((p, i) => !i || dist(points[i - 1].at, p.at) > 1);
  if (points.length < 2) throw new Error('Eine Straße braucht mindestens zwei Punkte.');
  net.connections ??= [];
  const line = points.map((p) => p.at), cum = cumulative(line), stops = [];
  const before = new Set(net.nodes.map((n) => n.id));
  const snapTo = (p) => {
    if (p.snap?.type === 'node' && nodeOf(net, p.snap.id)) return p.snap.id;
    if (p.snap?.type !== 'edge') return null;
    // Die Straße kann inzwischen geteilt sein: das nächstliegende Stück suchen.
    const e = net.edges.filter((x) => (x.level ?? 0) === 0 || x.id === p.snap.id).map((x) => ({ x, d: project(p.at, x.geometry).d })).sort((a, b) => a.d - b.d)[0];
    return splitRoad(net, scenario, e.x.id, p.at);
  };
  points.forEach((p, i) => { const id = snapTo(p); if (id) stops.push({ s: cum[i], id, at: p.at }); });
  if (level === 0) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], found = [];
    for (const e of net.edges) {
      if (e.level || (e.reverse && e.reverse < e.id)) continue;
      for (let j = 1; j < e.geometry.length; j++) {
        const t = hit(a, b, e.geometry[j - 1], e.geometry[j]);
        if (t !== null) found.push({ s: cum[i - 1] + t * dist(a, b), at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] });
      }
    }
    for (const f of found.sort((x, y) => x.s - y.s)) {
      if (stops.some((x) => Math.abs(x.s - f.s) < 10)) continue;
      const near = net.edges.filter((e) => !e.level).map((e) => ({ e, d: project(f.at, e.geometry).d })).sort((x, y) => x.d - y.d)[0];
      stops.push({ s: f.s, id: splitRoad(net, scenario, near.e.id, f.at), at: f.at });
    }
  }
  const total = cum.at(-1), ends = [];
  const loose = (s, at) => {
    if (stops.some((x) => Math.abs(x.s - s) < 1)) return;
    const id = freeId(net.nodes, 'x');
    net.nodes.push({ id, x: round(at)[0], y: round(at)[1], kind: 'end', control: 'none', boundary: false, osmNodes: [], estimated: [] });
    stops.push({ s, id, at }); ends.push(id);
  };
  loose(0, line[0]); loose(total, line.at(-1));
  stops.sort((a, b) => a.s - b.s);
  const chain = stops.filter((x, i) => !i || x.id !== stops[i - 1].id);
  if (chain.length < 2) throw new Error('Anfang und Ende liegen an derselben Kreuzung.');
  /** Wo die neue Straße an einen zusammengefassten Knoten anschließt: am nächsten dort endenden Straßenpunkt. */
  const anchor = (x, toward) => {
    const n = nodeOf(net, x.id), all = net.edges.flatMap((e) => [...(e.to === x.id ? [e.geometry.at(-1)] : []), ...(e.from === x.id ? [e.geometry[0]] : [])]);
    const spread = all.some((p) => all.some((q) => dist(p, q) > 4));
    return spread ? all.sort((p, q) => dist(p, x.at) + dist(p, toward) * 0.1 - dist(q, x.at) - dist(q, toward) * 0.1)[0] : [n.x, n.y];
  };
  const made = [], fresh = new Set();
  const plan = chain.slice(1).map((b, i) => {
    const a = chain[i], mid = slice(line, a.s, b.s).slice(1, -1).filter((p) => dist(p, a.at) > 2 && dist(p, b.at) > 2);
    return { a, b, g: [anchor(a, mid[0] ?? b.at), ...mid, anchor(b, mid.at(-1) ?? a.at)].map(round) };
  });
  for (const { a, b, g } of plan) {
    if (lengthOf(g) < 3) continue;
    const base = { name, highway: lanes > 1 ? 'secondary' : 'tertiary', rank: lanes > 1 ? 5 : 4, lanes, laneAccess: Array(lanes).fill('all'), laneTurns: null, speedKmh, length: round([lengthOf(g)])[0], approach: 'none', reverse: null, osmWays: [], estimated: [], built: true, ...(level ? { level } : {}) };
    const e = { ...structuredClone(base), id: freeId(net.edges, 'b'), from: a.id, to: b.id, geometry: g };
    net.edges.push(e); made.push(e.id); fresh.add(e.id);
    if (oneway) continue;
    const r = { ...structuredClone(base), id: freeId(net.edges, 'b'), from: b.id, to: a.id, geometry: [...g].reverse(), reverse: e.id };
    e.reverse = r.id;
    net.edges.push(r); fresh.add(r.id);
  }
  if (!made.length) throw new Error('Die Straße ist zu kurz.');
  for (const id of new Set(chain.map((x) => x.id))) connect(net, scenario, id, fresh);
  if (scenario?.demand) for (const id of ends) { scenario.demand.origins[id] = 0; scenario.demand.destinations[id] = 0; }
  return { edges: made, ends, nodes: net.nodes.filter((n) => !before.has(n.id)).map((n) => n.id) };
}

/** Straße samt Gegenrichtung abreißen. Übrig bleibende Stummel erzeugen keinen eigenen Verkehr. */
export function removeRoad(net, scenario, edgeId) {
  const e = edgeOf(net, edgeId), ids = new Set([e.id, e.reverse].filter(Boolean)), at = [e.from, e.to];
  net.edges = net.edges.filter((x) => !ids.has(x.id));
  if (!net.edges.length) throw new Error('Die letzte Straße kann nicht weg.');
  const had = new Set((net.connections ?? []).map((c) => c.from));
  net.connections = (net.connections ?? []).filter((c) => !ids.has(c.from) && !ids.has(c.to));
  const has = new Set(net.connections.map((c) => c.from));
  for (const id of at) {
    const node = nodeOf(net, id), inc = net.edges.filter((x) => x.to === id), out = net.edges.filter((x) => x.from === id);
    if (!inc.length && !out.length) {
      net.nodes = net.nodes.filter((n) => n.id !== id);
      net.signals = (net.signals ?? []).filter((s) => s.node !== id);
      continue;
    }
    // Zufahrten, denen alle erlaubten Ziele fehlen, dürfen in jede verbliebene Richtung.
    for (const x of inc) if (had.has(x.id) && !has.has(x.id)) net.connections.push(...defaultConnections(net, id, [x.id]));
    const near = new Set([...inc.map((x) => x.from), ...out.map((x) => x.to)]);
    if (near.size > 2 || node.boundary) continue;
    if (near.size === 1) {
      node.kind = 'end';
      if (scenario?.demand) { scenario.demand.origins[id] = 0; scenario.demand.destinations[id] = 0; }
    } else if (node.control !== 'signal') node.kind = 'passthrough';
    if (near.size === 1 || node.control !== 'signal') {
      node.control = 'none';
      net.signals = (net.signals ?? []).filter((s) => s.node !== id);
      for (const x of inc) x.approach = 'none';
    }
  }
}

/** Ganze Straße zwischen zwei Knoten in den Tunnel (-1), auf eine Brücke (1) oder zurück auf 0 legen. */
export function setRoadLevel(net, edgeId, level) {
  const e = edgeOf(net, edgeId);
  for (const x of [e, e.reverse && edgeOf(net, e.reverse)]) if (x) { if (level) x.level = level; else delete x.level; }
}

// ---- Gleise ----

const railOf = (net, id) => net.rails.find((r) => r.id === id);
/** Gleis und Gegengleis. */
export const railPair = (net, id) => { const r = railOf(net, id); return [r, r?.partner && railOf(net, r.partner)].filter(Boolean); };
const heights = (r) => (r.z ??= r.geometry.map(() => 0));

/** Nächstes Gleis zu einem Punkt: { id, s, d, at } oder null. */
export function nearestRail(net, p, max = Infinity) {
  let best = null;
  for (const r of net.rails ?? []) { const q = project(p, r.geometry); if (q.d <= max && (!best || q.d < best.d)) best = { id: r.id, ...q }; }
  if (best) { const g = railOf(net, best.id).geometry, x = pointAt(g, cumulative(g), best.s); best.at = [x.x, x.y]; }
  return best;
}

/** Haltestellen auf das geänderte Gleis zurückholen. */
function keepStops(r) {
  for (const st of r.stops ?? []) {
    const q = project([st.x, st.y], r.geometry);
    if (q.d < 0.5) continue;
    const p = pointAt(r.geometry, cumulative(r.geometry), q.s);
    [st.x, st.y] = round([p.x, p.y]);
  }
}
const heightOn = (r, s) => {
  const cum = cumulative(r.geometry), z = heights(r);
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  return z[i - 1] + (z[i] - z[i - 1]) * Math.max(0, Math.min(1, (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
};
/** Punkt auf dem Gleis bei s einfügen, falls dort keiner liegt. Liefert den Index. */
function pointOn(r, s) {
  const cum = cumulative(r.geometry), near = cum.findIndex((c) => Math.abs(c - s) < 1);
  if (near >= 0) return near;
  const i = cum.findIndex((c) => c > s), p = pointAt(r.geometry, cum, s), z = heightOn(r, s);
  r.geometry.splice(i, 0, round([p.x, p.y])); r.z.splice(i, 0, z);
  return i;
}

/**
 * Strecke neu verlegen. points: Achse [[x, y], ...], levels: Höhe je Punkt.
 * Liegen beide Enden auf derselben Strecke, ersetzt die Achse das Stück dazwischen. Liegt nur ein Ende darauf, endet die Strecke neu.
 * Liegt keines darauf, entsteht eine neue zweigleisige Strecke.
 */
export function layRail(net, points, levels = [], { snap = 15, name = 'Neue Strecke' } = {}) {
  const keep = points.map((_, i) => !i || dist(points[i - 1], points[i]) > 2);
  levels = points.map((_, i) => levels[i] ?? 0).filter((_, i) => keep[i]); points = points.filter((_, i) => keep[i]);
  if (points.length < 2 || lengthOf(points) < 20) throw new Error('Die neue Strecke ist zu kurz.');
  net.rails ??= [];
  const a = nearestRail(net, points[0], snap), b = nearestRail(net, points.at(-1), snap);
  const base = a ?? b;
  if (!base) {
    const made = [1, -1].map((side) => {
      const axis = side > 0 ? points : [...points].reverse(), z = side > 0 ? levels : [...levels].reverse();
      const r = { id: freeId(net.rails, 'neu'), name, lines: [], geometry: offsetRight(axis, TRACK_GAP).map(round), z: [...z], speedKmh: 40, partner: null, stops: [], osmWays: [], estimated: ['speedKmh'], edited: true };
      net.rails.push(r);
      return r;
    });
    made[0].partner = made[1].id; made[1].partner = made[0].id;
    return made.map((r) => r.id);
  }
  const pair = railPair(net, base.id);
  if (a && b && !pair.some((r) => r.id === a.id) !== !pair.some((r) => r.id === b.id)) throw new Error('Anfang und Ende liegen auf verschiedenen Strecken.');
  const jobs = pair.map((r) => {
    const len = lengthOf(r.geometry);
    let s0 = a && project(points[0], r.geometry).s, s1 = b && project(points.at(-1), r.geometry).s;
    if (a && b && Math.abs(s0 - s1) < 10) throw new Error('Anfang und Ende liegen zu dicht beieinander.');
    // Freies Ende: das nähere Streckenende wird aufgegeben.
    const closer = (p) => (dist(p, r.geometry[0]) < dist(p, r.geometry.at(-1)) ? 0 : len);
    if (!a) s0 = closer(points[0]);
    if (!b) s1 = closer(points.at(-1));
    return { r, s0, s1, len };
  });
  for (const { r, s0, s1, len } of jobs) {
    const along = s0 < s1, from = Math.min(s0, s1), to = Math.max(s0, s1), cum = cumulative(r.geometry);
    const axis = along ? points : [...points].reverse(), z = along ? levels : [...levels].reverse();
    const shifted = offsetRight(axis, pair.length > 1 ? TRACK_GAP : 0), startOn = along ? !!a : !!b, endOn = along ? !!b : !!a;
    const at = (s) => { const p = pointAt(r.geometry, cum, s); return [p.x, p.y]; };
    const g = [], h = [], put = (p, q) => { g.push(round(p)); h.push(q); };
    if (startOn) { r.geometry.forEach((p, i) => { if (cum[i] < from - 2) put(p, heights(r)[i]); }); put(at(from), heightOn(r, from)); }
    shifted.forEach((p, i) => { if (!(startOn && i === 0) && !(endOn && i === shifted.length - 1)) put(p, z[i]); });
    if (endOn) { put(at(to), heightOn(r, to)); r.geometry.forEach((p, i) => { if (cum[i] > to + 2) put(p, heights(r)[i]); }); }
    if (!startOn || !endOn) r.stops = (r.stops ?? []).filter((st) => { const s = project([st.x, st.y], r.geometry).s; return startOn ? s <= from + 5 || to < len - 1 : s >= to - 5 || from > 1; });
    Object.assign(r, { geometry: g, z: h, edited: true });
    keepStops(r);
  }
  return pair.map((r) => r.id);
}

/** Punkt des Gleises weich verschieben: Nachbarpunkte und das Gegengleis gehen mit, je näher, desto mehr. */
export function moveRail(net, id, index, to, { both = true } = {}) {
  const r = railOf(net, id), old = r.geometry[index], d = [to[0] - old[0], to[1] - old[1]], reach = Math.max(40, Math.hypot(...d) * 3);
  for (const t of both ? railPair(net, id) : [r]) {
    heights(t);
    const q = project(old, t.geometry);
    if (q.d > 25) continue;
    const s = cumulative(t.geometry)[pointOn(t, q.s)], cum = cumulative(t.geometry);
    t.geometry = t.geometry.map((p, i) => { const x = Math.abs(cum[i] - s) / reach, w = x < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * x) : 0; return round([p[0] + d[0] * w, p[1] + d[1] * w]); });
    t.edited = true;
    keepStops(t);
  }
}

/** Abschnitt zwischen zwei Punkten in den Tunnel, auf eine Brücke oder zurück auf Straßenhöhe legen. Rampen kommen außen dazu. */
export function setRailLevel(net, id, p, q, level) {
  for (const r of railPair(net, id)) {
    heights(r);
    const len = lengthOf(r.geometry), [from, to] = [project(p, r.geometry).s, project(q, r.geometry).s].sort((x, y) => x - y);
    if (to - from < 5) throw new Error('Anfang und Ende liegen zu dicht beieinander.');
    const z0 = heightOn(r, Math.max(0, from - RAMP)), z1 = heightOn(r, Math.min(len, to + RAMP));
    // Zurück auf Straßenhöhe endet der Abschnitt genau dort. Sonst bleibt außen eine Rampe.
    const marks = [Math.max(0, from - RAMP * Math.abs(level - z0)), from, to, Math.min(len, to + RAMP * Math.abs(level - z1))];
    for (const s of marks) pointOn(r, s);
    const cum = cumulative(r.geometry);
    r.z = r.z.map((z, i) => {
      const s = cum[i];
      if (s >= from - 1 && s <= to + 1) return level;
      if (s > marks[0] && s < from) return z0 + ((level - z0) * (s - marks[0])) / (from - marks[0]);
      if (s > to && s < marks[3]) return level + ((z1 - level) * (s - to)) / (marks[3] - to);
      return z;
    });
    r.edited = true;
  }
}

/** Haltestelle auf ihrem Gleis an die Stelle verschieben, die `to` am nächsten liegt. */
export function moveStop(net, trackId, stopId, to) {
  const r = railOf(net, trackId), st = r.stops.find((s) => s.id === stopId), cum = cumulative(r.geometry), p = pointAt(r.geometry, cum, project(to, r.geometry).s);
  [st.x, st.y] = round([p.x, p.y]);
  r.edited = true;
}
export function addStop(net, trackId, at, name = 'Neue Haltestelle') {
  for (const r of railPair(net, trackId)) {
    const p = pointAt(r.geometry, cumulative(r.geometry), project(at, r.geometry).s);
    (r.stops ??= []).push({ id: freeId(net.rails.flatMap((x) => x.stops ?? []), 'halt'), name, x: round([p.x])[0], y: round([p.y])[0] });
    r.edited = true;
  }
}
export function removeStop(net, trackId, stopId) { const r = railOf(net, trackId); r.stops = r.stops.filter((s) => s.id !== stopId); r.edited = true; }

/** Strecke mit beiden Richtungen entfernen. */
export function removeRail(net, id) { const gone = new Set(railPair(net, id).map((r) => r.id)); net.rails = net.rails.filter((r) => !gone.has(r.id)); }

/** Was an den bearbeiteten Gleisen so nicht baubar oder auffällig ist. */
export function railWarnings(rt, id) {
  const t = rt.tracks.get(id), out = [];
  if (!t?.edited) return out;
  const { radius, grade } = railLimits(railLine(t.geometry, t.z));
  if (radius < 25) out.push(`Sehr enge Kurve: Radius ${Math.round(radius)} m. Der Zug bremst dort stark.`);
  if (grade > MAX_GRADE + 0.5) out.push(`Zu steil: ${Math.round(grade)} % Steigung. Mehr als ${String(MAX_GRADE).replace('.', ',')} % fährt die Stadtbahn in Stuttgart nirgends. Die Rampe muss länger werden.`);
  for (const s of rt.sites) if (s.zones.some((z) => z.track.id === id && z.ramp)) out.push(`Die Rampe kreuzt ${s.name}. Dort müsste die Straße gesperrt oder verlegt werden. Die Simulation behandelt die Stelle wie einen Bahnübergang.`);
  return out;
}
