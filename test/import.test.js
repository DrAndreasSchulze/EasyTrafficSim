import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNetwork } from '../src/import/build-network.js';
import { validateNetwork } from '../src/import/validate.js';
import { directionAttributes } from '../src/import/tags.js';
import { overpassQuery, parseBbox } from '../src/import/region.js';
import { osm, dual, region, small } from './fixture.js';

const build = (data, opts) => {
  const net = buildNetwork(data, { region, ...opts });
  assert.deepEqual(validateNetwork(net), []);
  return net;
};
const turns = (net, from) => [...new Set(net.connections.filter((c) => c.from === from).map((c) => `${c.turn}:${c.to}`))].sort();
const cross = { 1: [0, 0], 2: [0, 100], 3: [100, 0], 4: [0, -100], 5: [-100, 0] };
const plain = { highway: 'residential' };

test('getrennte Fahrbahnen werden zu einer Ampelkreuzung', () => {
  const net = build(dual());
  assert.equal(net.nodes.length, 7);
  const j = net.nodes.filter((n) => n.kind === 'junction');
  assert.equal(j.length, 1);
  assert.equal(j[0].control, 'signal');
  assert.equal(net.signals.length, 4);
  // Zufahrt endet an der Haltelinie
  assert.deepEqual(net.edges.find((e) => e.id === 'e4_11').geometry.at(-1), [20, 10]);
  assert.deepEqual(turns(net, 'e4_11'), ['left:e14_10', 'right:e13_9', 'through:e3_1']);
  assert.deepEqual(turns(net, 'e5_12'), ['left:e13_9', 'right:e14_10', 'through:e6_8']);
  // Pfeile sind belegt, ohne Pfeile ist die Spurwahl geschätzt
  assert.ok(net.connections.filter((c) => c.from === 'e4_11').every((c) => !c.estimated.length));
  assert.ok(net.connections.filter((c) => c.from === 'e5_12').every((c) => c.estimated.length));
  assert.deepEqual(net.connections.filter((c) => c.from === 'e4_11' && c.turn === 'right').map((c) => c.fromLane), [0]);
});

test('Abbiegeverbot und Gebot werden beachtet', () => {
  const ways = [[10, [2, 1], plain], [11, [1, 3], plain], [12, [1, 4], plain], [13, [5, 1], plain]];
  const no = build(osm(cross, ways, [[1, { restriction: 'no_left_turn' }, [['way', 10, 'from'], ['node', 1, 'via'], ['way', 11, 'to']]]]));
  assert.deepEqual(turns(no, 'e2_1'), ['right:e1_5', 'through:e1_4']);
  const only = build(osm(cross, ways, [[1, { restriction: 'only_straight_on' }, [['way', 10, 'from'], ['node', 1, 'via'], ['way', 12, 'to']]]]));
  assert.deepEqual(turns(only, 'e2_1'), ['through:e1_4']);
  assert.equal(turns(only, 'e3_1').length, 3);
});

test('Abbiegeverbot über einen Weg innerhalb der Kreuzung', () => {
  const data = dual();
  data.elements = data.elements.filter((e) => e.id !== 102);
  data.elements.push({ type: 'way', id: 102, nodes: [9, 13, 3], tags: plain }, { type: 'way', id: 103, nodes: [3, 6], tags: plain }, { type: 'way', id: 104, nodes: [6, 14, 10], tags: plain });
  assert.ok(turns(build(data), 'e4_11').includes('left:e14_10'));
  data.elements.push({ type: 'relation', id: 1, tags: { type: 'restriction', restriction: 'no_left_turn' }, members: [{ type: 'way', ref: 100, role: 'from' }, { type: 'way', ref: 103, role: 'via' }, { type: 'way', ref: 104, role: 'to' }] });
  assert.deepEqual(turns(build(data), 'e4_11'), ['right:e13_9', 'through:e3_1']);
});

test('Spurangaben: rechts ist Spur 0, Lücken sind markiert', () => {
  const a = directionAttributes({ highway: 'primary', lanes: '3', 'lanes:forward': '2', 'turn:lanes:forward': 'left|through;right', maxspeed: '40' }, 'forward');
  assert.deepEqual([a.lanes, a.turns, a.speedKmh, a.estimated], [2, [['through', 'right'], ['left']], 40, []]);
  assert.equal(directionAttributes({ highway: 'primary', lanes: '3', 'lanes:forward': '2' }, 'backward').lanes, 1);
  assert.deepEqual(directionAttributes({ highway: 'primary' }, 'forward').estimated, ['lanes', 'speedKmh']);
  assert.deepEqual(directionAttributes({ highway: 'primary', lanes: '3', maxspeed: '50' }, 'forward').estimated, ['lanes']);
  assert.equal(directionAttributes({ highway: 'primary', oneway: 'yes' }, 'backward'), null);
});

test('Busspur bleibt, Radfahrstreifen fällt weg', () => {
  const bus = directionAttributes({ highway: 'primary', oneway: 'yes', lanes: '2', 'bus:lanes': '|designated', 'vehicle:lanes': '|no', maxspeed: '50' }, 'forward');
  assert.deepEqual(bus.laneAccess, ['bus', 'all']);
  const bike = directionAttributes({ highway: 'primary', oneway: 'yes', lanes: '1', 'turn:lanes': 'through|right|through', 'vehicle:lanes': 'yes|yes|no', maxspeed: '50' }, 'forward');
  assert.deepEqual([bike.lanes, bike.turns], [2, [['right'], ['through']]]);
  const uncounted = directionAttributes({ highway: 'primary', oneway: 'yes', lanes: '2', 'turn:lanes': 'left|through|', 'bicycle:lanes': '||designated', maxspeed: '50' }, 'forward');
  assert.deepEqual([uncounted.lanes, uncounted.turns, uncounted.estimated], [2, [['through'], ['left']], []]);
});

