// Karte: zeichnet Netz, Ampeln und Fahrzeuge und findet angeklickte Elemente.
import { pointAt, project } from '../src/sim/geometry.js';
import { LANE_WIDTH } from '../src/sim/network.js';
import { TRAIN_WIDTH, heightAt, levelOf } from '../src/sim/rail.js';

const SIGNAL = { green: '#2fbf71', yellow: '#f2b400', redyellow: '#f28a00', red: '#e0342b' };
const ARROW = { through: [[0, 1]], left: [[-1, 0.35]], right: [[1, 0.35]], uturn: [[-0.8, -0.4]] };

export class View {
  /** onPick(Element), onHandle(Griff, [x, y] oder null beim Antippen) */
  constructor(canvas, onPick, onHandle) {
    this.shape = null; // { line, handles } beim Bearbeiten des Verlaufs
    this.background = null; this.mode = 'map';
    this.tool = null; // Bauwerkzeug: { move(Punkt), click(Punkt), preview() }
    let drag = null;
    this.canvas = canvas; this.g = canvas.getContext('2d'); this.onPick = onPick;
    this.scale = 1; this.cx = 0; this.cy = 0;
    const ptrs = new Map();
    let moved = 0;
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, pos(e)); if (ptrs.size === 1) { moved = 0; drag = this.tool ? null : this.handleAt(...pos(e)); } else drag = this.drag = null; });
    canvas.addEventListener('pointermove', (e) => {
      const p = pos(e);
      this.tool?.move(this.world(...p));
      const old = ptrs.get(e.pointerId); if (!old) return;
      if (drag) { if (moved > 4) this.drag = { ...drag, at: this.world(...p) }; } else if (ptrs.size === 1) this.pan(p[0] - old[0], p[1] - old[1]);
      else {
        const o = [...ptrs].find(([id]) => id !== e.pointerId)[1];
        this.zoom(Math.hypot(p[0] - o[0], p[1] - o[1]) / Math.max(1, Math.hypot(old[0] - o[0], old[1] - o[1])), ...o);
      }
      moved += Math.hypot(p[0] - old[0], p[1] - old[1]);
      ptrs.set(e.pointerId, p);
    });
    const up = (e) => {
      if (drag && ptrs.has(e.pointerId)) {
        const h = drag, at = this.drag?.at ?? null;
        drag = this.drag = null; ptrs.delete(e.pointerId);
        if (e.type === 'pointerup') onHandle(h, at);
        return;
      }
      if (ptrs.delete(e.pointerId) && e.type === 'pointerup' && moved < 6) { if (this.tool) this.tool.click(this.world(...pos(e))); else this.onPick(this.pick(...pos(e))); }
    };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(-e.deltaY * 0.0015), ...pos(e)); }, { passive: false });
    new ResizeObserver(() => { const first = !this.w; this.resize(); if (first && this.rt) this.fit(); }).observe(canvas);
  }
  resize() {
    const d = devicePixelRatio || 1;
    this.w = this.canvas.clientWidth; this.h = this.canvas.clientHeight; this.d = d;
    this.canvas.width = this.w * d; this.canvas.height = this.h * d;
  }
  pan(dx, dy) { this.cx -= dx / this.scale; this.cy += dy / this.scale; }
  world(x, y) { return [this.cx + (x - this.w / 2) / this.scale, this.cy - (y - this.h / 2) / this.scale]; }
  zoom(f, x = this.w / 2, y = this.h / 2) {
    const a = this.world(x, y);
    this.scale = Math.min(40, Math.max(0.05, this.scale * f));
    const b = this.world(x, y);
    this.cx += a[0] - b[0]; this.cy += a[1] - b[1];
  }
  fit(ids = null) {
    if (!this.w) this.resize();
    let pts = ids ? ids.map((id) => this.rt.nodes.get(id)).map((n) => [n.x, n.y]) : [...this.rt.edges.values()].flatMap((e) => e.geometry);
    if (ids) pts = pts.flatMap(([x, y]) => [[x - 45, y - 45], [x + 45, y + 45]]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    this.scale = Math.min((this.w - 40) / Math.max(20, x1 - x0), (this.h - 90) / Math.max(20, y1 - y0));
  }
  handleAt(px, py) {
    let best = null, bd = 16;
    for (const h of this.shape?.handles ?? []) {
      const d = Math.hypot(this.w / 2 + (h.p[0] - this.cx) * this.scale - px, this.h / 2 - (h.p[1] - this.cy) * this.scale - py) + (h.add ? 5 : 0);
      if (d < bd) { best = h; bd = d; }
    }
    return best;
  }
  pick(px, py) { return this.find(this.world(px, py)); }
  /** Element an einem Kartenpunkt. nodes: false überspringt Kreuzungen. */
  find([x, y], { nodes = true } = {}) {
    const tol = 12 / this.scale;
    let best = null, bd = Infinity;
    const track = () => {
      for (const t of this.rt.tracks.values()) { const d = project([x, y], t.pts).d; if (d < Math.max(tol, 2) && d < bd) { best = { type: 'track', id: t.id }; bd = d; } }
      return bd < 2.5;
    };
    if (nodes) for (const n of this.rt.nodes.values()) {
      if (n.joint || n.boundary) continue;
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < Math.max(tol, 9) && d < bd) { best = { type: 'node', id: n.id }; bd = d; }
    }
    if (best) { const node = best, near = bd; bd = Infinity; return track() && bd < near ? best : node; }
    if (track()) return best;
    for (const e of this.rt.edges.values()) for (const l of e.lanes) for (let s = 0; s <= l.len; s += 3) {
      const p = pointAt(l.pts, l.cum, s), d = Math.hypot(p.x - x, p.y - y);
      if (d < Math.max(tol, 2.5) && d < bd) { best = { type: 'edge', id: e.id }; bd = d; }
    }
    return best;
  }

  draw(sim, sel) {
    const { g, scale: k } = this;
    if (!this.w) return;
    g.setTransform(this.d, 0, 0, this.d, 0, 0);
    g.fillStyle = '#dfe5dc'; g.fillRect(0, 0, this.w, this.h);
    g.setTransform(this.d * k, 0, 0, -this.d * k, this.d * (this.w / 2 - this.cx * k), this.d * (this.h / 2 + this.cy * k));
    const { rt } = sim;
    const line = (pts, w, color, dash = []) => {
      g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      g.lineWidth = w; g.strokeStyle = color; g.setLineDash(dash); g.stroke(); g.setLineDash([]);
    };
    g.lineJoin = 'round'; g.lineCap = 'round';
    if (this.background && this.mode !== 'off') this.map(line);
    const everything = [...sim.paths()], all = everything.filter((p) => levelOf(p) >= 0), below = everything.filter((p) => levelOf(p) < 0);
    for (const p of below) line(p.pts, LANE_WIDTH + 0.3, '#4c525766', [5, 3]);
    const faint = this.shape || this.mode === 'overlay';
    if (faint) g.globalAlpha = this.shape ? 0.35 : 0.45;
    if (faint) { // in einem Zug, damit sich Überlappungen nicht aufaddieren
      const road = new Path2D();
      for (const p of all) p.pts.forEach((q, i) => (i ? road.lineTo(q[0], q[1]) : road.moveTo(q[0], q[1])));
      g.lineWidth = LANE_WIDTH + 0.3; g.strokeStyle = '#4c5257'; g.stroke(road);
    } else {
      for (const p of all) line(p.pts, LANE_WIDTH + 1.6, '#f7f8f6');
      for (const p of all) line(p.pts, LANE_WIDTH + 0.3, '#4c5257');
    }
    g.lineCap = 'butt';
    if (sel?.type === 'edge') for (const l of rt.edges.get(sel.id)?.lanes ?? []) line(l.pts, LANE_WIDTH - 0.3, '#14508f');
    for (const e of rt.edges.values()) {
      if (e.level < 0) continue;
      const n = e.lanes.length;
      const shift = (l, d) => l.pts.map((p, i) => { const q = pointAt(l.pts, l.cum, l.cum[i]); return [p[0] + Math.cos(q.angle + Math.PI / 2) * d, p[1] + Math.sin(q.angle + Math.PI / 2) * d]; });
      for (let i = 0; i < n - 1; i++) line(shift(e.lanes[i], LANE_WIDTH / 2), 0.15, '#fff', [3, 3]);
      if (e.reverse) line(shift(e.lanes[n - 1], LANE_WIDTH / 2), 0.15, '#fff', n > 1 ? [] : [4, 5]);
      if (!e.measured) continue;
      for (const l of e.lanes) {
        const end = pointAt(l.pts, l.cum, l.len), a = end.angle;
        const nx = -Math.sin(a) * 1.5, ny = Math.cos(a) * 1.5;
        const give = !e.node.signal && ['yield', 'right_before_left'].includes(e.approach);
        if (!e.node.signal && e.approach !== 'priority') line([[end.x - nx, end.y - ny], [end.x + nx, end.y + ny]], 0.45, '#fff', give ? [0.5, 0.4] : []);
        if (k > 2) this.arrows(l);
        if (e.node.signal) this.signals(sim, l, line);
      }
    }
    g.globalAlpha = 1;
    if (sel?.type === 'node' && !this.shape) for (const c of rt.nodes.get(sel.id)?.conns ?? []) line(c.pts, Math.max(0.35, 1.5 / k), c.free ? '#f2b400' : c.node.signal ? SIGNAL[sim.signal(c)] : ['yield', 'stop'].includes(c.fromEdge.approach) ? '#f2b400' : '#fff');
    if (sel?.type === 'edge' && !this.shape) for (const l of rt.edges.get(sel.id)?.lanes ?? []) for (const c of l.conns) line(c.pts, Math.max(0.35, 1.5 / k), '#7fc0ff');
    g.globalAlpha = this.shape ? 0.4 : 1;
    for (const t of rt.tracks.values()) this.track(t, line, sel?.type === 'track' && (sel.id === t.id || sel.id === t.partner));
    for (const z of rt.sites.flatMap((s) => s.zones)) if (!(z.path.kind === 'conn' && z.path.node.signal && !z.path.free)) this.gate(z);
    for (const v of sim.vehicles) { if (!this.shape) g.globalAlpha = levelOf(v.path) < 0 ? 0.35 : 1; this.vehicle(v); }
    for (const t of sim.rail.trains) this.train(t, sim.scenario.rail.trainLength, line);
    g.globalAlpha = 1;
    if (sel?.type === 'track' && !this.shape) for (const s of rt.sites) if (s.zones.some((z) => z.track.id === sel.id || z.track.partner === sel.id)) { g.beginPath(); g.arc(s.x, s.y, Math.max(9, 14 / k), 0, 7); g.lineWidth = Math.max(0.6, 2.5 / k); g.strokeStyle = '#d9480f'; g.stroke(); }
    if (this.tool) this.sketch(this.tool.preview(), line);
    if (this.shape) this.handles(line); else this.labels(rt, sel);
  }

  /** Gleis: ebenerdig und Brücke durchgezogen, Tunnel gestrichelt. Abschnitte werden je Höhe einmal gebildet. */
  track(t, line, on) {
    if (!t.parts) {
      t.parts = [];
      t.pts.forEach((p, i) => { const l = p[2] < -0.5 ? -1 : p[2] > 0.5 ? 1 : 0, last = t.parts.at(-1); if (last?.level === l) last.pts.push(p); else t.parts.push({ level: l, pts: [...(i ? [t.pts[i - 1]] : []), p] }); });
    }
    const k = this.scale, color = on ? '#14508f' : '#8a5a00';
    for (const { level, pts } of t.parts) {
      if (level < 0) { line(pts, Math.max(1.2, 2 / k), `${color}99`, [4, 3]); continue; }
      if (level > 0) line(pts, 4.2, '#fff');
      line(pts, Math.max(level > 0 ? 3.4 : 2.6, 2.5 / k), on ? '#7fb2e8' : '#d9c9a3');
      if (k > 1.5) for (const d of [-0.72, 0.72]) line(pts.map((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [p[0] - ((b[1] - a[1]) / l) * d, p[1] + ((b[0] - a[0]) / l) * d]; }), 0.22, color);
      else line(pts, 1 / k, color);
    }
    const { g } = this;
    for (const s of t.stops) {
      const p = pointAt(t.pts, t.cum, s.s), r = Math.max(2, 7 / k);
      g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.fillStyle = '#f5c400'; g.fill(); g.lineWidth = r * 0.25; g.strokeStyle = '#1b6b2f'; g.stroke();
      if (k > 0.7) { g.save(); g.translate(p.x, p.y); g.scale(1, -1); g.font = `700 ${r * 1.3}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#1b6b2f'; g.fillText('H', 0, r * 0.08); g.restore(); }
    }
  }

  /** Bahnsignal für Autos an einer Querung ohne Ampel. */
  gate(z) {
    const { g, scale: k } = this, p = pointAt(z.path.pts, z.path.cum, Math.max(0, z.in - 1.2)), r = Math.max(0.6, 2.6 / k);
    g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.fillStyle = z.closed ? SIGNAL.red : SIGNAL.green; g.fill(); g.lineWidth = r * 0.25; g.strokeStyle = '#16191c'; g.stroke();
  }

  train(tr, length, line) {
    const { track: t } = tr, { g } = this, a = Math.max(0, tr.s - length), b = Math.min(t.len, tr.s), pts = [];
    if (b - a < 1) return;
    for (let s = a; s < b; s += 2) pts.push(s);
    pts.push(b);
    const way = pts.map((s) => { const p = pointAt(t.pts, t.cum, s); return [p.x, p.y]; });
    g.globalAlpha = heightAt(t, (a + b) / 2) < -0.5 ? 0.4 : this.shape ? 0.5 : 1;
    line(way, TRAIN_WIDTH + 0.5, '#16191c'); line(way, TRAIN_WIDTH, '#ffc800'); line(way, 0.9, '#3b3f42');
    g.globalAlpha = 1;
  }

  /** Vorschau des Bauwerkzeugs. */
  sketch(p, line) {
    const { g, scale: k } = this;
    for (const l of p.lines) line(l.pts, l.width ?? Math.max(1, 3 / k), l.color, l.level < 0 ? [4, 3] : []);
    for (const q of p.points) { g.beginPath(); g.arc(q.at[0], q.at[1], (q.snap ? 9 : 6) / k, 0, 7); g.fillStyle = q.level < 0 ? '#9db7d3' : q.level > 0 ? '#ffe08a' : '#fff'; g.fill(); g.lineWidth = 2.5 / k; g.strokeStyle = q.snap ? '#1b7f3b' : '#14508f'; g.stroke(); }
  }

  /** Haltelinien und Ampeln einer Spur, jede dort, wo die Fahrbeziehung wirklich hält. */
  signals(sim, lane, line) {
    const { g, scale: k } = this, places = [];
    for (const c of lane.conns) {
      if (c.free) continue;
      const p = stopPoint(c), at = places.find((x) => Math.hypot(x.p.x - p.x, x.p.y - p.y) < 1.5);
      if (at) at.conns.push(c); else places.push({ p, conns: [c] });
    }
    for (const { p, conns } of places) {
      const a = p.angle, cos = Math.cos(a), sin = Math.sin(a);
      line([[p.x + sin * 1.5, p.y - cos * 1.5], [p.x - sin * 1.5, p.y + cos * 1.5]], 0.45, '#fff');
      const states = [...new Map(conns.map((c) => [c.turn, sim.signal(c)])).values()];
      states.forEach((st, i) => {
        const r = Math.max(0.75, 3.2 / k), off = (i - (states.length - 1) / 2) * r * 2.1;
        g.beginPath(); g.arc(p.x + cos * (1 + r) + sin * off, p.y + sin * (1 + r) - cos * off, r, 0, 7);
        g.fillStyle = SIGNAL[st]; g.fill(); g.lineWidth = r * 0.25; g.strokeStyle = '#16191c'; g.stroke();
      });
    }
  }

  /** Hintergrundkarte aus OpenStreetMap-Daten. Flächen einmal je Art zusammengefasst, damit das Zeichnen schnell bleibt. */
  map(line) {
    const { g } = this, bg = this.background;
    if (!bg.layers) {
      const add = (path, pts) => pts.forEach((p, i) => (i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1])));
      bg.layers = { green: new Path2D(), water: new Path2D(), building: new Path2D(), rail: new Path2D(), path: new Path2D() };
      bg.roads = new Map();
      for (const it of bg.items) {
        if (it.kind === 'road') { if (!bg.roads.has(it.width)) bg.roads.set(it.width, new Path2D()); add(bg.roads.get(it.width), it.pts); }
        else { add(bg.layers[it.kind], it.pts); if (['green', 'water', 'building'].includes(it.kind)) bg.layers[it.kind].closePath(); }
      }
    }
    const L = bg.layers, stroke = (p, w, c, dash = []) => { g.lineWidth = w; g.strokeStyle = c; g.setLineDash(dash); g.stroke(p); g.setLineDash([]); };
    g.fillStyle = '#c9dfb9'; g.fill(L.green); g.fillStyle = '#a9cfe2'; g.fill(L.water);
    for (const [w, p] of bg.roads) stroke(p, w + 0.8, '#b3bab4');
    for (const [w, p] of bg.roads) stroke(p, w, '#fff');
    if (this.scale > 0.8) stroke(L.path, 0.9, '#c98f7d', [2, 1.2]);
    g.fillStyle = '#d3c8bf'; g.fill(L.building); stroke(L.building, 0.3, '#b3a497');
    stroke(L.rail, 1.7, '#767c80'); stroke(L.rail, 1, '#f1f2f0', [4, 4]);
  }

  /** Griffe für den Verlauf: volle Punkte verschieben, kleine Punkte fügen einen neuen Punkt ein. */
  handles(line) {
    const { g, shape: s, drag } = this, k = this.scale;
    if (s.stops) {
      for (const pts of s.lines) line(pts, Math.max(0.3, 1.5 / k), '#14508f');
      if (drag) line([s.points[drag.index], drag.at], Math.max(0.3, 2 / k), '#d9480f', [6 / k, 4 / k]);
    } else line(s.line, Math.max(0.5, 3 / k), '#14508f');
    if (drag && s.rail) line([drag.p, drag.at], Math.max(0.4, 2 / k), '#d9480f', [6 / k, 4 / k]);
    else if (drag && !s.stops) {
      const pts = s.points.slice();
      pts.splice(drag.index, drag.add ? 0 : 1, drag.at);
      line(pts, Math.max(0.4, 2 / k), '#d9480f', [6 / k, 4 / k]);
    }
    for (const h of s.handles) {
      const on = drag && drag.index === h.index && !!drag.add === !!h.add && drag.stop === h.stop, p = on ? drag.at : h.p;
      g.beginPath(); g.arc(p[0], p[1], (h.add && !on ? 5 : 8) / k, 0, 7);
      if (h.stop && !on) { g.fillStyle = '#f5c400'; g.fill(); g.lineWidth = 2.5 / k; g.strokeStyle = '#1b6b2f'; g.stroke(); continue; }
      g.fillStyle = on || s.selected === h.index && !h.add ? '#d9480f' : h.add ? '#ffffffd0' : '#fff'; g.fill();
      g.lineWidth = 2.5 / k; g.strokeStyle = '#14508f'; g.stroke();
    }
  }

  arrows(lane) {
    const { g } = this, p = pointAt(lane.pts, lane.cum, Math.max(0, lane.len - 9));
    g.save(); g.translate(p.x, p.y); g.rotate(p.angle - Math.PI / 2);
    g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 0.22;
    g.beginPath(); g.moveTo(0, -2); g.lineTo(0, 0); g.stroke();
    for (const t of new Set(lane.conns.map((c) => c.turn))) for (const [x, y] of ARROW[t] ?? []) {
      const ex = x * 0.8, ey = y * 1.8 + 0.2, a = Math.atan2(ey, ex);
      g.beginPath(); g.moveTo(0, 0); g.lineTo(ex, ey); g.stroke();
      g.beginPath(); g.moveTo(ex + Math.cos(a) * 0.9, ey + Math.sin(a) * 0.9); g.lineTo(ex + Math.cos(a + 2) * 0.55, ey + Math.sin(a + 2) * 0.55); g.lineTo(ex + Math.cos(a - 2) * 0.55, ey + Math.sin(a - 2) * 0.55); g.fill();
    }
    g.restore();
  }

  vehicle(v) {
    const { g } = this;
    const at = (back) => {
      let s = v.s - back, p = v.path, i = 0;
      while (s < 0 && i < v.trail.length) { p = v.trail[i++]; s += p.len; }
      return pointAt(p.pts, p.cum, s);
    };
    const a = at(0.6), b = at(v.length - 0.6), ang = Math.atan2(a.y - b.y, a.x - b.x);
    const side = v.lateral * LANE_WIDTH; // Spurwechsel: gleitet von der alten auf die neue Spur
    const slow = Math.max(0, Math.min(1, v.speed / 9));
    g.save();
    g.translate((a.x + b.x) / 2 + Math.sin(ang) * side, (a.y + b.y) / 2 - Math.cos(ang) * side);
    g.rotate(ang);
    const L = v.length, W = v.truck ? 2.4 : 1.9;
    g.fillStyle = `hsl(${Math.round(8 + slow * 40)} 92% ${Math.round(56 + slow * 32)}%)`;
    g.beginPath(); g.roundRect(-L / 2, -W / 2, L, W, 0.5); g.fill();
    g.fillStyle = '#1f2a33'; g.fillRect(L / 2 - (v.truck ? 2 : 1.7), -W / 2 + 0.25, 0.7, W - 0.5);
    if (v.braking) { g.fillStyle = '#ff1d0d'; g.fillRect(-L / 2 - 0.1, -W / 2, 0.45, 0.6); g.fillRect(-L / 2 - 0.1, W / 2 - 0.6, 0.45, 0.6); }
    g.restore();
  }

  labels(rt, sel) {
    const { g } = this;
    g.setTransform(this.d, 0, 0, this.d, 0, 0);
    g.font = '500 14px Barlow, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const taken = [];
    for (const n of rt.nodes.values()) {
      if (n.joint && !n.boundary && !n.signal) continue;
      const on = sel?.type === 'node' && sel.id === n.id;
      const text = nodeName(rt, n), w = g.measureText(text).width + 14;
      let x = this.w / 2 + (n.x - this.cx) * this.scale, y = this.h / 2 - (n.y - this.cy) * this.scale;
      if (x < 0 || y < 0 || x > this.w || y > this.h) continue;
      if (on) { g.beginPath(); g.arc(x, y, Math.max(12, 11 * this.scale), 0, 7); g.lineWidth = 3; g.strokeStyle = '#14508f'; g.stroke(); }
      y -= Math.max(20, 13 * this.scale); x = Math.min(this.w - w / 2 - 4, Math.max(w / 2 + 4, x));
      if (!on && taken.some((t) => Math.abs(t[0] - x) < (t[2] + w) / 2 && Math.abs(t[1] - y) < 24)) continue;
      taken.push([x, y, w]);
      g.fillStyle = on ? '#14508f' : '#ffffffe8'; g.beginPath(); g.roundRect(x - w / 2, y - 12, w, 24, 5); g.fill();
      g.fillStyle = on ? '#fff' : '#16191c'; g.fillText(text, x, y + 1);
    }
  }
}

/** Haltelinie einer Verbindung als Punkt mit Richtung. */
export function stopPoint(c) {
  return c.stopAt > 0 ? pointAt(c.pts, c.cum, c.stopAt) : pointAt(c.from.pts, c.from.cum, c.from.len + c.stopAt);
}

/** Ampelstandorte eines Knotens: Verbindungen, die an derselben Ampel halten, gehören zusammen. */
export function lamps(node) {
  const groups = new Map();
  for (const c of node.conns) {
    if (c.free) continue;
    const key = c.stop ? c.stop.join() : c.fromEdge.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return [...groups.values()].map((conns) => {
    const pts = conns.map(stopPoint), mean = (f) => pts.reduce((s, p) => s + f(p), 0) / pts.length;
    return { conns, at: [mean((p) => p.x), mean((p) => p.y)] };
  });
}

export function nodeName(rt, n) {
  if (n.label) return n.label;
  if (n.kind === 'crossing') return `Fußgängerampel ${n.in[0]?.name ?? ''}`.trim();
  if (n.in.some((e) => e.roundabout)) { const arm = [...n.in, ...n.out].find((e) => !e.roundabout); return `Kreisverkehr ${arm?.name ?? ''}`.trim(); }
  const names = [...new Set([...n.in, ...n.out].map((e) => e.name).filter(Boolean))];
  return names.slice(0, 2).join(' / ') || n.id;
}
