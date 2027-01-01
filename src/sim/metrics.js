// Messung je Zufahrt, Fahrstreifen und Fahrbeziehung.
// wait     = tatsächliche minus freie Fahrzeit bis zur Haltelinie (Wartezeit im Sinn der Bewertung)
// standing = davon Zeit mit weniger als 5 km/h
// demand   = Fahrzeuge, die ankommen wollen; flow = Fahrzeuge, die über die Haltelinie fahren

export const QUEUE_SPEED = 5 / 3.6; // langsamer als 5 km/h gilt als wartend

const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0);
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const queueStats = (q) => {
  const sorted = [...q].sort((x, y) => x - y);
  return { queueNow: q.at(-1) ?? 0, queueMean: mean(q), queue95: quantile(sorted, 0.95), queueMax: sorted.at(-1) ?? 0 };
};

export class Metrics {
  constructor(rt, time) {
    this.start = time;
    this.time = time;
    this.approaches = new Map();
    for (const e of rt.edges.values()) {
      if (!e.measured) continue;
      this.approaches.set(e.id, { edge: e, events: [], demand: {}, queues: [], laneQueues: e.lanes.map(() => []) });
    }
    this.trips = [];
    this.spawned = 0;
    this.rerouted = 0;
    this.trains = [];
    this.sites = new Map(rt.sites.map((x) => [x.id, { name: x.name, closed: 0, closures: 0, on: null }]));
  }

  /** Zug hat den Ausschnitt verlassen. */
  train(track, time, delay) { this.trains.push({ track, time, delay }); }

  /** Querung in diesem Zeitschritt offen oder gesperrt. */
  site(site, closed, dt) {
    const s = this.sites.get(site.id);
    if (!s) return;
    if (closed) { s.closed += dt; if (s.on === false) s.closures++; }
    s.on = closed;
  }

  /** Fahrzeug erreicht den Anfang einer Zufahrt (oder will dort einfahren). */
  arrive(route, i) {
    for (let j = i; j < route.length - 1; j++) {
      const a = this.approaches.get(route[j].id);
      if (!a) { if (route[j].node.joint) continue; return; }
      if (a.edge.chain.some((c) => c.edge === route[i])) {
        const m = `${route[j].id}>${route[j + 1].id}`;
        a.demand[m] = (a.demand[m] ?? 0) + 1;
      }
      return;
    }
  }

  /** Fahrzeug überfährt die Haltelinie. */
  pass(edge, lane, movement, wait, standing) {
    this.approaches.get(edge.id)?.events.push({ lane, movement, wait, standing });
  }

  /** Einmal je Sekunde: Ende des letzten wartenden Fahrzeugs, gemessen ab Haltelinie. */
  sampleQueues(sim) {
    for (const a of this.approaches.values()) {
      const { edge: e } = a;
      const lanes = e.lanes.map(() => 0);
      const back = (o, lane, offset) => (o.v.path === lane && o.v.speed < QUEUE_SPEED ? offset + lane.len - o.s + o.v.length : 0);
      let shared = 0; // Rückstau stromaufwärts der Aufweitung, gilt für alle Fahrstreifen
      for (const { edge, offset } of e.chain) for (const lane of edge.lanes) for (const o of lane.occ) {
        const q = back(o, lane, offset);
        if (edge === e) lanes[lane.index] = Math.max(lanes[lane.index], q); else shared = Math.max(shared, q);
      }
      // Liegt die Haltelinie erst hinter der Spur, stehen die Ersten schon auf dem Weg durch die Kreuzung.
      e.lanes.forEach((lane, i) => {
        for (const c of lane.conns) if (c.stopAt > 0) for (const o of c.occ) {
          if (o.v.path !== c || o.s >= c.stopAt || o.v.speed >= QUEUE_SPEED) continue;
          lanes[i] = Math.max(lanes[i], lane.occ.some((x) => x.v.path === lane && x.v.speed < QUEUE_SPEED && lane.len - x.s < 8) ? lanes[i] + c.stopAt : c.stopAt - o.s + o.v.length);
          break;
        }
      });
      // Fahrzeuge, die nicht mehr ins Netz passen, verlängern den Rückstau über den Rand hinaus.
      const src = e.origin && sim.sources.get(e.origin.fromNode.id);
      const outside = src ? src.queue.filter((v) => v.wait > 3).length : 0;
      if (outside) shared = e.chain.reduce((s, c) => s + c.edge.len, 0) + (outside * 7) / e.origin.lanes.length;
      lanes.forEach((q, i) => a.laneQueues[i].push(shared && e.chain.length === 1 ? Math.max(q, shared) : q));
      a.queues.push(Math.max(shared, ...lanes));
    }
  }

