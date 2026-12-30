# EasyTrafficSim

Verkehrssimulation auf Straßennetzen aus Kartenausschnitten. Dieser Teil erzeugt das Straßennetz und zeigt es zur Kontrolle an.

Voraussetzung ist Node.js ab Version 20. Weitere Pakete sind nicht nötig.

## Straßennetz ansehen

```
npm run serve
```

Danach <http://localhost:8080/viewer/> öffnen. Gezeigt wird die Möhringer Landstraße in Stuttgart. Ein Klick auf eine Straße oder Kreuzung zeigt die Angaben. Geschätzte Werte sind gestrichelt gezeichnet und mit „geschätzt“ beschriftet. Beim Hineinzoomen erscheinen Fahrstreifen und Abbiegebeziehungen.

Mit „Sichtbaren Ausschnitt importieren“ wird der gerade gezeigte Bereich (bis 6 km²) neu geladen.

## Ausschnitt über die Kommandozeile importieren

```
# Eine Straße mit 60 m Umgebung auf jeder Seite
npm run import -- --street "Möhringer Landstraße" --area Stuttgart --out data/networks/netz.json

# Ein Rechteck: süd,west,nord,ost
npm run import -- --bbox 48.7272,9.1112,48.7314,9.1312 --out data/networks/netz.json
```

Ein anderes Netz zeigt die Ansicht über `?netz=../data/networks/netz.json` oder „Netz öffnen“. `npm run import -- --help` nennt alle Optionen.

Die Daten kommen über die Overpass-API. Ist der Server ausgelastet, hilft ein anderer mit `--overpass URL`. Alternativ lassen sich gespeicherte OSM-Daten im JSON-Format mit `--raw datei.json` einlesen. Das mitgelieferte Netz entstand so aus einem Abruf der OSM-API für das Rechteck oben. Hinter einem Proxy braucht Node die Umgebungsvariable `NODE_USE_ENV_PROXY=1`.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `src/import/` | Umwandlung von OSM-Daten in das Netzformat (Node und Browser) |
| `bin/` | Kommandozeile und lokaler Webserver |
| `viewer/` | Kartenansicht |
| `data/networks/` | erzeugte Netze |
| `docs/netzformat.md` | Beschreibung des Netzformats |

Tests: `npm test`

## Datenquelle und Lizenz der Daten

Kartendaten: © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright), verfügbar unter der [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). Die Netze in `data/networks/` sind daraus abgeleitet und stehen ebenfalls unter der ODbL. Wer sie zeigt oder weitergibt, muss die Quelle nennen.

Google Maps ist keine Quelle. Die [Nutzungsbedingungen](https://www.google.com/intl/en-GB/help/terms_maps/) untersagen es, auf dieser Grundlage neue Produkte zu erstellen oder Inhalte massenhaft herunterzuladen.
