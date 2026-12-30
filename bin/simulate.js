// Messlauf ohne Oberfläche: node bin/simulate.js <netz.json> [szenario.json] [--dauer 3600] [--einschwingen 900] [--csv|--json]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { validate } from '../src/sim/network.js';
import { validateScenario } from '../src/sim/scenario.js';
import { measure } from '../src/sim/simulation.js';
import { toCsv } from '../src/sim/metrics.js';

const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { dauer: { type: 'string', default: '3600' }, einschwingen: { type: 'string', default: '900' }, csv: { type: 'boolean' }, json: { type: 'boolean' } } });
const base = new URL('../data/', import.meta.url), std = 'moehringer-landstrasse.json';
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const net = read(positionals[0] ?? new URL(`networks/${std}`, base));
const scenario = positionals[1] ? read(positionals[1]) : positionals[0] ? undefined : read(new URL(`scenarios/${std}`, base));
const errors = [...validate(net), ...(scenario ? validateScenario(scenario) : [])];
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
const r = measure(net, scenario, { warmup: +o.einschwingen, duration: +o.dauer });
if (o.json) console.log(JSON.stringify(r, null, 1));
else if (o.csv) console.log(toCsv(r));
else {
  console.table(r.approaches.map((a) => ({ Zufahrt: a.edge, 'Nachfrage/h': Math.round(a.demand), 'Kfz/h': Math.round(a.flow), 'Wartezeit s': +a.wait.toFixed(1), 'Standzeit s': +a.standing.toFixed(1), 'Rückstau 95 % m': Math.round(a.queue95), 'max m': Math.round(a.queueMax) })));
  console.log(r.network);
}
