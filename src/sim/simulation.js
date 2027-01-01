// Mikroskopische Verkehrssimulation: jedes Fahrzeug fährt einzeln.
// Folgemodell: Intelligent Driver Model (Treiber u. a. 2000). Läuft im Browser und in Node.
import { compile, findRoute } from './network.js';
import { completeScenario } from './scenario.js';
import { signalState } from './signals.js';
import { Metrics, QUEUE_SPEED } from './metrics.js';
import { RailTraffic } from './rail.js';

export const DT = 0.2;
const LOOKAHEAD = 90;
const P = { accel: 1.8, truckAccel: 1.0, brake: 2.5, headway: 0.95, gap: 2, hardBrake: 4.5 };

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;

/** Zeit, um aus Tempo v mit Beschleunigung a (bis vmax) die Strecke d zu fahren. */
function timeTo(d, v, vmax, a) {
  if (d <= 0) return 0;
  vmax = Math.max(vmax, v, 0.1);
  const dAcc = (vmax * vmax - v * v) / (2 * a);
  return d < dAcc ? (Math.sqrt(v * v + 2 * a * d) - v) / a : (vmax - v) / a + (d - dAcc) / vmax;
}

export class Simulation {
  constructor(network, scenario) {
    this.time = 0;
    this.vehicles = [];
    this.nextId = 1;
    this.sources = new Map();
    this.rail = new RailTraffic();
    this.load(network, scenario);
  }

  /** Netz und Szenario setzen. Fahrzeuge bleiben, soweit ihre Spur noch existiert. */
  load(network, scenario) {
    this.rt = compile(network);
    this.scenario = completeScenario(this.rt, scenario);
    this.routes = new Map();
    let removed = 0;
    this.vehicles = this.vehicles.filter((v) => {
      const e = v.path.kind === 'lane' && this.rt.edges.get(v.path.edge.id);
      const path = e ? e.lanes[v.path.index] : this.rt.conns.get(v.path.id);
      const old = v.path.len;
      if (path) {
        v.path = path;
        v.s = Math.min(path.len, (v.s * path.len) / old);
        v.trail = [];
        v.granted = null; v.cleared = null;
        v.plan = new Map();
        const from = path.kind === 'lane' ? path.edge : path.toEdge;
        const route = this.route(from, v.dest);
        if (route) { v.route = path.kind === 'lane' ? route : [path.fromEdge, ...route]; v.ri = 0; return true; }
      }
      removed++;
      return false;
    });
    // Netzänderungen können Fahrzeuge übereinander schieben; die hinteren werden entfernt.
    this.index();
    const drop = new Set();
    for (const p of this.paths()) for (let i = 1; i < p.occ.length; i++) {
      const a = p.occ[i - 1], b = p.occ[i];
      if (a.v !== b.v && b.s - b.v.length < a.s && !drop.has(b.v)) drop.add(a.v);
    }
    this.vehicles = this.vehicles.filter((v) => !drop.has(v));
    this.index();
    for (const id of [...this.sources.keys()]) if (!(id in this.scenario.demand.origins)) this.sources.delete(id);
    for (const id of Object.keys(this.scenario.demand.origins)) this.source(id);
    for (const s of this.sources.values()) for (const v of s.queue) v.route = null;
    if (this.rt.tracks.size) this.rail.load(this.rt, this.scenario.rail, this.time); else this.rail = new RailTraffic();
    this.resetMetrics();
    return removed + drop.size;
  }

  /** Nur Nachfrage und Ampeln ändern. Das Netz und alle Fahrzeuge bleiben unberührt. */
  setScenario(scenario) {
    this.scenario = completeScenario(this.rt, scenario);
    for (const id of [...this.sources.keys()]) if (!(id in this.scenario.demand.origins)) this.sources.delete(id);
    if (this.rt.tracks.size) this.rail.load(this.rt, this.scenario.rail, this.time);
    this.resetMetrics();
  }

  * paths() {
    for (const e of this.rt.edges.values()) yield* e.lanes;
    yield* this.rt.conns.values();
  }

  source(id) {
    if (!this.sources.has(id)) {
      this.sources.set(id, { id, rand: rng(this.scenario.seed * 7919 + hash(id)), need: null, queue: [] });
    }
    return this.sources.get(id);
  }

