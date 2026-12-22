# MCP-Server für offene Daten des österreichischen Parlaments

[![CI](https://github.com/austrolink/austrian-parliament-open-data-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/austrolink/austrian-parliament-open-data-mcp/actions/workflows/ci.yml)
[![Lizenz: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md) | Deutsch

Dieser Server für das [Model Context Protocol](https://modelcontextprotocol.io) (MCP) bietet KI-Assistenten
schreibgeschützten Zugriff auf Daten des österreichischen Parlaments: Plenarreden, Ordnungsrufe, stenografische
Protokolle, Tagesordnungen, Abstimmungen, Gesetzgebungsverfahren, Personen und weitere
[offene Daten](https://www.parlament.gv.at/recherchieren/open-data/index.html). Ein API-Schlüssel ist nicht nötig.

> [!NOTE]
> Dies ist ein inoffizielles Projekt. Es ist nicht mit dem österreichischen Parlament (Parlamentsdirektion)
> verbunden und wird von ihm nicht unterstützt. Prüfe wichtige Angaben in den offiziellen Quellen.

## Inhalt

- [Installation](#installation)
  - [Voraussetzungen](#voraussetzungen)
  - [Client-Konfiguration](#client-konfiguration)
- [Beispielanfragen](#beispielanfragen)
- [Werkzeuge](#werkzeuge)
- [Prompts und Ressourcen](#prompts-und-ressourcen)
- [Tabellenansicht (MCP App)](#tabellenansicht-mcp-app)
- [Funktionsweise der Suchwerkzeuge](#funktionsweise-der-suchwerkzeuge)
- [Cache und Anfragelimits](#cache-und-anfragelimits)
- [Datenquellen, Lizenz und Nutzungsbedingungen](#datenquellen-lizenz-und-nutzungsbedingungen)
- [Entwicklung](#entwicklung)
- [Sicherheit](#sicherheit)
- [Lizenz](#lizenz)

## Installation

### Voraussetzungen

- Node.js 22 oder höher
- npm
- Git, wenn du von GitHub installierst

### Installation aus dem Quellcode

```sh
git clone https://github.com/austrolink/austrian-parliament-open-data-mcp.git
cd austrian-parliament-open-data-mcp
npm ci
```

`npm ci` erstellt den Server auch im Verzeichnis `dist/`. Der Einstiegspunkt ist `dist/index.js`.

### Direktstart von GitHub

Du kannst den Server auch direkt von GitHub mit `npx` starten. Beim ersten Start lädt `npx` den Server herunter und
erstellt ihn. Das dauert daher länger:

```sh
npx -y github:austrolink/austrian-parliament-open-data-mcp
```

### Client-Konfiguration

Der Server verwendet den MCP-Transport `stdio`. Ersetze in den Beispielen
`/absolute/path/to/austrian-parliament-open-data-mcp` durch den Pfad deines lokalen Klons. Wenn du stattdessen `npx`
verwendest, setze `command` auf `npx` und `args` auf
`["-y", "github:austrolink/austrian-parliament-open-data-mcp"]`.

#### Visual Studio Code

Füge den Server in `.vscode/mcp.json` eines Arbeitsbereichs oder in deine Benutzerdatei `mcp.json` ein:

```json
{
  "servers": {
    "austrian-parliament-open-data-mcp": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/austrian-parliament-open-data-mcp/dist/index.js"]
    }
  }
}
```

#### GitHub Copilot CLI

Füge den Server in `~/.copilot/mcp-config.json` ein:

```json
{
  "mcpServers": {
    "austrian-parliament-open-data-mcp": {
      "type": "local",
      "command": "node",
      "args": ["/absolute/path/to/austrian-parliament-open-data-mcp/dist/index.js"],
      "tools": ["*"]
    }
  }
}
```

#### Claude Desktop

Füge den Server in `claude_desktop_config.json` ein:

```json
{
  "mcpServers": {
    "austrian-parliament-open-data-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/austrian-parliament-open-data-mcp/dist/index.js"]
    }
  }
}
```

Starte den Client neu, nachdem du die Konfiguration geändert hast.

## Beispielanfragen

Stelle in deinem MCP-Client eine normale Frage. Zum Beispiel:

> Finde parlamentarische Initiativen zum Klimaschutz in der XXVIII. Gesetzgebungsperiode.
>
> Finde Veranstaltungen zur Europapolitik zwischen 2025-01-01 und 2025-06-30.
>
> Finde die Reden von Katayun Pracher-Hilander in den letzten sechs Monaten.
>
> Zeige die fünf häufigsten Rednerinnen und Redner jedes Klubs im Nationalrat des letzten Jahres.
>
> Finde die Plenar- und Ausschusstätigkeit von Christoph Matznetter zwischen 2025-10-01 und 2026-03-31.
>
> Finde Erwähnungen von Christoph Steiner, einschließlich möglicher Spitznamen, zwischen 2025-07-01 und 2026-06-30.
>
> Zähle, wie oft Mitglieder des Nationalrats im letzten Jahr „Remigration“ verwendet haben.
>
> Wie viele Ordnungsrufe erhielt Lukas Hammer als Mitglied des Nationalrats?
>
> Welche Ordnungsrufe des letzten Jahres standen mit „Remigration“ in Verbindung? Gruppiere sie nach Klub und Mitglied
> und nenne die vorsitzende Person.
>
> Finde Yannick Shettys Erwähnungen von Rosenkranz im Protokoll zwischen 2026-01-01 und 2026-06-30 von 21:40 bis
> 21:55 Uhr, jeweils mit fünf Minuten Kontext.
>
> Rufe die Tagesordnung des Nationalrats vom 2026-10-14 ab.
>
> Zeige alle Stellungnahmen zum Klimagesetz, deren Begutachtungsfrist gestern endete.
>
> Wie viele Sitze hat jeder Klub im Bundesrat, aufgeschlüsselt nach Bundesland? Welches Bundesland hat den Vorsitz?
>
> Wer hat in den letzten drei Monaten am häufigsten im Bundesrat gesprochen?
>
> Welche schriftlichen Anfragen an das Justizministerium sind überfällig? Wie schnell antwortet jedes Ministerium?
>
> Wie oft stimmten FPÖ und Grüne im letzten Jahr gleich ab? Welche Anträge wurden in Ausschüssen vertagt?
>
> Was passiert nächste Woche im Parlament? Was hat der Landwirtschaftsausschuss am 2026-10-01 beschlossen?
>
> Wer ist Walter Rosenkranz und welchen Ausschüssen steht er vor?
>
> Wie lange dauerte die Strafvollzugsnovelle 2026 vom Entwurf bis zum Bundesgesetzblatt?
>
> Welche Bürgerinitiativen haben die meisten Unterstützungen? Welches Volksbegehren hatte die meisten Eintragungen?
>
> Wer spendete wem in der Aktuellen Stunde am 2026-10-14 Beifall und wer machte die meisten Zwischenrufe?
>
> Wann wurde das Wort „Klimakrise“ erstmals in einer Plenardebatte verwendet? Welche Aktuellen Stunden beantragte die
> FPÖ in diesem Jahr?
>
> Wer wurde im COFAG-Untersuchungsausschuss befragt und wo kommt Benko in den Protokollen vor?
>
> Welche Gesetzesanalysen hat der Budgetdienst in diesem Jahr veröffentlicht? Welche Rechnungshofberichte warten auf
> den Ausschuss?
>
> Wer war 1995 Präsident des Nationalrats? Wer waren die Finanzminister seit 2000? Welche Sitzung der aktuellen
> Gesetzgebungsperiode dauerte am längsten? Wer sind die Bereichssprecherinnen und Bereichssprecher für Bildung?
>
> Welche Mitglieder des Parlaments haben einen bezahlten Aufsichtsratssitz? Wer meldet die höchste Einkommenskategorie?
>
> Rufe die Abstimmungsergebnisse für /gegenstand/XXVIII/I/638 ab.
>
> Zeige den Gesetzgebungsverlauf für /gegenstand/XXVIII/I/625.

Der Assistent wählt eine Kategorie wie Anträge, Veranstaltungen oder Protokolle und übergibt dem Server die
dokumentierten Filter. Die numerischen API-Kennungen bleiben intern.

## Werkzeuge

- `search_parliament_website`: Durchsucht parlament.gv.at wie das Suchfeld der Website: Akten, Begutachtungsverfahren,
  Stellungnahmen, Plenarprotokolle, Presseaussendungen, Nachrichten und Fachinformationen. Filtert nach Kategorie,
  Dokumenttyp, Thema, Zeitraum, Kammer, Gesetzgebungsperiode, genauer Wortgruppe oder nur nach Titeln. Jedes Ergebnis
  enthält Titel, Datum, Kategorie, Link und einen kurzen Textauszug. Nutze das Werkzeug, um etwa einen Gesetzesentwurf
  und seine Nummer anhand von Suchbegriffen zu finden.
- `get_parliament_overview`: Erstellt eine Übersicht für bis zu 31 Tage, standardmäßig für heute und die nächsten sechs
  Tage. Sie enthält Plenarsitzungen, Ausschusssitzungen mit Tagesordnungslinks, Enqueten und Veranstaltungen,
  endende Begutachtungsfristen, neue Regierungsvorlagen und Ministerialentwürfe sowie Presseaussendungen
  (Parlamentskorrespondenz). Die Antwort enthält eine nach Tagen gegliederte Markdown-Übersicht in `displayMarkdown`.
- `get_parliament_committee`: Ruft einen Ausschuss anhand seines Namens oder Codes ab: Präsidium, geplante Sitzungen,
  Beschlüsse jüngster Sitzungen oder einer Sitzung an einem bestimmten Datum mit den dafür und dagegen stimmenden
  Klubs, Presseaussendungen zum Ausschuss und offene Punkte.
- `search_parliament_expert_information`: Listet Veröffentlichungen des Budgetdiensts, des Wissenschaftlichen
  Dienstes, des Rechtsmonitorings zu Entwürfen und Gesetzen sowie der Bibliothek und des Archivs. Alternativ listet
  das Werkzeug Berichte des Rechnungshofs und ihren Status im Parlament. Filtert nach Suchbegriffen, Kategorie, Thema
  und Datum.
- `search_parliament_consultations`: Listet Begutachtungsverfahren zu Ministerialentwürfen mit Nummer, Titel,
  Ministerium, Themen, Eingangsdatum, Ende der Begutachtungsfrist, Anzahl der Stellungnahmen und Link. Filtert nach
  Titelbegriffen, offenem oder abgeschlossenem Status, Thema, Ministeriumscode und Ende der Begutachtungsfrist.
- `get_parliament_consultation_statements`: Listet alle Stellungnahmen zu einem Ministerialentwurf oder einem anderen
  Aktenstück mit Stellungnahmen. Die Antwort enthält die Anzahl öffentlicher, nicht öffentlicher und verspäteter
  Stellungnahmen sowie eine Markdown-Tabelle mit Nummer, Datum, Absender und Link in `displayMarkdown`. Wenn
  Stellungnahmen Online-Unterstützungen haben, zeigt eine zweite Tabelle die fünf meistunterstützten. Die Filter
  `sender` und `public_only` gelten für beide Tabellen.
- `search_parliament_participation`: Listet Bürgerinitiativen und Petitionen mit Online-Unterstützungen,
  Stellungnahmen, Beteiligungen der letzten 30 Tage, Einbringer und Behandlungsstatus. Oder listet Volksbegehren mit
  gültigen Eintragungen und Beteiligung. Sortiert nach Unterstützungen, Datum oder Trend.
- `search_parliament_open_data`: Durchsucht eine benannte Kategorie der Parlamentsdaten. Der Server ordnet Kategorien
  intern den offiziellen API-Filtern zu. Du musst Filter-IDs weder suchen noch angeben. Aktenkategorien wie
  Regierungsvorlagen behalten immer den Gegenstandstyp ihrer Katalogseite; das Ergebnis zeigt die gesendeten Filter.
- `search_parliament_protocols`: Durchsucht stenografische Protokolle des Nationalrats, Bundesrats oder der
  Bundesversammlung nach Zeitraum und optionaler Gesetzgebungsperiode.
- `search_parliament_speeches`: Findet Plenarreden und andere namentlich erfasste Beiträge einer Person in einem
  Zeitraum von bis zu zehn Jahren. Die Ergebnisse unterscheiden Reden von anderen Beiträgen und enthalten, sofern
  verfügbar, Links zu Protokollen oder Videos. Das Werkzeug vergleicht die Ergebnisse mit der offiziellen Redenliste
  der Person. Reden, die in dieser Liste, aber in keinem Sitzungsdatensatz vorkommen, stehen in
  `speechesOnlyInOfficialList`. Für jede Rede wird angegeben, ob der offizielle Referenztitel den Hinweis auf
  Unterstützung durch ein KI-Sprachmodell enthält. Das Werkzeug vergleicht gekennzeichnete Reden mit der Gesamtzahl
  und meldet nicht gekennzeichnete oder fehlende Reden. Setze `include_related_activity` auf `true`, um auch
  Ausschussmitgliedschaften, Sitzungstermine und Tagesordnungslinks sowie zugeordnete formelle Akten zu erhalten.
- `rank_parliament_speakers`: Ordnet Rednerinnen und Redner des Nationalrats oder Bundesrats nach der Zahl erfasster
  Redebeiträge, gruppiert nach Klub. Das Werkzeug liest nur Sitzungsdetaildatensätze, berücksichtigt ausdrücklich
  klublose Mitglieder, weist nicht klassifizierte Einträge aus und gibt die gewünschte Zahl der führenden Personen je
  Kategorie zurück, einschließlich Gleichständen am Grenzwert. Es verwendet die für jede Rede gespeicherte
  Zugehörigkeit und berücksichtigt damit Änderungen im Zeitverlauf. Reden von Regierungsmitgliedern zählen ohne Klub,
  auch bei Ministerinnen und Ministern, die früher Abgeordnete waren. Mit `metric: speaking_time` wird nach der
  ungefähren Redezeit aus der offiziellen Video-Zeitleiste sortiert.
- `search_parliament_person_mentions`: Sucht den Nachnamen einer Person in Plenarreden beider Kammern. Die Ergebnisse
  enthalten den zitierten Text, die sprechende Person, Datum, Sitzung, Tagesordnungspunkt und Protokoll- oder
  Videolinks. Standardmäßig gibt das Werkzeug 25 Passagen und die Gesamtzahl der Treffer zurück. Es zeigt auch
  mögliche zusammengesetzte Bezeichnungen zur Prüfung an, entscheidet aber nicht, ob eine Wendung ein etablierter
  Spitzname ist.
- `search_parliament_contributions`: Durchsucht Plenarsitzungen nach Reden und anderen erfassten Beiträgen, nach Text,
  sprechender Person und optionaler Tageszeit. Das Werkzeug kann auch passende Protokollpassagen durchsuchen und
  nahe Beiträge mit Videolinks zurückgeben, sofern verfügbar.
- `search_parliament_calls_to_order`: Listet Ordnungsrufe für einen Zeitraum von bis zu zehn Jahren. Eine
  Markdown-Tabelle in `displayTable` enthält für jedes Mitglied und jede Sitzung eine Zeile mit der Zahl der
  Ordnungsrufe, Datum, vorsitzender Person sowie Links zum Protokollindex und zu den genauen Protokollpassagen. Die
  Antwort zählt Ordnungsrufe nach Klub, betroffenem Mitglied und vorsitzender Person. Setze `wording_query`, um
  Ordnungsrufe zu finden, die mit einer bestimmten Wendung verbunden sind.
- `analyze_parliament_debate`: Analysiert Debatten einer Sitzung: Rednerinnen und Redner, ungefähre Redezeit, Beifall
  nach Klub (wer wem Beifall spendet), Zwischenrufe nach Person und Klub sowie Heiterkeit. Filtert nach Begriffen im
  Debattentitel.
- `search_parliament_special_debates`: Listet besondere Debatten einer Gesetzgebungsperiode: Aktuelle Stunden und
  EU-Stunden mit Thema und beantragendem Klub, Fragestunden, dringliche Anfragen und Anträge, Kurzdebatten und
  Erklärungen.
- `get_parliament_term_history`: Findet die frühesten Parlamentsdokumente mit einem Wort oder einer Wortgruppe und
  zählt die Dokumente je Jahrzehnt.
- `count_parliament_speech_word_occurrences`: Zählt ein ganzes Wort in den Redetranskripten von Mitgliedern des
  Nationalrats oder Bundesrats. Das Werkzeug meldet Summen je Person und für jede passende Rede Sitzung, Datum,
  Uhrzeit sowie Protokoll- und, sofern verfügbar, Videolink.
- `get_parliament_session_agenda`: Ruft die Tagesordnung einer Sitzung des Nationalrats, Bundesrats oder der
  Bundesversammlung ab, einschließlich besonderer Aktivitäten, Änderungen der Tagesordnung, zugehöriger Akten und
  offizieller Tagesordnungslinks.
- `get_parliament_vote_results`: Ruft veröffentlichte Abstimmungsergebnisse und Klubpositionen zu einem offiziellen
  Aktenstück ab.
- `get_parliament_legislative_process`: Ruft die Phasen und datierten Schritte eines Gesetzes oder eines anderen
  parlamentarischen Aktenstücks ab.
- `get_parliament_law_status`: Verfolgt ein Gesetz vom Ministerialentwurf und seiner Begutachtungsfrist über
  Regierungsvorlage oder Antrag, Ausschussberichte und Beschlüsse von Nationalrat und Bundesrat bis zur
  Veröffentlichung im Bundesgesetzblatt (BGBl.). Die Antwort enthält die Zeit zwischen den Schritten, den RIS-Link
  und das umgesetzte EU-Recht. Als Eingabe akzeptiert das Werkzeug einen Aktenpfad, ein Zitat wie `625 d.B.`,
  `121/ME` oder `1007/A` oder eine BGBl.-Nummer wie `BGBl. I Nr. 91/2026`.
- `search_parliament_people`: Durchsucht öffentliche Personendaten des Parlaments nach Namen oder Funktionen.
- `get_parliament_person_profile`: Ruft das Profil eines aktuellen oder früheren Mitglieds des Parlaments oder der
  Bundesregierung seit 1918 ab: Biografie, Mandate und Funktionen, aktuelle Ausschüsse, Plenarreden,
  parlamentarische Tätigkeiten sowie gemeldete Positionen, Tätigkeiten und Einkommenskategorien. Bei mehreren
  passenden Personen listet die Antwort die möglichen Treffer.
- `search_parliament_inquiries`: Durchsucht schriftliche Anfragen des Nationalrats oder Bundesrats und ihre
  Beantwortungen. Filtert nach anfragendem Mitglied, adressiertem Ministerium oder Minister, Klub, Status (offen,
  überfällig, beantwortet oder dringlich) und Titelbegriffen. Die Antwort enthält Summen, Beantwortungsquote und
  durchschnittliche Antwortdauer je Adressat sowie Links zu Anfragen und Antworten.
- `search_parliament_votes`: Ruft Beschlüsse des Nationalrats oder Bundesrats mit Ergebnis sowie den dafür und
  dagegen stimmenden Klubs aus Plenar- und Ausschusssitzungen ab. Die Antwort zählt die Positionen der Klubs und
  zeigt, wie oft je zwei Klubs gleich abgestimmt haben. Beschlüsse des Bundesrats enthalten Einsprüche. Andere
  Beschlussarten können vertagte Ausschussanträge und namentliche Abstimmungen enthalten.
- `get_parliament_composition`: Ruft die aktuelle Zusammensetzung des Nationalrats, Bundesrats oder der
  Bundesversammlung ab: Sitze je Klub und Bundesland, Frauen und Männer sowie Präsidium. Für den Bundesrat zeigt das
  Werkzeug zusätzlich die Sitze jedes Bundeslands nach Klub und das Bundesland, das den Vorsitz führt. Es kann
  Mitglieder eines Klubs oder Bundeslands sowie Bereichssprecherinnen und Bereichssprecher der Klubs auflisten,
  etwa für Bildung.
- `get_parliament_history`: Ruft Geschichte und Akten ab: die Präsidentinnen und Präsidenten von Nationalrat und
  Bundesrat seit 1920, Bundesregierung seit 1918 mit Bundeskanzlern und Parteien, Inhaberinnen und Inhaber eines
  Ministeriums, Gesetzgebungsperioden mit Sitzungen sowie Sitzungsdatensätze, etwa die längsten Sitzungen und die
  spätesten Sitzungsenden.
- `search_parliament_transparency`: Durchsucht die Erklärungen aller aktuellen Mitglieder beider Kammern nach dem
  Unvereinbarkeits- und Transparenz-Gesetz: leitende Funktionen in Unternehmen, sonstige bezahlte Tätigkeiten,
  leitende ehrenamtliche Tätigkeiten und Einkommenskategorien. Filtert nach Begriffen, Kategorie, Klub, Person oder
  Mindesteinkommenskategorie. Die Antwort zählt Mitglieder jedes Klubs mit bezahlten Positionen und Einkommen.
- `get_parliament_investigative_committee`: Ruft einen Untersuchungsausschuss anhand von Namensbegriffen ab:
  Gegenstand, Vorsitz, Sitzungen, befragte Auskunftspersonen mit veröffentlichten Protokollen, Berichte und
  Presseaussendungen. Setze `quote`, um nach einer Wendung in den Befragungsprotokollen zu suchen. Ohne Namen listet
  das Werkzeug alle Untersuchungsausschüsse und zeigt den aktiven an.
- `get_parliament_record`: Ruft eine Detailseite als JSON anhand ihres offiziellen relativen URL-Pfads ab.

Der Server sendet dem Client außerdem kurze Hinweise: Starte eine Suche nach Begriffen mit
`search_parliament_website`, eine Frage zu einer Person mit `get_parliament_person_profile` und zeige die
Markdown-Tabellen in `displayMarkdown` und `displayTable` direkt im Chat statt in einer Datei an.

## Prompts und Ressourcen

Der Server bietet Prompts (Slash-Befehle) für häufige Aufgaben. Gib in Visual Studio Code im Chat
`/austrian-parliament-open-data-mcp.` ein und wähle einen Prompt aus. Gib in Claude Code
`/mcp__austrian-parliament-open-data-mcp__` und den Namen des Prompts ein. Die Prompts formulieren die Aufgabe auf
Deutsch, sodass die Antwort ebenfalls auf Deutsch erfolgt. Der Client kann Personennamen vervollständigen.

| Prompt               | Argumente                 | Aufgabe                                                         |
| -------------------- | ------------------------- | --------------------------------------------------------------- |
| `wochenbriefing`     | `start`                   | Sitzungen, Ausschüsse, Begutachtungsfristen und neue Vorlagen   |
| `gesetz-verfolgen`   | `gesetz`                  | Ein Gesetz vom Ministerialentwurf bis zum Bundesgesetzblatt     |
| `personendossier`    | `person`                  | Funktionen, Reden, Anfragen, Ordnungsrufe und Erklärungen       |
| `abstimmungsanalyse` | `start`, `ende`, `kammer` | Übereinstimmung der Klubs, strittige Beschlüsse und Vertagungen |
| `ordnungsrufe`       | `start`, `ende`, `person` | Ordnungsrufe nach Klub, Person und vorsitzender Person          |
| `stellungnahmen`     | `entwurf`                 | Alle Stellungnahmen zu einem Entwurf als Tabelle                |

Ressourcen sind Referenzdaten, die du einem Chat hinzufügen kannst. Wähle in Visual Studio Code **Add Context** >
**MCP Resources** oder führe **MCP: Browse Resources** aus. Der Client kann Namen von Glossaren, Glossarbegriffen und
Kammern vervollständigen.

| Ressource                             | Inhalt                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------ |
| `parliament://document-types`         | Codes für den Filter `document_types` von `search_parliament_website`    |
| `parliament://glossary/{name}`        | Begriffe eines der sieben Glossare des Parlaments mit Links              |
| `parliament://glossary/{name}/{term}` | Erklärung eines Glossarbegriffs                                          |
| `parliament://committees/{chamber}`   | Ausschüsse von `national-council` oder `federal-council` mit ihren Codes |
| `parliament://legislative-periods`    | Gesetzgebungsperioden des Nationalrats mit ihren ersten Sitzungen        |

Wenn mehrere Personen zum Namen passen, fragt der Server nach, welche gemeint ist, sofern der Client Formulare
(MCP-Elicitation) unterstützt. Andernfalls gibt das Werkzeug die möglichen Treffer zurück.

## Tabellenansicht (MCP App)

Sechzehn Werkzeuge liefern eine Markdown-Tabelle oder Übersicht, zum Beispiel `get_parliament_consultation_statements`,
`search_parliament_calls_to_order` und `get_parliament_overview`. Unterstützt der Client
[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview), zeigt er dieses Markdown sofort in einer
Tabellenansicht im Chat. Visual Studio Code unterstützt MCP Apps (Einstellung `chat.mcp.apps.enabled`), ebenso Claude
und Claude Desktop. Die Ansicht hat Links, einen Filter für Tabellen ab 8 Zeilen und eine Sortierung per Klick auf eine
Spaltenüberschrift. Links öffnet der Client.

Mit der Tabellenansicht schreibt der Assistent die Tabelle nicht in seine Antwort ab. Dadurch erscheinen lange Listen,
etwa 400 Stellungnahmen zu einem Entwurf, schneller. Der Assistent erhält eine Kopie des Markdowns für seine
Zusammenfassung. Bei Tabellen mit mehr als 30 Zeilen enthält die Kopie keine Links und ist dadurch etwa 40 % kleiner.
Clients ohne MCP Apps erhalten die Ergebnisse wie bisher, und der Assistent zeigt das Markdown in seiner Antwort.

Kündigt dein Client MCP Apps an, zeigt die Ansicht aber nicht, setze `PARLIAMENT_MCP_APP_VIEW=off`.

## Funktionsweise der Suchwerkzeuge

### Datumsangaben und Zeiträume

Alle Werkzeuge behandeln `start_date` und `end_date` als einschließlich. Die Filter-API des Parlaments behandelt das
zweite Datum eines Zeitraums als ausschließlich und ein einzelnes Datum als „ab diesem Datum“. Der Server wandelt
einschließliche Zeiträume vor dem Senden der Anfrage um. Für `filters` in `search_parliament_open_data` gelten die
API-Regeln.

Protokollsuche, Personenerwähnungssuche und Wortzählung akzeptieren Zeiträume von bis zu 366 Tagen. Protokollsuche für
die Bundesversammlung akzeptiert jeden Zeitraum, da sie seit 1945 nur 19-mal getagt hat. Rede-, Beitrags- und
Ordnungsrufsuche akzeptiert Zeiträume von bis zu zehn Jahren. Rede- und Beitragssuche lädt bis zu 500 Sitzungen.
Andere Werkzeuge, die Sitzungsdatensätze verwenden, bleiben auf 100 Sitzungen beschränkt. Historische Suchen
verwenden den Protokollindex. Umfasst eine Suche heute oder gestern, prüft der Server auch den Index für
Plenarsitzungen der aktuellen Gesetzgebungsperiode. So findet er aktuelle Sitzungen, bevor der Protokollindex
aktualisiert wird.

### Website-Suche

`search_parliament_website` verwendet die Suche der Website parlament.gv.at. Eine Anfrage findet anhand von
Suchbegriffen Akten, Begutachtungsverfahren, Stellungnahmen, Protokollpassagen, Presseaussendungen und andere Seiten.
Die Suche findet auch andere Wortformen. Beispielsweise findet „Remigration“ auch „Remigrations“. Verwende
`match: "phrase"` für eine genaue Wortgruppe und `title_only: true`, um nur Titel zu durchsuchen. `document_type`
akzeptiert einen der 255 Dokumentcodes der Website, zum Beispiel `AB` (Antwort auf eine schriftliche Anfrage), `AUB`
(Ausschussbericht), `BRH` (Rechnungshofbericht), `KOMMUSA` (Aussendung eines Untersuchungsausschusses, etwa ein
Befragungsprotokoll) oder `MEG` (Ministerialentwurf). Das Werkzeug akzeptiert auch die deutschen Bezeichnungen der
Dokumenttypen, wenn sie einen Typ eindeutig bestimmen. `topic` akzeptiert eines der 20 Themen der Website, etwa
„Klima, Umwelt und Energie“. Diese Suchschnittstelle ist nicht Teil des dokumentierten Open-Data-Angebots. Ändert
sich die Website-Schnittstelle, kann das Werkzeug ausfallen, bis der Server angepasst wird.

### Personen

Verwende für die Suche nach Personen `search_parliament_people` oder den Datensatz `people`, nicht
`parliamentarians`. In `search_parliament_people` verwenden vollständige Namen den serverseitigen Namensfilter des
Parlaments. Teilnamen und Funktionssuchen verwenden das vollständige Personenverzeichnis. Die Suche gibt höchstens
50 Einträge zurück. Andere Werkzeuge lösen Namen anhand des zwischengespeicherten Personenverzeichnisses auf. Passen
mehrere Personen, wird ein Treffer mit vollständigen Wörtern bevorzugt: „Bures“ findet Doris Bures, nicht Karl
Buresch. Andernfalls fragt der Server nach, welche Person gemeint ist, wenn der Client Formulare unterstützt, oder
die Werkzeuge nennen die möglichen Treffer. Das Formular wird geschlossen, sobald der Werkzeugaufruf endet.
`search_parliament_contributions` fragt nicht nach, weil das Werkzeug nach den Namensbestandteilen filtert. Der
Datensatz `parliamentarians` hat keinen Namensfilter. Verwende einen dokumentierten Filter, um eine zu große Antwort
zu vermeiden.

`get_parliament_person_profile` liest die Personenseite und drei Listen dieser Seite: Reden (Filterliste 251),
Tätigkeiten (Filterliste 25) und Ausschussmitgliedschaften (Filterliste 250). Zu den Tätigkeiten zählen etwa Anträge
und Anfragen, die die Person eingebracht hat, sowie Antworten, die sie als Ministerin oder Minister gegeben hat.
Das Werkzeug zeigt aktuelle Ausschüsse mit einer Zeile je Ausschuss. Fällt eine der drei Listen aus, enthält das
Profil die übrigen Teile und führt den Ausfall in `warnings` auf.

Mitglieder des Nationalrats und Bundesrats melden leitende Funktionen in Unternehmen, andere Tätigkeiten mit
Einkommen und leitende ehrenamtliche Tätigkeiten (§ 6 Unvereinbarkeits- und Transparenz-Gesetz). Bis zum 30. Juni
des Folgejahres melden sie außerdem die Einkommenskategorie eines Jahres: das durchschnittliche monatliche
Bruttoeinkommen aus leitenden Funktionen und bezahlten Tätigkeiten. Seit 2021 gibt es die Kategorien 1 (1 bis
1.150 Euro), 2 (bis 4.000 Euro), 3 (bis 8.000 Euro), 4 (bis 12.000 Euro) und 5 (mehr als 12.000 Euro). Eine
Kategorie ist ein Bereich, kein konkreter Betrag. `search_parliament_transparency` liest die vollständigen Listen
beider Kammern und verwendet das jüngste Jahr, für das die meisten Mitglieder Meldungen abgegeben haben. Eine
Position mit Sternchen in der offiziellen Liste bringt kein Einkommen; das Werkzeug kennzeichnet sie mit „ohne
Einkommen“.

### Reden und Beiträge

Bei Redensuchen und Beitragssuchen mit einer eindeutig zugeordneten Person wählt der Server die zu ladenden Sitzungen
wie folgt aus:

- Umfasst der Zeitraum höchstens 80 Sitzungen und reicht das clientseitige Anfragelimit für noch nicht gespeicherte
  Sitzungen aus, lädt der Server alle Sitzungen.
- Andernfalls lädt der Server nur Sitzungen, in denen die Person gesprochen hat oder in denen ein offizieller Eintrag
  zu ihr vorliegt. Dazu zählen etwa Ordnungsrufe, Wortmeldungen zur Geschäftsordnung und mündliche Anfragen. Die
  offizielle Redenliste und die Liste formeller Akten der Person geben an, welche Sitzungen das sind.

Das Antwortfeld `sessionSelection` zeigt die gewählte Strategie sowie die Anzahl der Sitzungen im Zeitraum und der
geladenen Sitzungen an. Sind die Personenlisten nicht verfügbar, lädt der Server alle Sitzungen des Zeitraums.

Personensuchen zur parlamentarischen Tätigkeit umfassen standardmäßig die Plenarsitzungen beider Kammern. Mit
`include_related_activity` werden zusätzlich Ausschussmitgliedschaften, Sitzungstermine, veröffentlichte
Tagesordnungen und der Person durch den offiziellen Personenfilter zugeordnete formelle Akten berücksichtigt.
Ausschussmitgliedschaft und Sitzungseinträge belegen weder eine Teilnahme noch einen individuellen Redebeitrag.
Zuordnungen formeller Akten belegen weder Urheberschaft noch eine Rede.

Beitragssuchen können mit `start_time` und `end_time` auf eine Tageszeit begrenzt werden. Setze `search_transcripts`,
um passende Passagen in verknüpften Protokollen zu suchen. Dafür ist eine sprechende Person oder ein Zeitraum
erforderlich; durchsucht werden höchstens 400 Passagen. Eine Rede, die später fortgesetzt wird, hat mehrere
Protokollteile, und die Suche liest jeden Teil. Setze `context_minutes`, um nahe aufgezeichnete Beiträge
einzubeziehen. Wenn die Sitzungsdaten es ermöglichen, enthalten Wortmeldungen zur Geschäftsordnung die sprechende
Person und einen offiziellen Videolink.

Die Protokollsuche ist eine Ergänzung: Nicht verfügbare Protokollseiten setzen `transcriptSearchStatus` auf
`"partial"` und erscheinen in `transcriptSearchFailures`. Bei Überschreitung der Passagengrenze meldet
`transcriptSearchStatus` den Wert `"skipped_limit"`. In beiden Fällen bleiben passende strukturierte
Sitzungsdatensätze in den Ergebnissen.

### Übersicht und Ausschüsse

`get_parliament_overview` liest die Terminliste der Website (Filterliste 600) und lässt Führungen sowie Besuche bei
Sitzungen weg, sofern du nicht danach fragst. Das Werkzeug ergänzt endende Begutachtungsfristen, neue
Regierungsvorlagen und Ministerialentwürfe, Presseaussendungen des Zeitraums sowie die Wochenvorschau
„Die Parlamentswoche“. Fällt eine dieser Quellen aus, gibt das Werkzeug die übrigen Teile zurück und listet den
Ausfall in `warnings`.

Ausschusssitzungen sind nicht öffentlich. Daher sind Presseaussendungen (Parlamentskorrespondenz) oft die einzigen
öffentlichen Berichte über eine Sitzung. `get_parliament_committee` liest die Ausschussseite: Beschlüsse zu
erledigten Punkten, Sitzungstermine und Berichte an das Plenum. Der Beschluss eines Ausschusses zu einem Bericht
ist ein Schritt in dessen Aktenverlauf. Daher liest das Werkzeug für angezeigte Sitzungen auch diese Akten. Offene
Punkte umfassen Anträge, die der Ausschuss vertagt hat. Mit einem Sitzungsdatum verwendet das Werkzeug den Ausschuss
der Gesetzgebungsperiode dieses Datums.

### Geschichte und Akten

`get_parliament_history` liest die Liste der Präsidentinnen und Präsidenten des Nationalrats seit 1920 (`WFW_003`),
die Liste der Präsidentinnen und Präsidenten des Bundesrats (Filterliste 10401) und die Mitglieder der
Bundesregierungen seit 1918 (Filterliste 1717). Eine Bundesregierung endet, wenn die nächste beginnt. Sind zuvor
alle Regierungsmitglieder ausgeschieden, wie im März 1938, endet sie am letzten Amtstag ihrer Mitglieder. Die
Parteidaten der Regierungsliste sind ab Mitte der 1990er-Jahre größtenteils vollständig und davor teilweise oder
gar nicht vorhanden. Die Liste enthält keinen Leiter der Staatskanzlei für 1918–1920 und 1945. Ein Regierungsname
wie „Kurz I“ wählt eine Bundesregierung aus; ein Name wie „Kurz“ listet die Regierungen und die Funktionen der
Person auf. Eine Anfrage wie „Finanzminister“ listet die Ministerinnen und Minister des Ressorts ohne
Staatssekretärinnen und Staatssekretäre auf. Die Gesetzgebungsperioden stammen aus den Sitzungen im
Protokollindex (Filterliste 211).

Für Sitzungsdatensätze liest das Werkzeug die Einträge einer Gesetzgebungsperiode (standardmäßig der aktuellen) oder
eines Zeitraums von bis zu 366 Tagen (standardmäßig das Jahr vor dem Enddatum). Die Zeitachse eines Datensatzes
enthält Eröffnung, Ende, Unterbrechungen und Fortsetzungen einer Sitzung ab der XXVII. Gesetzgebungsperiode
(Oktober 2019). Die Dauer ist die Sitzungszeit ohne Unterbrechungen. Manche Sitzungen, etwa Budget-Sitzungen,
werden an den folgenden Tagen fortgesetzt. Eine erste Suche über eine ganze Gesetzgebungsperiode liest bis zu etwa
300 Datensätze und kann eine halbe Minute dauern.

Die Bereichssprecherinnen und Bereichssprecher stammen aus der von den Klubs gemeldeten Liste (Filterliste 403).

### Untersuchungsausschüsse

`get_parliament_investigative_committee` findet Untersuchungsausschüsse in der Ausschussliste (Filterliste 2008) und
liest die jeweilige Ausschussseite. Die befragten Personen stammen aus der Liste der Aussendungen auf der Seite:
Jedes veröffentlichte Befragungsprotokoll ist eine Aussendung, in der eine Person genannt wird. Das Werkzeug zeigt
das Veröffentlichungsdatum des Protokolls an. Die Parlamentsdaten enthalten kein eigenes Feld für das Datum der
Befragung. Befragungen ohne veröffentlichtes Protokoll erscheinen nicht. Die Suche nach Zitaten verwendet die
Website-Suche für den Dokumenttyp `KOMMUSA` ab Beginn des Ausschusses bis 90 Tage nach seinem Ende. Sie behält nur
Dokumente des Ausschusses: Die Aktennummer im Dokumentpfad identifiziert den Ausschuss. Gibt es einen Treffer im
Befragungsprotokoll eines Akts, zeigt das Werkzeug die Aussendung desselben Akts nicht noch einmal an. Bei älteren
Ausschüssen ist das Befragungsprotokoll Teil der Aussendung.

### Fachinformationen

`search_parliament_expert_information` liest mit serverseitigen Filtern nach Typ und Datum die Liste der
Fachpublikationen (Filterliste 616) sowie die Liste des Rechtsmonitorings (Filterliste 614). Rechnungshofberichte
stammen aus der Aktenliste (Filterliste 101, Dokumenttyp `BRH`). Für die gefundenen Berichte liest das Werkzeug die
Akten, um den Stand der Behandlung im Ausschuss zu ermitteln. Mit Datumsangaben und ohne Gesetzgebungsperiode findet
das Werkzeug die Berichte aller Perioden. Um den Inhalt dieser Veröffentlichungen zu durchsuchen, verwende
`search_parliament_website` mit der Kategorie `expert_information`.

### Abstimmungen und Beschlüsse

`search_parliament_votes` liest die Beschlüsse in den Akten jeder Sitzung. Sie enthalten Plenarbeschlüsse und
Ausschussbeschlüsse zu Tagesordnungspunkten, jeweils mit den dafür und dagegen stimmenden Klubs. Hat eine zweite
Lesung dasselbe Ergebnis wie eine dritte Lesung, behält das Werkzeug nur die dritte Lesung eines Gesetzes. Ein
Beschluss ohne Gegenstimmen gilt als einstimmig. Ein einstimmiger Beschluss ohne Klubliste zählt für jeden Klub als
Zustimmung. Die Genehmigung eines Staatsvertrags und eine Kenntnisnahme gelten als angenommen, auch wenn das Ergebnis
in der nächsten Zeile des Akts steht. Ein angenommener Bericht, der einen Antrag ablehnt, bedeutet, dass der Antrag
gescheitert ist. Bei einer Sitzung des Bundesrats sind die Ausschussbeschlüsse jene der Ausschüsse des Bundesrats;
die frühere Ausschussphase im Nationalrat lässt das Werkzeug aus. Die Klubübereinstimmung zeigt für jedes Klubpaar
den Anteil der Beschlüsse, bei denen beide gleich abgestimmt haben. Vertagte Anträge stammen aus der Website-Suche
nach Aktenseiten mit dem Wort „vertagt“ und aus der Antragsliste (Filterliste 101), die den einbringenden Klub
enthält. Namentliche Abstimmungen stammen aus Protokollpassagen, in denen sie erwähnt werden.

### Schriftliche Anfragen

`search_parliament_inquiries` liest die Anfragenliste des Parlaments (Filterliste 101) mit einer Anfrage. Jeder
Eintrag zeigt, ob die Anfrage beantwortet wurde und durch welche Antwort oder bis wann die Antwort fällig ist.
Ministerinnen und Minister müssen innerhalb von zwei Monaten antworten. Eine offene Anfrage nach Ablauf dieser
Frist gilt daher als überfällig. Dringliche Anfragen werden in der Sitzung mündlich beantwortet und gelten nie als
überfällig. Die Beantwortungsquote zählt nur fällige Anfragen: beantwortete Anfragen geteilt durch beantwortete und
überfällige Anfragen. Der Server ermittelt den Adressaten anhand der Liste aller Mitglieder der Bundesregierungen seit 1918
(Filterliste 1717) und des Datums der Anfrage. Der Adressatenfilter wählt Funktionen aus, deren Bezeichnung die
Suchbegriffe enthält, etwa „Inneres“ für die Innenministerin oder den Innenminister. Er findet Anfragen an die
Person, die das Amt zum jeweiligen Anfragezeitpunkt innehatte, nicht andere Anfragen an dieselbe Person. Anfragen
des Typs JPR richten sich an die Präsidentin oder den Präsidenten des Nationalrats oder an einen
Ausschussvorsitz. Die Antwortdauer ergibt sich aus den Antwortdaten.

### Begutachtungsverfahren und Stellungnahmen

`search_parliament_consultations` liest die Liste der Ministerialentwürfe in Begutachtung (Filterliste 143). Das
Ende der Begutachtungsfrist ist ein Schritt im Akt jedes Entwurfs. Daher liest das Werkzeug die Akten der passenden
Entwürfe. Mit Datumsangaben und ohne Gesetzgebungsperiode liest das Werkzeug die Perioden der Daten und der 180 Tage
davor, weil eine Begutachtungsfrist in der nächsten Gesetzgebungsperiode enden kann. Die Übersicht macht das ebenso
für ihren Zeitraum. `get_parliament_consultation_statements` liest alle Stellungnahmen zu einem Akt mit einer Anfrage
(Filterliste 142). Jede öffentliche Stellungnahme hat einen Link; nicht öffentliche Stellungnahmen haben keinen.
Stellungnahmen mit einem Datum nach Ende der Begutachtungsfrist gelten als verspätet. Das Werkzeug gibt die
vollständige Liste als Markdown-Tabelle in `displayMarkdown` zurück, damit der Assistent sie direkt im Chat anzeigen
kann.

### Bürgerinitiativen, Petitionen und Volksbegehren

Dieselbe Filterliste 143 enthält Bürgerinitiativen und Petitionen mit Online-Unterstützungen, der Anzahl der
Stellungnahmen und den Beteiligungen der letzten 30 Tage („Trend“). Unterstützungsdaten sind ab der XXIV.
Gesetzgebungsperiode verfügbar. `search_parliament_participation` liest zu den gefundenen Einträgen die Akten, um
Einbringer und Status abzurufen. Fällt ein Akt oder ein Volksbegehrensergebnis aus, bleibt der Eintrag ohne diese
Angaben im Ergebnis. `failedReads` gibt die Zahl der Fehler an. Auch die Anfragensuche und das Ausschusswerkzeug
melden ausgefallene Teile in `warnings`.

Volksbegehren stammen aus der Aktenliste (Filterliste 101). Die Parlamentsdaten enthalten kein Feld für die Zahl
der Eintragungen. Der offizielle Text jedes Volksbegehrens enthält das Ergebnis der Bundeswahlbehörde. Daher liest
das Werkzeug die Zeile für ganz Österreich mit Zahl der Wahlberechtigten, gültigen Eintragungen und Beteiligung.
Es übernimmt eine Zeile nur, wenn die Beteiligung mit den beiden Zahlen übereinstimmt. Bei Volksbegehren von vor
etwa 2003 liegt nur ein PDF-Text vor; ihre Eintragungen fehlen daher. Für eine Rangliste nach Eintragungen liest
das Werkzeug die Texte aller passenden Volksbegehren.

### Ordnungsrufe

Verwende `search_parliament_calls_to_order` für Fragen zu Ordnungsrufen. Das Werkzeug liest die Ordnungsrufakten des
Parlaments und benötigt daher für eine Suche über mehrere Jahre nur wenige Anfragen. Mit `recipient` oder
`presiding_officer` kannst du die Ergebnisse filtern. Das Feld `displayTable` enthält alle gefundenen Ordnungsrufe
als Markdown-Tabelle mit einer Zeile pro Mitglied und Sitzung. Die Zeilen sind nach Datum und Sitzungsnummer
aufsteigend sortiert. Jede Zeile zeigt die Zahl der Ordnungsrufe in dieser Sitzung, das Datum, die vorsitzende
Person, das verknüpfte Protokoll und die genauen Protokollpassagen. Doppelte Links erscheinen nur einmal; ein nicht
erreichbarer Link ist mit „(nicht erreichbar)“ markiert. Der Assistent kann die Tabelle direkt im Chat anzeigen.
Die Felder `byClub`, `byRecipient` und `byPresidingOfficer` zählen alle passenden Ordnungsrufe. Ist
`resultsTruncated` auf `true` gesetzt, umfasst die Tabelle nur die zurückgegebenen Ordnungsrufe. Das Ergebnis
enthält keine Links zu einzelnen Ordnungsrufakten.

Setze `wording_query`, um die Passage der vorsitzenden Person zum Ordnungsruf und die verknüpfte vorhergehende
Passage zu lesen. Die Antwort enthält dann Auszüge in `items`. Das Feld `wording.matchedIn` zeigt, in welchem
Auszug die Wendung vorkommt. Lies jeden Auszug, bevor du einen Ordnungsruf mit einer Wendung in Verbindung
bringst. Eine vorsitzende Person kann die Wendung erwähnen, ohne dass sie der Grund für den Ordnungsruf ist.
Außerdem kann sich eine Äußerung auf mehrere Ordnungsrufe beziehen. Ordnungsrufe mit unlesbaren Passagen stehen in
`callsToOrderWithUnreadableWording`. Sie belegen nicht, dass die Wendung nicht vorkam.

### Debatten, Redezeit und Reaktionen

Die Seite einer Sitzung in der Mediathek (`/aktuelles/mediathek/...`) enthält eine Zeitleiste mit der Startzeit
jeder Wortmeldung, einschließlich Wortmeldungen der vorsitzenden Person und Abstimmungen. Die Werkzeuge berechnen
die Redezeit von Beginn einer Wortmeldung bis zum Beginn der nächsten. Das ist ein Näherungswert, der
Unterbrechungen einschließt. Das Parlament veröffentlicht keine offizielle Dauer für jede Rede. Für Sitzungen der
aktuellen Gesetzgebungsperiode ist die Zeitleiste vollständig, für ältere Sitzungen teilweise oder gar nicht
verfügbar. Bei einer Rangliste nach Redezeit wird eine Sitzung nur berücksichtigt, wenn die Zeitleiste mindestens
80 % der Redebeiträge aus dem Sitzungsdatensatz enthält. Die Antwort listet ausgelassene Sitzungen auf.

`analyze_parliament_debate` liest das Protokoll jeder Rede und zählt Angaben in eckigen Klammern: Beifall („Beifall
bei der FPÖ“), Zwischenrufe („Zwischenruf des Abg. …“, „Abg. … [NEOS]: …“), Zurufe eines Klubs („Rufe bei der
SPÖ“) und Heiterkeit. In aktuellen Protokollen steht der Klub eines Mitglieds in eckigen Klammern. Eine Angabe kann
mehrere Klubs nennen; jeder genannte Klub wird einmal gezählt. Wortmeldungen der vorsitzenden Person und
verfahrensbezogene Wortmeldungen (etwa zur Geschäftsordnung, Ordnungsrufe, Mitteilungen und Berichte eines
Berichterstatters) zählen nicht als Reden. Der Titelfilter sucht zuerst nach einem Debattentitel, der genau
übereinstimmt, dann nach ganzen Wörtern und zuletzt nach Wortteilen. Ohne Titelfilter liest das Werkzeug höchstens
100 Protokolle und nennt die Zahl der nicht gelesenen Protokolle.

`search_parliament_special_debates` liest die besonderen Tätigkeiten aus jedem Sitzungsdatensatz. Thema und
beantragender Klub stammen aus der Beschreibung des Parlaments. Nennt die Beschreibung keinen Klub, bleibt das
Feld leer.

`get_parliament_term_history` verwendet die Website-Suche. Sie kann nicht nach Datum sortieren. Daher halbiert das
Werkzeug den Zeitraum ab dem frühesten Jahrzehnt mit Treffern, bis die frühesten Dokumente in einem Zeitraum von
höchstens 45 Tagen mit höchstens 50 Treffern liegen. Dann liest das Werkzeug alle Treffer dieses Zeitraums. Die
Suche findet Wortformen und den Text gescannter Dokumente, der Erkennungsfehler enthalten kann. Ein früher Treffer
belegt nicht, wer einen Begriff zuerst verwendet hat.

### Protokolle und Wortzählung

Die Suche nach Personenerwähnungen findet den Nachnamen in seiner Schreibweise einschließlich zusammengesetzter
Formen. „schwarz-blau“ gilt daher nicht als Erwähnung eines Mitglieds namens Schwarz. Ein Nachname mit Partikeln wie
„von Künsberg“ oder „Van der Bellen“ behält die Partikeln. Die Suche lässt die eigenen Reden der Person und die
Zwischenrufe in Klammern aus, weil diese Worte anderer Personen sind. Behandle den zurückgegebenen Text als Beleg,
den du prüfen musst. Er beweist weder, dass eine Wendung ein Spitzname ist, noch, dass die sprechende Person sie als
solchen gemeint hat. Die verfügbaren Ausschussdaten enthalten keine zuverlässigen Protokolle einzelner Wortmeldungen.
Deshalb umfassen Suchen nach Spitznamen und Namensnennungen nur Plenarprotokolle.

Die Wortzählung sucht ohne Beachtung der Groß- und Kleinschreibung nach ganzen Wörtern in den offiziellen
HTML-Protokollpassagen. Beide Suchen lesen nur die Worte der sprechenden Person: Die Passage beginnt nach der
Überschrift mit Funktion und Name und endet vor der Endzeit der Rede. Die Worte der Vorsitzführung nach der Rede, die
Seitenköpfe vollständiger Protokolle und zitierte Worte anderer Personen in den Anmerkungen in Klammern zählen nicht.
Eine Anmerkung kann Beifall und ein Zitat verbinden, etwa „(Beifall bei der FPÖ. – Abg. Wöginger [ÖVP]: …)“; dann
fällt nur das Zitat weg. In älteren vollständigen Protokollen kann der Link einer Rede auf das Ende des Abschnitts
davor zeigen. Dann liest der Server den folgenden Abschnitt mit der Rede.

Wortzählungen und Suchen nach Personenerwähnungen verwenden zuerst die Website-Suche, um Passagen mit dem Wort oder
Nachnamen zu finden. Die Website-Suche findet auch andere Wortformen und Teile zusammengesetzter Wörter. Sie findet
daher mehr Passagen als die Suche nach exakten Treffern. Bei einem Wort mit Bindestrich sucht sie den längsten Teil.
Der Server liest anschließend nur diese Passagen und gleicht den Text genau ab. Diese Vorauswahl gilt für Sitzungen
mit Dokumenten für einzelne Reden, die die Website-Suche zuverlässig indexiert. Vollständige Protokolle indexiert die
Website-Suche seitenweise und teils mit einem anderen Datum. Deshalb liest der Server bei solchen Sitzungen das ganze
Protokoll, also ein Dokument pro Sitzung. Wegen möglicher Verzögerungen im Suchindex liest er alle Passagen der
Sitzungen der letzten drei Tage. Fällt die Website-Suche aus, findet sie mehr als 3.000 Passagen oder kann sie den
Suchbegriff nicht zuverlässig suchen, liest der Server alle Passagen des Zeitraums. Das Feld `transcriptSelection`
zeigt die Methode an. Ein Vergleich mit einer vollständigen Suche ergab für Wortzählungen in 2016, 2021 und 2026
dieselben Ergebnisse; für Oktober und November 2026 las die Vorauswahl 2 statt 430 Passagen. Kann der Server eine
Sitzungsakte oder Passage nicht lesen, enthält das Ergebnis `complete: false` und die Fehler, und die Zählung enthält
diese Teile nicht.

### Links und Belege

Antworten zu Reden, Beiträgen und Ordnungsrufen prüfen, ob die zurückgegebenen Protokolllinks per HTTP erreichbar
sind. Antworten zu Ordnungsrufen prüfen zusätzlich die Protokollindizes der Sitzungen. Das Feld
`protocolLinkSummary` zeigt die Zahl geprüfter, erreichbarer und nicht erreichbarer Links. Das Feld
`unreachableProtocolLinks` listet jeden fehlgeschlagenen Link mit HTTP-Status oder Anfragefehler auf. Ein Eintrag
mit einem nicht erreichbaren Protokolllink hat außerdem ein Feld `protocolLinkCheck`. In der Tabelle der
Ordnungsrufe ist ein nicht erreichbarer Link mit „(nicht erreichbar)“ markiert. Fehlende Protokolllinks stehen in
`linkIssues`.

Der Server spielt Audio und Video nicht ab und analysiert sie nicht. Eine Video-URL verweist auf eine offizielle
Aufzeichnung, belegt aber nicht, dass diese angesehen wurde. Protokolltext kann die aufgezeichnete Wortwahl
belegen. Er bestätigt für sich allein weder Aussprache und Stimmlage noch Gesten oder Reaktionen des Publikums.
Antworten der Redensuche enthalten die Felder `evidenceBasis`, `transcriptTextReviewed` und `audioVideoReviewed`,
die zeigen, welche Quellen der Server geprüft hat. Die Redensuche meldet außerdem `speechEvidenceAudit` und
kennzeichnet jede Rede, deren offizieller Referenztitel den Hinweis `Rede von KI-basiertem Sprachmodell unterstützt`
enthält. Dieser Hinweis dokumentiert die Unterstützung durch ein KI-Modell; er belegt nicht, dass die Stimme in
der Aufzeichnung künstlich erzeugt wurde. Ein fehlender Hinweis beweist nicht, dass keine KI-Unterstützung
verwendet wurde.

### Gesetze und Bundesgesetzblatt

`get_parliament_law_status` liest den Akt des Gesetzes oder Antrags. Bei einem Ministerialentwurf folgt das
Werkzeug dem Link zur Regierungsvorlage; bei einem Ausschussbericht folgt es dem Link zum Hauptakt. Der Beschluss
des Nationalrats ist die Abstimmung in dritter Lesung. Das Werkzeug zählt Stellungnahmen zum Entwurf anhand der
Stellungnahmenliste.

Nach der Kundmachung nennt der Akt das Bundesgesetzblatt, und das Werkzeug liest diesen Eintrag über die
Open-Government-Data-Schnittstelle des RIS (Rechtsinformationssystem des Bundes). Andernfalls nennt jeder RIS-Eintrag
Gesetzgebungsperiode, Regierungsvorlage oder Antrag und Ausschussbericht. Nach dem Beschluss des Nationalrats
durchsucht das Werkzeug die Bundesgesetzblätter der folgenden 240 Tage und übernimmt den Eintrag, der den Akt nennt.
Genehmigt der Nationalrat einen Staatsvertrag, verfolgt das Werkzeug ihn ebenfalls bis zum Bundesgesetzblatt.
Scheitert ein Antrag, weil der Nationalrat einen ablehnenden Bericht annimmt, sucht das Werkzeug kein
Bundesgesetzblatt. Bei einer BGBl.-Nummer liest es den Eintrag und anschließend den darin genannten Akt. Das RIS
stellt das authentische Bundesgesetzblatt ab 2004 bereit. Manche Bundesgesetzblätter haben keinen Parlamentsakt, etwa
eine Entscheidung des Verfassungsgerichtshofs. Budgetgesetze haben keinen Beschluss des Bundesrats.

### Abstimmungen, Verfahren und weitere Datensätze

Suche für Abstimmungsergebnisse oder den Gesetzgebungsverlauf zuerst mit `search_parliament_open_data` nach einem
Akt. Übergib dann dessen offiziellen relativen Pfad an das passende Detailwerkzeug. Das Abstimmungswerkzeug gibt
nur Ergebnisse und Klubpositionen aus, die das Parlament veröffentlicht. Es leitet keine individuellen
Abstimmungszahlen ab.

Der Server begrenzt Antwortgrößen und Trefferzahlen. Ein Textwert in `query` bei `search_parliament_open_data`
filtert nur die von der API zurückgegebenen Zeilen und verkleinert nicht die API-Antwort. Verwende bei großen
Datensätzen die dokumentierten `filters`. Überschreitet eine API-Antwort die Größenbegrenzung, schränke die Suche
ein und versuche es erneut.

## Cache und Anfragelimits

Die Parlamentswebsite begrenzt Filterlisten- und Aktenanfragen eines Clients. Nach einer kurzen Folge von etwa
120 Anfragen beantwortet sie ungefähr 15 solcher Anfragen pro Sekunde. Mehr gleichzeitige Anfragen beschleunigen
eine Suche nicht. Protokolldokumente werden von der Website nicht verzögert. Der Server hält daher die Zahl
begrenzter Anfragen niedrig und bleibt unter dem Limit:

- Erfolgreiche Antworten werden im Arbeitsspeicher und auf dem Datenträger zwischengespeichert. Wiederholte oder
  überlappende Suchen verwenden den Cache auch nach einem Neustart.
- Bei Protokollsuchen werden Redepassagen nach Quelldokument gruppiert und jedes Dokument nur einmal gelesen.
- Abgelaufene Protokolldokumente fragt der Server erneut mit ihrem `ETag` ab. Hat sich ein Dokument nicht geändert,
  erhält der Server keinen neuen Inhalt.
- Protokolllinkprüfungen verwenden den Cache. Ein kürzlich gelesenes Protokolldokument gilt als erreichbar.
- Ein clientseitiges Anfragelimit erlaubt zunächst eine Folge von 100 Filterlisten- und Aktenanfragen und danach
  14 solcher Anfragen pro Sekunde. Protokolldokumente und Linkprüfungen fallen nicht unter dieses Limit.
- Scheitert eine Anfrage aus einem vorübergehenden Grund, sendet der Server sie bis zu zweimal erneut, nach etwa 0,5
  und 1,5 Sekunden. Vorübergehende Gründe sind ein Verbindungsabbruch und HTTP 408, 429, 500, 502, 503 und 504.
  Verlangt die Website mit `Retry-After` eine Wartezeit, wartet der Server bis zu 10 Sekunden. Andere Fehler,
  Zeitüberschreitungen und abgebrochene Werkzeugaufrufe beenden die Anfrage sofort.
- Jede Anfrage kennzeichnet den Server mit dem User-Agent `austrian-parliament-open-data-mcp/<version>` und der Projekt-URL.

Die Cache-Dauer hängt vom Datum der Daten ab:

| Daten                                   | Cache-Dauer                      |
| --------------------------------------- | -------------------------------- |
| Heute oder gestern, an einem Plenartag  | 1 Minute                         |
| Heute oder gestern, an anderen Tagen    | 5 Minuten                        |
| Höchstens 14 Tage alt                   | 30 Minuten                       |
| Höchstens 90 Tage alt                   | 6 Stunden                        |
| Höchstens ein Jahr alt                  | 1 Tag                            |
| Älter als ein Jahr                      | 7 Tage                           |
| Datumslose Listen, an einem Plenartag   | 1 Minute                         |
| Datumslose Listen, an anderen Tagen     | 10 Minuten                       |
| Personen, Personenseiten und Ausschüsse | 12 Stunden                       |
| RIS-Suchen im Bundesgesetzblatt         | 1 Tag; ohne Treffer 30 Minuten   |
| Fehlgeschlagene Protokolllinkprüfungen  | 1 Minute, nur im Arbeitsspeicher |

Ein Plenartag ist ein Tag mit einer Sitzung des Nationalrats oder Bundesrats, die der Server in den offiziellen
Sitzungslisten gefunden hat. Auch der Tag nach einer Sitzung gilt als Plenartag. Fehlgeschlagene Anfragen werden
nicht zwischengespeichert.

Der Datenträgercache liegt unter `~/.cache/austrian-parliament-open-data-mcp` oder bei gesetztem `XDG_CACHE_HOME` unter
`$XDG_CACHE_HOME/austrian-parliament-open-data-mcp`. Der Server entfernt Dateien, die älter als acht Tage sind. Überschreitet
der Cache seine Größenbegrenzung, entfernt der Server die ältesten Dateien. Mit diesen Umgebungsvariablen kannst du
das Verhalten ändern:

| Variable                             | Wirkung                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `PARLIAMENT_MCP_CACHE_DIR`           | Legt das Cache-Verzeichnis fest.                                                                            |
| `PARLIAMENT_MCP_DISK_CACHE`          | Mit `off` wird der Datenträgercache deaktiviert. Der Cache im Arbeitsspeicher bleibt aktiv.                 |
| `PARLIAMENT_MCP_CACHE_MAX_MB`        | Legt die Größenbegrenzung des Datenträgercaches fest. Standard: 512 MB.                                     |
| `PARLIAMENT_MCP_REQUESTS_PER_SECOND` | Legt das clientseitige Limit für Filterlisten- und Aktenanfragen fest. Standard: 14. `0` deaktiviert es.    |
| `PARLIAMENT_MCP_APP_VIEW`            | Mit `off` wird die Tabellenansicht (MCP App) deaktiviert. Die Ergebnisse enthalten dann immer das Markdown. |

Lange Suchen senden MCP-Fortschrittsmeldungen, wenn der Client ein Fortschrittstoken bereitstellt. Bricht der
Client einen Werkzeugaufruf ab, beendet der Server offene Anfragen. Werkzeugantworten verwenden kompaktes JSON,
damit sie klein bleiben.

## Datenquellen, Lizenz und Nutzungsbedingungen

Die Daten stammen vom österreichischen Parlament (Parlamentsdirektion). Das Parlament veröffentlicht seine
[offenen Daten](https://www.parlament.gv.at/recherchieren/open-data/index.html) unter der Lizenz
[Creative Commons Namensnennung 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
Wenn du Daten aus diesem Server weiterverwendest, nenne die Quelle, zum Beispiel „Quelle: Parlament Österreich,
CC BY 4.0“, und halte dich an die
[Lizenz- und Nutzungsbedingungen](https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/index.html).

Der Server liest folgende Quellen auf `www.parlament.gv.at`:

| Quelle                                                | Verwendung                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------ |
| Open-Data-Filter-API (`/Filter/api/filter/data/{id}`) | Datensätze zu Protokollen, Verfahren, Personen und Ausschüssen     |
| JSON-Detailseiten (`?json=TRUE`)                      | Sitzungs-, Personen-, Ausschuss- und Aktendetails                  |
| Stenografische Protokolle (`/dokument/...`)           | Protokolltext und Linkprüfungen                                    |
| Plenarsitzungsliste (`listeId=11070`)                 | Aktuelle Sitzungen, bevor sie im Protokollindex erscheinen         |
| Redenliste einer Personenseite (Filterliste 251)      | Reden einer Person zur Sitzungsauswahl und zum Abgleich            |
| Beteiligung (Filterlisten 143, 142)                   | Entwürfe in Begutachtung, Stellungnahmen, Initiativen, Petitionen  |
| Volksbegehren (Filterliste 101, offizielle Texte)     | Volksbegehren und Ergebnis der Wahlbehörde                         |
| Mitgliederlisten (`WFW_002`, `WFW_005`)               | Aktuelle Mitglieder von Nationalrat und Bundesrat                  |
| Präsidiumsliste (Filterliste 402)                     | Präsidentinnen, Präsidenten und Stellvertretungen beider Kammern   |
| Regierungsmitglieder (Filterliste 1717)               | Ministerinnen, Minister und Staatssekretäre seit 1918              |
| Termine (Filterliste 600) und Ausschüsse (Liste 2008) | Sitzungen, Ausschusssitzungen, Veranstaltungen und Ausschussseiten |
| Mediathekseiten (`/aktuelles/mediathek/...`)          | Zeitleiste einer Sitzung mit den Startzeiten der Wortmeldungen     |
| Fachpublikationen (Filterlisten 616, 614)             | Budgetdienst, Wissenschaftlicher Dienst und Rechtsmonitoring       |
| Präsidenten (`WFW_003`, Filterliste 10401)            | Präsidentinnen und Präsidenten beider Kammern seit 1920            |
| Bereichssprecher (Filterliste 403)                    | Von den Klubs gemeldete Sprecherinnen und Sprecher je Bereich      |
| Personenlisten (Filterlisten 25, 250)                 | Tätigkeiten und Ausschussmitgliedschaften einer Person             |
| Erklärungen (`/person/unvtrans/...`)                  | Positionen, Tätigkeiten und Einkommenskategorien aller Mitglieder  |
| Website-Suche (`/Filter/api/filterform/vts/data`)     | Volltextsuche in Website-Seiten und Protokollpassagen              |

Für das Bundesgesetzblatt liest der Server außerdem die Open-Government-Data-Schnittstelle des RIS
(`data.bka.gv.at/ris/api/v2.6`, Anwendung `BgblAuth`). Das Bundeskanzleramt veröffentlicht die RIS-Daten unter
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Nenne die Quelle, zum Beispiel „Quelle: RIS,
Bundeskanzleramt, CC BY 4.0“.

Das Parlament kennzeichnet die Datensätze seines Open-Data-Angebots. Für nicht als offene Daten gekennzeichnete
Daten gelten die allgemeinen Nutzungsbedingungen der Parlamentswebsite. Die Projektlizenz gilt nur für den Code,
nicht für die Daten.

## Entwicklung

```sh
npm ci              # Abhängigkeiten installieren und Projekt erstellen
npm run dev         # Server aus den TypeScript-Quellen starten
npm run check       # Linting, Markdown-Linting, Formatprüfung, Typprüfung und Tests
npm run test:live   # Live-Schnittstellen der Parlamentswebsite und des RIS prüfen
npm run build       # nach dist/ kompilieren
npm run format      # alle Dateien formatieren
```

Das Projekt hat folgende Verzeichnisstruktur:

| Verzeichnis         | Inhalt                                                                            |
| ------------------- | --------------------------------------------------------------------------------- |
| `src/api/`          | HTTP-Zugriff, Cache, Anfragelimit und Anfragekontext                              |
| `src/domain/`       | Logik zum Parsen und Suchen von Sitzungen, Reden, Protokollen und Akten           |
| `src/presentation/` | Markdown-Tabellen und die Tabellenansicht (MCP App) für den Chat                  |
| `src/shared/`       | Konstanten, Datumsverarbeitung, Linkprüfungen und allgemeine Hilfen               |
| `src/tools/`        | Je eine Datei pro MCP-Werkzeug sowie `index.ts` zur Registrierung aller Werkzeuge |
| `tests/`            | Unit- und Werkzeugtests mit einer simulierten Parlaments-API                      |
| `tests/live/`       | Live-Prüfungen mit echten Anfragen an die Parlamentswebsite und das RIS           |

Die Tests in `tests/` senden keine Anfragen an die Parlamentswebsite. Die Live-Prüfungen in `tests/live/` senden etwa
50 Anfragen und verwenden historische Daten, die sich nicht ändern. Sie zeigen, wenn die Website eine Schnittstelle
ändert, die der Server liest. Der Workflow `.github/workflows/live-check.yml` führt sie jeden Montag und auf Anforderung
aus, aber nicht für Pull Requests. GitHub deaktiviert zeitgesteuerte Workflows in öffentlichen Repositorys nach 60 Tagen
ohne Aktivität. Verwende [Conventional Commits](https://www.conventionalcommits.org/) für Commit-Nachrichten.

## Sicherheit

Der Server liest nur von `https://www.parlament.gv.at` und der RIS-Schnittstelle `https://data.bka.gv.at`. Einer
Weiterleitung folgt er nur zu diesen Hosts. Informationen zum Melden einer Sicherheitslücke findest du in
[SECURITY.md](SECURITY.md).

## Lizenz

Der Code steht unter der [MIT-Lizenz](LICENSE). Für die vom Server gelesenen Daten gelten die Lizenz und
Nutzungsbedingungen des österreichischen Parlaments. Weitere Informationen findest du unter
[Datenquellen, Lizenz und Nutzungsbedingungen](#datenquellen-lizenz-und-nutzungsbedingungen).
