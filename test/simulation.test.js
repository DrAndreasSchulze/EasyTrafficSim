import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Simulation, measure, DT } from '../src/sim/simulation.js';
import { compile, validate } from '../src/sim/network.js';
import { pointAt } from '../src/sim/geometry.js';
import { cycleLength, signalState } from '../src/sim/signals.js';
import * as edit from '../src/sim/edit.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../data/${p}/moehringer-landstrasse-schematisch.json`, import.meta.url)));
const example = () => [read('networks'), read('scenarios')];

/** Zählt Fahrzeuge, die sich auf einer Spur oder in einer Konfliktfläche überdecken. */
function collisions(sim) {
  let n = 0;
  sim.index();
  for (const p of sim.paths()) for (let i = 1; i < p.occ.length; i++) if (p.occ[i].s - p.occ[i].v.length < p.occ[i - 1].s - 0.1) n++;
  for (const c of sim.rt.conns.values()) for (const k of c.conflicts) for (const a of c.occ) for (const b of k.other.occ) {
    if (a.v.id < b.v.id && a.s > k.in && a.s - a.v.length < k.out && b.s > k.otherIn && b.s - b.v.length < k.otherOut) {
      // Nach dem Zusammenlaufen fahren beide auf derselben Linie: erst ein Überdecken zählt.
      const p = a.s - k.in, q = b.s - k.otherIn;
      if (!k.merge || Math.min(p, q) - Math.max(p - a.v.length, q - b.v.length) > 0.5) n++;
    }
  }
  return n;
}
function runChecked(sim, seconds) {
  let n = 0;
  for (let i = 0; i < seconds / DT; i++) { sim.step(); if (i % 5 === 0) n += collisions(sim); }
  return n;
}
/** Kreuzung aus vier gleichen Armen, 200 m lang. */
function cross(control, lanes = 1) {
  const arms = { w: [-200, 0], s: [0, -200], o: [200, 0], n: [0, 200] };
  const nodes = [{ id: 'k', x: 0, y: 0, control }, ...Object.entries(arms).map(([id, [x, y]]) => ({ id, x, y, control: 'none', boundary: true }))];
  const edges = Object.entries(arms).flatMap(([id, p]) => [
    { id: `${id}_k`, from: id, to: 'k', lanes, speedKmh: 50, geometry: [p, [0, 0]], approach: control, reverse: `k_${id}` },
    { id: `k_${id}`, from: 'k', to: id, lanes, speedKmh: 50, geometry: [[0, 0], p], approach: 'none', reverse: `${id}_k` },
  ]);
  return { format: 'easytrafficsim-network', version: 1, nodes, edges };
}
const demand = (o, d = { w: 1, s: 1, o: 1, n: 1 }) => ({ demand: { origins: o, destinations: d } });

test('Beispielnetz ist gültig und jede Quelle erreicht jedes Ziel', () => {
  const [net, sc] = example();
  assert.deepEqual(validate(net), []);
  const sim = new Simulation(net, sc);
  for (const o of Object.keys(sc.demand.origins)) for (const d of Object.keys(sc.demand.destinations)) {
    if (o !== d) assert.ok(sim.rt.nodes.get(o).out.some((e) => sim.route(e, d)), `${o} nach ${d}`);
  }
});

test('fehlerhafte Netzdateien werden erkannt', () => {
  assert.equal(validate({}).length, 1);
  const net = cross('signal');
  net.edges[0].to = 'fehlt';
  assert.match(validate(net)[0], /unbekannter Knoten/);
});

test('keine Zusammenstöße im Beispielnetz, auch bei Überlast', () => {
  const [net, sc] = example();
  assert.equal(runChecked(new Simulation(net, sc), 1800), 0);
  for (const k of Object.keys(sc.demand.origins)) sc.demand.origins[k] *= 2;
  assert.equal(runChecked(new Simulation(net, sc), 1800), 0);
});

test('importiertes Netz der Möhringer Landstraße läuft ohne Zusammenstoß und ohne Stillstand', () => {
  const at = (p) => JSON.parse(readFileSync(new URL(`../data/${p}/moehringer-landstrasse.json`, import.meta.url)));
  const sim = new Simulation(at('networks'), at('scenarios'));
  assert.equal(sim.rt.nodes.get('n60728640').in.filter((e) => e.roundabout).length, 1, 'Kreisverkehr erkannt');
  assert.equal(runChecked(sim, 2700), 0);
  const r = sim.metrics.report();
  assert.ok(r.network.rerouted < r.network.completed * 0.02, `${r.network.rerouted} falsch eingeordnet`);
  assert.ok(r.network.flow > r.network.demand * 0.85, `${r.network.flow} von ${r.network.demand}`);
  assert.equal(sim.vehicles.filter((v) => v.stuck > 900).length, 0, 'niemand steht dauerhaft');
});

