// Bauwerkzeuge auf der Karte. Jedes Werkzeug sammelt Punkte und ruft am Ende eine Baufunktion auf.
import { cumulative, offsetRight, project } from '../src/sim/geometry.js';
import { MAX_GRADE, addRoad, layRail, nearestRail, railPair, removeRail, removeRoad, setRailLevel } from '../src/sim/build.js';
import { railLimits, railLine } from '../src/sim/rail.js';

const LEVELS = [[0, 'ebenerdig'], [-1, 'Tunnel'], [1, 'Brücke']];
const COLOR = { 0: '#d9480f', '-1': '#14508f', 1: '#8a5a00' };
const options = { rail: { level: 0 }, level: { level: -1 }, road: { level: 0, lanes: 1, oneway: false, speedKmh: 50 }, bulldoze: {} };
const m = (x) => Math.round(x).toLocaleString('de-DE');

/**
 * ctx: { view, net(), rt(), scenario(), change(Name, fn, danach), close(), update() }
 * change liefert false, wenn der Bau nicht möglich war. update() zeichnet die Werkzeugleiste neu.
 */
export class Tool {
  constructor(kind, ctx) { this.kind = kind; this.ctx = ctx; this.pts = []; this.hover = null; this.opt = options[kind]; }

  /** Fangen an vorhandenen Kreuzungen, Straßen und Gleisen. */
  snap(at) {
    const { view } = this.ctx, net = this.ctx.net(), tol = 14 / view.scale;
    if (this.kind === 'rail') {
      const r = nearestRail(net, at, Math.max(5, tol));
      return { at: r ? r.at : at, snap: r ? { type: 'rail', id: r.id } : null, level: this.opt.level };
    }
    if (this.kind === 'level') {
      const ids = this.pts[0] && railPair(net, this.pts[0].snap.id).map((r) => r.id);
      const r = nearestRail(ids ? { rails: net.rails.filter((x) => ids.includes(x.id)) } : net, at, Math.max(12, tol));
      return r && { at: r.at, snap: { type: 'rail', id: r.id }, level: this.opt.level };
    }
    let best = null, bd = Math.max(8, tol);
    for (const n of net.nodes) { const d = Math.hypot(n.x - at[0], n.y - at[1]); if (d < bd) { best = { at: [n.x, n.y], snap: { type: 'node', id: n.id } }; bd = d; } }
    if (!best) {
      bd = Math.max(5, tol);
      for (const e of net.edges) {
        if (e.level) continue;
        const q = project(at, e.geometry);
        if (q.d < bd) { bd = q.d; best = { at: nearestRail({ rails: [{ id: e.id, geometry: e.geometry }] }, at).at, snap: { type: 'edge', id: e.id } }; }
      }
    }
    return { ...(best ?? { at, snap: null }), level: this.opt.level };
  }

  move(at) { this.raw = at; this.hover = this.kind === 'bulldoze' ? null : this.snap(at); }

  click(at) {
    if (this.kind === 'bulldoze') return this.bulldoze(at);
    const p = this.snap(at);
    if (!p) return this.ctx.say('Bitte auf ein Gleis klicken.');
    const last = this.pts.at(-1);
    if (last && Math.hypot(last.at[0] - p.at[0], last.at[1] - p.at[1]) < 2) return this.build(); // zweiter Klick auf den letzten Punkt
    this.pts.push(p);
    // Wieder an Vorhandenes angeschlossen: fertig.
    if (this.kind === 'level' ? this.pts.length === 2 : this.pts.length > 1 && p.snap) return this.build();
    this.ctx.update();
  }

  undo() { this.pts.pop(); this.ctx.update(); }

  build() {
    const { pts, opt, kind } = this, change = (a, f) => this.ctx.change(a, f), net = this.ctx.net();
    if (pts.length < 2) return;
    const before = this.ctx.rt().sites.length;
    let sel = null, done = null;
    if (kind === 'rail') done = change('Gleis verlegt', () => { sel = { type: 'track', id: layRail(net, pts.map((p) => p.at), this.levels())[0] }; });
    if (kind === 'level') { sel = { type: 'track', id: pts[0].snap.id }; done = change('Höhe geändert', () => setRailLevel(net, sel.id, pts[0].at, pts[1].at, opt.level)); }
    if (kind === 'road') done = change('Straße gebaut', () => { const r = addRoad(net, this.ctx.scenario(), pts, opt); sel = { type: 'edge', id: r.edges[0] }; this.loose = r.ends.length; });
    this.pts = []; this.hover = null;
    if (!done) return this.ctx.update();
    const now = this.ctx.rt().sites.length;
    this.ctx.built(sel, kind === 'road'
      ? `Straße gebaut.${this.loose ? ' Ein Ende ist offen. Unter „Verkehr“ kannst du dort Fahrzeuge einfahren lassen.' : ''}${now > before ? ' Sie kreuzt das Gleis.' : ''}`
      : `${kind === 'rail' ? 'Gleis verlegt' : 'Höhe geändert'}. Stellen, an denen die Bahn Straßen kreuzt: vorher ${before}, jetzt ${now}.`);
  }

  bulldoze(at) {
    const hit = this.ctx.view.find(at, { nodes: false });
    if (!hit) return this.ctx.say('Hier ist nichts zum Abreißen. Klicke auf eine Straße oder ein Gleis.');
    const ok = this.ctx.change('Abgerissen', () => (hit.type === 'track' ? removeRail(this.ctx.net(), hit.id) : removeRoad(this.ctx.net(), this.ctx.scenario(), hit.id)));
    if (ok) this.ctx.built(null, hit.type === 'track' ? 'Strecke in beiden Richtungen entfernt. „Rückgängig“ holt sie zurück.' : 'Straße entfernt. „Rückgängig“ holt sie zurück.');
  }