  resetMetrics() { this.metrics = new Metrics(this.rt, this.time); }

  route(edge, dest) {
    const key = `${edge.id}|${dest}`;
    if (!this.routes.has(key)) this.routes.set(key, findRoute(this.rt, edge, dest));
    return this.routes.get(key);
  }

  /** Signalbild. Kommt eine Bahn, haben alle Ströme Rot, die ihr Gleis kreuzen. */
  signal(conn, v = null) {
    const p = conn.node.signal && this.scenario.signals[conn.node.id];
    if (!p || conn.free) return 'green';
    const s = signalState(p, conn.lead, this.time);
    if (!conn.rails.length || s === 'red') return s;
    let since = -Infinity;
    for (const z of conn.rails) if (z.in >= conn.stopAt - 1 && this.shut(z, v)) since = Math.max(since, this.time - z.since);
    return since === -Infinity ? s : since < 3 && s !== 'redyellow' ? 'yellow' : 'red';
  }

  /** Ist die Querung z für v gesperrt? Wer schon auf diesem Gleis vor der Bahn fährt, darf weiter und räumt. */
  shut(z, v) { return z.closed && !v?.onTrack?.includes(z.track); }

  /** Abstand, in dem v vor einem Gleis halten muss. Gehalten wird bei Bahn und wenn hinter dem Gleis kein Platz ist. */
  railStop(v, ahead, lead) {
    const groups = [];
    for (const { path, off } of v.chain) for (const z of path.rails) {
      const a = off + z.in, b = off + z.out, g = groups.at(-1);
      if (b + v.length < 0) continue;
      if (g && a - g.b < 12) { g.b = Math.max(g.b, b); g.zones.push(z); } else groups.push({ a, b, zones: [z], path, off });
    }
    for (const g of groups) {
      if (g.a <= 0.5) continue; // steht schon auf dem Gleis: räumen
      const c = g.path, at = g.a - 1.2, line = c.kind === 'conn' ? g.off + Math.max(0, c.stopAt) : -1;
      const inJunction = v.path.kind === 'conn' && line <= 0;
      // Steht die Bahn selbst, weil jemand das Gleis blockiert, dürfen Autos in der Kreuzung weiter und den Knoten lösen.
      let hold = g.zones.some((z) => this.shut(z, v) && !(inJunction && z.train.held > 4));
      if (!hold && g.b - g.a < 30) {
        const room = g.b + v.length + 1;
        // Wo steht das Heck des Vordermanns, wenn er gleich halten muss? Fährt er frei, zählt nur, ob er schon langsam ist.
        const halts = lead && (lead.speed < 2 || lead.acc < -0.3 || lead.lineDist < room) && ahead + Math.min(lead.lineDist ?? 0, (lead.speed * lead.speed) / (2 * P.brake)) < room + P.gap;
        hold = (halts && ahead > g.a - 1) || (v.end && v.end.dist > g.a && v.end.dist < room);
      }
      if (!hold) continue;
      const can = (d) => (v.speed * v.speed) / (2 * Math.max(d - 0.3, 0.05)) <= P.hardBrake;
      if (line > 0 && line < at && can(line)) return line;
      if (at > 0 ? can(at) : v.speed < 1) return Math.max(0.1, at);
    }
    return Infinity;
  }

  // ---- Nachfrage ----

