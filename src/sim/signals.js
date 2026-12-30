// Festzeitsteuerung. Der Zustand folgt allein aus Programm und Zeit, Änderungen wirken deshalb sofort.

export const cycleLength = (p) => p.phases.reduce((s, f) => s + f.green + p.yellow + p.allRed, 0);

export function phaseAt(p, time) {
  const cycle = cycleLength(p);
  let t = (((time - (p.offset ?? 0)) % cycle) + cycle) % cycle;
  for (let i = 0; i < p.phases.length; i++) {
    const g = p.phases[i].green, total = g + p.yellow + p.allRed;
    if (t < total) return { index: i, stage: t < g ? 'green' : t < g + p.yellow ? 'yellow' : 'allRed', t, remaining: total - t };
    t -= total;
  }
  return { index: 0, stage: 'green', t: 0, remaining: 0 };
}

/** 'green' | 'yellow' | 'red' | 'redyellow' für eine Fahrbeziehung. */
export function signalState(p, movement, time) {
  const { index, stage, remaining } = phaseAt(p, time);
  const now = p.phases[index].movements.includes(movement);
  const next = p.phases[(index + 1) % p.phases.length].movements.includes(movement);
  if (stage === 'green') return now ? 'green' : 'red';
  if (now && next) return 'green';
  if (stage === 'yellow' && now) return 'yellow';
  return next && remaining <= 1 ? 'redyellow' : 'red';
}

/** Fahrbeziehungen, die in derselben Phase grün haben, sich aber ungeregelt kreuzen. */
export function phaseConflicts(node, phase) {
  const bad = new Set();
  for (const c of node.conns) {
    if (!phase.movements.includes(c.movement)) continue;
    for (const k of c.conflicts) {
      if (c.fromEdge !== k.other.fromEdge && phase.movements.includes(k.other.movement) && !k.yields && !k.hasPriority) {
        bad.add([c.movement, k.other.movement].sort().join(' | '));
      }
    }
  }
  return [...bad].map((s) => s.split(' | '));
}
