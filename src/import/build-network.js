// Wandelt OSM-Rohdaten (Overpass-JSON) in das Netzformat aus docs/netzformat.md um.
import { projector, lineLength, dist, endHeading } from './geo.js';
import { RANK, isDrivable, directionAttributes } from './tags.js';
import { regionFilter } from './region.js';
import { connectNode } from './connections.js';
import { buildRails } from './rail.js';

export const FORMAT = 'easytrafficsim-network';
export const VERSION = 1;

export const DEFAULTS = {
  mergeDistance: 15, // kürzere Stücke zwischen Kreuzungen werden zusammengefasst (m)
  signalDistance: 40, // Ampel gehört zur nächsten Kreuzung bis zu diesem Abstand (m)
  maxJunctionSize: 90, // größte Ausdehnung einer zusammengefassten Kreuzung (m)
  includeService: false,
};

const isRoundabout = (tags) => tags.junction === 'roundabout' || tags.junction === 'circular';
const signalType = (t) => {
  if (!t) return null;
  if (t.highway === 'traffic_signals') return ['pedestrian_crossing', 'crossing'].includes(t.traffic_signals) ? 'crossing' : 'junction';
  return t.highway === 'crossing' && (t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes') ? 'crossing' : null;
};

export function buildNetwork(osm, options = {}) {
  const opt = { ...DEFAULTS, ...options };
  const { region } = opt;
  const warnings = [];
  const warn = (code, message, refs = []) => warnings.push({ code, message, refs });

  const osmNodes = new Map(), ways = [], restrictions = [];
  for (const el of osm.elements ?? []) {
    if (el.type === 'node') osmNodes.set(el.id, el);
    else if (el.type === 'way' && el.nodes && isDrivable(el.tags, opt)) ways.push(el);
    else if (el.type === 'relation' && el.tags?.type === 'restriction') restrictions.push(el);
  }
  if (!ways.length) throw new Error('Im Ausschnitt wurden keine befahrbaren Straßen gefunden.');
  ways.sort((a, b) => a.id - b.id);
  const wayById = new Map(ways.map((w) => [w.id, w]));

  // --- Koordinaten
  const origin = opt.origin ?? regionCenter(region, ways, osmNodes);
  const proj = projector(origin);
  const xy = new Map();
  for (const n of osmNodes.values()) xy.set(n.id, proj.toXY(n.lat, n.lon));
  const inside = regionFilter(region, { ways, nodeXY: xy, toXY: proj.toXY });

  // --- Segmente im Ausschnitt
  const incident = new Map(), boundary = new Set();
  const segments = [];
  for (const way of ways) {
    for (let i = 1; i < way.nodes.length; i++) {
      const a = way.nodes[i - 1], b = way.nodes[i];
      const pa = xy.get(a), pb = xy.get(b);
      if (a === b) continue;
      if (!pa || !pb || (!inside(pa) && !inside(pb))) {
        boundary.add(a); boundary.add(b);
        continue;
      }
      const seg = { a, b, way, used: false };
      segments.push(seg);
      if (!inside(pa)) boundary.add(a);
      if (!inside(pb)) boundary.add(b);
      for (const n of [a, b]) {
        if (!incident.has(n)) incident.set(n, []);
        incident.get(n).push(seg);
      }
    }
  }
  if (!segments.length) throw new Error('Der Ausschnitt schneidet keine befahrbare Straße.');
  const degree = (n) => incident.get(n)?.length ?? 0;
  const tagsOf = (n) => osmNodes.get(n)?.tags;
  const signalAt = (n) => signalType(tagsOf(n));

  // --- Ketten zwischen "harten" Knoten (Kreuzung, Ende, Ampel, Rand)
  const isHard = (n) => degree(n) !== 2 || boundary.has(n) || !!signalAt(n);
  let chains = [];
  const walkChain = (start, first) => {
    const chain = { nodes: [start], segs: [] };
    let node = start, seg = first;
    while (seg && !seg.used) {
      seg.used = true;
      const forward = seg.a === node;
      chain.segs.push({ way: seg.way, forward });
      node = forward ? seg.b : seg.a;
      chain.nodes.push(node);
      if (isHard(node) || node === start) break;
      seg = incident.get(node).find((s) => !s.used);
    }
    chains.push(finishChain(chain));
  };
  const finishChain = (c) => {
    c.pts = c.nodes.map((n) => xy.get(n));
    c.length = lineLength(c.pts);
    c.a = c.nodes[0];
    c.b = c.nodes[c.nodes.length - 1];
    c.roundabout = c.segs.every((s) => isRoundabout(s.way.tags));
    c.open = { forward: c.segs.every((s) => attr(s, true)), backward: c.segs.every((s) => attr(s, false)) };
    return c;
  };
  const attrCache = new Map();
  /** Eigenschaften eines Segments in Kettenrichtung (along) oder entgegen. */
  function attr(seg, along) {
    const dir = seg.forward === along ? 'forward' : 'backward';
    const key = `${seg.way.id}:${dir}`;
    if (!attrCache.has(key)) attrCache.set(key, directionAttributes(seg.way.tags, dir));
    return attrCache.get(key);
  }
  for (const n of [...incident.keys()].sort((p, q) => p - q)) {
    if (isHard(n)) for (const s of incident.get(n)) if (!s.used) walkChain(n, s);
  }
  for (const s of segments) if (!s.used) walkChain(s.a, s); // Ringe ohne Kreuzung

  // Stummel am Rand oder kurze Sackgassen entfernen
  chains = chains.filter((c) => {
    const stub = (degree(c.a) === 1 || degree(c.b) === 1) && c.length < opt.mergeDistance;
    if (stub) warn('stub_removed', `Kurzer Straßenstummel (${c.length.toFixed(0)} m) weggelassen`, [...new Set(c.segs.map((s) => `way/${s.way.id}`))]);
    return !stub;
  });
  const chainsAt = new Map();
  const indexChains = () => {
    chainsAt.clear();
    for (const c of chains) for (const n of new Set([c.a, c.b])) {
      if (!chainsAt.has(n)) chainsAt.set(n, []);
      chainsAt.get(n).push(c);
    }
  };
  indexChains();

  // --- Kreuzungen zusammenfassen
  const parent = new Map(), members = new Map();
  for (const n of chainsAt.keys()) { parent.set(n, n); members.set(n, [n]); }
  const find = (n) => { while (parent.get(n) !== n) n = parent.get(n); return n; };
  const union = (list) => {
    const roots = [...new Set(list.map(find))];
    if (roots.length < 2) return true;
    const all = roots.flatMap((r) => members.get(r));
    const xs = all.map((n) => xy.get(n)[0]), ys = all.map((n) => xy.get(n)[1]);
    if (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) > opt.maxJunctionSize) return false;
    for (const r of roots) { parent.set(r, roots[0]); members.delete(r); }
    members.set(roots[0], all);
    return true;
  };
  const isJunction = (n) => (chainsAt.get(n)?.length ?? 0) >= 3;
  const clusterHas = (n, pred) => members.get(find(n)).some(pred);
  const signalised = (n) => clusterHas(n, (m) => signalAt(m) === 'junction');
  const shortFirst = [...chains].sort((p, q) => p.length - q.length || p.a - q.a);
  const mergeShort = (limit, pred) => {
    for (const c of shortFirst) if (c.length < limit && !c.roundabout && pred(c)) union([c.a, c.b]);
  };

  mergeShort(opt.mergeDistance, (c) => isJunction(c.a) && isJunction(c.b));
  const attachSignals = (type, target, limit) => {
    for (const n of [...chainsAt.keys()].sort((p, q) => p - q)) {
      if (signalAt(n) !== type || isJunction(n) || clusterHas(n, isJunction)) continue;
      const path = nearest(n, target, limit);
      if (path) union(path);
    }
  };
  /** Kürzester Weg entlang der Straße zu einem Knoten, der `target` erfüllt. */
  function nearest(start, target, limit) {
    const facing = tagsOf(start)?.['traffic_signals:direction'] ?? tagsOf(start)?.direction;
    const queue = [{ n: start, d: 0, path: [start] }], seen = new Set();
    while (queue.length) {
      queue.sort((p, q) => p.d - q.d);
      const cur = queue.shift();
      if (seen.has(cur.n)) continue;
      seen.add(cur.n);
      if (cur.n !== start && target(cur.n)) return cur.path;
      for (const c of chainsAt.get(cur.n)) {
        const out = c.a === cur.n;
        if (!(out ? c.open.forward : c.open.backward)) continue; // nur in Fahrtrichtung suchen
        if (cur.n === start && ['forward', 'backward'].includes(facing)) {
          const seg = out ? c.segs[0] : c.segs[c.segs.length - 1];
          if ((seg.forward === out) !== (facing === 'forward')) continue;
        }
        const d = cur.d + c.length;
        if (d <= limit) queue.push({ n: out ? c.b : c.a, d, path: [...cur.path, out ? c.b : c.a] });
      }
    }
    return null;
  }
  attachSignals('junction', isJunction, opt.signalDistance);
  // Getrennte Fahrbahnen derselben Ampelkreuzung. Liegt eine Haltelinie dazwischen, sind es zwei Kreuzungen.
  mergeShort(35, (c) => isJunction(c.a) && isJunction(c.b) && signalised(c.a) && signalised(c.b));
  attachSignals('crossing', (n) => isJunction(n) && signalised(n), opt.signalDistance);
  mergeShort(opt.signalDistance, (c) => [c.a, c.b].every((n) => signalAt(n) && !clusterHas(n, isJunction)));
  mergeShort(opt.mergeDistance, () => true);

  /** Ampelstandort n aus Richtung prev: 'junction', 'crossing', 'center' (Ampel mitten auf der Kreuzung) oder null. */
  const lampAt = (n, wayId, prev) => {
    const type = signalAt(n);
    if (type !== 'junction') return type;
    const facing = tagsOf(n)['traffic_signals:direction'] ?? tagsOf(n).direction;
    if (!['forward', 'backward'].includes(facing)) return isJunction(n) ? 'center' : 'junction';
    const ids = wayById.get(wayId).nodes, along = ids.some((x, i) => x === prev && ids[i + 1] === n) || (ids.at(-1) === n && ids.at(-2) === prev);
    return along === (facing === 'forward') ? 'junction' : null;
  };

  // --- Ketten in innere Wege und äußere Kanten trennen
  const inner = new Map();
  const addInner = (n, item) => { if (!inner.has(n)) inner.set(n, []); inner.get(n).push(item); };
  const rawEdges = [];
  for (const c of chains) {
    if (find(c.a) === find(c.b)) {
      if (c.length <= opt.maxJunctionSize || c.nodes.length < 3) {
        if (c.open.forward) addInner(c.a, { to: c.b, steps: c.segs.map((s) => s.way.id), nodes: c.nodes });
        if (c.open.backward) addInner(c.b, { to: c.a, steps: c.segs.map((s) => s.way.id).reverse(), nodes: [...c.nodes].reverse() });
        continue;
      }
      // Schleife: in der Mitte teilen, damit keine Kante am selben Knoten beginnt und endet
      let i = 1;
      while (i < c.nodes.length - 2 && lineLength(c.pts.slice(0, i + 1)) < c.length / 2) i++;
      c.forcedSplit = i;
    }
    for (const run of splitRuns(c)) rawEdges.push(run);
  }

  /** Teilt eine Kette dort, wo sich Spuren, Tempo, Name oder Klasse ändern. */
  function splitRuns(c) {
    const key = (s) => JSON.stringify([attr(s, true), attr(s, false), s.way.tags.name ?? '', s.way.tags.highway, isRoundabout(s.way.tags)]);
    let runs = [];
    c.segs.forEach((s, i) => {
      const last = runs[runs.length - 1];
      if (last && last.key === key(s) && i !== c.forcedSplit) last.end = i + 1;
      else runs.push({ key: key(s), start: i, end: i + 1, lead: s });
    });
    const len = (r) => lineLength(c.pts.slice(r.start, r.end + 1));
    const sameWay = (r, q) => !attr(r.lead, true) === !attr(q.lead, true) && !attr(r.lead, false) === !attr(q.lead, false);
    for (;;) {
      const short = runs.filter((r) => len(r) < opt.mergeDistance && runs.length > 1).sort((p, q) => len(p) - len(q));
      let merged = false;
      for (const r of short) {
        const i = runs.indexOf(r);
        const next = [runs[i - 1], runs[i + 1]].filter((q) => q && sameWay(r, q)
          && !(c.forcedSplit != null && Math.max(r.start, q.start) === c.forcedSplit)).sort((p, q) => len(q) - len(p))[0];
        if (!next) continue;
        next.start = Math.min(next.start, r.start);
        next.end = Math.max(next.end, r.end);
        next.absorbed = true;
        runs.splice(i, 1);
        merged = true;
        break;
      }
      if (!merged) break;
    }
    return runs.map((r) => {
      const nodes = c.nodes.slice(r.start, r.end + 1);
      for (const n of [nodes[0], nodes[nodes.length - 1]]) {
        if (!parent.has(n)) { parent.set(n, n); members.set(n, [n]); }
      }
      return { nodes, segs: c.segs.slice(r.start, r.end), lead: r.lead, absorbed: !!r.absorbed };
    });
  }

  // --- Gerichtete Kanten
  const nodeId = (raw) => `n${Math.min(...members.get(find(raw)))}`;
  const edges = [];
  for (const r of rawEdges) {
    const pair = [];
    for (const along of [true, false]) {
      const a = attr(r.lead, along);
      if (!a) continue;
      const nodes = along ? r.nodes : [...r.nodes].reverse();
      const segs = along ? r.segs : [...r.segs].reverse();
      const pts = nodes.map((n) => xy.get(n));
      const tags = r.lead.way.tags;
      const estimated = [...a.estimated];
      if (r.absorbed && !estimated.includes('lanes')) estimated.push('lanes');
      pair.push({
        raw: { from: nodes[0], to: nodes[nodes.length - 1], nodes, wayIn: segs[segs.length - 1].way.id, wayOut: segs[0].way.id, roundabout: isRoundabout(tags),
          segDirs: segs.map((s) => (s.forward === along ? 'forward' : 'backward')) },
        id: `e${nodes[0]}_${nodes[nodes.length - 1]}`,
        from: nodeId(nodes[0]), to: nodeId(nodes[nodes.length - 1]),
        name: tags.name ?? tags.ref ?? '', highway: tags.highway, rank: RANK[tags.highway],
        lanes: a.lanes, laneAccess: a.laneAccess, laneTurns: a.turns,
        speedKmh: a.speedKmh, ...(a.speedConditional ? { speedConditional: a.speedConditional } : {}),
        ...(levelOf(tags) ? { level: levelOf(tags) } : {}),
        length: round(lineLength(pts)), geometry: pts.map((p) => p.map(round)),
        approach: 'none', reverse: null,
        osmWays: [...new Set(segs.map((s) => s.way.id))], estimated,
      });
    }
    edges.push(...pair);
    if (pair.length === 2) { pair[0].partner = pair[1]; pair[1].partner = pair[0]; }
  }
  const byId = Map.groupBy ? Map.groupBy(edges, (e) => e.id) : edges.reduce((m, e) => m.set(e.id, [...(m.get(e.id) ?? []), e]), new Map());
  for (const list of byId.values()) if (list.length > 1) for (const e of list) e.id += `_v${e.raw.nodes[1]}`;
  for (const e of edges) { e.reverse = e.partner?.id ?? null; }

  // --- Knoten, Regelung, Abbiegebeziehungen
  const usedRoots = new Set(edges.flatMap((e) => [find(e.raw.from), find(e.raw.to)]));
  const rules = parseRestrictions(restrictions, wayById, warn);
  const nodes = [], connections = [], signals = [];
  for (const root of usedRoots) {
    const raw = [...members.get(root)].sort((p, q) => p - q);
    const id = `n${raw[0]}`;
    const inEdges = edges.filter((e) => e.to === id), outEdges = edges.filter((e) => e.from === id);
    const legs = new Set([...inEdges, ...outEdges].map((e) => [e.id, e.reverse].filter(Boolean).sort()[0]));
    const pts = raw.map((n) => xy.get(n));
    const hasSignal = raw.some((n) => signalAt(n));
    const node = {
      id,
      x: round(pts.reduce((s, p) => s + p[0], 0) / pts.length), y: round(pts.reduce((s, p) => s + p[1], 0) / pts.length),
      kind: legs.size >= 3 ? 'junction' : hasSignal ? 'crossing' : legs.size === 1 ? 'end' : 'passthrough',
      control: 'none', boundary: raw.some((n) => boundary.has(n)), osmNodes: raw, estimated: [],
    };
    for (const n of raw) {
      const type = signalAt(n);
      if (type) signals.push({ id: `s${n}`, x: round(xy.get(n)[0]), y: round(xy.get(n)[1]), node: id, type });
    }
    setControl(node, inEdges, outEdges, hasSignal, tagsOf, xy, opt);
    connections.push(...connectNode({ node, inEdges, outEdges, inner, rules, warn, xy, wayById, lampAt: hasSignal ? lampAt : null }));
    nodes.push(node);
  }
  for (const r of rules) if (r.unsupported) warn('restriction_ignored', r.unsupported, [`relation/${r.id}`]);
  for (const e of edges) if (e.length < opt.mergeDistance) warn('short_edge', `Kante ${e.id} ist nur ${e.length} m lang`, [e.id]);
  // Hinweise zu weggelassenen Dingen
  if (!nodes.some((n) => n.boundary || n.kind === 'end')) warn('no_boundary', 'Das Netz hat keine offenen Enden');

  for (const e of edges) { delete e.raw; delete e.partner; }
  const rails = buildRails(osm, { proj, inside });
  const byKey = (p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0);
  return {
    format: FORMAT, version: VERSION,
    meta: {
      name: opt.name ?? (region.type === 'street' ? `${region.street}, ${region.area}` : 'Kartenausschnitt'),
      origin, region, drivingSide: 'right',
      source: {
        name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/', license: 'ODbL-1.0',
        licenseUrl: 'https://www.openstreetmap.org/copyright', attribution: '© OpenStreetMap-Mitwirkende',
        dataTimestamp: osm.osm3s?.timestamp_osm_base ?? newestEdit(osm),
      },
      importOptions: { mergeDistance: opt.mergeDistance, signalDistance: opt.signalDistance, maxJunctionSize: opt.maxJunctionSize, includeService: opt.includeService },
    },
    nodes: nodes.sort(byKey), edges: edges.sort(byKey), connections: connections.sort(byKey), signals: signals.sort(byKey), ...(rails.length ? { rails } : {}), warnings,
  };
}

