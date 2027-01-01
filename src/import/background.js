// Hintergrundkarte: Gebäude, Flächen, Wege, Gleise und Straßen aus denselben OSM-Daten, nur zum Anzeigen.
import { projector } from './geo.js';

const kindOf = (t, rails) => {
  if (t.building) return 'building';
  if (t.railway && ['rail', 'light_rail', 'tram', 'subway'].includes(t.railway)) return rails && ['light_rail', 'tram'].includes(t.railway) && !t.service ? null : t.tunnel === 'yes' ? null : 'rail';
  if (t.highway) return ['footway', 'path', 'steps', 'cycleway', 'pedestrian', 'track'].includes(t.highway) ? 'path' : ['platform', 'proposed', 'construction', 'corridor'].includes(t.highway) ? null : 'road';
  if (t.natural === 'water' || t.waterway === 'riverbank') return 'water';
  if (['grass', 'forest', 'meadow', 'recreation_ground', 'village_green', 'allotments', 'cemetery'].includes(t.landuse) || t.leisure === 'park' || t.leisure === 'garden' || ['wood', 'scrub', 'grassland'].includes(t.natural)) return 'green';
  return null;
};
const DEFAULT_LANES = { service: 1, tertiary_link: 1, secondary_link: 1 };

/** origin wie im Netz, damit beide Dateien deckungsgleich liegen. bbox begrenzt auf {minX, minY, maxX, maxY} in Metern. rails: Stadtbahngleise stehen schon im Netz und fehlen deshalb hier. */
export function buildBackground(osm, origin, bbox, { rails = false } = {}) {
  const proj = projector(origin), xy = new Map(), items = [];
  for (const e of osm.elements ?? []) if (e.type === 'node') xy.set(e.id, proj.toXY(e.lat, e.lon).map((v) => Math.round(v * 10) / 10));
  for (const w of osm.elements ?? []) {
    if (w.type !== 'way' || !w.tags) continue;
    const kind = kindOf(w.tags, rails);
    const pts = (w.nodes ?? []).map((n) => xy.get(n)).filter(Boolean);
    if (!kind || pts.length < 2 || !pts.some(([x, y]) => x > bbox.minX && x < bbox.maxX && y > bbox.minY && y < bbox.maxY)) continue;
    const item = { kind, pts };
    if (kind === 'road') {
      item.width = Math.round((Number(w.tags.width) || (Number(w.tags.lanes) || DEFAULT_LANES[w.tags.highway] || 2) * 3.25) * 10) / 10;
      if (w.tags.name) item.name = w.tags.name;
    }
    if (kind === 'building' && w.tags['addr:housenumber']) item.name = w.tags['addr:housenumber'];
    items.push(item);
  }
  return { format: 'easytrafficsim-background', version: 1, origin, attribution: '© OpenStreetMap-Mitwirkende', license: 'ODbL-1.0', items };
}
