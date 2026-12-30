// Kartenansicht zur Kontrolle eines Netzes. Zeichnet auf ein Canvas, ohne Bibliotheken.
import { projector, dist, pointSegmentDistance } from '../src/import/geo.js';
import { fetchOsm } from '../src/import/overpass.js';
import { buildNetwork } from '../src/import/build-network.js';
import { validateNetwork } from '../src/import/validate.js';

const $ = (id) => document.getElementById(id);
const canvas = $('map'), ctx = canvas.getContext('2d');
const LANE = 3.2;
const COLORS = {
  lanes: { label: (v) => (v >= 4 ? '4 und mehr Fahrstreifen' : v === 1 ? '1 Fahrstreifen' : `${v} Fahrstreifen`), of: (e) => Math.min(4, e.lanes), map: { 1: '#4d7ea8', 2: '#1f9e77', 3: '#7b4fb5', 4: '#c2255c' } },
  speed: { label: (v) => (v === 70 ? 'über 50 km/h' : `bis ${v} km/h`), of: (e) => (e.speedKmh <= 30 ? 30 : e.speedKmh <= 40 ? 40 : e.speedKmh <= 50 ? 50 : 70), map: { 30: '#1f9e77', 40: '#4d7ea8', 50: '#7b4fb5', 70: '#c2255c' } },
};
const CONTROL = { signal: 'Ampel', priority: 'Vorfahrt durch Schild oder Straßenklasse', right_before_left: 'Rechts vor links', none: 'keine' };
const APPROACH = { signal: 'Ampel', priority: 'hat Vorfahrt', yield: 'muss warten', stop: 'Stoppschild', right_before_left: 'rechts vor links', none: 'keine Regelung' };
const TURN = { left: 'links', right: 'rechts', through: 'geradeaus', uturn: 'wenden' };

let net = null, proj = projector({ lat: 48.73, lon: 9.13 }), edges = new Map(), selected = null;
const view = { x: 0, y: 0, scale: 0.3 }; // Mittelpunkt (m) und Pixel je Meter
const size = () => [canvas.clientWidth, canvas.clientHeight];
const toScreen = ([x, y]) => { const [w, h] = size(); return [(x - view.x) * view.scale + w / 2, h / 2 - (y - view.y) * view.scale]; };
const toWorld = ([sx, sy]) => { const [w, h] = size(); return [(sx - w / 2) / view.scale + view.x, (h / 2 - sy) / view.scale + view.y]; };

let pending = false;
const redraw = () => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; draw(); }); } };

/** Verschiebt eine Linie um d Meter nach rechts (in Laufrichtung). */
function offset(pts, d) {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = dist(a, b) || 1;
    return [p[0] + ((b[1] - a[1]) / l) * d, p[1] - ((b[0] - a[0]) / l) * d];
  });
}
// Lage einer Spur: bei zwei Richtungen rechts der Mittellinie, sonst mittig
const laneOffset = (e, lane) => (e.reverse ? (e.lanes - lane - 0.5) * LANE : ((e.lanes - 1) / 2 - lane) * LANE);

function path(pts) {
  ctx.beginPath();
  pts.forEach((p, i) => { const s = toScreen(p); if (i) ctx.lineTo(...s); else ctx.moveTo(...s); });
}

