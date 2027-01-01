# Simulation

## Warum ein eigener Kern und nicht SUMO

[Eclipse SUMO](https://eclipse.dev/sumo/) ist fachlich weiter und besser geprüft. Es ist aber ein installiertes Programm mit eigenem Netzeditor. Hier sollen Spuren, Vorfahrt und Ampeln im laufenden Verkehr im Browser geändert werden und sofort wirken. Deshalb gibt es einen kleinen eigenen Kern in JavaScript ohne Abhängigkeiten, der im Browser und in Node gleich rechnet.

Der Preis: Der Kern ist nicht an echten Messungen kalibriert. Vor belastbaren Aussagen sollte ein Vergleich mit SUMO oder mit Zählungen stehen. Netz und Szenario liegen dafür als offenes JSON vor.

## Karte und Verlauf

Unter dem Netz liegt eine Hintergrundkarte aus denselben OpenStreetMap-Daten (`data/background/`): Gebäude, Gleise, Wege, Grünflächen und Straßen mit der dort eingetragenen Spurzahl. Die Auswahl „Karte“ schaltet sie aus oder lässt die Fahrbahnen durchscheinen, um beide zu vergleichen.

- **Straße:** Straße anklicken, „Straßenverlauf bearbeiten“, Punkte ziehen. Gegenrichtung und angrenzende Straßen am selben Punkt gehen mit.
- **Kreuzung:** Kreuzung anklicken, unter „Fahrwege durch die Kreuzung“ einen Weg wählen und ziehen. „Einfacher Bogen“ verwirft alle Punkte.
- **Ampeln:** Kreuzung anklicken, „Ampeln verschieben“, dann die Ampel ziehen. Die Haltelinie rückt an die nächste Stelle auf dem Fahrweg. Dort lässt sich auch einstellen, welche Abbieger ohne Ampel fahren und Vorfahrt gewähren.
- Kleine Punkte setzen beim Ziehen einen neuen. Entf oder „Punkt entfernen“ löscht den gewählten.

Die Änderungen stehen in der gespeicherten Datei und gehen mit „Rückgängig“ zurück. Die Hintergrundkarte zeigt, was in OpenStreetMap steht, nicht unbedingt die Wirklichkeit.

## Gleise und Straßen verlegen

Die Werkzeuge liegen über der Karte:

- **Gleis verlegen:** auf ein Gleis klicken, Punkte setzen, wieder auf das Gleis klicken. Das alte Stück dazwischen entfällt, das Gegengleis geht auf Wunsch mit. Die Höhe lässt sich je Punkt wählen.
- **Gleis in Tunnel:** Anfang und Ende auf demselben Gleis anklicken. Die Rampen von 86 m (7 %) kommen außen dazu. Ein Hinweis erscheint bei mehr als 8,5 % Steigung und bei Kurven unter 25 m Radius.
- **Straße bauen** und **Abreißen** gelten für Straßen und Gleise. „Rückgängig“ nimmt jeden Schritt zurück.

Unter „Messung“ lässt sich ein Umbau als Variante speichern. Alle Varianten rechnen mit denselben Mengen und demselben Bahntakt, je drei Stunden mit unterschiedlichem Zufall. Verglichen wird auch die Wartezeit an den Knoten, die in der ersten Variante von der Bahn gekreuzt werden.

## Modell

- Zeitschritt 0,2 s, jedes Fahrzeug einzeln. Abstandhalten nach dem Intelligent Driver Model.
- Pkw 4,5 m, Lkw 10 m. Ankünfte sind zufällig (Poisson) mit festem Startwert.
- Fahrzeuge wählen den schnellsten Weg bei freier Fahrt und ordnen sich rechtzeitig auf passende Spuren ein. Wer 15 s auf der falschen Spur feststeckt, fährt anders weiter und wird gezählt (`rerouted`). Führt die Spur zu keinem Ziel, verlässt das Fahrzeug das Netz.
- Kreuzende und zusammenlaufende Wege werden aus der Geometrie berechnet. Dort gelten Ampel, Vorfahrt, Stopp, Rechts vor links und der Vorrang des Gegenverkehrs beim Linksabbiegen.
- Jede Fahrbeziehung hält an ihrer eigenen Haltelinie. Liegt sie erst hinter dem Spurende, stehen Wartende schon auf dem Weg durch die Kreuzung. Mündet eine Nebenstraße vor derselben Ampel ein, gilt für sie das Signal der Hauptzufahrt.
- Niemand fährt in eine Kreuzung, hinter der kein Platz ist, und niemand in einen vollen Kreisverkehr.
- **Stadtbahn:** Züge fahren nach Takt, bremsen vor Kurven und halten an Haltestellen. Sie haben immer Vorrang. Erreicht ein Zug eine Querung in weniger als `lead` Sekunden, bekommen alle Ströme über das Gleis Rot, bis das Zugende vorbei ist. Ohne Ampel halten die Fahrzeuge vor dem Gleis. Niemand fährt auf ein Gleis, hinter dem kein Platz ist. Gleise im Tunnel oder auf einer Brücke sperren nichts.
- Sättigungsverkehrsstärke im Test: 1750 bis 2150 Pkw je Stunde Grün.

Nicht enthalten: Fußgänger, Radverkehr, Busse, Parken, verkehrsabhängige Ampeln. Fußgängerampeln laufen nach fester Zeit. An voll ausgelasteten Kreuzungen mit Rechts vor links fahren Fahrzeuge fast nur einzeln, die Leistung wird dort eher unterschätzt.

## Messwerte

Je Zufahrt, je Fahrstreifen und je Fahrbeziehung, siehe `src/sim/metrics.js`:

| Feld | Bedeutung |
| --- | --- |
| `demand` | Fahrzeuge je Stunde, die an der Zufahrt ankommen (nicht je Fahrstreifen) |
| `flow` | Fahrzeuge je Stunde über die Haltelinie. Liegt er dauerhaft unter `demand`, ist die Zufahrt überlastet |
| `wait` | Wartezeit in s: tatsächliche minus freie Fahrzeit bis zur Haltelinie |
| `standing` | davon Zeit unter 5 km/h |
| `queueMean`, `queue95`, `queueMax` | Rückstau in m ab Haltelinie bis zum Ende des letzten wartenden Fahrzeugs, einmal je Sekunde erfasst |

Fahrzeuge, die wegen Rückstau nicht einfahren können, zählen ab ihrer geplanten Einfahrt mit, bei Wartezeit und Rückstau.
Der Rückstau eines Fahrstreifens endet am Beginn der Aufweitung. Der Wert der Zufahrt reicht weiter zurück.

## Szenario

Verkehrsmengen und Ampelprogramme stehen getrennt vom Netz (`format: "easytrafficsim-scenario"`, `version: 1`), damit ein neuer Import sie nicht überschreibt.

```json
{
  "format": "easytrafficsim-scenario", "version": 1, "seed": 1, "truckShare": 0.05,
  "demand": { "origins": { "<Knoten>": 240 }, "destinations": { "<Knoten>": 240 } },
  "signals": { "<Knoten>": { "offset": 0, "yellow": 3, "allRed": 2, "phases": [
    { "name": "Hauptstraße", "green": 40, "movements": ["<von-Kante>><zu-Kante>"] }
  ] } }
}
```

`origins` sind Kfz je Stunde, `destinations` sind Gewichte: Ein Fahrzeug wählt sein Ziel im Verhältnis dieser Zahlen. Fehlende Einträge ergänzt `completeScenario` mit groben Annahmen je Straßenklasse. **Diese Annahmen sind keine Zählwerte.** Eine Fahrbeziehung, die in zwei aufeinanderfolgenden Phasen steht, bleibt dazwischen grün.

`rail` beschreibt den Bahnbetrieb: `trainLength` (m), `dwell` (Haltezeit in s), `lead` (Vorlauf der Sperrung in s) und je Gleis unter `tracks` den Abstand der Züge `headway` und den Versatz `offset` in Sekunden. `headway: 0` heißt kein Zug. Am Schillerplatz gilt ein 10-Minuten-Takt je Richtung. Zuglänge, Haltezeit, Vorlauf und Versatz sind geschätzt.

## Netz

Das Format beschreibt [netzformat.md](netzformat.md). `src/sim/network.js` ist die einzige Stelle, die es liest. Zusätzlich verstanden werden `label` und `radius` (Kreuzungsradius in m) an Knoten.

`data/networks/moehringer-landstrasse-schematisch.json` ist ein kleines, von Hand angelegtes Beispiel. Es ist nicht maßstäblich und dient den Tests (`node tools/make-example.mjs`).
