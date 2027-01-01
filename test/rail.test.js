import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Simulation, DT } from '../src/sim/simulation.js';
import { compile, validate } from '../src/sim/network.js';
import * as build from '../src/sim/build.js';
import { buildRails } from '../src/import/rail.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../data/${p}/schillerplatz.json`, import.meta.url)));
const real = () => [read('networks'), read('scenarios')];
/** Gerade Straße von West nach Ost, dazu ein Gleispaar quer darüber. */
function plain({ rails = true } = {}) {
  const nodes = [['w', -300], ['o', 300]].map(([id, x]) => ({ id, x, y: 0, kind: 'end', control: 'none', boundary: true }));
  const edges = [['wo', 'w', 'o', -300, 300], ['ow', 'o', 'w', 300, -300]].map(([id, from, to, a, b]) => ({ id, from, to, name: 'Hauptstraße', lanes: 1, laneAccess: ['all'], speedKmh: 50, geometry: [[a, 0], [b, 0]], approach: 'none', reverse: id === 'wo' ? 'ow' : 'wo' }));
  const track = (id, x, dir, partner) => ({ id, name: id, geometry: [-250, -100, 0, 100, 250].map((y) => [x, y * dir]), z: [0, 0, 0, 0, 0], speedKmh: 40, partner, stops: [] });
  return { format: 'easytrafficsim-network', version: 1, nodes, edges, connections: [], ...(rails ? { rails: [track('n', 2, 1, 's'), track('s', -2, -1, 'n')] } : {}) };
}
const flow = (v = 600, rail = {}) => ({ demand: { origins: { w: v, o: v }, destinations: { w: 1, o: 1 } }, rail });
/** Läuft und zählt Autos, die ein Zug auf einer Querung berührt. */
function crashes(sim, seconds) {
  let n = 0;
  for (let i = 0; i < seconds / DT; i++) {
    sim.step();
    sim.index();
    for (const t of sim.rail.trains) for (const z of t.track.zones) {
      if (z.long || t.s < z.tin + 0.5 || t.s - sim.scenario.rail.trainLength > z.tout - 0.5) continue;
      for (const o of z.path.occ) if (o.s > z.in + 1 && o.s - o.v.length < z.out - 1) n++;
    }
  }
  return n;
}
const wait = (net, sc, s = 1200) => { const sim = new Simulation(net, sc); sim.run(s); return sim.metrics.report(); };

test('Bahn sperrt die Straße und öffnet sie wieder, niemand fährt in den Zug', () => {
  const sim = new Simulation(plain(), flow(600, { tracks: { n: { headway: 120, offset: 0 }, s: { headway: 120, offset: 50 } } }));
  assert.equal(sim.rt.sites.length, 1);
  assert.equal(crashes(sim, 1800), 0);
  const r = sim.metrics.report();
  assert.ok(r.rail.crossings[0].closures > 50, `${r.rail.crossings[0].closures} Sperrungen je Stunde`);
  assert.ok(r.network.flow > 1000, `Durchfluss ${r.network.flow}`);
  assert.ok(r.rail.trains > 50 && r.rail.delay < 2);
});

test('Autos halten nicht auf dem Gleis, auch wenn es dahinter staut', () => {
  const net = plain();
  net.nodes.push({ id: 'k', x: 20, y: 0, control: 'signal' }, { id: 'n1', x: 20, y: 150, kind: 'end', control: 'none', boundary: true });
  const [wo, ow] = net.edges;
  Object.assign(wo, { to: 'k', geometry: [[-300, 0], [20, 0]], approach: 'signal' });
  Object.assign(ow, { from: 'k', geometry: [[20, 0], [-300, 0]] });
  const e = (id, from, to, a, b, reverse) => ({ id, from, to, name: '', lanes: 1, laneAccess: ['all'], speedKmh: 50, geometry: [a, b], approach: to === 'k' ? 'signal' : 'none', reverse });
  net.edges.push(e('ko', 'k', 'o', [20, 0], [300, 0], 'ok'), e('ok', 'o', 'k', [300, 0], [20, 0], 'ko'), e('kn', 'k', 'n1', [20, 0], [20, 150], 'nk'), e('nk', 'n1', 'k', [20, 150], [20, 0], 'kn'));
  const sim = new Simulation(net, { demand: { origins: { w: 900, o: 300, n1: 200 }, destinations: { w: 1, o: 2, n1: 1 } }, rail: { tracks: { n: { headway: 300, offset: 0 }, s: { headway: 300, offset: 100 } } } });
  let stuck = 0;
  for (let i = 0; i < 1800 / DT; i++) { sim.step(); for (const v of sim.vehicles) if (v.speed < 0.1 && v.path.rails.some((z) => v.s > z.in + 1 && v.s - v.length < z.out - 1)) stuck++; }
  // Ganz vermeiden lässt es sich nicht: Springt die Ampel gleich hinter dem Gleis um, steht ein Lkw mit dem Heck darauf.
  assert.ok(stuck * DT < 120, `${stuck * DT} s von 1800 s Stillstand auf dem Gleis`);
  assert.equal(crashes(sim, 600), 0);
});

