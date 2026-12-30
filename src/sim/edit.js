// Bearbeitungsschritte am Netz. Jede Funktion verändert die übergebene Netzdatei direkt.
import { compile, defaultConnections, movementKey } from './network.js';
import { turnAngle } from './geometry.js';

const edgeOf = (net, id) => net.edges.find((e) => e.id === id);
const plain = (c) => ({ id: c.id, from: c.fromEdge.id, fromLane: c.from.index, to: c.toEdge.id, toLane: c.to.index, turn: c.turn, ...(c.guide ? { path: c.guide } : {}) });
const confirmed = (o, ...keys) => { if (o.estimated) o.estimated = o.estimated.filter((k) => !keys.includes(k)); };

/** Schreibt die gerade gültigen Verbindungen einer Kante ausdrücklich in die Netzdatei. */
function setConnections(net, edgeId, list) {
  net.connections = (net.connections ?? []).filter((c) => c.from !== edgeId).concat(list);
  const e = edgeOf(net, edgeId);
  e.laneTurns = null;
  if (list.length) delete e.noConnections; else e.noConnections = true;
}

/** Neue Verbindungen übernehmen den Verlauf der nächstliegenden bisherigen Spur mit demselben Ziel. */
function withPaths(list, old) {
  return list.map((c) => {
    if (c.path) return c;
    const like = old.filter((o) => o.path && o.from === c.from && o.to === c.to).sort((a, b) => Math.abs(a.fromLane - c.fromLane) - Math.abs(b.fromLane - c.fromLane))[0];
    return like ? { ...c, path: structuredClone(like.path) } : c;
  });
}

/** Verlauf einer Verbindung (ID aus dem Laufzeitmodell) durch die Kreuzung setzen. Eine leere Liste ergibt einen einfachen Bogen. */
export function setPath(net, connId, path) {
  const conn = compile(net).conns.get(connId);
  let c = net.connections?.find((x) => x.from === conn.fromEdge.id && x.to === conn.toEdge.id && x.fromLane === conn.from.index && x.toLane === conn.to.index);
  if (!c) {
    setConnections(net, conn.fromEdge.id, conn.fromEdge.lanes.flatMap((l) => l.conns.map(plain)));
    c = net.connections.find((x) => x.id === connId);
  }
  c.path = path.map(round);
}
const round = (p) => p.map((x) => Math.round(x * 100) / 100);
const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;

/** Punkt einer Straße verschieben. Gegenrichtung und anschließende Straßen am selben Punkt gehen mit. */
export function moveRoadPoint(net, edgeId, index, to) {
  const g = edgeOf(net, edgeId).geometry, old = g[index], d = [to[0] - old[0], to[1] - old[1]];
  const ends = new Set();
  for (const e of net.edges) {
    const last = e.geometry.length - 1;
    if (same(e.geometry[0], old)) ends.add(`from ${e.id}`);
    if (same(e.geometry[last], old)) ends.add(`to ${e.id}`);
  }
  const atEnd = index === 0 || index === g.length - 1;
  for (const e of net.edges) {
    if (e.id !== edgeId && !atEnd && e.id !== edgeOf(net, edgeId).reverse) continue;
    e.geometry = e.geometry.map((p) => (same(p, old) ? round(to) : p));
  }
  if (!atEnd) return;
  for (const n of net.nodes) if (same([n.x, n.y], old)) [n.x, n.y] = round(to);
  // Kreuzungswege, die hier beginnen oder enden, ziehen mit ihrem ersten oder letzten Punkt nach.
  for (const c of net.connections ?? []) {
    if (!c.path?.length) continue;
    const shift = (i) => { if (Math.hypot(c.path[i][0] - old[0], c.path[i][1] - old[1]) < 12) c.path[i] = round([c.path[i][0] + d[0], c.path[i][1] + d[1]]); };
    if (ends.has(`to ${c.from}`)) shift(0);
    if (ends.has(`from ${c.to}`) && (c.path.length > 1 || !ends.has(`to ${c.from}`))) shift(c.path.length - 1);
  }
}

/** Neuen Punkt zwischen index und index + 1 einfügen, auch in der Gegenrichtung. */
export function addRoadPoint(net, edgeId, index, at) {
  const e = edgeOf(net, edgeId), a = e.geometry[index], b = e.geometry[index + 1], r = e.reverse && edgeOf(net, e.reverse);
  const j = r ? r.geometry.findIndex((p, i) => same(p, b) && r.geometry[i + 1] && same(r.geometry[i + 1], a)) : -1;
  if (j >= 0) r.geometry.splice(j + 1, 0, round(at));
  e.geometry.splice(index + 1, 0, round(at));
}

/** Zwischenpunkt entfernen, auch in der Gegenrichtung. Anfang und Ende bleiben. */
export function removeRoadPoint(net, edgeId, index) {
  const e = edgeOf(net, edgeId);
  if (index <= 0 || index >= e.geometry.length - 1) return;
  const old = e.geometry[index], r = e.reverse && edgeOf(net, e.reverse);
  e.geometry.splice(index, 1);
  if (r) r.geometry = r.geometry.filter((p, i) => i === 0 || i === r.geometry.length - 1 || !same(p, old));
}

