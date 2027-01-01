// Wählbarer Ausschnitt: Rechteck oder Korridor um eine Straße.
import { pointSegmentDistance } from './geo.js';

const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const HIGHWAYS = '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)(_link)?$"]';

export function parseBbox(text) {
  const [south, west, north, east] = String(text).split(',').map(Number);
  if (![south, west, north, east].every(Number.isFinite) || south >= north || west >= east || Math.abs(south) > 90 || Math.abs(north) > 90) {
    throw new Error('Ausschnitt bitte als "süd,west,nord,ost" in Grad angeben, z. B. 48.725,9.105,48.732,9.118');
  }
  return { type: 'bbox', south, west, north, east };
}

export function overpassQuery(region) {
  // Knoten brauchen ihre Tags (Ampeln, Schilder), daher "out body" auch für sie.
  const finish = '(.r;>;);\nout body qt;\nrel(bw.r)["type"="restriction"];\nout body qt;\n';
  // Stadtbahngleise im Umkreis mit ihren Linien
  const tram = (where) => `way(${where})["railway"~"^(light_rail|tram)$"]->.t;\n(.t;>;);\nout body qt;\nrel(bw.t)["route"~"^(light_rail|tram)$"];\nout body qt;\n`;
  if (region.type === 'bbox') {
    const b = [region.south, region.west, region.north, region.east].join(',');
    return `[out:json][timeout:90];\nway(${b})${HIGHWAYS}->.r;\n${finish}${tram(b)}`;
  }
  const lookup = `area["name"="${q(region.area)}"]["boundary"="administrative"]->.a;\nway(area.a)["highway"]["name"="${q(region.street)}"]->.s;\n`;
  return `[out:json][timeout:90];\n${lookup}way(around.s:${Number(region.radius)})${HIGHWAYS}->.r;\n${finish}${tram(`around.s:${Number(region.radius)}`)}`;
}

/** Liefert eine Prüffunktion: liegt der Punkt (lokale Koordinaten) im Ausschnitt? */
export function regionFilter(region, { ways, nodeXY, toXY }) {
  if (region.type === 'bbox') {
    const [x0, y0] = toXY(region.south, region.west), [x1, y1] = toXY(region.north, region.east);
    return ([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
  }
  const segs = [];
  for (const w of ways) {
    if (w.tags?.name !== region.street) continue;
    for (let i = 1; i < w.nodes.length; i++) {
      const a = nodeXY.get(w.nodes[i - 1]), b = nodeXY.get(w.nodes[i]);
      if (a && b) segs.push([a, b]);
    }
  }
  if (!segs.length) throw new Error(`Straße "${region.street}" wurde in den Kartendaten nicht gefunden.`);
  return (p) => segs.some(([a, b]) => pointSegmentDistance(p, a, b) <= region.radius);
}
