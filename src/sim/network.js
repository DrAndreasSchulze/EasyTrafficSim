// Übersetzt eine Netzdatei (Format "easytrafficsim-network" v1) in das Laufzeitmodell der Simulation.
// Das ist die einzige Stelle, die das Dateiformat kennt.
import { clean, cumulative, curve, dist, distToLine, minRadius, offsetRight, pointAt, project, slice, smooth, turnAngle } from './geometry.js';
import { compileRails } from './rail.js';

export const LANE_WIDTH = 3.25;
const CONFLICT_DISTANCE = 2.1;

export const movementKey = (from, to) => `${from}>${to}`;

function headings(edge) {
  const g = edge.geometry, n = g.length;
  return {
    start: Math.atan2(g[1][1] - g[0][1], g[1][0] - g[0][0]),
    end: Math.atan2(g[n - 1][1] - g[n - 2][1], g[n - 1][0] - g[n - 2][0]),
  };
}

export function turnOf(from, to) {
  const a = turnAngle(headings(from).end, headings(to).start);
  if (Math.abs(a) < Math.PI / 5) return 'through';
  if (Math.abs(a) > Math.PI * 0.9) return 'uturn';
  return a > 0 ? 'left' : 'right';
}

/** Plausible Spurzuordnung für einen Knoten, wenn keine vorgegeben ist. */
export function defaultConnections(net, nodeId, onlyFrom = null) {
  const inc = net.edges.filter((e) => e.to === nodeId && (!onlyFrom || onlyFrom.includes(e.id)));
  const out = net.edges.filter((e) => e.from === nodeId);
  const joint = isJoint(net, nodeId);
  const list = [];
  const add = (f, fl, t, tl, turn) => list.push({
    id: `${f.id}#${fl}>${t.id}#${tl}`, from: f.id, fromLane: fl, to: t.id, toLane: tl, turn, estimated: ['all'],
  });
  for (const f of inc) {
    const targets = out.filter((t) => t.to !== f.from && t.id !== f.reverse)
      .map((t) => ({ t, turn: turnOf(f, t) })).filter((x) => joint || x.turn !== 'uturn');
    const hasLeft = targets.some((x) => x.turn === 'left');
    const others = targets.some((x) => x.turn !== 'left');
    const top = f.lanes - 1;
    for (const { t, turn } of targets) {
      if (joint) {
        const n = Math.max(f.lanes, t.lanes);
        for (let i = 0; i < n; i++) add(f, Math.min(i, top), t, Math.min(i, t.lanes - 1), 'through');
      } else if (turn === 'left') add(f, top, t, t.lanes - 1, turn);
      else if (turn === 'right') add(f, 0, t, 0, turn);
      else {
        const last = hasLeft && others && f.lanes > 1 ? top - 1 : top;
        for (let i = 0; i <= last; i++) add(f, i, t, Math.min(i, t.lanes - 1), turn);
      }
    }
  }
  return list;
}

/** Verbindungsknoten ohne echte Kreuzung, zum Beispiel der Beginn einer Aufweitung. */
export function isJoint(net, nodeId) {
  const nb = new Set();
  for (const e of net.edges) {
    if (e.to === nodeId) nb.add(e.from);
    if (e.from === nodeId) nb.add(e.to);
  }
  return nb.size <= 2;
}