function draw() {
  const [w, h] = size(), dpr = devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if ($('tiles').checked) drawTiles(w, h);
  if (!net) return;
  const color = COLORS[$('color').value], guess = $('guess').checked, field = $('color').value === 'lanes' ? 'lanes' : 'speedKmh';
  const detail = view.scale > 1.2;
  ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
  for (const e of net.edges) {
    const mid = offset(e.geometry, e.reverse ? (e.lanes * LANE) / 2 : 0);
    const px = Math.max(2, e.lanes * LANE * view.scale - 1);
    if (e === selected) { path(mid); ctx.strokeStyle = '#ffb000'; ctx.lineWidth = px + 8; ctx.stroke(); }
    path(mid);
    ctx.strokeStyle = color.map[color.of(e)]; ctx.lineWidth = px;
    ctx.setLineDash(guess && e.estimated.includes(field) ? [7, 5] : []);
    ctx.stroke(); ctx.setLineDash([]);
    if (detail) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.setLineDash([6, 6]);
      for (let i = 1; i < e.lanes; i++) { path(offset(e.geometry, (laneOffset(e, i) + laneOffset(e, i - 1)) / 2)); ctx.stroke(); }
      ctx.setLineDash([]);
    }
  }
  if ($('links').checked && detail) {
    for (const c of net.connections) {
      const a = edges.get(c.from), b = edges.get(c.to), hot = a === selected;
      if (selected && !hot && edges.has(selected.id)) continue;
      const p = offset(a.geometry, laneOffset(a, c.fromLane)), q = offset(b.geometry, laneOffset(b, c.toLane));
      const p1 = p[p.length - 1], q0 = q[0], d = dist(p1, q0) * 0.45;
      const dir = (u, v) => { const l = dist(u, v) || 1; return [(v[0] - u[0]) / l, (v[1] - u[1]) / l]; };
      const u = dir(p[p.length - 2], p1), v = dir(q0, q[1]);
      ctx.beginPath(); ctx.moveTo(...toScreen(p1));
      ctx.bezierCurveTo(...toScreen([p1[0] + u[0] * d, p1[1] + u[1] * d]), ...toScreen([q0[0] - v[0] * d, q0[1] - v[1] * d]), ...toScreen(q0));
      ctx.strokeStyle = hot ? '#e07b00' : '#26323dcc'; ctx.lineWidth = hot ? 2.5 : 1.2;
      ctx.setLineDash(guess && c.estimated.length ? [4, 3] : []); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  for (const n of net.nodes) {
    const s = toScreen([n.x, n.y]), signal = n.control === 'signal';
    if (n !== selected && !signal && view.scale < 0.5) continue;
    ctx.beginPath(); ctx.arc(...s, signal ? 6 : 3.5, 0, 7);
    ctx.fillStyle = signal ? '#d62828' : n.boundary || n.kind === 'end' ? '#fff' : '#26323d'; ctx.fill();
    ctx.lineWidth = n === selected ? 4 : 1.5; ctx.strokeStyle = n === selected ? '#ffb000' : signal ? '#fff' : '#26323d'; ctx.stroke();
  }
  if (detail) for (const s of net.signals) { const [x, y] = toScreen([s.x, s.y]); ctx.fillStyle = '#d62828'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.fillRect(x - 3, y - 5, 6, 10); ctx.strokeRect(x - 3, y - 5, 6, 10); }
}

// --- Hintergrundkarte (OSM-Kacheln)
const tiles = new Map();
function drawTiles(w, h) {
  const [lat, lon] = proj.toLatLon(view.x, view.y);
  const metersPerPixel = (z) => (156543.034 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
  let z = 3;
  while (z < 19 && metersPerPixel(z) * view.scale > 1.2) z++;
  const n = 2 ** z;
  const tx = (lo) => ((lo + 180) / 360) * n, ty = (la) => ((1 - Math.asinh(Math.tan((la * Math.PI) / 180)) / Math.PI) / 2) * n;
  const lonOf = (x) => (x / n) * 360 - 180, latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const a = proj.toLatLon(...toWorld([0, 0])), b = proj.toLatLon(...toWorld([w, h]));
  ctx.globalAlpha = 0.55;
  for (let x = Math.floor(tx(a[1])); x <= tx(b[1]); x++) for (let y = Math.floor(ty(a[0])); y <= ty(b[0]); y++) {
    if (y < 0 || y >= n) continue;
    const key = `${z}/${((x % n) + n) % n}/${y}`;
    let img = tiles.get(key);
    if (!img) {
      img = new Image(); img.onload = redraw; img.src = `https://tile.openstreetmap.org/${key}.png`;
      tiles.set(key, img);
      if (tiles.size > 400) tiles.delete(tiles.keys().next().value);
    }
    if (!img.complete || !img.naturalWidth) continue;
    const p = toScreen(proj.toXY(latOf(y), lonOf(x))), q = toScreen(proj.toXY(latOf(y + 1), lonOf(x + 1)));
    ctx.drawImage(img, p[0], p[1], q[0] - p[0] + 0.5, q[1] - p[1] + 0.5);
  }
  ctx.globalAlpha = 1;
}

// --- Netz laden
function load(data, { keepView = false } = {}) {
  const errors = validateNetwork(data);
  if (errors.length) throw new Error(`Netz nicht lesbar: ${errors[0]}`);
  const centre = proj.toLatLon(view.x, view.y);
  net = data; proj = projector(net.meta.origin); selected = null;
  edges = new Map(net.edges.map((e) => [e.id, e]));
  $('title').textContent = net.meta.name;
  const n = net.edges.length, est = (k) => net.edges.filter((e) => e.estimated.includes(k)).length;
  $('summary').textContent = `${net.nodes.length} Knoten, ${n} Kanten, ${net.nodes.filter((x) => x.control === 'signal').length} Ampelanlagen. Geschätzt: Fahrstreifen bei ${est('lanes')}, Tempolimit bei ${est('speedKmh')} Kanten.`;
  $('save').disabled = false;
  $('warnbox').firstElementChild.textContent = `Hinweise (${net.warnings.length})`;
  $('warnings').replaceChildren(...net.warnings.map((x) => {
    const li = document.createElement('li'), target = x.refs.map((r) => edges.get(r) ?? net.nodes.find((k) => k.id === r)).find(Boolean);
    if (!target) { li.textContent = `${x.message} (${x.refs.join(', ')})`; return li; }
    const b = document.createElement('button'); b.textContent = x.message; b.onclick = () => select(target, true); li.append(b); return li;
  }));
  legend(); showDetail();
  if (keepView) [view.x, view.y] = proj.toXY(...centre); else fit();
  redraw();
}
function fit() {
  if (!net) return;
  const pts = net.edges.flatMap((e) => e.geometry), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), [w, h] = size();
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  view.x = (x0 + x1) / 2; view.y = (y0 + y1) / 2; view.scale = 0.92 * Math.min(w / (x1 - x0 || 1), h / (y1 - y0 || 1));
  redraw();
}
function legend() {
  const c = COLORS[$('color').value], used = new Set(net?.edges.map(c.of));
  const row = (style, text, cls = '') => { const d = document.createElement('div'), i = document.createElement('i'); i.style.cssText = style; i.className = cls; d.append(i, text); return d; };
  $('legend').replaceChildren(...Object.keys(c.map).map(Number).filter((k) => used.has(k)).map((k) => row(`background:${c.map[k]}`, c.label(k))),
    row('background:repeating-linear-gradient(90deg,#55636f 0 7px,transparent 7px 12px)', 'gestrichelt: geschätzt'), row('background:#d62828', 'Ampel', 'dot'));
}

// --- Auswahl
function select(item, centre) {
  selected = item;
  if (centre && item) { const p = item.geometry ? item.geometry[item.geometry.length >> 1] : [item.x, item.y]; [view.x, view.y] = p; view.scale = Math.max(view.scale, 3); }
  showDetail(); redraw();
}
function showDetail() {
  const box = $('detail'); box.replaceChildren();
  const add = (tag, text, cls) => { const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; box.append(el); return el; };
  if (!selected) return void add('p', 'Straße oder Knoten anklicken, um die Angaben zu sehen.', 'hint');
  const s = selected, est = (k) => s.estimated.includes(k);
  const rows = s.geometry ? [
    ['Fahrstreifen', `${s.lanes}${s.laneAccess.includes('bus') ? ` (davon ${s.laneAccess.filter((a) => a === 'bus').length} Busspur)` : ''}`, est('lanes')],
    ['Tempolimit', `${s.speedKmh} km/h`, est('speedKmh')], ...(s.speedConditional ? [['Zeitweise', s.speedConditional]] : []),
    ['Pfeile (links nach rechts)', s.laneTurns ? [...s.laneTurns].reverse().map((t) => t.map((k) => TURN[k]).join('+') || 'ohne').join(' | ') : 'nicht erfasst'],
    ['Weiterfahrt', [...new Set(net.connections.filter((c) => c.from === s.id).map((c) => `${TURN[c.turn]}: ${edges.get(c.to).name || 'ohne Namen'}`))].join(', ') || 'keine (Ende)'],
    ['Am Ende', APPROACH[s.approach], est('approach')], ['Länge', `${Math.round(s.length)} m`], ['Klasse', s.highway], ['ID', s.id], ['OSM-Wege', s.osmWays.join(', ')],
  ] : [['Regelung', CONTROL[s.control], est('control')], ['Rand des Ausschnitts', s.boundary ? 'ja' : 'nein'], ['ID', s.id], ['OSM-Knoten', s.osmNodes.join(', ')]];
  add('h2', s.geometry ? s.name || 'Straße ohne Namen' : { junction: 'Kreuzung', crossing: 'Fußgängerampel oder Streckenampel', end: 'Straßenende', passthrough: 'Übergang' }[s.kind]);
  const t = add('table', '');
  for (const [k, v, guess] of rows) { const r = t.insertRow(); r.insertCell().textContent = k; const c = r.insertCell(); c.textContent = v; if (guess) { const x = document.createElement('span'); x.className = 'est'; x.textContent = ' geschätzt'; c.append(x); } }
}
function pick(p) {
  if (!net) return null;
  const w = toWorld(p), tol = 9 / view.scale;
  const n = net.nodes.map((x) => [dist(w, [x.x, x.y]), x]).sort((a, b) => a[0] - b[0])[0];
  if (n && n[0] < tol && (view.scale >= 0.5 || n[1].control === 'signal')) return n[1];
  let best = null;
  for (const e of net.edges) {
    const g = offset(e.geometry, e.reverse ? (e.lanes * LANE) / 2 : 0);
    for (let i = 1; i < g.length; i++) { const d = pointSegmentDistance(w, g[i - 1], g[i]); if (d < tol + (e.lanes * LANE) / 2 && (!best || d < best.d)) best = { d, e }; }
  }
  return best?.e ?? null;
}

// --- Bedienung
const pointers = new Map(); let moved = 0;
const at = (ev) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
function zoom(f, p = size().map((v) => v / 2)) {
  const before = toWorld(p); view.scale = Math.min(40, Math.max(0.02, view.scale * f));
  const after = toWorld(p); view.x += before[0] - after[0]; view.y += before[1] - after[1]; redraw();
}
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, at(e)); if (pointers.size === 1) moved = 0; });
canvas.addEventListener('pointermove', (e) => {
  const old = pointers.get(e.pointerId); if (!old) return;
  const p = at(e), others = [...pointers].filter(([id]) => id !== e.pointerId).map(([, q]) => q);
  moved += dist(old, p);
  if (others.length) zoom(dist(p, others[0]) / (dist(old, others[0]) || 1), others[0]);
  else { view.x -= (p[0] - old[0]) / view.scale; view.y += (p[1] - old[1]) / view.scale; }
  pointers.set(e.pointerId, p); redraw();
});
canvas.addEventListener('pointerup', (e) => { pointers.delete(e.pointerId); if (moved < 5) select(pick(at(e))); });
canvas.addEventListener('pointercancel', (e) => pointers.delete(e.pointerId));
canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0015), at(e)); }, { passive: false });
canvas.addEventListener('keydown', (e) => {
  const step = 60 / view.scale, k = e.key;
  if (k === '+') zoom(1.3); else if (k === '-') zoom(1 / 1.3);
  else if (k === 'ArrowLeft') view.x -= step; else if (k === 'ArrowRight') view.x += step; else if (k === 'ArrowUp') view.y += step; else if (k === 'ArrowDown') view.y -= step; else return;
  e.preventDefault(); redraw();
});
$('in').onclick = () => zoom(1.4); $('out').onclick = () => zoom(1 / 1.4); $('fit').onclick = fit;
for (const id of ['tiles', 'guess', 'links']) $(id).onchange = redraw;
$('color').onchange = () => { legend(); redraw(); };
new ResizeObserver(redraw).observe(canvas);