  arrivals() {
    const { origins, destinations } = this.scenario.demand;
    for (const [id, perHour] of Object.entries(origins)) {
      const src = this.source(id);
      // Zufällige Ankünfte (Poisson). Der Rest wird in "Fahrzeugen" geführt, damit Änderungen der Menge sofort greifen.
      src.need ??= -Math.log(1 - src.rand());
      src.need -= (perHour / 3600) * DT;
      while (src.need <= 0) {
        src.need += -Math.log(1 - src.rand());
        const r = src.rand(), truck = src.rand() < this.scenario.truckShare, spread = src.rand();
        const starts = this.rt.nodes.get(id).out;
        const options = Object.entries(destinations).filter(([d, w]) => d !== id && w > 0 && starts.some((e) => this.route(e, d)));
        const total = options.reduce((s, [, w]) => s + w, 0);
        if (!total) continue;
        let x = r * total, dest = options.at(-1)[0];
        for (const [d, w] of options) { x -= w; if (x <= 0) { dest = d; break; } }
        src.queue.push({
          id: this.nextId++, dest, truck, length: truck ? 10 : 4.5, accel: truck ? P.truckAccel : P.accel,
          ri: 0, temper: 0.92 + 0.16 * spread, t0: this.time, segT0: this.time, segFree: 0, segWait: 0, wait: 0, free: 0,
        });
        this.metrics.spawned++;
        const born = src.queue.at(-1);
        const way = starts.map((e) => this.route(e, dest)).filter(Boolean).sort((a, b) => a.length - b.length)[0];
        this.metrics.arrive(way, 0);
        born.route = way;
      }
      while (src.queue.length && this.insert(id, src.queue[0])) src.queue.shift();
      for (const v of src.queue) { v.wait += DT; v.segWait += DT; }
    }
  }

  insert(nodeId, v) {
    if (!v.route) {
      const all = this.rt.nodes.get(nodeId).out.map((e) => this.route(e, v.dest)).filter(Boolean);
      if (!all.length) return true; // Ziel nicht mehr erreichbar
      v.route = all.sort((a, b) => a.length - b.length)[0];
    }
    const edge = v.route[0];
    let best = null, bestGap = 0;
    const depth = edge.lanes.map((l) => this.laneDepth(l, v.route, 0)), deepest = Math.max(...depth);
    const choice = edge.lanes.filter((l, i) => !l.bus && depth[i] === deepest);
    for (const lane of choice) {
      const first = lane.occ[0];
      const gap = first ? first.s - first.v.length : lane.len + 50;
      if (gap < P.gap + 1) continue;
      if (gap > bestGap) { best = lane; bestGap = gap; }
    }
    if (!best) return false;
    const lead = best.occ[0];
    const real = lead ? lead.s - lead.v.length : Infinity;
    Object.assign(v, {
      path: best, s: 0, trail: [], ri: 0, plan: new Map(), lateral: 0, cool: 0, stuck: 0, stopped: false, blocked: null, granted: null, cleared: null,
      speed: Math.min(edge.vmax, lead ? lead.v.speed + Math.max(0, real - P.gap) * 0.4 : Infinity),
    });
    v.free += edge.freeTime; v.segFree += edge.freeTime;
    this.vehicles.push(v);
    best.occ.unshift({ v, s: 0 });
    return true;
  }

  // ---- Lage der Fahrzeuge ----

  /** Trägt jedes Fahrzeug auf allen Wegen ein, die es mit seiner Länge überdeckt. */
  index() {
    for (const p of this.paths()) { p.occ.length = 0; if (p.approaching) p.approaching.length = 0; }
    for (const v of this.vehicles) {
      v.path.occ.push({ v, s: v.s });
      let s = v.s;
      const keep = [];
      for (const p of v.trail) {
        if (s >= v.length) break;
        s += p.len;
        p.occ.push({ v, s });
        keep.push(p);
      }
      v.trail = keep;
    }
    for (const p of this.paths()) p.occ.sort((a, b) => a.s - b.s);
  }

  /** Wie viele Kanten der Route (höchstens max) schafft v ab dieser Spur ohne Spurwechsel? Ende der Route zählt als max. */
  laneDepth(lane, route, ri, max = 4) {
    if (lane.bus) return -1;
    const next = route[ri + 1];
    if (!next || max === 0) return max;
    let best = 0;
    for (const c of lane.conns) {
      if (c.toEdge === next && !c.to.bus) best = Math.max(best, 1 + this.laneDepth(c.to, route, ri + 1, max - 1));
    }
    return best;
  }

  /** Verbindung, mit der das Fahrzeug die Spur verlassen will. null = falsche Spur, undefined = Ziel erreicht. */
  nextConn(v, lane, ri) {
    const next = v.route[ri + 1];
    if (!next) return undefined;
    if (v.plan.has(lane)) return v.plan.get(lane);
    let best = null, score = -Infinity;
    for (const c of lane.conns) {
      if (c.toEdge !== next || c.to.bus) continue;
      const x = this.laneDepth(c.to, v.route, ri + 1) * 1000 - c.to.occ.length * 2 - c.occ.length - Math.abs(c.to.index - lane.index) * 0.5;
      if (x > score) { best = c; score = x; }
    }
    if (lane.bus) best = null;
    v.plan.set(lane, best);
    return best;
  }