export function validate(net) {
  const errors = [];
  if (net?.format !== 'easytrafficsim-network') return ['Das ist keine EasyTrafficSim-Netzdatei.'];
  if (net.version !== 1) return [`Netzformat Version ${net.version} wird nicht unterstützt.`];
  const nodes = new Set(net.nodes.map((n) => n.id)), edges = new Map(net.edges.map((e) => [e.id, e]));
  if (edges.size !== net.edges.length) errors.push('Kanten-IDs sind nicht eindeutig.');
  for (const e of net.edges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) errors.push(`Kante ${e.id}: unbekannter Knoten.`);
    if (!(e.lanes >= 1)) errors.push(`Kante ${e.id}: ungültige Spurzahl.`);
    if (!(e.speedKmh > 0)) errors.push(`Kante ${e.id}: ungültiges Tempolimit.`);
    if (!(e.geometry?.length >= 2)) errors.push(`Kante ${e.id}: Geometrie fehlt.`);
  }
  for (const c of net.connections ?? []) {
    const f = edges.get(c.from), t = edges.get(c.to);
    if (!f || !t || f.to !== t.from) errors.push(`Verbindung ${c.id}: Kanten passen nicht zusammen.`);
    else if (c.path && !(Array.isArray(c.path) && c.path.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)))) errors.push(`Verbindung ${c.id}: Verlauf ungültig.`);
    else if (c.stop && !(c.stop.length === 2 && c.stop.every(Number.isFinite))) errors.push(`Verbindung ${c.id}: Haltelinie ungültig.`);
    else if (!(c.fromLane >= 0 && c.fromLane < f.lanes && c.toLane >= 0 && c.toLane < t.lanes)) errors.push(`Verbindung ${c.id}: Spur existiert nicht.`);
  }
  const rails = new Set();
  for (const r of net.rails ?? []) {
    if (!r?.id || rails.has(r.id)) errors.push('Gleis ohne eindeutige ID.');
    rails.add(r?.id);
    const num = (a) => Array.isArray(a) && a.every(Number.isFinite);
    if (!(r?.geometry?.length >= 2 && r.geometry.every((p) => num(p) && p.length === 2))) errors.push(`Gleis ${r?.id}: Geometrie ungültig.`);
    else if (r.z && !(num(r.z) && r.z.length === r.geometry.length)) errors.push(`Gleis ${r.id}: Höhen passen nicht zur Geometrie.`);
    if (!(r?.speedKmh > 0)) errors.push(`Gleis ${r?.id}: ungültiges Tempo.`);
    if ((r?.stops ?? []).some((s) => !num([s.x, s.y]))) errors.push(`Gleis ${r.id}: Haltestelle ungültig.`);
  }
  return errors;
}

const makePath = (id, pts, vmax) => {
  const cum = cumulative(pts);
  return { id, pts, cum, len: cum[cum.length - 1], vmax, occ: [] };
};

function conflictBetween(a, b, limit = CONFLICT_DISTANCE) {
  const sample = (p) => {
    const n = Math.max(2, Math.ceil(p.len / 0.75));
    return Array.from({ length: n + 1 }, (_, i) => { const s = (p.len * i) / n, q = pointAt(p.pts, p.cum, s); return [q.x, q.y, s]; });
  };
  const A = sample(a), B = sample(b);
  let inA = Infinity, outA = -1, inB = Infinity, outB = -1;
  for (const p of A) for (const q of B) {
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) < limit) {
      inA = Math.min(inA, p[2]); outA = Math.max(outA, p[2]);
      inB = Math.min(inB, q[2]); outB = Math.max(outB, q[2]);
    }
  }
  return outA < 0 ? null : { inA, outA, inB, outB };
}

