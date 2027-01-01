# Netzformat, Version 1

Eine JSON-Datei mit `format: "easytrafficsim-network"` und `version: 1`. `src/import/validate.js` prüft sie auf Widersprüche.

Koordinaten sind Meter in einer lokalen Ebene (x nach Osten, y nach Norden) um `meta.origin`. Fahrstreifen zählen von rechts: **Spur 0 ist ganz rechts**. Es gilt Rechtsverkehr.

Verkehrsmengen und Ampelpläne gehören nicht in diese Datei. Sie können über die IDs darauf verweisen. IDs beruhen auf OSM-Knotennummern und bleiben zwischen Importen gleich, solange sich die Kreuzung in OSM nicht ändert und die Importoptionen gleich bleiben.

## `meta`

| Feld | Bedeutung |
| --- | --- |
| `name` | Name des Netzes |
| `origin` | `{lat, lon}` des Koordinatenursprungs |
| `region` | gewählter Ausschnitt: `{type: "bbox", south, west, north, east}` oder `{type: "street", street, area, radius}` |
| `source` | Quelle, Lizenz und `attribution` (muss angezeigt werden). `dataTimestamp` ist der Datenstand, ersatzweise die jüngste Änderung im Ausschnitt |
| `importOptions` | Abstände für das Zusammenfassen von Kreuzungen |

## `nodes`

| Feld | Bedeutung |
| --- | --- |
| `id`, `x`, `y` | Kennung und Mittelpunkt |
| `kind` | `junction` Kreuzung, `crossing` Ampel auf der Strecke, `passthrough` Wechsel der Straßeneigenschaften, `end` Straßenende |
| `control` | `signal`, `priority`, `right_before_left` oder `none` |
| `boundary` | `true`, wenn hier der Ausschnitt endet |
| `osmNodes` | zusammengefasste OSM-Knoten |
| `estimated` | Namen geschätzter Felder |

## `edges`

Eine Kante je Fahrtrichtung.

| Feld | Bedeutung |
| --- | --- |
| `id`, `from`, `to` | Kennung und Knoten |
| `name`, `highway`, `rank` | Straßenname, OSM-Klasse und deren Rang (höher ist wichtiger) |
| `lanes` | Anzahl der Fahrstreifen für Kfz |
| `laneAccess` | je Spur `all` oder `bus` |
| `laneTurns` | je Spur die Pfeile (`left`, `through`, `right`, `uturn`), leere Liste ohne Pfeil. `null`, wenn nicht erfasst |
| `speedKmh`, `speedConditional` | Tempolimit; zeitweise Limits als OSM-Text, falls vorhanden |
| `length`, `geometry` | Länge in Metern und Punkte in Fahrtrichtung |
| `approach` | Regel am Kantenende: `signal`, `priority`, `yield`, `stop`, `right_before_left`, `none` |
| `reverse` | ID der Gegenrichtung oder `null` |
| `level` | Höhenlage: −1 Tunnel, 1 Brücke. Fehlt das Feld, ist die Straße ebenerdig |
| `built` | `true`, wenn die Straße in der Oberfläche gebaut wurde |
| `osmWays`, `estimated` | Herkunft und geschätzte Felder |

`geometry` ist bei Straßen mit Gegenrichtung die gemeinsame Mittellinie, sonst die Mitte der Fahrbahn. An zusammengefassten Kreuzungen endet sie an der Einfahrt oder Haltelinie, **nicht** im Knotenmittelpunkt. Den Weg durch die Kreuzung beschreibt `path` der Verbindung.

## `connections`

Erlaubte Fahrbeziehung von einer Spur zu einer Spur: `id`, `from`, `fromLane`, `to`, `toLane`, `turn` (`through`, `left`, `right`, `uturn`), `estimated`. Steht `fromLane` in `estimated`, fehlten Pfeile. `toLane` steht nie in OSM und ist immer abgeleitet. Wenden wird nur aufgenommen, wenn es keinen anderen Ausweg gibt.

`path` ist nur an zusammengefassten Kreuzungen gesetzt: der Verlauf der Spur auf den OSM-Wegen zwischen Haltelinie und Ausfahrt als Liste von Punkten `[x, y]` in Metern. Ecken rundet die Simulation ab. Fehlt `path` oder ist die Liste leer, verbindet ein einfacher Bogen die beiden Spuren.

`stop` ist der Ampelstandort `[x, y]`, an dem diese Verbindung hält: die erste Ampel auf ihrem Weg, bei Fußgängerfurten 3 m davor. Er darf vor oder hinter dem Ende der Spur liegen, die Simulation nimmt die nächste Stelle auf dem Fahrweg. Fehlt er, wird am Ende der Spur gehalten. `signal: false` heißt: Auf diesem Weg steht keine Ampel, zum Beispiel bei freien Abbiegern. Beide Felder zählen nur an Knoten mit Ampel.

## `rails`

Stadtbahngleise, ein Eintrag je Gleis und Fahrtrichtung. Das Feld darf fehlen.

| Feld | Bedeutung |
| --- | --- |
| `id`, `name`, `lines` | Kennung, Bezeichnung und Linien |
| `geometry` | Gleismitte als Punkte in Fahrtrichtung |
| `z` | Höhe je Punkt: 0 ebenerdig, −1 Tunnel, 1 Brücke. Dazwischen steigt oder fällt das Gleis gleichmäßig |
| `speedKmh` | Höchstgeschwindigkeit |
| `partner` | ID des Gegengleises oder `null` |
| `stops` | Haltestellen: `id`, `name`, `x`, `y` |
| `osmWays`, `estimated` | Herkunft und geschätzte Felder |

Wo Gleis und Straße sich kreuzen, steht nicht in der Datei. Die Simulation berechnet es aus Verlauf und Höhe.

## `signals`

Einzelne Ampelstandorte aus OSM: `id`, `x`, `y`, `node`, `type` (`junction` oder `crossing`).

## `warnings`

Hinweise aus dem Import: `code`, `message`, `refs`.

## So wird geschätzt

- **Fahrstreifen:** Ohne Angabe gilt ein Streifen je Richtung, auf `motorway` und `trunk` zwei. Eine ungerade Gesamtzahl ohne Aufteilung wird zugunsten der Zeichenrichtung geteilt. Radfahrstreifen zählen nicht mit.
- **Tempolimit:** Ohne Angabe 50 km/h, in verkehrsberuhigten Bereichen 7, auf Autobahnen 130.
- **Vorfahrt:** Schilder gehen vor. Sonst entscheidet die Straßenklasse. Gleichrangige Nebenstraßen erhalten Rechts vor links.
- **Spurwahl ohne Pfeile:** rechts von der rechten, links von der linken Spur, geradeaus von allen.

## Grenzen

- Stadtbahn, Bahnübergänge, Rad- und Fußverkehr sowie Parken fehlen.
- Zeitlich begrenzte Abbiegeverbote werden nur gemeldet. Verbote, die nur für einzelne Fahrzeugarten wie Lkw gelten, werden nicht übernommen.
- Kreisverkehre bleiben als Ring aus kurzen Kanten erhalten. Kanten unter 15 m stehen in `warnings`.
