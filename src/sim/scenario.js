// Szenario = Verkehrsnachfrage und Ampelprogramme. Getrennt vom Netz, damit ein neuer Import sie nicht überschreibt.
import { turnAngle } from './geometry.js';
import { completeRail } from './rail.js';

// Grobe Annahme in Kfz/h je Straßenklasse, nur damit ein frisch importiertes Netz läuft. Keine Zählwerte.
const VOLUME = { motorway: 1500, trunk: 1000, primary: 600, secondary: 240, tertiary: 100, unclassified: 50, residential: 20, living_street: 15 };
function guessVolume(node, edges) {
  const most = Math.max(...edges.map((e) => (e.highway ? VOLUME[e.highway.replace('_link', '')] ?? 40 : 250 * e.lanes.length)));
  return node.kind === 'end' && node.source === false ? Math.min(most, 20) : most; // Sackgasse
}

/** Kreuzen sich zwei Zufahrten ungeregelt? Zwei Linksabbieger gegeneinander dürfen zusammen fahren. */
const clash = (node, a, b) => node.conns.some((c) => c.fromEdge === a && !c.free && c.conflicts.some((k) => k.other.fromEdge === b && !k.other.free && !k.yields && !k.hasPriority && !(c.turn === 'left' && k.other.turn === 'left')));

/**
 * Standardschaltung: gegenüberliegende Zufahrten fahren zusammen, die wichtigste Richtung zuerst.
 * Alle Ampeln haben denselben Umlauf, damit dicht benachbarte Knoten nicht gegeneinander laufen. Alles geschätzt.
 */
export function defaultProgram(node, cycle = 90) {
  const groups = [], yellow = 3, allRed = 2;
  for (const e of node.in.filter((x) => node.movements.some((m) => m.startsWith(`${x.id}>`)))) {
    const h = e.lanes.find((l) => l.conns.length).conns[0].heading;
    const weight = (e.highway ? VOLUME[e.highway.replace('_link', '')] ?? 40 : 250) / e.lanes.length;
    const g = groups.find((x) => { const a = Math.abs(turnAngle(x.h, h)); return (a < Math.PI / 4 || a > Math.PI * 0.75) && !x.edges.some((o) => clash(node, e, o)); });
    if (g) { g.edges.push(e); g.weight = Math.max(g.weight, weight); } else groups.push({ h, edges: [e], weight });
  }
  groups.sort((a, b) => b.weight - a.weight);
  const name = (g) => [...new Set(g.edges.map((e) => e.name).filter(Boolean))].join(' / ');
  const phases = groups.map((g, i) => ({
    name: name(g) || `Phase ${i + 1}`, green: 0, movements: node.movements.filter((m) => g.edges.some((e) => m.startsWith(`${e.id}>`))),
  }));
  let left = cycle;
  if (phases.length < 2) { phases.push({ name: 'Fußgänger', green: 12, movements: [] }); left -= 12; }
  left -= phases.length * (yellow + allRed) + groups.length * 10;
  const total = groups.reduce((x, g) => x + g.weight, 0);
  groups.forEach((g, i) => { phases[i].green = 10 + Math.max(0, Math.round((left * g.weight) / total)); });
  return { offset: 0, yellow, allRed, phases, estimated: true };
}

/** Ergänzt alles, was im Szenario für dieses Netz fehlt, und entfernt, was nicht mehr passt. */
export function completeScenario(rt, scenario = {}) {
  const s = {
    format: 'easytrafficsim-scenario', version: 1, name: 'Szenario', seed: 1, truckShare: 0.05, ...structuredClone(scenario),
  };
  s.demand = { origins: {}, destinations: {}, ...s.demand };
  s.signals = { ...s.signals };
  const { origins, destinations } = s.demand;
  for (const n of rt.nodes.values()) {
    if (n.boundary) {
      if (n.out.length) origins[n.id] ??= guessVolume(n, n.out); else delete origins[n.id];
      if (n.in.length) destinations[n.id] ??= guessVolume(n, n.in); else delete destinations[n.id];
    }
    if (n.signal && n.conns.length) {
      if (s.signals[n.id]) {
        const { phases } = s.signals[n.id];
        const gone = phases.filter((p) => p.movements.length && !(p.movements = p.movements.filter((m) => n.movements.includes(m))).length);
        if (gone.length < phases.length) s.signals[n.id].phases = phases.filter((p) => !gone.includes(p)); // Phase ohne verbliebene Fahrbeziehung
      } else s.signals[n.id] = defaultProgram(n);
    } else delete s.signals[n.id];
  }
  for (const m of [origins, destinations]) for (const id of Object.keys(m)) if (!rt.nodes.get(id)?.boundary) delete m[id];
  for (const id of Object.keys(s.signals)) if (!rt.nodes.has(id)) delete s.signals[id];
  if (rt.tracks.size) s.rail = completeRail([...rt.tracks.values()], s.rail); else delete s.rail;
  return s;
}

export function validateScenario(s) {
  if (s?.format !== 'easytrafficsim-scenario') return ['Das ist kein EasyTrafficSim-Szenario.'];
  if (s.version !== 1) return [`Szenarioformat Version ${s.version} wird nicht unterstützt.`];
  const errors = [];
  for (const [id, p] of Object.entries(s.signals ?? {})) {
    if (!p.phases?.length || p.phases.some((f) => !(f.green > 0) || !Array.isArray(f.movements))) errors.push(`Ampel ${id}: ungültige Phasen.`);
    if (!(p.yellow >= 0) || !(p.allRed >= 0)) errors.push(`Ampel ${id}: ungültige Zwischenzeiten.`);
  }
  for (const m of [s.demand?.origins, s.demand?.destinations]) for (const [id, v] of Object.entries(m ?? {})) if (!(v >= 0)) errors.push(`Nachfrage ${id}: ungültige Menge.`);
  const r = s.rail;
  if (r && !([r.trainLength, r.dwell, r.lead].every((v) => v === undefined || v >= 0) && Object.values(r.tracks ?? {}).every((t) => t.headway >= 0 && Number.isFinite(t.offset ?? 0)))) errors.push('Bahn: ungültiger Fahrplan.');
  return errors;
}