  /** Weg voraus als Liste { path, off }, off = Abstand der Fahrzeugfront zum Wegbeginn. */
  scan(v) {
    const chain = [{ path: v.path, off: -v.s }];
    let ri = v.ri, p = v.path, off = -v.s;
    v.end = null;
    v.onTrack = v.path.rails.filter((z) => v.s > z.in && v.s - v.length < z.out).map((z) => z.track);
    /** Hält die Ampel von c das Fahrzeug an ihrer Haltelinie auf? */
    const red = (c, at) => {
      let d = at + c.stopAt;
      // Wer die Linie überfahren hat, aber noch vor der Kreuzung steht, fährt bei Rot nicht mehr hinein.
      if (d <= 0 && at > 0 && v.speed < 3) d = at;
      if (d <= 0) return false;
      const sig = this.signal(c, v), need = (v.speed * v.speed) / (2 * Math.max(d - 0.5, 0.1));
      if (!(sig === 'red' || sig === 'redyellow' ? need < 8 : sig === 'yellow' && need < 3)) return false;
      v.end = { dist: d, signal: true };
      return true;
    };
    if (p.kind === 'conn' && p.stopAt > v.s) {
      const stop = red(p, off);
      p.approaching.push({ v, off, red: stop });
      if (stop) { v.chain = chain; return; }
    }
    while (off + p.len < LOOKAHEAD) {
      off += p.len;
      if (p.kind === 'conn') { p = p.to; ri++; } else {
        const c = this.nextConn(v, p, ri);
        if (c === undefined) break;
        if (c === null) { v.end = { dist: off, wrongLane: true }; break; }
        const stop = red(c, off);
        if (stop && c.stopAt <= 0) break;
        c.approaching.push({ v, off, red: stop });
        if (stop) { chain.push({ path: c, off }); break; }
        p = c;
      }
      chain.push({ path: p, off });
    }
    v.chain = chain;
  }

  // ---- Regeln an Knoten ----

  /** Muss v vor Konflikt k warten? off = Abstand der Front zum Beginn der Verbindung c. */
  mustWait(v, c, off, k) {
    const dIn = off + k.in - 1;
    const tIn = timeTo(dIn, v.speed, c.vmax, v.accel);
    const d = k.other, line = off + k.line; // Abstand zur maßgeblichen Haltelinie
    const goes = (u) => (k.otherLine ? u.cleared === d : u.granted === d);
    // Beim Einfädeln genügt eine Lücke, beim Kreuzen muss das ganze Fahrzeug durch sein.
    const tOut = d.to === c.to ? tIn + 1.2 : timeTo(off + k.out + v.length + 1, v.speed, c.vmax, v.accel);
    // Fahrzeuge in der Kreuzung und solche, die fest zugesagt einfahren
    const inside = [...d.occ.filter((o) => o.s >= k.otherLine || goes(o.v)), ...d.approaching.filter((x) => goes(x.v) && x.off > 0).map((x) => ({ v: x.v, s: -x.off }))];
    for (const o of inside) {
      const u = o.v;
      if (u === v || o.s - u.length > k.otherOut) continue;
      const toIn = k.otherIn - o.s;
      if (k.merge && o.s - u.length > k.otherIn && k.in + o.s - k.otherIn > -off) continue; // schon davor, wird als Vordermann behandelt
      if (k.merge && -off - v.length > k.in) return false; // selbst schon davor
      if (toIn > 0) {
        // Vorgezogene Linksabbieger warten vor der Konfliktfläche und lassen den Gegenverkehr durch.
        const wait = d.pullAt - o.s;
        if (k.hasPriority && d.pullAt && wait > 0.5 && wait > (u.speed * u.speed) / (2 * P.brake)) continue;
        // Beide schon in der Kreuzung: wer der Konfliktfläche näher ist, fährt.
        if (line <= 0 && !(k.yields && c.pullAt) && (toIn > dIn + 1 || (toIn === dIn + 1 && u.id > v.id))) continue;
      }
      const leaves = timeTo(k.otherOut + u.length - o.s, u.speed, d.vmax, u.accel * 0.7);
      if (u.speed < 1 || leaves > tIn - 0.4 || this.tailStays(u, d, o.s, k.otherOut)) return true;
    }
    if (line <= 0 && !(k.yields && c.pullAt && off + c.pullAt > 0.3)) return false; // drin heißt: nicht mehr warten, sondern räumen
    const sameEdge = c.fromEdge === d.fromEdge;
    const equal = !k.yields && !k.hasPriority && (sameEdge || !k.signal);
    if (!k.yields && !equal) return false;
    const margin = k.signal ? 0.8 : 1.6;
    for (const a of d.approaching) {
      const u = a.v;
      const theirs = a.off + k.otherLine;
      if (u === v || theirs <= 0 || (a.red && k.otherLine)) continue;
      if (equal && (theirs > line || (theirs === line && u.id > v.id))) continue; // gleichrangig: wer näher ist, fährt zuerst
      if (u.blocked === d && u.speed < 2) continue;
      if (u.speed < 1 && theirs > 6) continue; // steht selbst noch in der Schlange
      const uIn = timeTo(a.off + k.otherIn, u.speed, Math.max(d.vmax, u.speed), u.accel);
      const uOut = timeTo(a.off + k.otherOut + u.length, u.speed, d.vmax, u.accel);
      if (uIn < tOut + margin && uOut > tIn - 0.5) {
        // Rechts-vor-links ohne Ende: wer am längsten steht, fährt.
        if (!k.signal && c.fromEdge.approach !== 'yield' && c.fromEdge.approach !== 'stop' && u.speed < 0.5 && v.stuck > 3 && v.stuck > u.stuck) continue;
        return true;
      }
    }
    return false;
  }