test('Schillerplatz: gültig, alle Querungen erkannt, kein Zusammenstoß', () => {
  const [net, sc] = real();
  assert.deepEqual(validate(net), []);
  const sim = new Simulation(net, sc);
  assert.ok(sim.rt.sites.length >= 5);
  assert.ok(sim.rt.sites.some((s) => s.name.includes('Hauptstraße')));
  assert.equal(crashes(sim, 1500), 0);
  assert.ok(Math.max(0, ...sim.rail.trains.map((t) => t.held)) < 90);
});

test('Tunnel nimmt die Querung weg, Brücke auch, zurück auf Straßenhöhe bringt sie wieder', () => {
  const net = plain();
  for (const level of [-1, 1]) {
    build.setRailLevel(net, 'n', [2, -30], [2, 30], level);
    assert.equal(compile(net).sites.length, 0);
    assert.deepEqual(build.railWarnings(compile(net), 'n'), []);
  }
  build.setRailLevel(net, 'n', [2, -240], [2, 240], 0);
  assert.equal(compile(net).sites.length, 1);
  // Zu kurzer Abstand: die Rampe selbst kreuzt die Straße
  build.setRailLevel(net, 'n', [2, 20], [2, 60], -1);
  const rt = compile(net);
  assert.equal(rt.sites.length, 1);
  assert.match(build.railWarnings(rt, 'n').join(), /Rampe kreuzt/);
  assert.deepEqual(validate(net), []);
});

test('Gleis neu verlegen ersetzt beide Richtungen und verschiebt die Haltestelle', () => {
  const net = plain();
  net.rails[0].stops = [{ id: 'h', name: 'Mitte', x: 2, y: 50 }];
  build.layRail(net, [[0, -200], [80, -100], [80, 100], [0, 200]]);
  const rt = compile(net), x = rt.sites[0].x;
  assert.equal(rt.sites.length, 1);
  assert.ok(x > 60 && x < 90, `Querung jetzt bei ${x}`);
  for (const r of net.rails) assert.ok(Math.abs(Math.abs(r.geometry.at(-1)[1]) - 250) < 1);
  assert.ok(Math.sign(net.rails[0].geometry[0][1]) !== Math.sign(net.rails[1].geometry[0][1]), 'Richtungen bleiben');
  assert.ok(net.rails[0].stops[0].x > 60);
  assert.equal(crashes(new Simulation(net, flow()), 900), 0);
});

test('Strecke mit freiem Ende, ganz neue Strecke und Entfernen', () => {
  const net = plain();
  build.layRail(net, [[0, -150], [100, -150], [200, -60]]);
  assert.ok(net.rails.every((r) => Math.min(...r.geometry.map((p) => p[1])) > -155), 'das nähere Ende im Süden entfällt');
  assert.ok(net.rails.every((r) => r.geometry.some((p) => p[0] > 190) && r.geometry.some((p) => Math.abs(p[1]) > 249)));
  const ids = build.layRail(net, [[-150, -200], [-150, 200]]);
  assert.equal(net.rails.length, 4);
  assert.equal(compile(net).sites.length, 2);
  build.removeRail(net, ids[0]);
  assert.equal(net.rails.length, 2);
  assert.throws(() => build.layRail(net, [[0, -200], [0, -199]]), /zu kurz/);
  assert.deepEqual(validate(net), []);
});

