// Varianten: gespeicherte Stände desselben Ausschnitts, gemessen mit gleichen Verkehrsmengen und gleichem Bahntakt.
import { Simulation } from '../src/sim/simulation.js';
import { compile } from '../src/sim/network.js';

const WARMUP = 900, HOUR = 3600, SEEDS = 3;
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

export const snapshot = (name, net, scenario) => structuredClone({ name, network: net, signals: scenario.signals, origins: scenario.demand.origins, destinations: scenario.demand.destinations, tracks: scenario.rail?.tracks ?? {} });
/** Gemeinsame Annahmen. Ändern sie sich, sind alte Ergebnisse nicht mehr vergleichbar. */
export const assumptions = (s) => JSON.stringify([s.demand, s.truckShare, s.seed, s.rail]);
export const sameState = (v, net, scenario) => JSON.stringify([v.network, v.signals]) === JSON.stringify([net, scenario.signals]);

/** Szenario einer Variante: eigene Ampeln, sonst die aktuellen Annahmen. */
export function scenarioFor(v, now) {
  const s = structuredClone(now);
  s.signals = structuredClone(v.signals);
  s.demand = { origins: { ...v.origins, ...now.demand.origins }, destinations: { ...v.destinations, ...now.demand.destinations } };
  if (now.rail) s.rail = { ...structuredClone(now.rail), tracks: { ...v.tracks, ...now.rail.tracks } };
  return s;
}

/** Ampelkreuzungen und Knoten, die im Ausgangszustand ein Gleis kreuzt. */
export const railNodes = (net) => new Set(compile(net).sites.flatMap((s) => s.zones).filter((z) => z.path.kind === 'conn').map((z) => z.path.node.id));

function summary(reports, nodes) {
  const at = (r) => { const a = r.approaches.filter((x) => nodes.has(x.node)), n = a.reduce((s, x) => s + x.vehicles, 0); return n ? a.reduce((s, x) => s + x.wait * x.vehicles, 0) / n : 0; };
  const m = (f) => mean(reports.map(f));
  return {
    wait: m((r) => r.network.wait), flow: m((r) => r.network.flow), focus: m(at),
    sites: reports[0].rail.crossings.length, closed: m((r) => r.rail.crossings.reduce((s, c) => s + c.closedMinutes, 0)), train: m((r) => r.rail.time),
  };
}

/** Misst alle Varianten nacheinander in kurzen Häppchen. Liefert ein Objekt mit stop(). */
export function measureAll(list, now, { onProgress, onResult, onDone }) {
  const nodes = railNodes(list[0].network), total = list.length * SEEDS * (WARMUP + HOUR), key = assumptions(now);
  let i = 0, seed = 0, sim = null, t = 0, done = 0, reports = [], stopped = false;
  const work = () => {
    if (stopped) return;
    const until = performance.now() + 30;
    while (performance.now() < until) {
      if (!sim) { const s = scenarioFor(list[i], now); s.seed = now.seed + seed; sim = new Simulation(structuredClone(list[i].network), s); t = 0; }
      sim.run(5); t += 5; done += 5;
      if (t === WARMUP) sim.resetMetrics();
      if (t < WARMUP + HOUR) continue;
      reports.push(sim.metrics.report()); sim = null;
      if (++seed < SEEDS) continue;
      list[i].result = { key, ...summary(reports, nodes) };
      onResult(); reports = []; seed = 0;
      if (++i === list.length) { stopped = true; onDone(); return; }
    }
    onProgress(done / total);
    setTimeout(work);
  };
  setTimeout(work);
  return { stop() { stopped = true; } };
}
