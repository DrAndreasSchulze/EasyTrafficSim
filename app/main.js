// Oberfläche: Zustand, Bedienfelder und Zeitschleife. Die Simulation selbst liegt in src/sim.
import { Simulation, DT } from '../src/sim/simulation.js';
import { validate } from '../src/sim/network.js';
import { validateScenario } from '../src/sim/scenario.js';
import { cycleLength, phaseAt, phaseConflicts } from '../src/sim/signals.js';
import { toCsv } from '../src/sim/metrics.js';
import { pointAt, turnAngle } from '../src/sim/geometry.js';
import * as edit from '../src/sim/edit.js';
import { addStop, railPair, railWarnings, moveRail, moveStop, removeRail, removeRoad, removeStop, setRoadLevel } from '../src/sim/build.js';
import { View, lamps, nodeName } from './view.js';
import { Tool } from './tools.js';
import { assumptions, measureAll, sameState, scenarioFor, snapshot } from './variants.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (x, d = 0) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const KEY = 'easytrafficsim-v2', OLD_KEY = 'easytrafficsim-v1', OWN = 'eigene';
const SECTIONS = { 'schillerplatz.json': 'Schillerplatz mit Stadtbahn', 'moehringer-landstrasse.json': 'Möhringer Landstraße', 'moehringer-landstrasse-schematisch.json': 'Kleines Beispiel' };

let sim, view, net, scenario;
let sel = null, tab = 'edit', playing = true, runs = [], running = null;
let section = 'schillerplatz.json', variants = [], variantRun = null, tool = null;
let shape = null; // Verlauf bearbeiten: { type: 'road' | 'path', id, selected }
const undo = [], history = new Map(), marks = [];

const load = async (p) => (await fetch(new URL(p, import.meta.url))).json();
const example = async (file) => ({ network: await load(`../data/networks/${file}`), scenario: await load(`../data/scenarios/${file}`) });

function parse(data) {
  const p = data?.format === 'easytrafficsim-project' ? data : { network: data };
  const errors = [...validate(p.network), ...(p.scenario ? validateScenario(p.scenario) : [])];
  if (errors.length) throw new Error(errors.slice(0, 4).join(' '));
  return p;
}
const project = () => ({ format: 'easytrafficsim-project', version: 1, network: net, scenario });
const save = () => { try { localStorage.setItem(`${KEY}:${section}`, JSON.stringify({ ...project(), variants })); localStorage.setItem(KEY, section); } catch { /* nur Komfort */ } };
const stored = (key) => { try { return parse(JSON.parse(localStorage.getItem(key))); } catch { return null; } };

/** Ausschnitt öffnen: gespeicherter Stand, sonst das mitgelieferte Beispiel. */
async function openSection(file, { fresh = false } = {}) {
  const first = SECTIONS[file] ? await example(file) : null;
  let p = fresh ? null : stored(`${KEY}:${file}`);
  if (!p && !fresh && file === 'moehringer-landstrasse.json') { // Stand aus der vorigen Fassung übernehmen
    const old = stored(OLD_KEY), a = old?.network.meta?.origin, b = first.network.meta.origin;
    if (a && a.lat === b.lat && a.lon === b.lon) p = old;
  }
  if (p && first) edit.adoptImport(p, first);
  section = p || first ? file : 'schillerplatz.json';
  open(p ?? first ?? await example(section));
  if (!variants.length) { const base = first ? new Simulation(first.network, first.scenario) : sim; variants = [snapshot('Heute', base.rt.source, base.scenario)]; }
  sections(); undo.length = 0; $('undo').disabled = true;
  try { localStorage.setItem(KEY, section); } catch { /* nur Komfort */ }
}
function sections() {
  let own = section === OWN;
  try { own ||= !!localStorage.getItem(`${KEY}:${OWN}`); } catch { /* ohne Speicher */ }
  $('section').innerHTML = Object.entries({ ...SECTIONS, ...(own ? { [OWN]: 'Eigene Datei' } : {}) }).map(([k, t]) => `<option value="${k}"${k === section ? ' selected' : ''}>${t}</option>`).join('');
}

function open(p) {
  variantRun?.stop(); variantRun = null; running = null; setTool('');
  net = structuredClone(p.network); variants = structuredClone(p.variants ?? []);
  sim = new Simulation(net, p.scenario);
  scenario = sim.scenario;
  view.rt = sim.rt; shape = null; background();
  history.clear(); marks.length = 0; runs = [];
  sel = null; view.fit();
  const m = net.meta ?? {};
  $('note').innerHTML = `${esc(m.note ?? `${m.name ?? 'Netz'}. Verkehrsmengen und Ampelzeiten sind geschätzt.`)}${m.source?.attribution ? ` Karte: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">${esc(m.source.attribution)}</a>, ODbL.` : ''}`;
  sim.run(120); sim.resetMetrics();
  panel();
}

/** Hintergrundkarte laden, wenn es zu diesem Ausschnitt eine gibt. */
const maps = new Map();
async function background() {
  const o = net.meta?.origin, fits = (m) => o && m?.origin.lat === o.lat && m.origin.lon === o.lon;
  view.background = null; $('mapmode').parentElement.hidden = true;
  for (const file of section === OWN ? Object.keys(SECTIONS).slice(0, 2) : [section]) {
    try {
      if (!maps.has(file)) maps.set(file, load(`../data/background/${file}`));
      const m = await maps.get(file);
      if (!fits(m) || net.meta?.origin !== o) continue;
      view.background = m; $('mapmode').parentElement.hidden = false; return;
    } catch { /* ohne Hintergrund weiter */ }
  }
}