  /** Bleibt u hinter langsamen Fahrzeugen so stehen, dass sein Heck die Konfliktfläche von d nicht freigibt? */
  tailStays(u, d, s, out) {
    let pos = d.len;
    for (const lane of d.storage) {
      for (const o of lane.occ) {
        const tail = pos + o.s - o.v.length;
        if (o.v !== u && tail > s && o.v.speed < 6) return tail - P.gap - u.length < out + 1;
      }
      pos += lane.len;
      if (pos > out + u.length + 40) break;
    }
    return false;
  }

  /**
   * Ist hinter der Kreuzung Platz? Verhindert zugestellte Kreuzungen.
   * Zählt alle Fahrzeuge, die vor v noch in denselben Stauraum müssen, bis zum ersten langsamen Fahrzeug darin.
   */
  noRoom(v, c, strict = false) {
    if (c.node.joint || c.fromEdge.roundabout || !c.conflicts.length) return false;
    const own = v.length + P.gap + 1;
    let need = own;
    const front = v.path === c ? v.s : -1; // wer hinter v fährt, zählt nicht
    for (const o of c.occ) if (o.v.path === c && o.s > front && o.v !== v) need += o.v.length + P.gap;
    for (const k of c.conflicts) if (k.other.to === c.to) for (const o of k.other.occ) if (o.v.path === k.other && o.s >= Math.max(0, k.other.stopAt) && (!strict || o.s > k.otherIn)) need += o.v.length + P.gap;
    const ring = c.toEdge.ring;
    if (ring) { // in einen vollen Kreisverkehr fährt niemand mehr ein
      const inside = new Set(ring.paths.flatMap((p) => p.occ.map((o) => o.v)));
      let used = own;
      for (const u of inside) used += u.length + P.gap;
      if (inside.size && used > ring.len * 0.6) return true;
    }
    let pos = 0;
    for (const lane of c.storage) {
      for (const z of lane.rails) if (z.closed && pos + z.in < need) return true; // vor dem gesperrten Gleis ist kein Platz
      for (const o of lane.occ) {
        if (o.v === v || o.v.path !== lane) continue;
        if (o.v.speed < 3) return pos + o.s - o.v.length < need;
        need += o.v.length + P.gap;
      }
      pos += lane.len;
    }
    // Vor einer grünen Ampel fließt der Stauraum ab, sonst muss jeder hineinpassen.
    const last = c.storage.at(-1);
    if (!strict && last.edge.node.signal && last.conns.some((x) => this.signal(x) === 'green')) return false;
    return !strict && !ring && need > own && pos < need;
  }

