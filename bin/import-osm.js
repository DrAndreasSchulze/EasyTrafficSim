#!/usr/bin/env node
// Import eines Kartenausschnitts aus OpenStreetMap in das Netzformat.
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseBbox } from '../src/import/region.js';
import { fetchOsm, OVERPASS_URL } from '../src/import/overpass.js';
import { buildNetwork } from '../src/import/build-network.js';
import { buildBackground } from '../src/import/background.js';
import { validateNetwork } from '../src/import/validate.js';

const HELP = `Aufruf:
  npm run import -- --street "Möhringer Landstraße" --area Stuttgart --out data/networks/netz.json
  npm run import -- --bbox süd,west,nord,ost --out data/networks/netz.json

  --radius 60     Breite des Korridors links und rechts der Straße in Metern
  --name TEXT     Name des Netzes
  --service       auch Zufahrten und Parkplatzwege übernehmen
  --background F  zusätzlich eine Hintergrundkarte speichern (Gebäude, Gleise, Wege)
  --save-raw F    OSM-Rohdaten zusätzlich speichern
  --raw F         gespeicherte Rohdaten statt des Kartendienstes verwenden
  --overpass URL  anderer Overpass-Server`;

try {
  const { values: v } = parseArgs({ options: {
    street: { type: 'string' }, area: { type: 'string' }, bbox: { type: 'string' }, radius: { type: 'string', default: '60' },
    name: { type: 'string' }, out: { type: 'string' }, raw: { type: 'string' }, 'save-raw': { type: 'string' }, background: { type: 'string' },
    service: { type: 'boolean', default: false }, overpass: { type: 'string', default: OVERPASS_URL }, help: { type: 'boolean' },
  } });
  if (v.help || !v.out || !!v.bbox === !!v.street || (v.street && !v.area)) {
    console.log(HELP);
    process.exit(v.help ? 0 : 1);
  }
  const radius = Number(v.radius);
  if (!(radius > 0 && radius <= 1000)) throw new Error('--radius muss zwischen 1 und 1000 liegen.');
  const region = v.bbox ? parseBbox(v.bbox) : { type: 'street', street: v.street, area: v.area, radius };
  const osm = v.raw ? JSON.parse(await readFile(v.raw, 'utf8')) : await fetchOsm(region, { url: v.overpass });
  const save = async (file, text) => { await mkdir(dirname(file), { recursive: true }); await writeFile(file, text); };
  if (v['save-raw']) await save(v['save-raw'], JSON.stringify(osm));
  const net = buildNetwork(osm, { region, name: v.name, includeService: v.service });
  const errors = validateNetwork(net);
  if (errors.length) throw new Error(`Das Netz ist fehlerhaft:\n  ${errors.join('\n  ')}`);
  await save(v.out, `${JSON.stringify(net, null, 1)}\n`);
  if (v.background) {
    const pts = net.edges.flatMap((e) => e.geometry), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const box = { minX: Math.min(...xs) - 80, maxX: Math.max(...xs) + 80, minY: Math.min(...ys) - 80, maxY: Math.max(...ys) + 80 };
    await save(v.background, `${JSON.stringify(buildBackground(osm, net.meta.origin, box, { rails: !!net.rails })).replaceAll('{"kind"', '\n{"kind"')}\n`);
  }
  const est = (k) => net.edges.filter((e) => e.estimated.includes(k)).length;
  console.log(`${net.meta.name}: ${net.nodes.length} Knoten, ${net.edges.length} Kanten, ${net.connections.length} Verbindungen, ${net.nodes.filter((n) => n.control === 'signal').length} Ampelanlagen`);
  console.log(`Geschätzt: Spurzahl bei ${est('lanes')}, Tempolimit bei ${est('speedKmh')} von ${net.edges.length} Kanten. Hinweise: ${net.warnings.length}`);
  console.log(`Gespeichert: ${v.out}\n${net.meta.source.attribution}, Lizenz ODbL`);
} catch (err) {
  console.error(`Fehler: ${err.message}`);
  process.exit(1);
}