/** Griffe zum gerade bearbeiteten Verlauf neu bilden. */
function updateShape() {
  view.shape = null;
  if (!shape) return;
  if (shape.type === 'stops') {
    const n = sim.rt.nodes.get(shape.id);
    if (!n?.signal) { shape = null; return; }
    const handles = lamps(n).map((l, index) => ({ p: l.at, index, conns: l.conns.map((c) => c.id) }));
    view.shape = { stops: true, lines: n.conns.map((c) => c.pts), handles, points: handles.map((h) => h.p), selected: null };
    return;
  }
  if (shape.type === 'rail') {
    const r = net.rails?.find((x) => x.id === shape.id), t = sim.rt.tracks.get(shape.id);
    if (!r || !t) { shape = null; return; }
    // Importierte Gleise haben sehr viele Punkte. Alle 30 m genügt ein Griff, die übrigen gehen weich mit.
    const handles = [];
    r.geometry.forEach((p, index) => { if (!handles.length || index === r.geometry.length - 1 || Math.hypot(p[0] - handles.at(-1).p[0], p[1] - handles.at(-1).p[1]) > 30) handles.push({ p, index }); });
    for (const st of r.stops ?? []) handles.unshift({ p: [st.x, st.y], index: -1, stop: st.id });
    view.shape = { rail: true, line: t.pts, handles, points: handles.map((h) => h.p), selected: null };
    return;
  }
  let points, line, fixed = false;
  if (shape.type === 'road') {
    const e = net.edges.find((x) => x.id === shape.id);
    if (!e) { shape = null; return; }
    points = line = e.geometry;
  } else {
    const c = sim.rt.conns.get(shape.id);
    if (!c) { shape = null; return; }
    points = [c.pts[0], ...(c.guide ?? []), c.pts.at(-1)]; line = c.pts; fixed = true; // Anfang und Ende gehören zur Straße
  }
  const handles = points.map((p, index) => ({ p, index })).filter((h) => !fixed || (h.index > 0 && h.index < points.length - 1));
  points.slice(1).forEach((p, i) => { const q = points[i]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 3) handles.push({ p: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], index: i + 1, add: true }); });
  if (!handles.some((h) => !h.add && h.index === shape.selected)) shape.selected = null;
  view.shape = { points, line, handles, selected: shape.selected };
}

/** Griff losgelassen: verschieben, neuen Punkt setzen oder (ohne Bewegung) Punkt auswählen. */
function dropHandle(h, at) {
  if (!shape) return;
  if (shape.type === 'stops') { if (at) change('Ampel verschoben', () => edit.setStop(net, h.conns, at), { network: true }); return; }
  if (shape.type === 'rail') {
    if (at) { const id = shape.id; change(h.stop ? 'Haltestelle verschoben' : 'Gleis verschoben', () => (h.stop ? moveStop(net, id, h.stop, at) : moveRail(net, id, h.index, at)), { network: true }); }
    return;
  }
  if (!at) { shape.selected = h.add || shape.selected === h.index ? null : h.index; panel(); return; }
  const s = shape;
  change('Verlauf', () => {
    if (s.type === 'road') { if (h.add) edit.addRoadPoint(net, s.id, h.index - 1, at); else edit.moveRoadPoint(net, s.id, h.index, at); }
    else { const path = view.shape.points.slice(1, -1); path.splice(h.index - 1, h.add ? 0 : 1, at); edit.setPath(net, s.id, path); }
    s.selected = h.index;
  }, { network: true });
}
function removePoint() {
  const s = shape, i = s?.selected;
  if (i == null || !canRemove()) return;
  change('Punkt entfernt', () => {
    if (s.type === 'road') edit.removeRoadPoint(net, s.id, i);
    else edit.setPath(net, s.id, view.shape.points.slice(1, -1).filter((_, j) => j !== i - 1));
    s.selected = null;
  }, { network: true });
}
const canRemove = () => shape?.selected != null && (shape.type === 'path' || (shape.selected > 0 && shape.selected < view.shape.points.length - 1));

function shapePanel() {
  if (shape.type === 'stops') {
    const n = sim.rt.nodes.get(shape.id), moves = [...new Map(n.conns.map((c) => [c.movement, c])).values()];
    return `<h2 style="margin-top:14px">Ampeln verschieben</h2><p>${esc(nodeName(sim.rt, n))}</p>
    <p class="soft">Ampel auf der Karte ziehen. Die Haltelinie rückt an die nächste Stelle auf dem Fahrweg.</p>
    <div class="group"><button id="shapeDone" class="main">Fertig</button></div>
    <h3>Fährt ohne Ampel</h3><p class="soft">Zum Beispiel freie Rechtsabbieger. Sie gewähren Vorfahrt.</p>
    <div class="chips">${moves.map((c) => `<button class="tog" data-free="${esc(c.movement)}" aria-pressed="${c.free}">${esc(movementName(c.movement))}</button>`).join('')}</div>`;
  }
  if (shape.type === 'rail') {
    return `<h2 style="margin-top:14px">Gleis verschieben</h2><p>${esc(sim.rt.tracks.get(shape.id).name)}</p>
    <p class="soft">Weiße Punkte ziehen verschiebt das Gleis. Nachbarpunkte und das Gegengleis gehen weich mit. Gelbe Punkte sind Haltestellen.</p>
    <div class="group"><button id="shapeDone" class="main">Fertig</button></div>${railFacts(sim.rt.tracks.get(shape.id))}`;
  }
  const road = shape.type === 'road', c = !road && sim.rt.conns.get(shape.id);
  return `<h2 style="margin-top:14px">Verlauf bearbeiten</h2><p>${esc(road ? approachName(sim.rt.edges.get(shape.id)) : connName(c))}</p>
  <p class="soft">Große Punkte ziehen verschiebt den Verlauf. Ein kleiner Punkt setzt beim Ziehen einen neuen. ${road ? 'Gegenrichtung und angrenzende Straßen gehen mit.' : 'Ohne Punkte fährt der Verkehr einen einfachen Bogen.'}</p>
  <div class="group"><button id="shapeDone" class="main">Fertig</button><button id="removePoint"${canRemove() ? '' : ' disabled'}>Punkt entfernen</button>${road ? '' : `<button id="clearPath"${c.guide?.length ? '' : ' disabled'}>Einfacher Bogen</button>`}</div>`;
}
const connName = (c) => `${movementName(c.movement)}${c.fromEdge.lanes.length > 1 ? `, Spur ${c.from.index + 1} von rechts` : ''}`;

/** Jede Änderung läuft hier durch: merken, anwenden, Messung neu beginnen. */
function change(label, fn, { network = false, redraw = true, merge = null } = {}) {
  const last = undo.at(-1), state = JSON.stringify(project());
  try { fn(); } catch (err) { // Bau nicht möglich: alles bleibt, wie es war
    const p = JSON.parse(state);
    net = p.network; scenario = p.scenario; sim.load(net, scenario); scenario = sim.scenario; view.rt = sim.rt;
    say(err.message); panel();
    return false;
  }
  if (!(merge && last?.merge === merge)) undo.push({ label, merge, state });
  if (undo.length > 60) undo.shift();
  if (network) sim.load(net, scenario); else sim.setScenario(scenario);
  scenario = sim.scenario; view.rt = sim.rt;
  if (marks.at(-1)?.key !== merge || !merge) marks.push({ t: sim.time, key: merge }); else marks.at(-1).t = sim.time;
  $('undo').disabled = false;
  save();
  if (redraw) panel();
  return true;
}