  accelFor(v) {
    let limit = v.path.vmax * v.temper;
    let acc = Infinity;
    const follow = (gap, dv, v0) => {
      const star = P.gap + Math.max(0, v.speed * P.headway + (v.speed * dv) / (2 * Math.sqrt(v.accel * P.brake)));
      return v.accel * (1 - (v.speed / v0) ** 4 - (star / Math.max(gap, 0.1)) ** 2);
    };
    // Vor langsameren Abschnitten rechtzeitig bremsen
    for (const { path, off } of v.chain) {
      const vm = path.vmax * v.temper;
      if (off > 0 && vm < v.speed) {
        const b = (v.speed ** 2 - vm ** 2) / (2 * Math.max(off, 0.5));
        if (b > 1.6) acc = Math.min(acc, -Math.min(b, 4));
      }
    }
    // Vordermann
    let ahead = Infinity, leader = null;
    for (const { path, off } of v.chain) {
      let lead = null;
      for (const o of path.occ) if (o.v !== v && (path !== v.path || o.s > v.s || (o.s === v.s && o.v.id < v.id))) { lead = o; break; }
      // Beim Abbiegen aus derselben Spur: Vordermann auf dem gemeinsamen Stück
      for (const { conn, share } of path.siblings ?? []) for (const o of conn.occ) {
        if (o.v === v || o.s <= -off || o.s - o.v.length > share || (path !== v.path && o.v.path === v.path)) continue;
        if (!lead || o.s - o.v.length < lead.s - lead.v.length) lead = o;
      }
      for (const k of path.conflicts ?? []) if (k.merge) for (const o of k.other.occ) {
        const s = k.in + o.s - k.otherIn; // auf den eigenen Weg umgerechnet
        if (o.v === v || o.s - o.v.length <= k.otherIn || o.s - o.v.length > k.otherOut || s <= -off) continue;
        if (!lead || s - o.v.length < lead.s - lead.v.length) lead = { v: o.v, s };
      }
      if (lead) {
        ahead = off + lead.s - lead.v.length; leader = lead.v;
        acc = Math.min(acc, follow(ahead, v.speed - lead.v.speed, limit));
        break;
      }
    }
    const m = v.letIn;
    if (m && m.path.kind === 'lane' && m.path.edge === v.path.edge) {
      const gap = m.s - m.length - v.s;
      if (gap > 0) acc = Math.min(acc, Math.max(-2, follow(gap, v.speed - m.speed, limit)));
    }
    // Haltepunkte: Signal, falsche Spur, Vorrang, Stoppschild, Rückstau hinter der Kreuzung
    let stop = v.end ? v.end.dist : Infinity;
    v.blocked = null;
    const rail = this.railed ? this.railStop(v, ahead, leader) : Infinity;
    if (rail < stop) {
      stop = rail;
      const next = v.chain.find((x) => x.path.kind === 'conn' && x.off + x.path.len > rail && (x.off > 0 || x.path === v.path));
      if (next) { v.blocked = next.path; if (next.off >= rail - 0.01) { if (v.granted === next.path) v.granted = null; if (v.cleared === next.path) v.cleared = null; } }
    }
    for (const { path: c, off } of v.chain) {
      if (off > ahead || off > stop) break;
      if (c.kind !== 'conn') continue;
      const brakeable = (x) => (v.speed * v.speed) / (2 * Math.max(x - 0.3, 0.05)) <= P.hardBrake;
      const before = stop, line = off + Math.max(0, c.stopAt); // Haltelinie
      if (line > 0 && brakeable(line)) {
        if (off > 0 && c.fromEdge.approach === 'stop' && !c.node.signal && !v.stopped) stop = Math.min(stop, off);
        if (this.noRoom(v, c)) stop = Math.min(stop, line);
      }
      // Vorgezogene Linksabbieger räumen erst, wenn sie ganz aus der Kreuzung herauskommen.
      const pull = off + c.pullAt - 1;
      if (c.pullAt && pull > -0.7 && brakeable(pull) && this.noRoom(v, c, true)) stop = Math.min(stop, pull);
      for (const k of c.conflicts) {
        if (off <= 0 && off + k.in <= 0.3) continue; // schon in der Konfliktfläche
        // Linksabbieger ziehen an Ampeln bis vor die erste Konfliktfläche in die Kreuzung vor.
        const wait = off + k.line;
        const at = wait > 0 && !(c.pullAt && k.yields && (k.line || c.stopAt <= 0)) ? wait : off + (k.yields && c.pullAt ? c.pullAt : k.in) - 1;
        if (at < stop && brakeable(at) && this.mustWait(v, c, off, k)) stop = at;
      }
      if (stop < before) v.blocked = c;
      if (line > 0 && c.stopAt > 0) {
        if (stop <= line) { if (v.cleared === c) v.cleared = null; } else if (line < 2 || !brakeable(line + 1)) v.cleared = c;
      }
      if (off > 0) {
        if (c.stopAt > 0 ? stop <= off : stop < Infinity) { if (v.granted === c) v.granted = null; } else if (off < 2 || !brakeable(off + 1)) v.granted = c;
      }
    }
    if (stop < Infinity) acc = Math.min(acc, follow(stop + P.gap - 0.5, v.speed, limit));
    v.lineDist = stop;
    return Math.min(acc, v.accel * (1 - (v.speed / limit) ** 4));
  }

