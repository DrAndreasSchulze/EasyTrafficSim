// Erzeugt das schematische Beispielnetz samt Szenario. Aufruf: node tools/make-example.mjs
import { writeFileSync } from 'node:fs';

const bend = (x, y) => [Math.round(x * 100) / 100, Math.round((y + 14 * Math.sin(x / 210)) * 100) / 100];
const nodes = [], edges = [];
const node = (id, x, y, extra = {}) => { const [px, py] = bend(x, y); nodes.push({ id, x: px, y: py, control: 'none', kind: 'junction', boundary: false, estimated: ['x', 'y'], ...extra }); };
const line = (a, b) => { const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20)); return Array.from({ length: n + 1 }, (_, i) => bend(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n)); };
const edge = (from, to, name, geometry, lanes, approach, extra = {}) => edges.push({
  id: `${from}_${to}`, from, to, name, lanes, speedKmh: 50, geometry, approach, reverse: null, laneTurns: null, estimated: ['lanes', 'speedKmh', 'geometry'], ...extra,
});
const road = (a, b, pa, pb, name, [lab, lba], [appB, appA], extra = {}) => {
  edge(a, b, name, line(pa, pb), lab, appB, { reverse: `${b}_${a}`, ...extra });
  edge(b, a, name, line(pb, pa), lba, appA, { reverse: `${a}_${b}`, ...extra });
};
const end = { kind: 'end', boundary: true }, pass = { kind: 'passthrough' };

node('west', -430, 0, { ...end, label: 'Möhringer Landstraße West' });
node('quer', -270, 0, { control: 'priority', label: 'Querstraße (Platzhalter)' });
node('quer_s', -270, -120, { ...end, label: 'Querstraße (Platzhalter)' });
const C = [-90, 0], R = 16;
node('kv_w', C[0] - R, 0, { control: 'priority', radius: 5, label: 'Kreisverkehr Am Wallgraben, Zufahrt West' });
node('kv_s', C[0], -R, { control: 'priority', radius: 5, label: 'Kreisverkehr Am Wallgraben, Zufahrt Süd' });
node('kv_o', C[0] + R, 0, { control: 'priority', radius: 5, label: 'Kreisverkehr Am Wallgraben, Zufahrt Ost' });
node('wall', -90, -150, { ...end, label: 'Am Wallgraben' });
node('r_w', 70, 0, pass);
node('rampe', 130, 0, { control: 'signal', label: 'Rampe Nord-Süd-Straße' });
node('r_n', 130, 60, pass);
node('ramp_n', 130, 170, { ...end, label: 'Rampe Nord-Süd-Straße' });
node('a_w', 260, 0, pass);
node('alb', 320, 0, { control: 'signal', label: 'Albstadtweg' });
node('a_o', 380, 0, pass);
node('alb_n', 320, 120, { ...end, label: 'Albstadtweg Nord' });
node('alb_s', 320, -120, { ...end, label: 'Albstadtweg Süd' });
node('ost', 500, 0, { ...end, label: 'Vaihinger Straße Ost' });

const ML = 'Möhringer Landstraße', VS = 'Vaihinger Straße', RA = 'Rampe Nord-Süd-Straße', AL = 'Albstadtweg';
road('west', 'quer', [-430, 0], [-270, 0], ML, [1, 1], ['priority', 'none']);
road('quer_s', 'quer', [-270, -120], [-270, 0], 'Querstraße (Platzhalter)', [1, 1], ['yield', 'none'], { speedKmh: 30 });
road('quer', 'kv_w', [-270, 0], [C[0] - R, 0], ML, [1, 1], ['yield', 'priority']);
road('wall', 'kv_s', [-90, -150], [C[0], -R], 'Am Wallgraben', [1, 1], ['yield', 'none']);
const arc = (a0, a1) => Array.from({ length: 9 }, (_, i) => { const a = ((a0 + ((a1 - a0) * i) / 8) * Math.PI) / 180, b = bend(C[0], 0); return [b[0] + R * Math.cos(a), b[1] + R * Math.sin(a)].map((v) => Math.round(v * 100) / 100); });
for (const [id, a] of [['kv_w', 180], ['kv_s', 270], ['kv_o', 0]]) { const n = nodes.find((x) => x.id === id); [n.x, n.y] = arc(a, a)[0]; }
const ring = { speedKmh: 25 };
edge('kv_w', 'kv_s', 'Kreisverkehr', arc(180, 270), 1, 'priority', ring);
edge('kv_s', 'kv_o', 'Kreisverkehr', arc(270, 360), 1, 'priority', ring);
edge('kv_o', 'kv_w', 'Kreisverkehr', arc(0, 180), 1, 'priority', ring);
road('kv_o', 'r_w', [C[0] + R, 0], [70, 0], ML, [1, 1], ['none', 'yield']);
road('r_w', 'rampe', [70, 0], [130, 0], VS, [2, 1], ['signal', 'none']);
road('ramp_n', 'r_n', [130, 170], [130, 60], RA, [1, 1], ['none', 'none']);
road('r_n', 'rampe', [130, 60], [130, 0], RA, [2, 1], ['signal', 'none']);
road('rampe', 'a_w', [130, 0], [260, 0], VS, [1, 1], ['none', 'signal']);
road('a_w', 'alb', [260, 0], [320, 0], VS, [2, 1], ['signal', 'none']);
road('alb', 'a_o', [320, 0], [380, 0], VS, [1, 2], ['none', 'signal']);
road('a_o', 'ost', [380, 0], [500, 0], VS, [1, 1], ['none', 'none']);
road('alb_n', 'alb', [320, 120], [320, 0], AL, [1, 1], ['signal', 'none'], { speedKmh: 30 });
road('alb_s', 'alb', [320, -120], [320, 0], AL, [1, 1], ['signal', 'none'], { speedKmh: 30 });