for (const control of ['signal', 'priority', 'right_before_left']) for (const lanes of [1, 2]) {
  test(`Kreuzung ${control} mit ${lanes} Spur(en): kein Zusammenstoß, kein Stillstand`, () => {
    const net = cross('signal', lanes);
    edit.setControl(net, 'k', control);
    const sim = new Simulation(net, demand({ w: 250, s: 150, o: 250, n: 150 }));
    assert.equal(runChecked(sim, 1800), 0);
    sim.resetMetrics();
    assert.equal(runChecked(sim, 1800), 0);
    const { flow } = sim.metrics.report().network;
    assert.ok(flow > 700, `Durchfluss ${flow}`);
  });
}

test('Sättigungsverkehrsstärke liegt nahe 2000 Pkw je Stunde Grün', () => {
  const net = cross('signal');
  const sc = { truckShare: 0, ...demand({ w: 2500, s: 0, o: 0, n: 0 }, { o: 1, w: 0, s: 0, n: 0 }), signals: { k: { offset: 0, yellow: 3, allRed: 2, phases: [{ green: 40, movements: ['w_k>k_o'] }, { green: 30, movements: [] }] } } };
  const flow = measure(net, sc).approaches.find((a) => a.edge === 'w_k').flow;
  const saturation = (flow * 80) / 40;
  assert.ok(saturation > 1750 && saturation < 2150, `gemessen ${saturation}`);
});

test('Durchfluss folgt der Nachfrage, solange Platz ist, und bleibt bei Überlast zurück', () => {
  const run = (q) => measure(cross('signal'), demand({ w: q, s: 0, o: 0, n: 0 }, { w: 0, s: 0, o: 1, n: 0 })).approaches.find((a) => a.edge === 'w_k');
  const free = run(400), over = run(1800);
  assert.ok(Math.abs(free.flow - free.demand) < 25);
  assert.ok(over.demand - over.flow > 400);
  assert.ok(over.wait > 5 * free.wait);
  assert.ok(over.queueMax > 200, 'Rückstau reicht über den Netzrand hinaus');
});

test('Ampelzustände folgen dem Programm', () => {
  const p = { offset: 10, yellow: 3, allRed: 2, phases: [{ green: 20, movements: ['a', 'c'] }, { green: 10, movements: ['b', 'c'] }] };
  assert.equal(cycleLength(p), 40);
  const at = (m, t) => signalState(p, m, t + 10);
  assert.deepEqual([at('a', 0), at('a', 21), at('a', 24), at('a', 39.5)], ['green', 'yellow', 'red', 'redyellow']);
  assert.deepEqual([at('b', 10), at('b', 24.5), at('b', 30)], ['red', 'redyellow', 'green']);
  assert.equal(at('c', 21), 'green'); // in beiden Phasen grün: bleibt durchgehend grün
});

test('eine geänderte Ampelphase wirkt in der laufenden Simulation', () => {
  const [net, sc] = example();
  const sim = new Simulation(net, sc);
  sim.run(900); sim.resetMetrics(); sim.run(1800);
  const get = () => sim.metrics.report().approaches.find((a) => a.edge === 'a_w_rampe');
  const before = get();
  const changed = structuredClone(sim.scenario);
  changed.signals.rampe.phases[0].green = 12;
  sim.setScenario(changed);
  sim.run(300); sim.resetMetrics(); sim.run(1800);
  const after = get();
  assert.ok(after.wait > before.wait * 1.5, `${before.wait} -> ${after.wait}`);
  assert.ok(after.flow < before.flow);
});

test('gleicher Startwert liefert gleiche Ergebnisse', () => {
  const [net, sc] = example();
  assert.deepEqual(measure(net, sc, { duration: 600 }), measure(net, sc, { duration: 600 }));
});

test('Spuren und Abbiegen lassen sich im Betrieb ändern', () => {
  const [net, sc] = example();
  const sim = new Simulation(net, sc);
  sim.run(300);
  edit.setLanes(net, 'a_w_rampe', 2);
  sim.load(net, sim.scenario);
  assert.equal(sim.rt.edges.get('a_w_rampe').lanes.length, 2);
  assert.ok(sim.vehicles.length > 10, 'Fahrzeuge bleiben erhalten');
  assert.equal(runChecked(sim, 600), 0);

  edit.toggleTurn(net, sim.scenario, 'a_w_rampe', 0, 'rampe_r_w');
  sim.load(net, sim.scenario);
  assert.deepEqual(sim.rt.edges.get('a_w_rampe').lanes[0].conns.map((c) => c.turn), ['right']);
  assert.equal(runChecked(sim, 600), 0);
});