const status = (t) => { $('status').textContent = t; };
$('file').onchange = async (e) => { try { load(JSON.parse(await e.target.files[0].text())); status(''); } catch (err) { status(err instanceof SyntaxError ? 'Die Datei enthält kein gültiges JSON.' : err.message); } e.target.value = ''; };
$('save').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(net, null, 1)], { type: 'application/json' })); a.download = 'strassennetz.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
$('import').onclick = async () => {
  const [w, h] = size(), km2 = (w * h) / view.scale ** 2 / 1e6;
  if (km2 > 6) return status(`Der Ausschnitt ist mit ${km2.toFixed(0)} km² zu groß. Bitte auf höchstens 6 km² hineinzoomen.`);
  const [north, west] = proj.toLatLon(...toWorld([0, 0])), [south, east] = proj.toLatLon(...toWorld([w, h]));
  const region = { type: 'bbox', south, west, north, east };
  $('import').disabled = true; status('Kartendaten werden geladen …');
  try { load(buildNetwork(await fetchOsm(region), { region }), { keepView: true }); status('Ausschnitt importiert.'); } catch (err) { status(err instanceof TypeError ? 'Der Kartendienst ist nicht erreichbar.' : err.message); } finally { $('import').disabled = false; }
};

// Start: ?netz=pfad.json, sonst die Möhringer Landstraße
const embedded = document.getElementById('network');
try {
  if (embedded) load(JSON.parse(embedded.textContent));
  else {
    const file = new URLSearchParams(location.search).get('netz') ?? '../data/networks/moehringer-landstrasse.json';
    const res = await fetch(file);
    if (!res.ok) throw new Error(`Netzdatei nicht gefunden: ${file}`);
    load(await res.json());
  }
} catch (err) { status(err.message); redraw(); }