  changeLane(v) {
    const lane = v.path;
    if (lane.kind !== 'lane' || lane.edge.lanes.length < 2 || v.cool > 0 || v.s < v.length + 1 || lane.len - v.s < 4) return;
    const depth = lane.edge.lanes.map((l) => this.laneDepth(l, v.route, v.ri)), deepest = Math.max(...depth);
    const ok = (l) => !l.bus && depth[l.index] === deepest;
    const good = ok(lane);
    let options = [lane.edge.lanes[lane.index - 1], lane.edge.lanes[lane.index + 1]].filter(Boolean);
    if (!good) {
      const targets = lane.edge.lanes.filter(ok).map((l) => l.index);
      if (!targets.length) return;
      const t = targets.reduce((a, b) => (Math.abs(b - lane.index) < Math.abs(a - lane.index) ? b : a));
      options = [lane.edge.lanes[lane.index + Math.sign(t - lane.index)]];
    } else options = options.filter(ok);
    const around = (l, s) => {
      let front = null, back = null;
      for (const o of l.occ) if (o.v !== v) { if (o.s >= s) { front = o; break; } back = o; }
      return { gap: front ? front.s - front.v.length - s : 200, front, back };
    };
    const here = around(lane, v.s);
    for (const l of options) {
      const s = (v.s * l.len) / lane.len, a = around(l, s);
      // Wer die Spur wechseln muss, wird vom Hintermann auf der Zielspur eingelassen.
      if (!good && a.back && a.back.s < s) a.back.v.letIn = v;
      if (a.gap < 1.5 + v.speed * 0.4) continue;
      const rear = a.back ? s - v.length - a.back.s : Infinity;
      if (a.back) {
        const dv = Math.max(0, a.back.v.speed - v.speed);
        if (rear < 1.5 + a.back.v.speed * (good ? 0.7 : 0.35) + (dv * dv) / (2 * (good ? 2 : 3.5))) continue;
      }
      if (good && !(here.gap < 40 && a.gap > here.gap + 15 && lane.len - v.s > 40)) continue;
      lane.occ.splice(lane.occ.findIndex((o) => o.v === v), 1);
      l.occ.push({ v, s });
      l.occ.sort((x, y) => x.s - y.s);
      v.lateral = l.index - lane.index; // nur Darstellung: gleitet auf 0
      v.path = l; v.s = s; v.cool = good ? 6 : 2; v.plan = new Map();
      return;
    }
  }

  // ---- Zeitschritt ----