const CLASSES = ['service', 'living_street', 'residential', 'unclassified', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
const rank = (e) => CLASSES.indexOf(e.highway?.replace('_link', '')) + e.lanes.length / 10;

/** Lage der Haltelinie ab Beginn der Verbindung. Negativ: sie liegt schon auf der Spur davor. */
function stopDistance(lane, conn, at) {
  const on = project(at, conn.pts), before = project(at, lane.pts);
  const s = before.s < lane.len - 0.05 && before.d <= on.d + 0.01 ? Math.max(before.s - lane.len, 6 - lane.len) : Math.min(on.s, conn.len - 1);
  return Math.abs(s) < 0.7 ? 0 : s;
}

/** So weit laufen zwei Verbindungen derselben Spur übereinander. */
function sharedLength(a, b) {
  let s = 0;
  for (; s < Math.min(a.len, b.len); s += 0.5) {
    const p = pointAt(a.pts, a.cum, s), q = pointAt(b.pts, b.cum, s);
    if (Math.hypot(p.x - q.x, p.y - q.y) > 1.2) break;
  }
  return s;
}

/** Muss c gegenüber d warten? */
function yieldsTo(c, d, node, signal = node.signal) {
  if (c.fromEdge === d.fromEdge) return false;
  const angle = turnAngle(c.heading, d.heading);
  const opposing = Math.abs(angle) > Math.PI * 0.75;
  if (signal) return opposing && c.turn === 'left' && d.turn !== 'left';
  if (node.signal) { // vor der Haltelinie oder auf einem Weg ohne Ampel
    if (c.free !== d.free) return c.free;
    if (rank(c.fromEdge) !== rank(d.fromEdge)) return rank(c.fromEdge) < rank(d.fromEdge);
  }
  const minor = (x) => ['yield', 'stop'].includes(x.fromEdge.approach);
  if (minor(c) !== minor(d)) return minor(c);
  if (opposing) return c.turn === 'left' && d.turn !== 'left';
  return angle > 0; // d kommt von rechts
}

/** Kreisverkehre erkennen: kurzer, linksdrehender Ring aus Einbahnkanten. Liefert Kanten- und Knoten-IDs. */
function findRings(net) {
  const oneWay = net.edges.filter((e) => e.reverse == null), out = new Map(), ids = new Set();
  for (const e of oneWay) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  const lengthOf = (e) => cumulative(e.geometry).at(-1);
  const walk = (path, len) => {
    const last = path.at(-1);
    if (path.length > 16 || len > 200) return;
    for (const e of out.get(last.to) ?? []) {
      if (e === path[0]) {
        const pts = path.flatMap((x) => x.geometry);
        const area = pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
        // Kreisform: die Fläche ist im Verhältnis zum Umfang groß
        if (path.length > 2 && (4 * Math.PI * area) / len ** 2 > 0.75) for (const x of path) ids.add(x.id).add(x.from);
      } else if (!path.some((x) => x.from === e.to && x !== path[0]) && !path.includes(e)) walk([...path, e], len + lengthOf(e));
    }
  };
  for (const e of oneWay) if (!ids.has(e.id)) walk([e], lengthOf(e));
  return ids;
}

/** Fahrlinie durch die Kreuzung: vorgegebener Verlauf mit runden Ecken oder ein einfacher Bogen. */
function connectionLine(path, a, ha, b, hb) {
  if (!path?.length) return curve(a, ha, b, hb);
  // Liegt die Spur vor oder nach der Kreuzung seitlich versetzt, wird der Versatz auf 20 m ausgeglichen.
  const side = (p, q, h) => (p[0] - q[0]) * -Math.sin(h) + (p[1] - q[1]) * Math.cos(h);
  const shift = (end, h, p, q) => {
    if (!q || Math.abs(turnAngle(h, Math.atan2(q[1] - p[1], q[0] - p[0]))) > 0.5) return null;
    const d = side(end, p, h);
    return Math.abs(d) < 8 ? [-Math.sin(h) * d, Math.cos(h) * d] : null;
  };
  const n = path.length, s0 = shift(a, ha, path[0], path[1]), s1 = n > 1 ? shift(b, hb + Math.PI, path[n - 1], path[n - 2]) : null;
  path = path.map((p) => [0, 1].map((k) => p[k] + (s0 ? s0[k] * Math.max(0, 1 - dist(p, path[0]) / 20) : 0) + (s1 ? s1[k] * Math.max(0, 1 - dist(p, path[n - 1]) / 20) : 0)));
  // Punkte, die hinter dem Start oder vor dem Ziel liegen würden, weglassen
  const ahead = (p, q, h) => (p[0] - q[0]) * Math.cos(h) + (p[1] - q[1]) * Math.sin(h);
  const via = path.filter((p) => dist(p, a) > 3 && dist(p, b) > 3 && !(dist(p, a) < 12 && ahead(p, a, ha) < 0) && !(dist(p, b) < 12 && ahead(p, b, hb) > 0));
  if (!via.length) return curve(a, ha, b, hb);
  let line = smooth([a, ...via, b]);
  // Knickt der Verlauf erst direkt an der Spur ab, die letzten 8 m als Bogen fahren.
  const len = cumulative(line).at(-1), cut = Math.min(8, len / 3);
  const end = pointAt(line, cumulative(line), len - 0.1), start = pointAt(line, cumulative(line), 0.1);
  if (Math.abs(turnAngle(end.angle, hb)) > 0.35) {
    const p = pointAt(line, cumulative(line), len - cut);
    line = [...slice(line, 0, len - cut), ...curve([p.x, p.y], p.angle, b, hb).slice(1)];
  }
  if (Math.abs(turnAngle(ha, start.angle)) > 0.35) {
    const cum = cumulative(line), p = pointAt(line, cum, cut);
    line = [...curve(a, ha, [p.x, p.y], p.angle).slice(0, -1), ...slice(line, cut, cum.at(-1))];
  }
  return clean(line);
}

export function compile(net) {
  const nodes = new Map(net.nodes.map((n) => [n.id, {
    ...n, source: n.boundary, boundary: n.boundary || n.kind === 'end', signal: n.control === 'signal', joint: isJoint(net, n.id), in: [], out: [], conns: [],
  }]));
  const edges = new Map();
  const ringNodes = new Set(findRings(net));
  // Zusammengefasste Kreuzungen: die Straßen enden an verschiedenen Stellen, Verbindungen haben einen eigenen Verlauf.
  const merged = new Set();
  for (const id of new Set((net.connections ?? []).filter((c) => c.path).map((c) => net.edges.find((e) => e.id === c.from).to))) {
    const ends = net.edges.flatMap((e) => [...(e.to === id ? [e.geometry.at(-1)] : []), ...(e.from === id ? [e.geometry[0]] : [])]);
    if (ends.some((a) => ends.some((b) => dist(a, b) > 4))) merged.add(id);
  }

  for (const e of net.edges) {
    let g = clean(e.geometry);
    const len = cumulative(g).at(-1);
    // Kreuzungsraum frei halten: Kanten enden mindestens r Meter vor dem Knotenmittelpunkt.
    const trim = (id, end) => {
      const n = nodes.get(id);
      if (n.boundary) return 0;
      const half = Math.max(...net.edges.filter((x) => x.from === id || x.to === id).map((x) => x.lanes)) * LANE_WIDTH;
      if (merged.has(id)) { // nur dort kürzen, wo eine andere Straße am selben Punkt ankommt
        const others = net.edges.filter((x) => x.id !== e.id && x.id !== e.reverse && ((x.to === id && dist(x.geometry.at(-1), end) < 4) || (x.from === id && dist(x.geometry[0], end) < 4)));
        const wide = Math.max(0, ...others.map((x) => (x.lanes * LANE_WIDTH) / (x.reverse == null ? 2 : 1)));
        const crossed = net.connections.some((c) => c.path && ![e.id, e.reverse].includes(c.from) && ![e.id, e.reverse].includes(c.to) && distToLine(end, c.path) < 5 && net.edges.some((x) => x.id === c.from && x.to === id));
        return others.length || crossed ? Math.min(Math.max(wide + 3, crossed ? 9 : 0), len * 0.55) : 0;
      }
      const r = n.joint ? 0.5 : (n.radius ?? (ringNodes.has(id) ? 4.5 : half + 5));
      return Math.max(0, Math.min(r - dist(end, [n.x, n.y]), len * (ringNodes.has(id) ? 0.3 : 0.4)));
    };
    g = slice(g, trim(e.from, g[0]), len - trim(e.to, g.at(-1)));
    const twoWay = e.reverse != null && net.edges.some((x) => x.id === e.reverse);
    const edge = { ...e, geometry: g, lanes: [], vmax: e.speedKmh / 3.6, node: nodes.get(e.to), fromNode: nodes.get(e.from), roundabout: ringNodes.has(e.id), nextEdges: new Set() };
    for (let i = 0; i < e.lanes; i++) {
      const off = twoWay ? (e.lanes - i - 0.5) * LANE_WIDTH : (e.lanes / 2 - i - 0.5) * LANE_WIDTH;
      const p = makePath(`${e.id}#${i}`, clean(offsetRight(g, off)), edge.vmax);
      Object.assign(p, { kind: 'lane', edge, index: i, conns: [], bus: e.laneAccess?.[i] === 'bus' });
      edge.lanes.push(p);
    }
    edge.len = Math.max(...edge.lanes.map((l) => l.len));
    edge.freeTime = edge.len / edge.vmax;
    edges.set(e.id, edge);
    edge.node.in.push(edge);
    edge.fromNode.out.push(edge);
  }

  const conns = new Map();
  const given = net.connections ?? [];
  const covered = new Set(given.map((c) => c.from));
  const auto = net.nodes.flatMap((n) => {
    const missing = net.edges.filter((e) => e.to === n.id && !covered.has(e.id) && !e.noConnections).map((e) => e.id);
    return missing.length ? defaultConnections(net, n.id, missing) : [];
  });
  for (const c of [...given, ...auto]) {
    const fe = edges.get(c.from), te = edges.get(c.to), a = fe.lanes[c.fromLane], b = te.lanes[c.toLane];
    const pa = pointAt(a.pts, a.cum, a.len), pb = pointAt(b.pts, b.cum, 0);
    const pts = connectionLine(c.path, [pa.x, pa.y], pa.angle, [pb.x, pb.y], pb.angle);
    const sweep = Math.abs(turnAngle(pa.angle, pb.angle));
    const len = cumulative(pts).at(-1);
    const radius = c.path ? minRadius(pts) : sweep > 0.35 ? len / sweep : Infinity;
    const vmax = Math.min(fe.vmax, te.vmax, Math.max(5.5, Math.sqrt(3 * radius)));
    const p = makePath(`${a.id}>${b.id}`, pts, vmax);
    if (conns.has(p.id)) continue;
    Object.assign(p, {
      kind: 'conn', from: a, to: b, fromEdge: fe, toEdge: te, node: fe.node, turn: c.turn ?? turnOf(fe, te),
      heading: pa.angle, guide: c.path ?? null, stop: c.stop ?? null, free: fe.node.signal && c.signal === false, movement: movementKey(fe.id, te.id), conflicts: [], approaching: [],
    });
    p.stopAt = fe.node.signal && c.stop && !p.free ? stopDistance(a, p, c.stop) : 0;
    conns.set(p.id, p);
    a.conns.push(p);
    fe.nextEdges.add(te);
    fe.node.conns.push(p);
  }

  for (const p of conns.values()) {
    // Verbindungen derselben Spur laufen anfangs gemeinsam: so weit gilt normales Hinterherfahren.
    p.siblings = p.from.conns.filter((q) => q !== p).map((q) => ({ conn: q, share: sharedLength(p, q) }));
    // Wer an derselben Ampel wie eine wichtigere Straße hält und dasselbe Ziel hat, bekommt deren Signal.
    const same = p.node.signal && p.stopAt > 0 ? p.node.conns.filter((q) => q.stopAt > 0 && q.toEdge === p.toEdge && dist(q.stop, p.stop) < 1) : [];
    p.lead = [...same].sort((x, y) => rank(y.fromEdge) - rank(x.fromEdge))[0]?.movement ?? p.movement;
    if (same.length && rank(p.fromEdge) === Math.max(...same.map((q) => rank(q.fromEdge)))) p.lead = p.movement;
  }

  for (const n of nodes.values()) {
    for (let i = 0; i < n.conns.length; i++) for (let j = i + 1; j < n.conns.length; j++) {
      const a = n.conns[i], b = n.conns[j];
      if (a.from === b.from) continue;
      // Nebeneinander startende Spuren derselben Zufahrt stören sich nur, wenn sie sich wirklich kreuzen oder zusammenlaufen.
      const x = conflictBetween(a, b, a.fromEdge === b.fromEdge ? 1.2 : undefined);
      if (!x) continue;
      // Liegt die Konfliktfläche hinter der eigenen Haltelinie, wird dort gewartet, sonst am Ende der Spur.
      const la = a.stopAt > 0 && x.inA > a.stopAt ? a.stopAt : 0, lb = b.stopAt > 0 && x.inB > b.stopAt ? b.stopAt : 0;
      const signal = n.signal && !a.free && !b.free && (a.stopAt <= 0 || la > 0) && (b.stopAt <= 0 || lb > 0);
      const ab = yieldsTo(a, b, n, signal), ba = yieldsTo(b, a, n, signal);
      // Zwei Zufahrten laufen vor derselben Ampel zusammen: ab da normales Hinterherfahren.
      const merge = la === 0 && lb === 0 && a.stopAt > 0 && b.stopAt > 0 && x.outA - x.inA > 8 && Math.abs(x.outA - x.inA - x.outB + x.inB) < 4;
      a.conflicts.push({ other: b, merge, in: x.inA, out: x.outA, otherIn: x.inB, otherOut: x.outB, line: la, otherLine: lb, signal, yields: ab, hasPriority: ba });
      b.conflicts.push({ other: a, merge, in: x.inB, out: x.outB, otherIn: x.inA, otherOut: x.outA, line: lb, otherLine: la, signal, yields: ba, hasPriority: ab });
    }
    for (const c of n.conns) {
      const first = Math.min(Infinity, ...c.conflicts.filter((k) => k.yields && (c.stopAt <= 0 || k.line > 0)).map((k) => k.in));
      c.pullAt = n.signal && (c.turn === 'left' || c.free) && first > Math.max(5, c.stopAt + 3) && first < Infinity ? first : 0;
    }
    n.movements = [...new Set(n.conns.filter((c) => !c.free && c.lead === c.movement).map((c) => c.movement))]; // mit eigenem Signal
  }

  // Stauraum hinter jeder Verbindung: bis zur nächsten echten Kreuzung, höchstens etwa 100 m.
  for (const c of conns.values()) {
    c.storage = [c.to];
    for (let l = c.to, len = l.len; len < 100 && l.edge.node.joint && !l.edge.node.signal && l.conns.length;) {
      l = (l.conns.find((x) => x.to.index === l.index) ?? l.conns[0]).to;
      if (c.storage.includes(l)) break;
      c.storage.push(l);
      len += l.len;
    }
  }

  // Je Kreisverkehr eine gemeinsame Liste seiner Wege, um die Belegung zu kennen.
  for (const start of edges.values()) {
    if (!start.roundabout || start.ring) continue;
    const ring = { paths: [], len: 0 }, todo = [start];
    while (todo.length) {
      const e = todo.pop();
      if (e.ring) continue;
      e.ring = ring;
      ring.paths.push(...e.lanes);
      for (const c of e.lanes.flatMap((l) => l.conns)) if (c.toEdge.roundabout) { ring.paths.push(c); todo.push(c.toEdge); }
    }
    ring.len = ring.paths.reduce((s, p) => s + p.len, 0);
  }

  // Zufahrten für die Messung: Kette von Kanten stromaufwärts bis zum vorigen echten Knoten.
  for (const e of edges.values()) {
    e.measured = !e.node.boundary && (!e.node.joint || e.node.signal) && !e.roundabout && e.nextEdges.size > 0;
    e.chain = [{ edge: e, offset: 0 }];
    let cur = e, off = e.len;
    while (cur.fromNode.joint && !cur.fromNode.boundary && !cur.fromNode.signal) {
      const prev = cur.fromNode.in.filter((x) => x.nextEdges.has(cur));
      if (prev.length !== 1 || e.chain.some((c) => c.edge === prev[0])) break;
      cur = prev[0];
      e.chain.push({ edge: cur, offset: off });
      off += cur.len;
    }
    e.origin = e.chain.at(-1).edge.fromNode.boundary ? e.chain.at(-1).edge : null;
  }
  return { nodes, edges, conns, source: net, ...compileRails(net, edges, conns) };
}

/** Schnellster Weg (freie Fahrt) von einer Kante zu einem Randknoten, als Liste von Kanten. */
export function findRoute(rt, startEdge, destNodeId) {
  const best = new Map([[startEdge, 0]]), prev = new Map(), done = new Set();
  for (;;) {
    let cur = null;
    for (const [e, c] of best) if (!done.has(e) && (cur === null || c < best.get(cur))) cur = e;
    if (!cur) return null;
    if (cur.to === destNodeId) {
      const route = [cur];
      while (prev.has(route[0])) route.unshift(prev.get(route[0]));
      return route;
    }
    done.add(cur);
    for (const n of cur.nextEdges) {
      const c = best.get(cur) + n.freeTime + 1;
      if (c < (best.get(n) ?? Infinity)) { best.set(n, c); prev.set(n, cur); }
    }
  }
}
