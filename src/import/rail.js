// Stadtbahn- und Straßenbahngleise aus OSM: durchgehende Gleise in Fahrtrichtung mit Haltestellen.
import { dist, lineLength } from './geo.js';

const isTram = (t) => ['light_rail', 'tram'].includes(t?.railway) && !t.service;
const round = (v) => Math.round(v * 100) / 100 + 0;
const isStop = (t) => t && (t.public_transport === 'stop_position' || ['tram_stop', 'stop'].includes(t.railway));

export function buildRails(osm, { proj, inside }) {
  const nodes = new Map(), ways = [], routes = [];
  for (const e of osm.elements ?? []) {
    if (e.type === 'node') nodes.set(e.id, e);
    else if (e.type === 'way' && e.nodes && isTram(e.tags)) ways.push({ id: e.id, tags: e.tags, nodes: e.tags['railway:preferred_direction'] === 'backward' ? [...e.nodes].reverse() : e.nodes });
    else if (e.type === 'relation' && ['light_rail', 'tram'].includes(e.tags?.route)) routes.push(e);
  }
  ways.sort((a, b) => a.id - b.id);
  const xy = new Map([...nodes.values()].map((n) => [n.id, proj.toXY(n.lat, n.lon)]));
  const starts = new Map(ways.map((w) => [w.nodes[0], w])), ends = new Set(ways.map((w) => w.nodes.at(-1)));
  const used = new Set(), rails = [];
  for (const first of [...ways.filter((w) => !ends.has(w.nodes[0])), ...ways]) {
    if (used.has(first)) continue;
    const pts = [], mine = [];
    for (let w = first; w && !used.has(w); w = starts.get(w.nodes.at(-1))) {
      used.add(w); mine.push(w);
      const z = w.tags.tunnel && w.tags.tunnel !== 'no' ? -1 : w.tags.bridge && w.tags.bridge !== 'no' ? 1 : 0;
      for (const id of pts.length ? w.nodes.slice(1) : w.nodes) pts.push({ id, p: xy.get(id), z, way: w });
    }
    // Längstes Stück im Ausschnitt
    let run = [], best = [];
    for (const q of pts) { if (q.p && inside(q.p)) run.push(q); else { if (run.length > best.length) best = run; run = []; } }
    if (run.length > best.length) best = run;
    const geometry = best.map((q) => q.p.map(round));
    if (best.length < 2 || lineLength(geometry) < 60) continue;
    const here = new Set(best.map((q) => q.way.id)), lines = routes.filter((r) => r.members?.some((m) => m.type === 'way' && here.has(m.ref)));
    const refs = [...new Set(lines.map((r) => r.tags.ref).filter(Boolean))].sort(), to = [...new Set(lines.map((r) => r.tags.to).filter(Boolean))];
    // Tempo: das auf der längsten Strecke gültige. In Kurven bremst die Simulation selbst.
    const speeds = new Map();
    best.slice(1).forEach((q, i) => { const v = Number(q.way.tags.maxspeed); if (v) speeds.set(v, (speeds.get(v) ?? 0) + dist(best[i].p, q.p)); });
    const speed = [...speeds].sort((a, b) => b[1] - a[1])[0]?.[0];
    rails.push({
      id: `g${best[0].id}_${best.at(-1).id}`, name: refs.length ? `${refs.join(', ')}${to.length ? ` Richtung ${to.join(', ')}` : ''}` : 'Gleis', lines: refs,
      geometry, z: best.map((q) => q.z), speedKmh: speed ?? 40, partner: null,
      stops: best.filter((q) => isStop(nodes.get(q.id)?.tags)).map((q) => ({ id: `h${q.id}`, name: nodes.get(q.id).tags.name ?? 'Haltestelle', x: round(q.p[0]), y: round(q.p[1]) })),
      osmWays: [...here], estimated: speed ? [] : ['speedKmh'],
    });
  }
  // Gegengleis: entgegengesetzte Richtung, im Mittel am nächsten
  const gap = (a, b) => a.geometry.reduce((s, p) => s + Math.min(...b.geometry.map((q) => dist(p, q))), 0) / a.geometry.length;
  for (const a of rails) {
    const turned = (b) => dist(a.geometry[0], b.geometry.at(-1)) + dist(a.geometry.at(-1), b.geometry[0]) < dist(a.geometry[0], b.geometry[0]) + dist(a.geometry.at(-1), b.geometry.at(-1));
    const b = rails.filter((x) => x !== a && !x.partner && !a.partner && turned(x) && gap(a, x) < 25).sort((x, y) => gap(a, x) - gap(a, y))[0];
    if (b) { a.partner = b.id; b.partner = a.id; }
  }
  return rails.sort((a, b) => (a.id < b.id ? -1 : 1));
}