  /** Höhe je Punkt. Der gefangene Anfang und das Ende übernehmen die Höhe des vorhandenen Gleises. */
  levels() { return this.pts.map((p) => p.level); }

  preview() {
    const pts = [...this.pts, ...(this.hover ? [this.hover] : [])], lines = [], seg = (a, level, width) => lines.push({ pts: a, level, color: COLOR[level], width });
    if (this.kind === 'bulldoze' && this.raw) {
      const hit = this.ctx.view.find(this.raw, { nodes: false }), rt = this.ctx.rt();
      if (hit?.type === 'track') for (const r of railPair(this.ctx.net(), hit.id)) seg(rt.tracks.get(r.id).pts, 0, 3);
      if (hit?.type === 'edge') for (const e of [rt.edges.get(hit.id), rt.edges.get(rt.edges.get(hit.id).reverse)]) for (const l of e?.lanes ?? []) seg(l.pts, 0, 3);
      return { lines, points: [] };
    }
    if (this.kind === 'level') {
      if (pts.length === 2) { const r = this.ctx.net().rails.find((x) => x.id === pts[0].snap.id), cum = cumulative(r.geometry), [a, b] = pts.map((p) => project(p.at, r.geometry).s).sort((x, y) => x - y); seg([...r.geometry.filter((_, i) => cum[i] > a && cum[i] < b)], this.opt.level, 5); }
      return { lines, points: pts };
    }
    if (pts.length > 1) {
      if (this.kind === 'rail') {
        const axis = railLine(pts.map((p) => p.at), pts.map((p) => p.level)).pts;
        for (const side of [-1.6, 1.6]) {
          const o = offsetRight(axis.map((p) => [p[0], p[1]]), side);
          for (let i = 1; i < o.length; i++) seg([o[i - 1], o[i]], Math.round(axis[i][2]) || 0, 2);
        }
      } else seg(pts.map((p) => p.at), this.opt.level, this.opt.lanes * (this.opt.oneway ? 1 : 2) * 3.25);
    }
    return { lines: lines.filter((l) => l.pts.length > 1), points: pts };
  }

  /** Länge, engste Kurve und Steigung der Skizze. */
  facts() {
    if (this.pts.length < 2) return '';
    const line = railLine(this.pts.map((p) => p.at), this.levels());
    if (this.kind === 'road') return `${m(line.len)} m lang`;
    const { radius, grade } = railLimits(line);
    return `${m(line.len)} m lang${radius < 500 ? `, engste Kurve ${m(radius)} m Radius` : ''}${grade > 0.5 ? `, bis ${m(grade)} % Steigung${grade > MAX_GRADE + 0.5 ? ' <b class="bad">(zu steil, Rampe länger machen)</b>' : ''}` : ''}`;
  }

  html() {
    const o = this.opt, n = this.pts.length;
    const help = {
      rail: n ? 'Weitere Punkte setzen. Ein Klick auf das bestehende Gleis schließt die neue Strecke an, das alte Stück dazwischen entfällt.' : 'Klicke auf das Gleis, wo die neue Strecke abzweigen soll. Beide Richtungen werden zusammen verlegt.',
      level: n ? 'Jetzt das Ende des Abschnitts auf demselben Gleis anklicken. Die Rampen von 86 m kommen außen dazu.' : 'Klicke auf dem Gleis den Anfang des Abschnitts an, der tiefer oder höher liegen soll.',
      road: n ? 'Weitere Punkte setzen. Ein Klick auf eine Straße oder Kreuzung schließt an und baut.' : 'Klicke den Anfang an. An Straßen und Kreuzungen rastet der Punkt ein.',
      bulldoze: 'Klicke auf eine Straße oder ein Gleis. Beide Richtungen verschwinden zusammen.',
    }[this.kind];
    const level = o.level === undefined ? '' : `<label>Höhe <select id="tLevel">${LEVELS.map(([v, t]) => `<option value="${v}"${v === o.level ? ' selected' : ''}>${t}</option>`).join('')}</select></label>`;
    const road = this.kind !== 'road' ? '' : `<label>Spuren je Richtung <select id="tLanes">${[1, 2, 3].map((v) => `<option${v === o.lanes ? ' selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Tempo <select id="tSpeed">${[30, 50, 70].map((v) => `<option${v === o.speedKmh ? ' selected' : ''}>${v}</option>`).join('')}</select></label><label><input type="checkbox" id="tOneway"${o.oneway ? ' checked' : ''}> Einbahnstraße</label>`;
    return `<p>${help}</p>${level || road ? `<div class="group">${level}${road}</div>` : ''}${this.kind === 'rail' ? '<p style="margin-top:8px">Die Höhe gilt für die nächsten Punkte. Zwischen zwei Höhen entsteht eine Rampe.</p>' : ''}
      ${n ? `<p style="margin-top:8px">${this.facts()}</p><div class="group">${this.kind !== 'level' ? `<button id="tBuild" class="main"${n < 2 ? ' disabled' : ''}>Bauen</button>` : ''}<button id="tUndo">Letzten Punkt löschen</button></div>` : ''}`;
  }

  input(t) {
    if (t.id === 'tLevel') this.opt.level = +t.value;
    if (t.id === 'tLanes') this.opt.lanes = +t.value;
    if (t.id === 'tSpeed') this.opt.speedKmh = +t.value;
    if (t.id === 'tOneway') this.opt.oneway = t.checked;
    this.ctx.update();
  }
}