test('neu erlaubtes Abbiegen bekommt eine Ampelphase', () => {
  const [net, sc] = example();
  const m = 'r_n_rampe>rampe_r_w';
  const lanes = compile(net).edges.get('r_n_rampe').lanes.flatMap((l) => (l.conns.some((c) => c.movement === m) ? [l.index] : []));
  for (const l of lanes) edit.toggleTurn(net, sc, 'r_n_rampe', l, 'rampe_r_w');
  const blocked = new Simulation(net, sc);
  assert.ok(!blocked.rt.nodes.get('rampe').movements.includes(m));
  const now = blocked.scenario;
  assert.ok(!now.signals.rampe.phases.some((p) => p.movements.includes(m)));
  edit.toggleTurn(net, now, 'r_n_rampe', 0, 'rampe_r_w');
  assert.ok(new Simulation(net, now).scenario.signals.rampe.phases.some((p) => p.movements.includes(m)));
});

test('alle Spuren einer Zufahrt sperren bricht nichts', () => {
  const net = cross('right_before_left');
  const sc = {};
  for (const t of ['k_s', 'k_o', 'k_n']) edit.toggleTurn(net, sc, 'w_k', 0, t);
  const sim = new Simulation(net, demand({ w: 300, s: 300, o: 300, n: 300 }));
  assert.equal(sim.rt.edges.get('w_k').nextEdges.size, 0);
  assert.equal(runChecked(sim, 600), 0);
});

const real = () => ({ net: JSON.parse(readFileSync(new URL('../data/networks/moehringer-landstrasse.json', import.meta.url))), scenario: JSON.parse(readFileSync(new URL('../data/scenarios/moehringer-landstrasse.json', import.meta.url))) });

test('Fahrwege an der Höhenrandstraße folgen den beiden Ästen aus OpenStreetMap', () => {
  const conns = [...compile(real().net).conns.values()].filter((c) => c.fromEdge.id === 'e2301396339_551565' && c.toEdge.name !== 'Spitalackerweg');
  const near = (c, x, y) => Math.min(...c.pts.map((p) => Math.hypot(p[0] - x, p[1] - y)));
  const left = conns.filter((c) => c.turn === 'left'), right = conns.filter((c) => c.turn !== 'left');
  assert.ok(left.length && right.length);
  for (const c of left) assert.ok(near(c, -199, 54) < 4, c.id);
  for (const c of right) assert.ok(near(c, -185, 52) < 4, c.id);
});

test('Hintergrundkarte liegt auf demselben Ursprung wie das Netz', () => {
  const bg = JSON.parse(readFileSync(new URL('../data/background/moehringer-landstrasse.json', import.meta.url)));
  assert.deepEqual(bg.origin, real().net.meta.origin);
  assert.match(bg.attribution, /OpenStreetMap/);
  assert.ok(bg.items.some((i) => i.kind === 'building') && bg.items.some((i) => i.kind === 'rail'));
});

test('Straßenpunkte: Gegenrichtung und Nachbarn gehen beim Verschieben mit', () => {
  const { net, scenario } = real();
  const e = net.edges.find((x) => x.reverse && net.edges.some((y) => y.from === x.to && y.id !== x.reverse && Math.hypot(y.geometry[0][0] - x.geometry.at(-1)[0], y.geometry[0][1] - x.geometry.at(-1)[1]) < 0.05));
  const r = net.edges.find((x) => x.id === e.reverse), n = e.geometry.length;
  const mirrored = () => assert.deepEqual([...r.geometry].reverse(), e.geometry);
  mirrored();
  edit.addRoadPoint(net, e.id, 0, [1, 2]); mirrored(); assert.equal(e.geometry.length, n + 1);
  edit.moveRoadPoint(net, e.id, 1, [3, 4]); mirrored(); assert.deepEqual(e.geometry[1], [3, 4]);
  edit.removeRoadPoint(net, e.id, 1); mirrored(); assert.equal(e.geometry.length, n);
  const next = net.edges.find((y) => y.from === e.to && y.id !== r.id && Math.hypot(y.geometry[0][0] - e.geometry.at(-1)[0], y.geometry[0][1] - e.geometry.at(-1)[1]) < 0.05);
  const to = e.geometry.at(-1).map((x) => x + 2);
  edit.moveRoadPoint(net, e.id, n - 1, to); mirrored();
  assert.ok(Math.hypot(next.geometry[0][0] - to[0], next.geometry[0][1] - to[1]) < 0.02);
  assert.deepEqual(validate(net), []);
  new Simulation(net, scenario).run(30);
});

