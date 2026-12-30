// Erfundenes Mini-Netz, nur für Tests. Keine echten Kartendaten.
import { projector } from '../src/import/geo.js';
const p = projector({ lat: 48.7, lon: 9.1 });
export function osm(nodes, ways, relations = []) {
  return { elements: [
    ...Object.entries(nodes).map(([id, [x, y, tags]]) => { const [lat, lon] = p.toLatLon(x, y); return { type: 'node', id: +id, lat, lon, ...(tags ? { tags } : {}) }; }),
    ...ways.map(([id, ns, tags]) => ({ type: 'way', id, nodes: ns, tags })),
    ...relations.map(([id, tags, members]) => ({ type: 'relation', id, tags: { type: 'restriction', ...tags }, members: members.map(([type, ref, role]) => ({ type, ref, role })) })),
  ] };
}
const box = (m) => { const [south, west] = p.toLatLon(-m, -m), [north, east] = p.toLatLon(m, m); return { type: 'bbox', south, west, north, east }; };
export const region = box(500);
export const small = box(150);

/** Straße mit getrennten Fahrbahnen (je 2 Spuren), Querstraße, Ampeln an den Haltelinien. */
export const dual = () => osm({
  1: [-300, 10], 2: [-25, 10], 3: [0, 10], 4: [300, 10], // Fahrbahn Richtung Westen (y=10)
  5: [-300, -10], 6: [0, -10], 7: [25, -10], 8: [300, -10], // Richtung Osten (y=-10)
  9: [0, 200], 10: [0, -200],
  11: [20, 10, { highway: 'traffic_signals' }], 12: [-20, -10, { highway: 'traffic_signals' }],
  13: [0, 30, { highway: 'traffic_signals' }], 14: [0, -30, { highway: 'traffic_signals' }],
}, [
  [100, [4, 11, 3, 2, 1], { highway: 'primary', name: 'Haupt', oneway: 'yes', lanes: '2', maxspeed: '50', 'turn:lanes': 'left;through|through;right' }],
  [101, [5, 12, 6, 7, 8], { highway: 'primary', name: 'Haupt', oneway: 'yes', lanes: '2', maxspeed: '50' }],
  [102, [9, 13, 3, 6, 14, 10], { highway: 'residential', name: 'Quer' }],
]);
