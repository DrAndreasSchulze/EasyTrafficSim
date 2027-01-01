// Erzeugt data/scenarios/schillerplatz.json: angenommene Hauptverkehrszeit, keine Zählwerte.
import { readFileSync, writeFileSync } from 'node:fs';
import { compile } from '../src/sim/network.js';
import { completeScenario } from '../src/sim/scenario.js';

const file = (p) => new URL(`../data/${p}/schillerplatz.json`, import.meta.url);
const net = JSON.parse(readFileSync(file('networks')));
// Knapp unter der Grenze, ab der einzelne Läufe zufällig zusammenbrechen. Sonst überdeckt der Zufall den Vergleich der Trassen.
const volume = {
  n3107546: 580, // Möhringer Landstraße von und nach Osten
  n34578592: 580, // Rottweiler Straße aus Kaltental
  n3531624310: 580, // Kaltentaler Abfahrt
  n3499111925: 480, // Robert-Koch-Straße Süd
  n4310031374: 370, // Hauptstraße West
  n14085435417: 210, // Robert-Leicht-Straße
  n2301396339: 140, // Höhenrandstraße
  // Im Ausschnitt ohne Verbindung zum übrigen Netz, daher ohne Verkehr
  n60725088: 0, // Ruppmannstraße
  n6061850049: 0, // Schockenriedstraße
  n271230664: 0, // Bachstraße
  n2386230666: 0, // Mitterwurzerstraße
};
const s = completeScenario(compile(net), {
  name: 'Hauptverkehrszeit (geschätzt)', estimated: ['demand', 'signals', 'truckShare', 'rail'],
  note: 'Verkehrsmengen, Ampelzeiten und Bahntakt sind geschätzt, keine Zählwerte.',
});
for (const list of [s.demand.origins, s.demand.destinations]) for (const [id, v] of Object.entries(volume)) if (id in list) list[id] = v;
// Schillerplatz: eigene Phase für die Linksabbieger aus der Hauptstraße, die dort eine eigene Spur haben.
const west = 'e3105890463_3105890466>', ost = 'e885533668_3105890462>', p = s.signals.n498346;
const all = p.phases.flatMap((f) => f.movements), from = (...a) => all.filter((m) => a.some((x) => m.startsWith(x)));
p.phases = [
  { name: 'Hauptstraße / Möhringer Landstraße', green: 32, movements: from(west, ost) },
  { name: 'Hauptstraße mit Linksabbiegern', green: 14, movements: from(west) },
  { name: 'Rottweiler Straße / Herrenberger Straße', green: 29, movements: all.filter((m) => !from(west, ost).includes(m)) },
];
writeFileSync(file('scenarios'), `${JSON.stringify(s, null, 1)}\n`);