test('Kreuzungswege: verschieben, zurücksetzen und bei Spuränderung behalten', () => {
  const { net, scenario } = real(), id = 'e2301396339_551565';
  const sim = new Simulation(net, scenario); sim.run(60);
  const conn = [...sim.rt.conns.values()].find((c) => c.fromEdge.id === id && c.turn === 'left');
  edit.setPath(net, conn.id, [[-205, 50]]); sim.load(net, sim.scenario); sim.run(10);
  assert.ok(Math.min(...sim.rt.conns.get(conn.id).pts.map((p) => Math.hypot(p[0] + 205, p[1] - 50))) < 4);
  edit.setLanes(net, id, 2);
  assert.ok(net.connections.filter((c) => c.from === id && c.to === conn.toEdge.id).every((c) => c.path.length));
  const first = compile(net).edges.get(id).lanes[0].conns[0];
  edit.setPath(net, first.id, []); assert.ok(compile(net).conns.get(first.id));
});

test('gespeicherte Netze ohne Kreuzungswege werden ergänzt, bearbeitete bleiben', () => {
  const { net, scenario } = real(), fresh = { network: net, scenario }, old = structuredClone(fresh);
  for (const c of old.network.connections) { delete c.path; delete c.stop; delete c.signal; }
  assert.equal(edit.adoptImport(old, fresh), true);
  assert.deepEqual(old, fresh);
  assert.equal(edit.adoptImport(old, fresh), false);
});

test('Ampeln stehen an der Höhenrandstraße dort, wo OpenStreetMap sie einträgt', () => {
  const rt = compile(real().net), n = rt.nodes.get('n551565');
  const at = (c) => pointAt(c.pts, c.cum, c.stopAt);
  const of = (from, to) => n.conns.filter((c) => c.fromEdge.id === from && c.toEdge.id === to);
  const near = (list, x, y) => { assert.ok(list.length); for (const c of list) assert.ok(Math.hypot(at(c).x - x, at(c).y - y) < 4, `${c.id} ${at(c).x} ${at(c).y}`); };
  near(of('e2301396339_551565', 'e5645846001_2301396344'), -199.6, 45.8);
  near(of('e2301396339_551565', 'e2301396345_30165636'), -189.2, 48.8);
  near(of('e30165636_2301396345', 'e5645846001_2301396344'), -160.2, 70.4);
  // Die Rampe im Nordosten umgeht die Ampel.
  assert.ok(of('e30165636_2301396345', 'e3530617219_13619704782').every((c) => c.free));
  // Der Spitalackerweg mündet vor derselben Ampel ein und bekommt deren Signal.
  assert.equal(of('e255126872_551565', 'e2301396345_30165636')[0].lead, 'e2301396339_551565>e2301396345_30165636');
});

test('Fahrzeuge halten an einer Haltelinie hinter und vor dem Spurende', () => {
  for (const [stop, x] of [[[6, -1.6], 6], [[-25, -1.6], -25]]) {
    const net = cross('signal'), sc = { truckShare: 0, ...demand({ w: 400, s: 0, o: 0, n: 0 }, { o: 1, w: 0, s: 0, n: 0 }), signals: { k: { offset: 0, yellow: 3, allRed: 2, phases: [{ green: 5, movements: [] }, { green: 5, movements: [] }] } } };
    const c = [...compile(net).conns.values()].find((q) => q.movement === 'w_k>k_o');
    edit.setStop(net, [c.id], stop);
    const sim = new Simulation(net, sc).run(120); sim.index();
    const first = Math.max(...sim.vehicles.map((v) => pointAt(v.path.pts, v.path.cum, v.s).x));
    assert.ok(first < x + 0.1 && first > x - 2.5, `erstes Fahrzeug bei ${first}, Linie bei ${x}`);
    assert.equal(sim.vehicles.filter((v) => v.path.toEdge?.id === 'k_o' && v.s > v.path.stopAt && v.path.stopAt > 0).length, 0);
  }
});

test('Fahrbeziehung ohne Ampel fährt bei Rot und verliert ihre Phase', () => {
  const { net, scenario } = real(), sim = new Simulation(net, scenario);
  const [a, b] = ['e30165636_2301396345', 'e5645846001_2301396344'], m = `${a}>${b}`;
  const has = () => sim.scenario.signals.n551565.phases.some((p) => p.movements.includes(m));
  assert.ok(has());
  edit.setFree(net, sim.scenario, a, b, true); sim.load(net, sim.scenario); assert.ok(!has());
  edit.setFree(net, sim.scenario, a, b, false); sim.load(net, sim.scenario); assert.ok(has());
});