const network = {
  format: 'easytrafficsim-network', version: 1,
  meta: {
    name: 'Möhringer Landstraße / Vaihinger Straße (schematisch)',
    note: 'Von Hand angelegt, nicht maßstäblich. Straßennamen und die Knoten Kreisverkehr Am Wallgraben, Rampe Nord-Süd-Straße und Albstadtweg gibt es wirklich. Lage, Abstände, Richtung der Seitenarme, Spuren und Tempolimits sind geschätzt. Die Querstraße im Westen ist ein Platzhalter.',
    origin: null, region: 'Stuttgart', source: { name: 'Handarbeit', license: null, attribution: null },
  },
  nodes, edges, connections: [], signals: [], warnings: ['Schematisches Netz, nicht für Aussagen über die echte Straße geeignet.'],
};
const mv = (...pairs) => pairs.map(([a, b, c]) => `${a}_${b}>${b}_${c}`);
const scenario = {
  format: 'easytrafficsim-scenario', version: 1, name: 'Spitzenstunde (geschätzt)', network: 'moehringer-landstrasse-schematisch',
  note: 'Alle Verkehrsmengen und Ampelzeiten sind geschätzt, keine Zählwerte.', estimated: ['demand', 'signals', 'truckShare'],
  seed: 1, truckShare: 0.05,
  demand: {
    origins: { west: 450, quer_s: 60, wall: 300, ramp_n: 400, alb_n: 100, alb_s: 130, ost: 500 },
    destinations: { west: 450, quer_s: 50, wall: 300, ramp_n: 400, alb_n: 90, alb_s: 120, ost: 500 },
  },
  signals: {
    rampe: { offset: 0, yellow: 3, allRed: 2, estimated: true, phases: [
      { name: 'Hauptstraße', green: 32, movements: mv(['r_w', 'rampe', 'a_w'], ['r_w', 'rampe', 'r_n'], ['a_w', 'rampe', 'r_w'], ['a_w', 'rampe', 'r_n']) },
      { name: 'Linksabbieger zur Rampe', green: 12, movements: mv(['r_w', 'rampe', 'r_n'], ['r_w', 'rampe', 'a_w'], ['r_n', 'rampe', 'r_w']) },
      { name: 'Rampe', green: 21, movements: mv(['r_n', 'rampe', 'r_w'], ['r_n', 'rampe', 'a_w']) },
    ] },
    alb: { offset: 20, yellow: 3, allRed: 2, estimated: true, phases: [
      { name: 'Hauptstraße', green: 48, movements: mv(['a_w', 'alb', 'a_o'], ['a_w', 'alb', 'alb_n'], ['a_w', 'alb', 'alb_s'], ['a_o', 'alb', 'a_w'], ['a_o', 'alb', 'alb_n'], ['a_o', 'alb', 'alb_s']) },
      { name: 'Albstadtweg', green: 22, movements: mv(['alb_n', 'alb', 'alb_s'], ['alb_n', 'alb', 'a_w'], ['alb_n', 'alb', 'a_o'], ['alb_s', 'alb', 'alb_n'], ['alb_s', 'alb', 'a_w'], ['alb_s', 'alb', 'a_o']) },
    ] },
  },
};
writeFileSync(new URL('../data/networks/moehringer-landstrasse-schematisch.json', import.meta.url), JSON.stringify(network, null, 1) + '\n');
writeFileSync(new URL('../data/scenarios/moehringer-landstrasse-schematisch.json', import.meta.url), JSON.stringify(scenario, null, 1) + '\n');
