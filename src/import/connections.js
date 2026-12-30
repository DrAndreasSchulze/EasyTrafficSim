// Spurgenaue Abbiegebeziehungen an einem Knoten.
import { startHeading, endHeading, turnAngle } from './geo.js';

const THROUGH = 40; // bis zu diesem Winkel gilt eine Bewegung als geradeaus (Grad)
const UTURN = 160;
const UTURN_SAME_STREET = 120; // Rückkehr auf dieselbe Straße, z. B. um eine Fahrbahnteilung

const isUturn = (m, edge) => Math.abs(m.angle) >= (edge.name && m.to.name === edge.name ? UTURN_SAME_STREET : UTURN);

export function connectNode({ node, inEdges, outEdges, inner, rules, warn }) {
  const result = [];
  for (const edge of inEdges) {
    const exits = reachableExits(edge, outEdges, inner, rules);
    let moves = exits.map((to) => ({ to, angle: turnAngle(endHeading(edge.geometry), startHeading(to.geometry)) }));
    const forward = moves.filter((m) => !isUturn(m, edge));
    if (forward.length) moves = forward; // Wenden nur, wenn es der einzige Ausweg ist
    if (!moves.length) {
      if (node.kind !== 'end' && !node.boundary) warn('no_exit', `Von Kante ${edge.id} gibt es keine erlaubte Weiterfahrt`, [edge.id, node.id]);
      continue;
    }
    classify(moves, edge);
    moves.sort((a, b) => a.angle - b.angle); // rechts zuerst
    for (const c of assignLanes(edge, moves, node, warn)) {
      result.push({ id: `${edge.id}.${c.fromLane}>${c.to.id}.${c.toLane}`, from: edge.id, fromLane: c.fromLane, to: c.to.id, toLane: c.toLane, turn: c.turn, estimated: c.estimated ? ['fromLane'] : [] });
    }
  }
  return result;
}

/** Ausfahrten, die auf den inneren Wegen der Kreuzung legal erreichbar sind. */
function reachableExits(edge, outEdges, inner, rules) {
  const found = new Set();
  let budget = 5000;
  // steps: [{way, node}] = "auf way bis node gefahren"
  const visit = (raw, steps, seen) => {
    if (budget-- <= 0) return;
    for (const out of outEdges) {
      if (out.raw.from !== raw || out.id === edge.reverse || found.has(out)) continue;
      if (allowed([...steps, { way: out.raw.wayOut, node: null }], rules)) found.add(out);
    }
    for (const link of inner.get(raw) ?? []) {
      if (seen.has(link.to)) continue;
      const next = [...steps, ...link.steps.map((way, i) => ({ way, node: link.nodes[i + 1] }))];
      if (allowed(next, rules)) visit(link.to, next, new Set([...seen, link.to]));
    }
  };
  visit(edge.raw.to, [{ way: edge.raw.wayIn, node: edge.raw.to }], new Set([edge.raw.to]));
  return [...found];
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