// ---- Bauwerkzeuge ----
let toastTimer = 0;
function say(text) { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000); }
function setTool(kind) {
  if (kind && !tool) shape = null;
  tool = kind ? new Tool(kind, toolContext) : null;
  view.tool = tool;
  $('canvas').classList.toggle('build', !!tool);
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === kind);
  toolOptions();
  if (kind && sim) panel();
}
function toolOptions() { $('toolopts').hidden = !tool; $('toolopts').innerHTML = tool ? tool.html() : ''; }
const toolContext = {
  get view() { return view; }, net: () => net, rt: () => sim.rt, scenario: () => scenario, say, update: toolOptions,
  change(label, fn) { this.lost = blockedTrips().length; return change(label, fn, { network: true }); },
  built(next, text) {
    sel = next; tab = 'edit';
    if (tool?.kind !== 'bulldoze') setTool('');
    const lost = blockedTrips().length - this.lost;
    say(text + (lost > 0 ? `\nAchtung: Für ${lost} Fahrtbeziehungen gibt es jetzt keinen Weg mehr, siehe „Verkehr“.` : ''));
    toolOptions(); panel();
  },
};
/** Einfahrten und Ziele mit Verkehr, zwischen denen es keinen Weg gibt. */
function blockedTrips() {
  const { origins, destinations } = scenario.demand, out = [];
  for (const o of Object.keys(origins)) for (const d of Object.keys(destinations)) if (o !== d && origins[o] && destinations[d] && !sim.rt.nodes.get(o).out.some((e) => sim.route(e, d))) out.push([o, d]);
  return out;
}