/** Gespeicherte Netze ohne Kreuzungswege aus einer neueren Fassung desselben Imports ergänzen. */
export function adoptPaths(net, source) {
  const o = net.meta?.origin, q = source.meta?.origin;
  if (!o || !q || o.lat !== q.lat || o.lon !== q.lon || !net.connections?.length || net.connections.some((c) => c.path)) return false;
  net.connections = withPaths(net.connections, source.connections);
  return net.connections.some((c) => c.path);
}

export function setLanes(net, edgeId, lanes) {
  const rt = compile(net), e = edgeOf(net, edgeId), old = rt.edges.get(edgeId);
  const touched = [edgeId, ...old.fromNode.in.filter((f) => f.nextEdges.has(old)).map((f) => f.id)];
  e.lanes = lanes;
  if (e.laneAccess) e.laneAccess = Array.from({ length: lanes }, (_, i) => e.laneAccess[i] ?? 'all');
  confirmed(e, 'lanes');
  for (const id of touched) {
    // Erlaubte Ziele bleiben, nur die Spuraufteilung wird neu gebildet.
    const allowed = new Set([...rt.edges.get(id).nextEdges].map((t) => t.id));
    const before = rt.edges.get(id).lanes.flatMap((l) => l.conns);
    setConnections(net, id, withPaths(defaultConnections(net, edgeOf(net, id).to, [id]).filter((c) => allowed.has(c.to)), before.map(plain)));
  }
}

/** Fahrbeziehung einer Spur an- oder ausschalten. Neue Fahrbeziehungen kommen in passende Ampelphasen. */
export function toggleTurn(net, scenario, edgeId, lane, toId) {
  const rt = compile(net), e = rt.edges.get(edgeId), t = rt.edges.get(toId);
  const list = e.lanes.flatMap((l) => l.conns.map(plain));
  const has = list.some((c) => c.fromLane === lane && c.to === toId);
  if (has) return setConnections(net, edgeId, list.filter((c) => !(c.fromLane === lane && c.to === toId)));
  const isNew = !list.some((c) => c.to === toId);
  const turn = turnBetween(e, t);
  const top = t.lanes.length - 1;
  const toLane = turn === 'left' || turn === 'uturn' ? Math.max(0, top - (e.lanes.length - 1 - lane)) : Math.min(lane, top);
  list.push({ id: `${edgeId}#${lane}>${toId}#${toLane}`, from: edgeId, fromLane: lane, to: toId, toLane, turn });
  setConnections(net, edgeId, withPaths(list, list));
  const p = scenario.signals?.[e.to];
  if (isNew && p) {
    const m = movementKey(edgeId, toId);
    const own = p.phases.filter((f) => f.movements.some((x) => x.startsWith(`${edgeId}>`)));
    for (const f of own.length ? own : [p.phases[0]]) if (!f.movements.includes(m)) f.movements.push(m);
  }
}

export function turnBetween(e, t) {
  const g = (p, i) => Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0]);
  const a = turnAngle(g(e.geometry, e.geometry.length - 2), g(t.geometry, 0));
  if (Math.abs(a) < Math.PI / 5) return 'through';
  if (Math.abs(a) > Math.PI * 0.9) return 'uturn';
  return a > 0 ? 'left' : 'right';
}

export function setControl(net, nodeId, control) {
  const node = net.nodes.find((n) => n.id === nodeId), inc = net.edges.filter((e) => e.to === nodeId);
  node.control = control;
  confirmed(node, 'control');
  if (control !== 'priority') { for (const e of inc) e.approach = control; return; }
  if (inc.some((e) => e.approach === 'priority')) { for (const e of inc) if (e.approach !== 'priority') e.approach = 'yield'; return; }
  // Hauptstraße: das am besten gegenüberliegende, größte Paar von Zufahrten
  const rt = compile(net), rtIn = rt.nodes.get(nodeId).in;
  const h = (e) => { const g = e.geometry, n = g.length; return Math.atan2(g[n - 1][1] - g[n - 2][1], g[n - 1][0] - g[n - 2][0]); };
  let best = [rtIn[0]], score = -Infinity;
  for (const a of rtIn) for (const b of rtIn) {
    if (a === b) continue;
    const s = Math.abs(turnAngle(h(a), h(b))) + (a.speedKmh + b.speedKmh) / 25 + a.lanes.length + b.lanes.length;
    if (s > score) { score = s; best = [a, b]; }
  }
  for (const e of inc) e.approach = best.some((x) => x.id === e.id) ? 'priority' : 'yield';
}

export function setApproach(net, edgeId, approach) { const e = edgeOf(net, edgeId); e.approach = approach; confirmed(e, 'approach'); }
export function setSpeed(net, edgeId, kmh) { const e = edgeOf(net, edgeId); e.speedKmh = kmh; confirmed(e, 'speedKmh'); }
