// Prüft ein Netz auf innere Widersprüche. Liefert eine Liste von Fehlern.
import { FORMAT, VERSION } from './build-network.js';

export function validateNetwork(net) {
  const errors = [];
  if (net.format !== FORMAT || net.version !== VERSION) return [`Unbekanntes Format: ${net.format} ${net.version}`];
  const nodes = new Map(net.nodes.map((n) => [n.id, n])), edges = new Map(net.edges.map((e) => [e.id, e]));
  if (nodes.size !== net.nodes.length) errors.push('Doppelte Knoten-ID');
  if (edges.size !== net.edges.length) errors.push('Doppelte Kanten-ID');
  if (!net.meta?.source?.attribution) errors.push('Quellenangabe fehlt');
  for (const e of net.edges) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) errors.push(`${e.id}: Knoten fehlt`);
    if (e.from === e.to) errors.push(`${e.id}: beginnt und endet am selben Knoten`);
    if (!(e.lanes >= 1) || e.laneAccess.length !== e.lanes || (e.laneTurns && e.laneTurns.length !== e.lanes)) errors.push(`${e.id}: Spurangaben passen nicht zusammen`);
    if (!(e.speedKmh > 0)) errors.push(`${e.id}: Tempolimit fehlt`);
    if (e.geometry.length < 2 || !e.geometry.flat().every(Number.isFinite)) errors.push(`${e.id}: Geometrie ungültig`);
    if (e.reverse && edges.get(e.reverse)?.reverse !== e.id) errors.push(`${e.id}: Gegenkante passt nicht`);
  }
  const seen = new Set();
  for (const c of net.connections) {
    const a = edges.get(c.from), b = edges.get(c.to);
    if (seen.has(c.id)) errors.push(`${c.id}: doppelte Verbindung`);
    seen.add(c.id);
    if (!a || !b) { errors.push(`${c.id}: Kante fehlt`); continue; }
    if (a.to !== b.from) errors.push(`${c.id}: Kanten treffen sich nicht`);
    if (c.path && !c.path.flat().every(Number.isFinite)) errors.push(`${c.id}: Verlauf ungültig`);
    if (!(c.fromLane in a.laneAccess) || !(c.toLane in b.laneAccess)) errors.push(`${c.id}: Spur gibt es nicht`);
  }
  for (const s of net.signals) if (nodes.get(s.node)?.control !== 'signal') errors.push(`${s.id}: Knoten ist nicht als Ampel geführt`);
  return errors;
}