test('Gleis ziehen nimmt Gegengleis und Nachbarpunkte weich mit', () => {
  const net = plain();
  build.moveRail(net, 'n', 2, [42, 0]);
  const at = (id) => compile(net).sites[0].zones.filter((z) => z.track.id === id)[0].x;
  assert.ok(at('n') > 30 && at('s') > 26);
  assert.deepEqual(net.rails[0].geometry[0], [2, -250]);
});

test('Neue Straße schließt an, kreuzt bestehende Straßen und lässt sich abreißen', () => {
  const net = plain({ rails: false }), sc = flow();
  const r = build.addRoad(net, sc, [{ at: [0, -150] }, { at: [0, 150] }]);
  assert.equal(r.edges.length, 2);
  assert.equal(r.ends.length, 2);
  assert.deepEqual(validate(net), []);
  let rt = compile(net);
  const k = [...rt.nodes.values()].find((n) => n.in.length === 4);
  assert.equal(k.control, 'priority');
  assert.equal(k.conns.length, 12);
  Object.assign(sc.demand.origins, { [r.ends[0]]: 200 }); Object.assign(sc.demand.destinations, { [r.ends[1]]: 1 });
  const res = wait(net, sc);
  assert.ok(res.network.flow > 900, `${res.network.flow}`);
  for (const id of r.edges) build.removeRoad(net, sc, id);
  rt = compile(net);
  assert.deepEqual(validate(net), []);
  assert.equal(net.nodes.length, 3);
  assert.ok(new Simulation(net, flow()).route(rt.nodes.get('w').out[0], 'o'));
});

test('Straße als Tunnel kreuzt weder Straße noch Gleis', () => {
  const net = plain(), sc = flow();
  build.addRoad(net, sc, [{ at: [-100, -150] }, { at: [-100, 50] }, { at: [150, 50] }], { level: -1 });
  const rt = compile(net);
  assert.equal(rt.sites.length, 1);
  assert.ok(![...rt.nodes.values()].some((n) => n.in.length > 2));
  build.setRoadLevel(net, 'wo', -1);
  assert.equal(compile(net).sites.length, 0);
});

test('Neue Straße an der Ampel Schillerplatz bekommt Grün, Umgehung an echte Straßen', () => {
  const [net, sc] = real();
  const r = build.addRoad(net, sc, [{ at: [-62, 30], snap: { type: 'node', id: 'n498346' } }, { at: [-120, 90] }]);
  assert.deepEqual(validate(net), []);
  const sim = new Simulation(net, sc), p = sim.scenario.signals.n498346;
  for (const m of sim.rt.nodes.get('n498346').movements) assert.ok(p.phases.some((f) => f.movements.includes(m)), m);
  const s = build.addRoad(net, sim.scenario, [{ at: [58, 27], snap: { type: 'edge', id: 'e3105890461_885533668' } }, { at: [60, -66], snap: null }]);
  assert.ok(s.edges.length >= 1 && r.edges.length >= 1);
  assert.deepEqual(validate(net), []);
  new Simulation(net, sim.scenario).run(120);
});

test('Gleisimport verbindet Stücke, liest Höhe, Haltestelle, Linie und Gegengleis', () => {
  const node = (id, lat, lon, tags) => ({ type: 'node', id, lat, lon, tags });
  const way = (id, nodes, tags) => ({ type: 'way', id, nodes, tags: { railway: 'light_rail', ...tags } });
  const osm = { elements: [
    node(1, 0, 0), node(2, 0.001, 0, { public_transport: 'stop_position', name: 'Platz' }), node(3, 0.002, 0), node(4, 0.002, 0.00004), node(5, 0, 0.00004),
    way(10, [1, 2], { maxspeed: '30' }), way(11, [2, 3], { tunnel: 'yes' }), way(12, [4, 5]), way(13, [1, 5], { service: 'crossover' }),
    { type: 'relation', id: 9, tags: { route: 'light_rail', ref: 'U14', to: 'Nord' }, members: [{ type: 'way', ref: 11 }] },
  ] };
  const rails = buildRails(osm, { proj: { toXY: (lat, lon) => [lon * 111320, lat * 111320] }, inside: () => true });
  assert.equal(rails.length, 2);
  const a = rails.find((r) => r.osmWays.length === 2);
  assert.equal(a.name, 'U14 Richtung Nord');
  assert.equal(a.stops[0].name, 'Platz');
  assert.equal(a.z.at(-1), -1);
  assert.equal(a.partner, rails.find((r) => r !== a).id);
});
