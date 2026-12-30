// Spurgenaue Abbiegebeziehungen an einem Knoten.
import { startHeading, endHeading, turnAngle, lineLength } from './geo.js';
import { directionAttributes } from './tags.js';

const LANE_WIDTH = 3.25;

const THROUGH = 40; // bis zu diesem Winkel gilt eine Bewegung als geradeaus (Grad)
const UTURN = 160;
const UTURN_SAME_STREET = 120; // Rückkehr auf dieselbe Straße, z. B. um eine Fahrbahnteilung

const isUturn = (m, edge) => Math.abs(m.angle) >= (edge.name && m.to.name === edge.name ? UTURN_SAME_STREET : UTURN);

export function connectNode({ node, inEdges, outEdges, inner, rules, warn, xy, wayById, lampAt }) {
  const result = [];
  for (const edge of inEdges) {
    const exits = reachableExits(edge, outEdges, inner, rules, xy);
    let moves = [...exits].map(([to, links]) => ({ to, links, angle: turnAngle(endHeading(edge.geometry), startHeading(to.geometry)) }));
    const forward = moves.filter((m) => !isUturn(m, edge));
    if (forward.length) moves = forward; // Wenden nur, wenn es der einzige Ausweg ist
    if (!moves.length) {
      if (node.kind !== 'end' && !node.boundary) warn('no_exit', `Von Kante ${edge.id} gibt es keine erlaubte Weiterfahrt`, [edge.id, node.id]);
      continue;
    }
    classify(moves, edge);
    moves.sort((a, b) => a.angle - b.angle); // rechts zuerst
    for (const c of assignLanes(edge, moves, node, warn)) {
      result.push({ id: `${edge.id}.${c.fromLane}>${c.to.id}.${c.toLane}`, from: edge.id, fromLane: c.fromLane, to: c.to.id, toLane: c.toLane, turn: c.turn,
        ...pathThrough(moves.find((m) => m.to === c.to)?.links, edge.lanes, c.to.lanes, c, xy, wayById),
        ...(lampAt ? stopFor(edge, moves.find((m) => m.to === c.to)?.links ?? [], xy, lampAt) : {}), estimated: c.estimated ? ['fromLane'] : [] });
    }
  }
  return result;
}

/** Ausfahrten, die auf den inneren Wegen der Kreuzung legal erreichbar sind, je mit dem kürzesten Weg dorthin. */
function reachableExits(edge, outEdges, inner, rules, xy) {
  const found = new Map(), best = new Map();
  let budget = 5000;
  // steps: [{way, node}] = "auf way bis node gefahren"
  const visit = (raw, steps, seen, links, length) => {
    if (budget-- <= 0) return;
    for (const out of outEdges) {
      if (out.raw.from !== raw || out.id === edge.reverse || length >= (best.get(out) ?? Infinity)) continue;
      if (allowed([...steps, { way: out.raw.wayOut, node: null }], rules)) { found.set(out, links); best.set(out, length); }
    }
    for (const link of inner.get(raw) ?? []) {
      if (seen.has(link.to)) continue;
      const next = [...steps, ...link.steps.map((way, i) => ({ way, node: link.nodes[i + 1] }))];
      if (allowed(next, rules)) visit(link.to, next, new Set([...seen, link.to]), [...links, link], length + lineLength(link.nodes.map((n) => xy.get(n))));
    }
  };
  visit(edge.raw.to, [{ way: edge.raw.wayIn, node: edge.raw.to }], new Set([edge.raw.to]), [], 0);
  return found;
}

const CROSSING_GAP = 3; // Haltelinie vor einer Fußgängerfurt (m)
const CROSSING_REACH = 25; // eine Furt weiter hinten gehört zur Ausfahrt

/**
 * Wo hält diese Fahrbeziehung? Maßgeblich ist der erste Ampelstandort auf ihrem Weg.
 * stop fehlt: am Ende der Spur. signal: false: auf diesem Weg steht keine Ampel, zum Beispiel an freien Abbiegern.
 */
function stopFor(edge, links, xy, lampAt) {
  const before = edge.geometry, route = [{ n: edge.raw.to, way: edge.raw.wayIn, prev: edge.raw.nodes.at(-2) }];
  for (const link of links) link.steps.forEach((way, i) => route.push({ n: link.nodes[i + 1], way, prev: link.nodes[i] }));
  const pts = [...before, ...route.slice(1).map((r) => xy.get(r.n))];
  let dist = 0;
  for (const [i, r] of route.entries()) {
    const j = before.length - 1 + i;
    if (i) dist += lineLength([pts[j - 1], pts[j]]);
    const type = lampAt(r.n, r.way, r.prev);
    if (type === 'center') return {};
    if (type === 'junction') return { stop: pts[j].map(round) };
    if (type === 'crossing' && dist < CROSSING_REACH) return { stop: back(pts.slice(0, j + 1), CROSSING_GAP) };
  }
  return { signal: false };
}
const round = (x) => Math.round(x * 100) / 100;