  report() {
    const dur = Math.max(1, this.time - this.start), perHour = 3600 / dur;
    const row = (ev, demand) => ({
      vehicles: ev.length, flow: ev.length * perHour, ...(demand === undefined ? {} : { demand: demand * perHour }),
      wait: mean(ev.map((x) => x.wait)), standing: mean(ev.map((x) => x.standing)),
    });
    const approaches = [...this.approaches.values()].map((a) => {
      const moves = [...new Set([...Object.keys(a.demand), ...a.events.map((x) => x.movement)])];
      return {
        edge: a.edge.id, node: a.edge.to, name: a.edge.name,
        ...row(a.events, Object.values(a.demand).reduce((x, y) => x + y, 0)), ...queueStats(a.queues),
        lanes: a.edge.lanes.map((_, i) => ({ lane: i, ...row(a.events.filter((x) => x.lane === i)), ...queueStats(a.laneQueues[i]) })),
        movements: Object.fromEntries(moves.map((m) => [m, row(a.events.filter((x) => x.movement === m), a.demand[m] ?? 0)])),
      };
    });
    return {
      format: 'easytrafficsim-result', version: 1, from: this.start, to: this.time, duration: dur, approaches,
      network: {
        demand: this.spawned * perHour, completed: this.trips.length, flow: this.trips.length * perHour,
        travelTime: mean(this.trips.map((t) => t.time)), wait: mean(this.trips.map((t) => t.wait)),
        standing: mean(this.trips.map((t) => t.standing)), rerouted: this.rerouted,
      },
      rail: {
        crossings: [...this.sites.values()].map((s) => ({ name: s.name, closures: s.closures * perHour, closedMinutes: (s.closed / 60) * perHour })),
        trains: this.trains.length * perHour, time: mean(this.trains.map((t) => t.time)), delay: mean(this.trains.map((t) => t.delay)),
      },
    };
  }
}

export function toCsv(report) {
  const head = ['knoten', 'zufahrt', 'strasse', 'ebene', 'element', 'nachfrage_kfz_h', 'durchfluss_kfz_h', 'wartezeit_s', 'standzeit_s', 'rueckstau_mittel_m', 'rueckstau_95_m', 'rueckstau_max_m'];
  const cell = (v) => (v === undefined ? '' : typeof v === 'number' ? v.toFixed(1).replace('.', ',') : `"${String(v).replaceAll('"', '""').replace(/^(?=[=+\-@])/, "'")}"`);
  const rows = report.approaches.flatMap((a) => {
    const line = (level, id, r) => [a.node, a.edge, a.name ?? '', level, id, r.demand, r.flow, r.wait, r.standing, r.queueMean, r.queue95, r.queueMax];
    return [
      line('zufahrt', 'alle', a),
      ...a.lanes.map((l) => line('fahrstreifen', `Spur ${l.lane + 1}`, l)),
      ...Object.entries(a.movements).map(([m, r]) => line('fahrbeziehung', m, r)),
    ];
  });
  return [head.join(';'), ...rows.map((r) => r.map(cell).join(';'))].join('\n');
}