// ---- Beschriftung ----
const DIRS = ['Osten', 'Nordosten', 'Norden', 'Nordwesten', 'Westen', 'Südwesten', 'Süden', 'Südosten'];
const TURN = { left: '↰', right: '↱', through: '↑', uturn: '↶' };
const TURNWORD = { left: 'links', right: 'rechts', through: 'geradeaus', uturn: 'wenden' };
function comesFrom(e) {
  const l = e.lanes[0], a = pointAt(l.pts, l.cum, l.len).angle + Math.PI;
  return DIRS[Math.round((((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 4)) % 8];
}
const approachName = (e) => `${e.name || 'Straße'} von ${comesFrom(e)}`;
const movementName = (m) => { const [a, b] = m.split('>').map((x) => sim.rt.edges.get(x)); return `${TURN[edit.turnBetween(a, b)]} ${a.name || 'Straße'} von ${comesFrom(a)}, ${TURNWORD[edit.turnBetween(a, b)]}${b.name && b.name !== a.name ? ` in ${b.name}` : ''}`; };
const est = (o, ...k) => (k.some((x) => o.estimated?.includes(x)) ? ' <span class="soft">(geschätzt)</span>' : '');

// ---- Bedienfelder ----
function picker() {
  const nodes = [...sim.rt.nodes.values()].filter((n) => !n.boundary && !n.joint);
  const opt = (v, t) => `<option value="${esc(v)}"${sel && `${sel.type}:${sel.id}` === v ? ' selected' : ''}>${esc(t)}</option>`;
  return `<label class="soft" for="pick">Auf der Karte anklicken oder hier wählen</label>
  <select id="pick" class="full"><option value="">Bitte wählen</option><optgroup label="Knoten">${nodes.map((n) => opt(`node:${n.id}`, nodeName(sim.rt, n))).join('')}</optgroup>
  ${sim.rt.tracks.size ? `<optgroup label="Stadtbahn">${[...sim.rt.tracks.values()].map((t) => opt(`track:${t.id}`, t.name)).join('')}</optgroup>` : ''}<optgroup label="Fahrtrichtungen">${[...sim.rt.edges.values()].map((e) => opt(`edge:${e.id}`, `${approachName(e)} bis ${nodeName(sim.rt, e.node)}`)).join('')}</optgroup></select>`;
}

function sparks(edges) {
  return `<h3>Rückstau der letzten 10 Minuten</h3><p class="soft">Senkrechte Striche zeigen deine Änderungen.</p>${edges.map((e) => `<div class="spark"><span class="t">${esc(approachName(e))}</span><svg data-spark="${esc(e.id)}" viewBox="0 0 600 100" preserveAspectRatio="none"></svg><output data-q="${esc(e.id)}"></output></div>`).join('')}`;
}

function nodePanel(n) {
  const inc = n.in.filter((e) => e.nextEdges.size), p = scenario.signals[n.id];
  let h = `<h2 style="margin-top:14px">${esc(nodeName(sim.rt, n))}</h2>
  <div class="row"><label for="control">Regelung${est(n, 'control')}</label><select id="control">${[['signal', 'Ampel'], ['priority', 'Vorfahrtstraße'], ['right_before_left', 'Rechts vor links']].map(([v, t]) => `<option value="${v}"${n.control === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  if (n.control === 'priority') h += inc.map((e) => `<div class="row"><label for="ap-${esc(e.id)}">${esc(approachName(e))}</label><select id="ap-${esc(e.id)}" data-approach="${esc(e.id)}">${[['priority', 'Vorfahrt'], ['yield', 'Vorfahrt gewähren'], ['stop', 'Stoppschild']].map(([v, t]) => `<option value="${v}"${e.approach === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`).join('');
  if (p) {
    h += `<h3>Ampelphasen, Umlauf <span id="cycle">${cycleLength(p)}</span> s${p.estimated ? ' <span class="soft">(geschätzt)</span>' : ''}</h3><div class="bar" id="bar">${bar(p)}</div>`;
    h += p.phases.map((f, i) => {
      const bad = phaseConflicts(n, f);
      return `<div class="phase" data-phase="${i}"><div class="row" style="border:0;padding:0"><label for="g${i}">${esc(f.name ?? `Phase ${i + 1}`)}: grün <b id="gv${i}">${f.green}</b> s</label><button data-del="${i}"${p.phases.length < 2 ? ' disabled' : ''}>Entfernen</button><input type="range" id="g${i}" data-green="${i}" min="5" max="90" value="${f.green}"></div>
      <div class="chips">${n.movements.map((m) => `<button class="tog" data-move="${i}|${esc(m)}" aria-pressed="${f.movements.includes(m)}">${esc(movementName(m))}</button>`).join('')}</div>
      ${bad.length ? `<p class="warn" style="margin:8px 0 0">Kreuzende Ströme haben zugleich Grün: ${bad.map((b) => b.map((m) => esc(movementName(m))).join(' und ')).join('; ')}</p>` : ''}</div>`;
    }).join('');
    const never = n.movements.filter((m) => !p.phases.some((f) => f.movements.includes(m)));
    if (never.length) h += `<p class="warn">Bekommt nie Grün: ${never.map((m) => esc(movementName(m))).join('; ')}</p>`;
    h += `<div class="group"><button id="addPhase">Phase hinzufügen</button><button id="stops">Ampeln verschieben</button></div>
    <div class="row" style="margin-top:12px"><label for="offset">Versatz zum Nachbarn (s)</label><input type="number" id="offset" min="0" max="300" value="${p.offset ?? 0}"></div>
    <div class="row"><label for="yellow">Gelb (s)</label><input type="number" id="yellow" min="1" max="6" value="${p.yellow}"></div>
    <div class="row"><label for="allRed">Alle rot zwischen den Phasen (s)</label><input type="number" id="allRed" min="0" max="10" value="${p.allRed}"></div>`;
  }
  if (n.conns.length) h += `<h3>Fahrwege durch die Kreuzung</h3><p class="soft">Einen Fahrweg wählen und auf der Karte zurechtziehen.</p><select id="path" class="full" aria-label="Fahrweg bearbeiten"><option value="">Fahrweg wählen</option>${n.conns.map((c) => `<option value="${esc(c.id)}">${esc(connName(c))}</option>`).join('')}</select>`;
  return h + sparks(inc.filter((e) => e.measured));
}

const bar = (p) => { const c = cycleLength(p); return p.phases.map((f, i) => `<span style="width:${(f.green / c) * 100}%">${i + 1}</span><i style="width:${((p.yellow + p.allRed) / c) * 100}%"></i>`).join('') + '<b id="cursor"></b>'; };

/** Querungen und Hinweise eines Gleises. */
function railFacts(t) {
  const sites = sim.rt.sites.filter((s) => s.zones.some((z) => z.track.id === t.id || z.track.id === t.partner)), warn = railWarnings(sim.rt, t.id);
  return `${warn.map((w) => `<p class="warn" style="margin-top:10px">${esc(w)}</p>`).join('')}
  <h3>Hier kreuzt die Bahn Straßen</h3>${sites.length ? `<p class="soft">Sperrzeit je Stunde, gemessen seit der letzten Änderung.</p>${sites.map((s) => `<div class="row"><span>${esc(s.name)}</span><b data-site="${esc(s.id)}"></b></div>`).join('')}` : '<p>Nirgends auf Straßenhöhe. Der Autoverkehr wird nicht aufgehalten.</p>'}`;
}
function trackPanel(t) {
  const r = scenario.rail, own = r.tracks[t.id], two = railPair(net, t.id).length > 1;
  const num = (id, label, v, min, max, unit) => `<div class="row"><label for="${id}">${label}</label><span class="group"><input type="number" id="${id}" data-rail="1" min="${min}" max="${max}" value="${v}"> ${unit}</span></div>`;
  return `<h2 style="margin-top:14px">${esc(t.name)}</h2><p class="soft">${fmt(t.len)} m im Ausschnitt, ${fmt(sim.rail.runTime(t.id))} s Fahrzeit mit Halt</p>
  <div class="group"><button data-start="rail">Abschnitt neu verlegen</button><button id="railShape">Gleis verschieben</button><button data-start="level">In Tunnel oder auf Brücke</button></div>
  ${railFacts(t)}
  <h3>Fahrplan${r.estimated ? ' <span class="soft">(geschätzt)</span>' : ''}</h3>
  ${num('rHeadway', two ? 'Takt je Richtung, 0 = kein Zug' : 'Takt, 0 = kein Zug', own.headway / 60, 0, 60, 'min')}
  ${num('rOffset', 'Versatz dieser Richtung', own.offset, 0, 3600, 's')}
  ${num('rLength', 'Zuglänge', r.trainLength, 20, 120, 'm')}
  ${num('rDwell', 'Haltezeit', r.dwell, 0, 180, 's')}
  ${num('rLead', 'Sperrung vor Ankunft der Bahn', r.lead, 5, 90, 's')}
  <h3>Haltestellen</h3>${(t.stops ?? []).map((s) => `<div class="row"><span>${esc(s.name)}</span><button data-nostop="${esc(s.id)}">Entfernen</button></div>`).join('') || '<p class="soft">Keine im Ausschnitt.</p>'}
  <button id="addStop">Haltestelle hinzufügen</button> <button id="noRail">Strecke entfernen</button>`;
}

function edgePanel(e) {
  const src = net.edges.find((x) => x.id === e.id);
  const targets = e.node.out.filter((t) => t !== e && (t.id !== e.reverse || e.nextEdges.has(t)))
    .sort((a, b) => ang(e, b) - ang(e, a));
  let h = `<h2 style="margin-top:14px">${esc(approachName(e))}</h2><p class="soft">bis ${esc(nodeName(sim.rt, e.node))}, ${fmt(e.len)} m lang</p>
  <div class="row"><span>Fahrspuren${est(src, 'lanes')}</span><span class="group"><button id="less" aria-label="Spur entfernen"${src.lanes < 2 ? ' disabled' : ''}>−</button><b>${src.lanes}</b><button id="more" aria-label="Spur hinzufügen"${src.lanes > 4 ? ' disabled' : ''}>+</button></span></div>
  <div class="row"><label for="kmh">Tempolimit${est(src, 'speedKmh')}</label><select id="kmh">${[...new Set([20, 25, 30, 40, 50, 60, 70, 80, src.speedKmh])].sort((a, b) => a - b).map((v) => `<option${v === src.speedKmh ? ' selected' : ''} value="${v}">${v} km/h</option>`).join('')}</select></div>`;
  h += `<div class="row"><label for="roadLevel">Höhe der ganzen Strecke</label><select id="roadLevel">${[[0, 'ebenerdig'], [-1, 'Tunnel'], [1, 'Brücke']].map(([v, t]) => `<option value="${v}"${v === (src.level ?? 0) ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  if (src.level && e.len < 172) h += `<p class="warn">Mit ${fmt(e.len)} m ist die Strecke kurz für zwei Rampen. Bei 7 % Steigung braucht jede etwa 86 m.</p>`;
  h += '<div class="group" style="margin-top:8px"><button id="road">Straßenverlauf bearbeiten</button><button id="noRoad">Straße abreißen</button></div>';
  if (targets.length) {
    h += `<h3>Abbiegen am Ende dieser Strecke</h3>${[...e.lanes].reverse().map((l) => `<div class="phase"><b>${e.lanes.length === 1 ? 'Einzige Spur' : l.index === 0 ? 'Rechte Spur' : l.index === e.lanes.length - 1 ? 'Linke Spur' : `Spur ${l.index + 1} von rechts`}</b><div class="chips">${targets.map((t) => { const w = edit.turnBetween(e, t); return `<button class="tog" data-turn="${l.index}|${esc(t.id)}" aria-pressed="${l.conns.some((c) => c.toEdge === t)}">${TURN[w]} ${esc(t.name || TURNWORD[w])}</button>`; }).join('')}</div></div>`).join('')}`;
    const lost = targets.filter((t) => !e.nextEdges.has(t));
    if (lost.length) h += `<p class="soft">Gesperrt: ${lost.map((t) => `${TURNWORD[edit.turnBetween(e, t)]} (${esc(t.name || t.id)})`).join(', ')}</p>`;
  }
  return h + (e.measured ? sparks([e]) : '');
}
const ang = (e, t) => { const l = e.lanes[0]; return turnAngle(pointAt(l.pts, l.cum, l.len).angle, pointAt(t.lanes[0].pts, t.lanes[0].cum, 0).angle); };

function demandPanel() {
  const { origins, destinations } = scenario.demand, name = (id) => esc(nodeName(sim.rt, sim.rt.nodes.get(id)));
  const row = (kind, id, v, max, unit) => `<div class="row"><label for="${kind}-${esc(id)}">${name(id)}</label><b>${fmt(v)}${unit}</b><input type="range" id="${kind}-${esc(id)}" data-${kind}="${esc(id)}" min="0" max="${Math.max(max, v)}" step="10" value="${v}"></div>`;
  const total = Object.values(destinations).reduce((a, b) => a + b, 0) || 1;
  const lost = blockedTrips(), blocked = lost.slice(0, 8).map(([o, d]) => `${name(o)} nach ${name(d)}`);
  if (lost.length > 8) blocked.push(`und ${lost.length - 8} weitere`);
  return `<h2>Verkehrsmengen</h2><p>${scenario.estimated?.includes('demand') || !scenario.estimated ? 'Alle Mengen sind geschätzt, keine Zählwerte.' : esc(scenario.note)}</p>
  ${blocked.length ? `<p class="warn">Ohne Verbindung: ${blocked.join('; ')}</p>` : ''}
  <h3>Einfahrt in den Ausschnitt</h3>${Object.entries(origins).map(([id, v]) => row('origin', id, v, 1500, ' Kfz/h')).join('')}
  <h3>Ziele, Anteil am Verkehr</h3>${Object.entries(destinations).map(([id, v]) => row('dest', id, v, 1000, ` (${fmt((v / total) * 100)} %)`)).join('')}
  <h3>Weitere Annahmen</h3>
  <div class="row"><label for="trucks">Lkw-Anteil</label><b>${fmt(scenario.truckShare * 100)} %</b><input type="range" id="trucks" min="0" max="30" value="${scenario.truckShare * 100}"></div>
  <div class="row"><label for="seed">Startwert des Zufalls</label><input type="number" id="seed" min="1" max="9999" value="${scenario.seed}"></div>`;
}

function table(r, prev) {
  const old = new Map(prev?.approaches.map((a) => [a.edge, a]));
  const cell = (v, o, d) => `<td>${fmt(v, d)}${o === undefined ? '' : `<small>vorher ${fmt(o, d)}</small>`}</td>`;
  return `<table><thead><tr><th>Zufahrt</th><th>Nach&shy;frage Kfz/h</th><th>Durch&shy;fluss Kfz/h</th><th>Warte&shy;zeit s</th><th>Rück&shy;stau m</th></tr></thead><tbody>${r.approaches.map((a) => {
    const e = sim.rt.edges.get(a.edge), o = old.get(a.edge);
    return `<tr><td>${esc(e ? approachName(e) : a.name)}<small>${esc(e ? nodeName(sim.rt, e.node) : a.node)}</small></td>${cell(a.demand, o?.demand)}${cell(a.flow, o?.flow)}${cell(a.wait, o?.wait)}${cell(a.queue95, o?.queue95)}</tr>`;
  }).join('')}</tbody></table>`;
}

function variantPanel() {
  const key = assumptions(scenario), known = variants.find((v) => sameState(v, net, scenario)), rail = sim.rt.tracks.size > 0 || variants.some((v) => v.network.rails?.length);
  const base = variants[0]?.result?.key === key ? variants[0].result : null;
  const cell = (v, k, d = 0) => { const x = v.result; if (x?.key !== key) return '<td>–</td>'; const diff = base && v !== variants[0] ? x[k] - base[k] : null; return `<td>${fmt(x[k], d)}${diff === null ? '' : `<small>${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${fmt(Math.abs(diff), d)}</small>`}</td>`; };
  const open = variants.some((v) => v.result?.key !== key);
  return `<h2>Varianten vergleichen</h2><p>Speichere deinen Umbau als Variante. Alle Varianten rechnen mit denselben Verkehrsmengen und demselben Bahntakt, je drei Stunden mit unterschiedlichem Zufall.</p>
  ${known ? `<p>Auf der Karte siehst du: <b>${esc(known.name)}</b></p>` : `<div class="group" style="margin-bottom:12px"><input type="text" id="vName" maxlength="40" aria-label="Name der Variante" value="Variante ${variants.length}"><button id="vSave" class="main">Als Variante speichern</button></div>`}
  <table class="variants"><thead><tr><th>Variante</th>${rail ? '<th>Wartezeit an heutigen Bahn&shy;querungen s</th>' : ''}<th>Wartezeit gesamt s</th><th>Durch&shy;fluss Kfz/h</th>${rail ? '<th>Sperr&shy;zeit min/h</th><th>Bahn Fahrzeit s</th>' : ''}</tr></thead><tbody>
  ${variants.map((v, i) => `<tr><td>${esc(v.name)}<div class="group"><button data-vopen="${i}"${v === known ? ' disabled' : ''}>Öffnen</button>${i ? `<button data-vdel="${i}">Löschen</button>` : ''}</div></td>${rail ? cell(v, 'focus') : ''}${cell(v, 'wait')}${cell(v, 'flow')}${rail ? cell(v, 'closed', 1) + cell(v, 'train') : ''}</tr>`).join('')}</tbody></table>
  <div class="group" style="margin-top:12px"><button id="vRun" class="main"${variantRun || !open ? ' disabled' : ''}>${variantRun ? 'Rechnet …' : open ? 'Varianten messen' : 'Alles gemessen'}</button>${variantRun ? `<progress id="vProg" max="1" value="${variantRun.done ?? 0}" aria-label="Fortschritt"></progress>` : ''}</div>
  <p class="soft" style="margin-top:10px">Kleine Zahl: Unterschied zu „${esc(variants[0]?.name ?? 'Heute')}“. Ein paar Sekunden Unterschied können Zufall sein.${rail ? ' Sperrzeit: alle Querungen zusammengezählt.' : ''}</p>`;
}
function runVariants() {
  const key = assumptions(scenario), list = variants.filter((v, i) => !i || v.result?.key !== key), show = () => { if (tab === 'measure') panel(); };
  variantRun = measureAll(list, structuredClone(scenario), {
    onProgress: (x) => { if (variantRun) variantRun.done = x; if ($('vProg')) $('vProg').value = x; },
    onResult: () => { save(); show(); }, onDone: () => { variantRun = null; show(); },
  });
  show();
}

function measurePanel() {
  const r = runs.at(-1), prev = runs.at(-2);
  return `${variantPanel()}<h2 style="margin-top:28px">Aktuellen Stand im Detail</h2><p>Rechnet eine volle Stunde mit dem aktuellen Stand durch, nach 15 Minuten Einschwingen. Gleicher Zufall bei jedem Lauf, deshalb sind zwei Läufe vergleichbar.</p>
  <button id="run" class="main"${running ? ' disabled' : ''}>${running ? 'Rechnet …' : '1 Stunde messen'}</button>
  ${running ? `<p style="margin-top:10px"><progress id="prog" max="1" value="${running.done}" aria-label="Fortschritt"></progress></p>` : ''}
  ${r ? `<h3>Ergebnis${prev ? ' und voriger Lauf' : ''}</h3><p>Im Mittel wartet ein Fahrzeug auf seiner Fahrt <b>${fmt(r.network.wait)} s</b>${prev ? ` (vorher ${fmt(prev.network.wait)} s)` : ''}. Durch den Ausschnitt fahren <b>${fmt(r.network.flow)} Kfz/h</b>${prev ? ` (vorher ${fmt(prev.network.flow)})` : ''}.</p>${table(r, prev)}
  <p class="soft" style="margin-top:10px">Wartezeit: Zeitverlust gegenüber freier Fahrt bis zur Haltelinie. Rückstau: wird in 95 % der Zeit nicht überschritten. Mengen und Ampelzeiten sind geschätzt, solange du nichts anderes einträgst.${r.network.rerouted ? ` ${r.network.rerouted} Fahrzeuge kamen nicht auf ihre Abbiegespur und fuhren anders weiter.` : ''}</p>
  <button id="csv">Tabelle kopieren (CSV)</button>` : ''}`;
}

function panel() {
  const el = $('panel'), scroll = el.scrollTop, focus = document.activeElement?.id;
  updateShape();
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', b.dataset.tab === tab);
  if (tab === 'edit') {
    const n = sel?.type === 'node' && sim.rt.nodes.get(sel.id), e = sel?.type === 'edge' && sim.rt.edges.get(sel.id), t = sel?.type === 'track' && sim.rt.tracks.get(sel.id);
    el.innerHTML = shape ? shapePanel() : picker() + (n ? nodePanel(n) : e ? edgePanel(e) : t ? trackPanel(t) : '<p style="margin-top:16px">Ein Knoten zeigt Vorfahrt und Ampelphasen, eine Straße Spuren, Abbiegen und Tempolimit, ein Gleis Fahrplan und Querungen.</p><p>Mit den Werkzeugen über der Karte verlegst du Gleise, baust Straßen und reißt sie ab.</p>');
  } else el.innerHTML = tab === 'demand' ? demandPanel() : measurePanel();
  el.scrollTop = scroll;
  if (focus && el.contains($(focus))) $(focus).focus({ preventScroll: true });
  live();
}

/** Werte, die sich beim Laufen ändern, ohne das Bedienfeld neu aufzubauen. */
function live() {
  const t = Math.floor(sim.time), two = (x) => String(x).padStart(2, '0');
  $('clock').textContent = `${two(Math.floor(t / 3600))}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
  const p = sel?.type === 'node' && scenario.signals[sel.id];
  if (p && $('cursor')) {
    const c = cycleLength(p), ph = phaseAt(p, sim.time);
    $('cursor').style.left = `${((((sim.time - (p.offset ?? 0)) % c) + c) % c) / c * 100}%`;
    for (const d of document.querySelectorAll('[data-phase]')) d.classList.toggle('on', +d.dataset.phase === ph.index);
  }
  for (const svg of document.querySelectorAll('[data-spark]')) {
    const h = history.get(svg.dataset.spark) ?? [], t0 = sim.time - 600, max = Math.max(50, ...h.map((x) => x[1]));
    const x = (s) => (s - t0).toFixed(1), y = (q) => (98 - (q / max) * 92).toFixed(1);
    const pts = h.map(([s, q]) => `${x(s)},${y(q)}`).join(' ');
    svg.innerHTML = `${h.length ? `<polygon points="${x(h[0][0])},98 ${pts} ${x(h.at(-1)[0])},98" fill="var(--blue)" opacity=".25"/><polyline points="${pts}" fill="none" stroke="var(--blue)" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ''}${marks.filter((m) => m.t > t0).map((m) => `<line x1="${x(m.t)}" x2="${x(m.t)}" y1="0" y2="100" stroke="var(--warn)" stroke-width="2" vector-effect="non-scaling-stroke"/>`).join('')}`;
  }
  const span = sim.time - sim.metrics.start;
  for (const o of document.querySelectorAll('[data-site]')) { const s = sim.metrics.sites.get(o.dataset.site); o.textContent = span < 600 || !s ? 'misst …' : `${fmt((s.closed / span) * 60, 1)} min`; }
  for (const o of document.querySelectorAll('[data-q]')) o.textContent = `${fmt(sim.metrics.approaches.get(o.dataset.q)?.queues.at(-1) ?? history.get(o.dataset.q)?.at(-1)?.[1] ?? 0)} m`;
}

// ---- Messlauf in Häppchen, damit die Oberfläche reagiert ----
function measureRun() {
  const job = { sim: new Simulation(structuredClone(net), scenario), t: 0, done: 0 };
  running = job; panel();
  const slice = () => {
    if (running !== job) return;
    const until = performance.now() + 30;
    while (performance.now() < until && job.t < 4500) { job.sim.run(5); job.t += 5; if (job.t === 900) job.sim.resetMetrics(); }
    job.done = job.t / 4500;
    if (job.t < 4500) { if ($('prog')) $('prog').value = job.done; setTimeout(slice); return; }
    runs.push(job.sim.metrics.report()); running = null; if (tab === 'measure') panel();
  };
  setTimeout(slice);
}

const copy = async (text, btn) => { const old = btn.textContent; try { await navigator.clipboard.writeText(text); btn.textContent = 'Kopiert'; } catch { btn.textContent = 'Kopieren nicht möglich'; } setTimeout(() => { btn.textContent = old; }, 1500); };

function events() {
  const el = $('panel');
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const d = b.dataset, node = sel?.id, p = scenario.signals[node];
    if (b.id === 'run') measureRun();
    else if (d.start) setTool(d.start);
    else if (b.id === 'railShape') { shape = { type: 'rail', id: sel.id, selected: null }; panel(); $('panel').scrollTop = 0; }
    else if (b.id === 'noRail') { const id = sel.id; if (toolContext.change('Strecke entfernt', () => removeRail(net, id))) toolContext.built(null, 'Strecke in beiden Richtungen entfernt. „Rückgängig“ holt sie zurück.'); }
    else if (b.id === 'noRoad') { const id = sel.id; if (toolContext.change('Straße abgerissen', () => removeRoad(net, scenario, id))) toolContext.built(null, 'Straße entfernt. „Rückgängig“ holt sie zurück.'); }
    else if (b.id === 'addStop') { const t = sim.rt.tracks.get(sel.id), q = pointAt(t.pts, t.cum, t.len / 2); change('Haltestelle hinzugefügt', () => addStop(net, sel.id, [q.x, q.y]), { network: true }); shape = { type: 'rail', id: sel.id, selected: null }; panel(); say('Die Haltestelle liegt in der Mitte der Strecke. Ziehe den gelben Punkt an die richtige Stelle.'); }
    else if (d.nostop) change('Haltestelle entfernt', () => removeStop(net, sel.id, d.nostop), { network: true });
    else if (b.id === 'vSave') { variants.push(snapshot($('vName').value.trim() || `Variante ${variants.length}`, net, scenario)); save(); panel(); }
    else if (b.id === 'vRun') runVariants();
    else if (d.vopen) { const v = variants[+d.vopen], keep = scenarioFor(v, scenario); change('Variante geöffnet', () => { net = structuredClone(v.network); scenario = keep; }, { network: true }); sel = null; panel(); }
    else if (d.vdel) { variantRun?.stop(); variantRun = null; variants.splice(+d.vdel, 1); save(); panel(); }
    else if (b.id === 'road') { shape = { type: 'road', id: sel.id, selected: null }; panel(); }
    else if (b.id === 'stops') { shape = { type: 'stops', id: sel.id, selected: null }; panel(); $('panel').scrollTop = 0; }
    else if (d.free) { const [a, t] = d.free.split('>'); change('Ohne Ampel', () => edit.setFree(net, scenario, a, t, b.getAttribute('aria-pressed') !== 'true'), { network: true }); }
    else if (b.id === 'shapeDone') { shape = null; panel(); }
    else if (b.id === 'removePoint') removePoint();
    else if (b.id === 'clearPath') change('Einfacher Bogen', () => edit.setPath(net, shape.id, []), { network: true });
    else if (b.id === 'csv') copy(toCsv(runs.at(-1)), b);
    else if (b.id === 'less' || b.id === 'more') change('Spurzahl', () => edit.setLanes(net, sel.id, sim.rt.edges.get(sel.id).lanes.length + (b.id === 'more' ? 1 : -1)), { network: true });
    else if (d.turn) { const [l, t] = d.turn.split('|'); change('Abbiegen', () => edit.toggleTurn(net, scenario, sel.id, +l, t), { network: true }); }
    else if (d.move) { const [i, m] = d.move.split('|'); change('Phase', () => { const f = p.phases[i]; f.movements = f.movements.includes(m) ? f.movements.filter((x) => x !== m) : [...f.movements, m]; delete p.estimated; }); }
    else if (d.del) change('Phase entfernt', () => { p.phases.splice(+d.del, 1); delete p.estimated; });
    else if (b.id === 'addPhase') change('Phase hinzugefügt', () => { p.phases.push({ name: `Phase ${p.phases.length + 1}`, green: 15, movements: [] }); delete p.estimated; });
  });
  const input = (ev, final) => {
    const t = ev.target, d = t.dataset, p = scenario.signals[sel?.id], v = Number(t.value);
    const opt = { redraw: final, merge: t.id };
    if (d.green) { change('Grünzeit', () => { p.phases[d.green].green = v; delete p.estimated; }, opt); if (!final) { $(`gv${d.green}`).textContent = v; $('cycle').textContent = cycleLength(p); $('bar').innerHTML = bar(p); } }
    else if (d.origin) { change('Menge', () => { scenario.demand.origins[d.origin] = v; }, opt); if (!final) t.previousElementSibling.textContent = `${fmt(v)} Kfz/h`; }
    else if (d.dest) change('Ziel', () => { scenario.demand.destinations[d.dest] = v; }, opt);
    else if (t.id === 'trucks') { change('Lkw', () => { scenario.truckShare = v / 100; }, opt); if (!final) t.previousElementSibling.textContent = `${v} %`; }
  };
  el.addEventListener('input', (ev) => { if (ev.target.type === 'range') input(ev, false); });
  el.addEventListener('change', (ev) => {
    const t = ev.target, p = scenario.signals[sel?.id], num = () => Math.min(+t.max, Math.max(+t.min, Math.round(Number(t.value)) || 0));
    if (t.type === 'range') { undo.at(-1).merge = null; panel(); }
    else if (t.id === 'pick') { sel = t.value ? { type: t.value.split(':')[0], id: t.value.slice(t.value.indexOf(':') + 1) } : null; if (sel) view.fit(sel.type === 'node' ? [sel.id] : [sim.rt.edges.get(sel.id).from, sim.rt.edges.get(sel.id).to]); panel(); }
    else if (t.id === 'path') { if (t.value) { shape = { type: 'path', id: t.value, selected: null }; panel(); } }
    else if (t.id === 'control') change('Regelung', () => edit.setControl(net, sel.id, t.value), { network: true });
    else if (t.dataset.approach) change('Vorfahrt', () => edit.setApproach(net, t.dataset.approach, t.value), { network: true });
    else if (t.id === 'roadLevel') change('Höhe der Straße', () => setRoadLevel(net, sel.id, +t.value), { network: true });
    else if (t.dataset.rail) change('Fahrplan', () => {
      const r = scenario.rail, v = num();
      if (t.id === 'rHeadway') for (const x of railPair(net, sel.id)) { const o = r.tracks[x.id], old = o.headway; o.headway = v * 60; if (old) o.offset = Math.round((o.offset * o.headway) / old); }
      else if (t.id === 'rOffset') r.tracks[sel.id].offset = v;
      else r[{ rLength: 'trainLength', rDwell: 'dwell', rLead: 'lead' }[t.id]] = v;
      r.estimated = false;
    });
    else if (t.id === 'kmh') change('Tempolimit', () => edit.setSpeed(net, sel.id, +t.value), { network: true });
    else if (['offset', 'yellow', 'allRed'].includes(t.id)) change('Ampel', () => { p[t.id] = num(); delete p.estimated; });
    else if (t.id === 'seed') change('Zufall', () => { scenario.seed = num(); });
  });
  document.querySelector('nav').addEventListener('click', (ev) => { const b = ev.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; if (tab !== 'edit') shape = null; $('panel').scrollTop = 0; panel(); } });
  $('play').onclick = () => { playing = !playing; $('play').textContent = playing ? 'Pause' : 'Start'; $('play').setAttribute('aria-pressed', playing); };
  $('undo').onclick = () => {
    const u = undo.pop(); if (!u) return;
    const p = JSON.parse(u.state); net = p.network; if (tool) { tool.pts = []; toolOptions(); } sim.load(net, p.scenario); scenario = sim.scenario; view.rt = sim.rt;
    marks.push({ t: sim.time }); $('undo').disabled = !undo.length; save(); panel();
  };
  document.addEventListener('keydown', (ev) => {
    if (ev.target.closest('input,select,textarea,dialog')) return;
    if (tool) {
      if (ev.key === 'Escape') { if (tool.pts.length) { tool.pts = []; toolOptions(); } else setTool(''); }
      if (ev.key === 'Enter' && !ev.target.closest('button')) tool.build();
      if (ev.key === 'Backspace') { ev.preventDefault(); tool.undo(); }
      if (['PageUp', 'PageDown'].includes(ev.key) && tool.opt.level !== undefined) { ev.preventDefault(); tool.opt.level = Math.max(-1, Math.min(1, tool.opt.level + (ev.key === 'PageUp' ? 1 : -1))); toolOptions(); }
      return;
    }
    if (!shape) return;
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); removePoint(); }
    if (ev.key === 'Escape') { shape = null; panel(); }
  });
  $('tools').addEventListener('click', (ev) => { const b = ev.target.closest('[data-tool]'); if (b) { tab = 'edit'; setTool(b.dataset.tool); panel(); } });
  $('toolopts').addEventListener('click', (ev) => { if (ev.target.id === 'tBuild') tool.build(); if (ev.target.id === 'tUndo') tool.undo(); });
  $('toolopts').addEventListener('change', (ev) => tool.input(ev.target));
  $('section').onchange = (ev) => openSection(ev.target.value).then(start);
  $('mapmode').onchange = () => { view.mode = $('mapmode').value; };
  $('zin').onclick = () => view.zoom(1.4); $('zout').onclick = () => view.zoom(1 / 1.4); $('fit').onclick = () => view.fit();
  $('files').onclick = () => { $('json').value = JSON.stringify({ ...project(), variants }, null, 1); $('fileError').hidden = true; $('dialog').showModal(); };
  $('close').onclick = () => $('dialog').close();
  $('copy').onclick = (ev) => copy($('json').value, ev.currentTarget);
  $('download').hidden = window.top !== window; // im eingebetteten Rahmen sind Downloads gesperrt
  $('download').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([$('json').value], { type: 'application/json' })); a.download = 'easytrafficsim.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  $('reset').onclick = async () => {
    const before = JSON.stringify(project()), own = section === OWN;
    await openSection(own ? 'schillerplatz.json' : section, { fresh: !own });
    if (!own) { undo.push({ state: before }); $('undo').disabled = false; }
    start(); $('dialog').close();
  };
  $('open').onchange = async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try { const p = parse(JSON.parse(await f.text())); section = OWN; open(p); if (!variants.length) variants = [snapshot('Ausgangsstand', net, scenario)]; undo.length = 0; $('undo').disabled = true; save(); sections(); $('dialog').close(); } catch (err) { $('fileError').textContent = `Datei nicht geladen. ${err instanceof SyntaxError ? 'Sie enthält kein gültiges JSON.' : err.message}`; $('fileError').hidden = false; }
    ev.target.value = '';
  };
}

let last = performance.now(), debt = 0, liveAt = 0, sampled = -1;
function frame(now) {
  if (playing) {
    debt = Math.min(debt + ((now - last) / 1000) * +$('speed').value, 5);
    const until = performance.now() + 25;
    while (debt >= DT && performance.now() < until) {
      sim.step(); debt -= DT;
      const s = Math.floor(sim.time);
      if (s !== sampled && s % 2 === 0) {
        sampled = s;
        for (const [id, a] of sim.metrics.approaches) {
          if (!history.has(id)) history.set(id, []);
          const h = history.get(id); h.push([sim.time, a.queues.at(-1) ?? 0]);
          if (h[0][0] < sim.time - 600) h.shift();
        }
      }
    }
  }
  last = now;
  view.draw(sim, sel);
  if (now - liveAt > 250) { liveAt = now; live(); }
  requestAnimationFrame(frame);
}

view = new View($('canvas'), (s) => { if (shape) return; sel = s; if (s) tab = 'edit'; panel(); }, dropHandle);
/** Zum Einstieg die Ampelkreuzung mit Bahn zeigen, sonst die größte. */
function start() {
  const at = new Set(sim.rt.sites.flatMap((x) => x.zones).map((z) => z.path.node?.id));
  const busiest = [...sim.rt.nodes.values()].filter((n) => n.signal && !n.joint).sort((a, b) => at.has(b.id) - at.has(a.id) || b.conns.length - a.conns.length)[0];
  if (busiest) { view.fit([busiest.id]); view.zoom(0.55); }
  const track = [...sim.rt.tracks.values()].find((t) => sim.rt.sites[0]?.zones.some((z) => z.track === t));
  if (track) sel = { type: 'track', id: track.id }; else if (busiest) sel = { type: 'node', id: busiest.id };
  panel();
}
let begin = 'schillerplatz.json';
try { begin = localStorage.getItem(KEY) ?? begin; } catch { /* ohne Speicher */ }
await openSection(begin);
start();
events();
requestAnimationFrame(frame);
window.easyTrafficSim = { get sim() { return sim; }, get project() { return project(); }, get view() { return view; } };