test('Aufweitung vor der Kreuzung bleibt eine eigene Kante und ist angebunden', () => {
  const net = build(osm({ 1: [0, 0], 2: [100, 0], 3: [140, 0], 4: [240, 0], 5: [140, 100] }, [
    [10, [1, 2], { highway: 'primary', oneway: 'yes', lanes: '1', maxspeed: '50' }],
    [11, [2, 3], { highway: 'primary', oneway: 'yes', lanes: '2', maxspeed: '50', 'turn:lanes': 'left|through' }],
    [12, [3, 4], { highway: 'primary', oneway: 'yes', lanes: '1', maxspeed: '50' }], [13, [3, 5], plain],
  ]));
  assert.deepEqual(net.connections.filter((c) => c.from === 'e1_2').map((c) => c.toLane), [0, 1]);
  assert.deepEqual(net.connections.filter((c) => c.from === 'e2_3').map((c) => [c.fromLane, c.turn]), [[0, 'through'], [1, 'left']]);
});

test('Vorfahrt: Schild ist belegt, Straßenklasse ist geschätzt', () => {
  const ways = [[10, [5, 1, 3], { highway: 'secondary' }], [11, [2, 6, 1], plain]];
  const signed = build(osm({ ...cross, 6: [0, 10, { highway: 'give_way' }] }, ways));
  const a = Object.fromEntries(signed.edges.map((e) => [e.id, e.approach]));
  assert.deepEqual([a.e2_1, a.e5_1, a.e3_1], ['yield', 'priority', 'priority']);
  assert.deepEqual(signed.nodes.find((n) => n.id === 'n1').estimated, []);
  const guessed = build(osm({ ...cross, 6: [0, 10] }, ways));
  assert.equal(guessed.edges.find((e) => e.id === 'e2_1').approach, 'yield');
  assert.deepEqual(guessed.nodes.find((n) => n.id === 'n1').estimated, ['control']);
  const equal = build(osm(cross, [[10, [5, 1, 3], plain], [11, [2, 1, 4], plain]]));
  assert.equal(equal.nodes.find((n) => n.id === 'n1').control, 'right_before_left');
});

test('Fußgängerampel auf freier Strecke wird ein eigener Knoten', () => {
  const net = build(osm({ 1: [0, 0], 2: [100, 0, { highway: 'crossing', crossing: 'traffic_signals' }], 3: [200, 0] }, [[10, [1, 2, 3], { highway: 'primary' }]]));
  const n = net.nodes.find((x) => x.id === 'n2');
  assert.deepEqual([n.kind, n.control], ['crossing', 'signal']);
});

test('Ausschnitt ist wählbar und schneidet am Rand ab', () => {
  const full = build(dual()), cut = build(dual(), { region: small });
  assert.ok(cut.nodes.some((n) => n.boundary));
  const ids = new Set(full.edges.map((e) => e.id));
  assert.ok(cut.edges.every((e) => ids.has(e.id)), 'IDs bleiben zwischen Importen gleich');
  const street = build(dual(), { region: { type: 'street', street: 'Quer', area: 'x', radius: 50 } });
  assert.ok(street.edges.some((e) => e.name === 'Quer'));
  assert.throws(() => buildNetwork(dual(), { region: { type: 'street', street: 'Fehlt', area: 'x', radius: 50 } }), /nicht gefunden/);
  assert.throws(() => parseBbox('1,2,3'), /Ausschnitt/);
  assert.match(overpassQuery({ type: 'street', street: 'A"B', area: 'S', radius: 60 }), /A\\"B/);
});

test('Schleife an einer Kreuzung wird geteilt', () => {
  const net = build(osm({ 1: [0, 0], 2: [100, 0], 3: [200, 50], 4: [200, -50] }, [[10, [1, 2, 3, 4, 2], plain]]));
  assert.ok(net.edges.every((e) => e.from !== e.to));
});

test('Quellenangabe steht im Netz', () => {
  const { source } = build(dual()).meta;
  assert.match(source.attribution, /OpenStreetMap/);
  assert.equal(source.license, 'ODbL-1.0');
});

test('Fahrbahnteilung lädt nicht zum Wenden ein, Kreisverkehr bleibt ein Ring', () => {
  const ring = { highway: 'secondary', name: 'A', junction: 'roundabout', lanes: '1', maxspeed: '30' };
  const net = build(osm({ 1: [-20, 0], 2: [0, -20], 3: [20, 0], 4: [0, 20], 5: [-50, 0], 6: [-200, 0], 7: [200, 0] }, [
    [10, [1, 2, 3, 4, 1], ring], [11, [6, 5], { highway: 'secondary', name: 'A' }],
    [12, [5, 2], { highway: 'secondary', name: 'A', oneway: 'yes' }], [13, [4, 5], { highway: 'secondary', name: 'A', oneway: 'yes' }], [14, [3, 7], plain],
  ]));
  assert.deepEqual(turns(net, 'e4_5'), ['through:e5_6']);
  assert.equal(net.edges.find((e) => e.id === 'e7_3').approach, 'yield');
  assert.ok(turns(net, 'e2_3').includes('through:e3_4'));
});