/** Punkt d Meter vor dem Ende eines Linienzugs. */
function back(pts, d) {
  for (let i = pts.length - 1; i > 0; i--) {
    const l = lineLength([pts[i - 1], pts[i]]);
    if (l >= d) return pts[i].map((x, k) => round(x + ((pts[i - 1][k] - x) * d) / l));
    d -= l;
  }
  return pts[0].map(round);
}

/** Verlauf einer Spur auf den OSM-Wegen innerhalb einer zusammengefassten Kreuzung. */
function pathThrough(links, fromLanes, toLanes, c, xy, wayById) {
  if (!links?.length) return {};
  const pts = [xy.get(links[0].nodes[0])], offsets = [];
  let turned = false, before = null; // nach dem Abbiegen zählt die Zielspur
  for (const link of links) link.steps.forEach((id, i) => {
    const way = wayById.get(id), a = link.nodes[i], b = link.nodes[i + 1];
    const at = way.nodes.findIndex((n, j) => (n === a && way.nodes[j + 1] === b) || (n === b && way.nodes[j + 1] === a));
    const dir = way.nodes[at] === a ? 'forward' : 'backward';
    const n = directionAttributes(way.tags, dir)?.lanes ?? 1;
    const twoWay = !!directionAttributes(way.tags, dir === 'forward' ? 'backward' : 'forward');
    const p = xy.get(a), q = xy.get(b), h = Math.atan2(q[1] - p[1], q[0] - p[0]);
    if (before !== null && Math.abs(Math.sin(h - before)) > 0.4) turned = true;
    before = h;
    // Rechtsabbieger und Geradeausfahrer zählen von rechts, Linksabbieger von links.
    const lane = turned && n === toLanes ? c.toLane : c.turn === 'left' || c.turn === 'uturn' ? n - 1 - Math.min(n - 1, fromLanes - 1 - c.fromLane) : Math.min(n - 1, c.fromLane);
    offsets.push(((twoWay ? n : n / 2) - lane - 0.5) * LANE_WIDTH);
    pts.push(xy.get(b));
  });
  const unit = (i) => { const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) || 1; return [(pts[i + 1][0] - pts[i][0]) / l, (pts[i + 1][1] - pts[i][1]) / l]; };
  const last = offsets.length - 1;
  return { path: pts.map((p, i) => {
    const u = unit(Math.max(0, i - 1)), v = unit(Math.min(last, i));
    const o1 = offsets[Math.max(0, i - 1)], o2 = offsets[Math.min(last, i)], cross = u[0] * v[1] - u[1] * v[0];
    let d;
    // An Ecken der Schnittpunkt beider Fahrspuren, sonst das Mittel der Versätze
    if (Math.abs(cross) > 0.4) d = [(o1 * v[0] - o2 * u[0]) / -cross, (o1 * v[1] - o2 * u[1]) / -cross];
    else {
      const l = Math.hypot(u[0] + v[0], u[1] + v[1]) || 1, off = (o1 + o2) / 2;
      d = [((u[1] + v[1]) / l) * off, (-(u[0] + v[0]) / l) * off];
    }
    const cap = Math.min(1, 10 / (Math.hypot(...d) || 1));
    return [p[0] + d[0] * cap, p[1] + d[1] * cap].map((x) => Math.round(x * 100) / 100);
  }) };
}

function allowed(steps, rules) {
  for (const r of rules) {
    if (r.unsupported) continue;
    for (let i = 0; i < steps.length - 1; i++) {
      if (!r.from.includes(steps[i].way)) continue;
      if (r.viaNodes.length) {
        if (!r.viaNodes.includes(steps[i].node)) continue;
        const next = steps[i + 1].way;
        if (r.only ? !r.to.includes(next) : r.to.includes(next) && next !== steps[i].way) return false;
      } else {
        let j = i + 1;
        if (!r.viaWays.includes(steps[j].way) || r.from.includes(steps[j].way)) continue;
        while (j < steps.length && r.viaWays.includes(steps[j].way)) j++;
        if (j >= steps.length) continue; // Weg noch nicht zu Ende
        if (r.only !== r.to.includes(steps[j].way)) return false;
      }
    }
  }
  return true;
}

