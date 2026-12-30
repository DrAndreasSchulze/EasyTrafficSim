// Bearbeitungsschritte am Netz. Jede Funktion verändert die übergebene Netzdatei direkt.
import { compile, defaultConnections, movementKey } from './network.js';
import { turnAngle } from './geometry.js';

const edgeOf = (net, id) => net.edges.find((e) => e.id === id);
const plain = (c) => ({ id: c.id, from: c.fromEdge.id, fromLane: c.from.index, to: c.toEdge.id, toLane: c.to.index, turn: c.turn });
const confirmed = (o, ...keys) => { if (o.estimated) o.estimated = o.estimated.filter((k) => !keys.includes(k)); };

/** Schreibt die gerade gültigen Verbindungen einer Kante ausdrücklich in die Netzdatei. */
function setConnections(net, edgeId, list) {
  net.connections = (net.connections ?? []).filter((c) => c.from !== edgeId).concat(list);
  const e = edgeOf(net, edgeId);
  e.laneTurns = null;
  if (list.length) delete e.noConnections; else e.noConnections = true;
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
    setConnections(net, id, defaultConnections(net, edgeOf(net, id).to, [id]).filter((c) => allowed.has(c.to)));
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
  setConnections(net, edgeId, list);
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