/** Ersatz für den Datenstand, wenn die Quelle keinen nennt: jüngste Änderung im Ausschnitt. */
function newestEdit(osm) {
  return (osm.elements ?? []).reduce((max, e) => (e.timestamp > (max ?? '') ? e.timestamp : max), null);
}

/** Tunnel -1, Brücke 1, sonst 0. */
const levelOf = (t) => (t.tunnel && !['no', 'building_passage'].includes(t.tunnel) ? -1 : t.bridge && t.bridge !== 'no' ? 1 : 0);
const round = (v) => Math.round(v * 100) / 100 + 0;

function regionCenter(region, ways, osmNodes) {
  let { south, west, north, east } = region;
  if (region.type !== 'bbox') {
    const pts = ways.filter((w) => w.tags.name === region.street).flatMap((w) => w.nodes.map((n) => osmNodes.get(n))).filter(Boolean);
    if (!pts.length) throw new Error(`Straße "${region.street}" wurde in den Kartendaten nicht gefunden.`);
    const lats = pts.map((p) => p.lat), lons = pts.map((p) => p.lon);
    [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  }
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  return { lat: r6((south + north) / 2), lon: r6((west + east) / 2) };
}

function parseRestrictions(relations, wayById, warn) {
  const rules = [];
  for (const rel of relations) {
    const kind = rel.tags.restriction ?? rel.tags['restriction:motorcar'];
    if (!kind) {
      if (rel.tags['restriction:conditional']) warn('restriction_conditional', 'Zeitlich begrenztes Abbiegeverbot nicht übernommen', [`relation/${rel.id}`]);
      continue;
    }
    if (rel.tags.only && !['motorcar', 'motor_vehicle'].includes(rel.tags.only)) continue; // z. B. nur für Lkw
    if ((rel.tags.except ?? '').split(';').some((v) => ['motorcar', 'motor_vehicle'].includes(v.trim()))) continue;
    const pick = (role, type) => rel.members.filter((m) => m.role === role && (!type || m.type === type)).map((m) => m.ref);
    const rule = { id: rel.id, only: kind.startsWith('only_'), kind, from: pick('from', 'way'), to: pick('to', 'way'), viaNodes: pick('via', 'node'), viaWays: pick('via', 'way') };
    if (!rule.from.some((w) => wayById.has(w))) continue;
    if (!rule.to.length || (!rule.viaNodes.length && !rule.viaWays.length)) rule.unsupported = 'Unvollständige Abbiegebeschränkung nicht übernommen';
    rules.push(rule);
  }
  return rules;
}

/** Legt fest, wie der Knoten geregelt ist und was an jeder Zufahrt gilt. */
function setControl(node, inEdges, outEdges, hasSignal, tagsOf, xy, opt) {
  if (hasSignal) {
    node.control = 'signal';
    for (const e of inEdges) e.approach = 'signal';
    return;
  }
  if (node.kind !== 'junction') return;
  // Schilder am Ende der Zufahrt
  let signed = false;
  for (const e of inEdges) {
    const { nodes, segDirs } = e.raw;
    let d = 0;
    for (let i = nodes.length - 1; i > 0; i--) {
      if (i < nodes.length - 1) d += dist(xy.get(nodes[i]), xy.get(nodes[i + 1]));
      if (d > opt.signalDistance || d > e.length / 2) break;
      const t = tagsOf(nodes[i]);
      if (!['give_way', 'stop'].includes(t?.highway)) continue;
      if (['forward', 'backward'].includes(t.direction) && t.direction !== segDirs[i - 1]) continue;
      e.approach = t.highway === 'stop' ? 'stop' : 'yield';
      signed = true;
      break;
    }
  }
  const open = inEdges.filter((e) => e.approach === 'none');
  const rank = (e) => (e.raw.roundabout ? 100 : e.rank);
  const top = Math.max(...inEdges.map(rank));
  if (signed) {
    node.control = 'priority';
    for (const e of open) {
      // Neben beschilderten Zufahrten: niedrigere Klasse wartet, der Rest hat Vorfahrt
      e.approach = open.length > 1 && rank(e) < Math.max(...open.map(rank)) ? 'yield' : 'priority';
      e.estimated.push('approach');
    }
    return;
  }
  node.estimated.push('control');
  let main = inEdges.filter((e) => rank(e) === top);
  if (main.length === inEdges.length && top < 5) {
    node.control = 'right_before_left';
    for (const e of inEdges) e.approach = 'right_before_left';
  } else {
    if (main.length > 2 && top < 100) {
      // Mehrere gleichrangige Hauptstraßen: das geradeste Paar gilt als Vorfahrtstraße
      let best = null;
      for (const p of main) for (const q of main) {
        if (p === q) continue;
        const straight = Math.abs(Math.cos((endHeading(p.geometry) - endHeading(q.geometry)) / 2));
        const score = straight - (p.name && p.name === q.name ? 1 : 0);
        if (!best || score < best.score) best = { score, pair: [p, q] };
      }
      main = best.pair;
    }
    node.control = 'priority';
    for (const e of inEdges) e.approach = main.includes(e) ? 'priority' : 'yield';
  }
  for (const e of inEdges) e.estimated.push('approach');
}