function classify(moves, edge) {
  const straight = moves.filter((m) => Math.abs(m.angle) <= THROUGH)
    .sort((a, b) => Math.abs(a.angle) - Math.abs(b.angle) - ((a.to.name === edge.name) - (b.to.name === edge.name)) * 20)[0];
  for (const m of moves) {
    if (isUturn(m, edge)) m.turn = 'uturn';
    else if (m === straight || (edge.raw.roundabout && m.to.raw.roundabout)) m.turn = 'through';
    else if (straight && Math.abs(m.angle) <= THROUGH) m.turn = m.angle > straight.angle ? 'left' : 'right';
    else m.turn = m.angle > 0 ? 'left' : 'right';
  }
}

function assignLanes(edge, moves, node, warn) {
  const out = [];
  const general = indices(edge.laneAccess, 'all');
  const lanes = general.length ? general : indices(edge.laneAccess, 'bus');
  const passthrough = moves.length === 1 && node.kind !== 'junction';
  const connect = (m, from, estimated) => {
    for (const [fromLane, toLane] of pairLanes(from, m.to, m.turn, passthrough)) out.push({ to: m.to, fromLane, toLane, turn: m.turn, estimated });
  };

  const arrows = !passthrough && edge.laneTurns;
  // Pfeile gelten nur hier, wenn jede gezeigte Richtung an diesem Knoten vorkommt.
  // Sonst gehören sie meist zur nächsten Kreuzung.
  const shown = new Set(arrows ? edge.laneTurns.flat().filter((t) => t !== 'uturn') : []);
  const kinds = new Set(moves.map((m) => m.turn));
  if (arrows && shown.size && (node.control === 'signal' || [...shown].every((t) => kinds.has(t)))) {
    for (const m of moves) {
      const from = lanes.filter((i) => {
        const t = edge.laneTurns[i];
        return t.includes(m.turn) || (!t.length && m.turn === 'through');
      });
      if (from.length) connect(m, from, false);
      else if (node.control !== 'signal') connect(m, [m.turn === 'left' ? lanes[lanes.length - 1] : lanes[0]], true);
      else warn('turn_without_lane', `Abbiegen ${edge.id} nach ${m.to.id} (${m.turn}) hat laut Pfeilen keine Spur und wurde weggelassen`, [edge.id, m.to.id]);
    }
  } else {
    const sure = lanes.length === 1 && !edge.estimated.includes('lanes');
    const hasThrough = moves.some((m) => m.turn === 'through');
    const left = moves.filter((m) => m.turn === 'left' || m.turn === 'uturn');
    for (const m of moves) {
      let from = lanes;
      if (moves.length > 1 && lanes.length > 1) {
        if (m.turn === 'right') from = hasThrough || !left.length ? [lanes[0]] : lanes.slice(0, Math.ceil(lanes.length / 2));
        else if (m.turn !== 'through') from = hasThrough || left.length === moves.length ? [lanes[lanes.length - 1]] : lanes.slice(Math.ceil(lanes.length / 2));
      }
      connect(m, from, !sure && moves.length > 1);
    }
  }

  // Busspuren und Spuren ohne Ziel fahren in die naheliegendste Richtung weiter
  const main = moves.find((m) => m.turn === 'through') ?? moves[0];
  for (let i = 0; i < edge.lanes; i++) {
    if (out.some((c) => c.fromLane === i)) continue;
    const bus = indices(main.to.laneAccess, 'bus');
    const usable = indices(main.to.laneAccess, 'all');
    const target = edge.laneAccess[i] === 'bus' && bus.length ? bus[0] : usable[Math.min(i, usable.length - 1)] ?? 0;
    out.push({ to: main.to, fromLane: i, toLane: target, turn: main.turn, estimated: true });
  }
  return out;
}

const indices = (list, value) => list.flatMap((v, i) => (v === value ? [i] : []));

/** Ordnet Spuren der Zufahrt den Spuren der Ausfahrt zu. */
function pairLanes(from, to, turn, passthrough) {
  let target = indices(to.laneAccess, 'all');
  if (!target.length) target = to.laneAccess.map((_, i) => i);
  const k = from.length, m = target.length;
  const n = passthrough ? Math.max(k, m) : k; // bei Aufweitung auch neue Spuren anbinden
  const pairs = [];
  for (let t = 0; t < n; t++) {
    pairs.push(turn === 'left' || turn === 'uturn'
      ? [from[Math.max(0, k - 1 - t)], target[Math.max(0, m - 1 - t)]]
      : [from[Math.min(t, k - 1)], target[Math.min(t, m - 1)]]);
  }
  return pairs;
}