  step() {
    this.time += DT;
    this.index();
    this.railed = this.rt.tracks.size > 0;
    if (this.railed) this.rail.step(DT, this.time, this.metrics);
    this.arrivals();
    for (const v of this.vehicles) v.letIn = null;
    for (const v of this.vehicles) { v.cool -= DT; this.changeLane(v); }
    for (const v of this.vehicles) this.scan(v);
    for (const v of this.vehicles) v.acc = this.accelFor(v);
    const gone = new Set();
    for (const v of this.vehicles) {
      const a = Math.max(-8, v.acc), nv = Math.max(0, v.speed + a * DT);
      const from = v.s;
      v.s += ((v.speed + nv) / 2) * DT;
      v.speed = nv;
      v.braking = a < -0.6;
      v.lateral *= 0.9;
      v.stuck = nv < 0.5 ? v.stuck + DT : 0;
      if (nv < QUEUE_SPEED) { v.wait += DT; v.segWait += DT; }
      if (nv < 0.3 && v.lineDist < 3) v.stopped = true;
      const c0 = v.path;
      if (c0.kind === 'conn' && c0.stopAt > 0 && from < c0.stopAt && v.s >= c0.stopAt) this.crossLine(v, c0);
      while (v.s >= v.path.len) if (!this.advance(v)) { gone.add(v); break; }
      if (v.end?.wrongLane && v.end.dist < 6 && v.stuck > 15 && !this.reroute(v)) { gone.add(v); this.metrics.rerouted++; }
    }
    if (gone.size) this.vehicles = this.vehicles.filter((v) => !gone.has(v));
    this.metrics.time = this.time;
    if (Math.floor(this.time) !== Math.floor(this.time - DT)) { this.index(); this.metrics.sampleQueues(this); }
  }

  advance(v) {
    const p = v.path;
    if (p.kind === 'conn') {
      v.path = p.to; v.ri++;
      v.free += p.toEdge.freeTime; v.segFree += p.toEdge.freeTime;
    } else {
      const c = this.nextConn(v, p, v.ri);
      if (c === undefined) {
        const time = this.time - v.t0;
        this.metrics.trips.push({ time, wait: Math.max(0, time - v.free), standing: v.wait });
        return false;
      }
      if (c === null) { v.s = p.len - 0.01; v.speed = 0; return true; }
      if ((!c.node.joint || c.node.signal) && c.stopAt <= 0) this.crossLine(v, c);
      v.free += c.len / c.vmax; v.segFree += c.len / c.vmax;
      v.path = c; v.stopped = false; v.cleared = v.cleared === c ? c : null;
    }
    v.trail.unshift(p);
    v.s -= p.len;
    return true;
  }

  /** Fahrzeug überfährt die Haltelinie von c: Wartezeit dieser Zufahrt abschließen. */
  crossLine(v, c) {
    const rest = c.stopAt > 0 ? (c.len - c.stopAt) / c.vmax : 0; // freie Fahrzeit hinter der Linie zählt zum nächsten Abschnitt
    this.metrics.pass(c.fromEdge, c.from.index, c.movement, Math.max(0, this.time - v.segT0 - v.segFree + rest), v.segWait);
    this.metrics.arrive(v.route, v.ri + 1);
    v.segT0 = this.time; v.segFree = rest; v.segWait = 0;
  }

  /**
   * Wer dauerhaft auf der falschen Spur steht, fährt dorthin weiter, wohin die Spur führt.
   * false: Von dort ist kein Ziel erreichbar. Dann verlässt das Fahrzeug das Netz, sonst stünde es für immer im Weg.
   */
  reroute(v) {
    const lane = v.path;
    if (lane.kind !== 'lane') return true;
    for (const c of lane.conns) {
      const keep = this.route(c.toEdge, v.dest);
      const dest = keep ? v.dest : Object.keys(this.scenario.demand.destinations).find((d) => this.route(c.toEdge, d));
      if (!dest) continue;
      v.dest = dest;
      v.route = [lane.edge, ...this.route(c.toEdge, dest)];
      v.ri = 0; v.plan = new Map(); v.stuck = 0;
      this.metrics.rerouted++;
      return true;
    }
    return false;
  }

  run(seconds) { for (let i = Math.round(seconds / DT); i > 0; i--) this.step(); return this; }
}

/** Eigenständiger Messlauf: Einschwingen, dann messen. */
export function measure(network, scenario, { warmup = 900, duration = 3600 } = {}) {
  const sim = new Simulation(network, scenario);
  sim.run(warmup);
  sim.resetMetrics();
  sim.run(duration);
  return sim.metrics.report();
}
