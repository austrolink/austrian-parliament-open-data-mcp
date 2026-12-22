# Changelog

All notable changes to this project are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Requests that fail for a temporary reason (a lost connection or HTTP 408, 429, 500, 502, 503, or 504) are sent again
  up to two times with a growing wait. The server follows a `Retry-After` header of up to 10 seconds.
- Live checks (`npm run test:live`) that send real requests to each interface of the Parliament website and the RIS,
  and a workflow that runs them every Monday.
- A table view (MCP App) for the 16 tools with Markdown tables. Clients with MCP Apps, such as Visual Studio Code,
  show the table at once in the chat, with a filter and sorting. The assistant then does not copy the table into its
  answer, and long tables reach the model without links. `PARLIAMENT_MCP_APP_VIEW=off` disables the view.

### Changed

- Each tool description starts with when to use the tool, so that assistants pick the right tool faster.
- Website search snippets leave out page controls, such as the export buttons, and parts that only repeat the
  title. Contribution results contain `nearbyContributions` only when `context_minutes` is set.

### Fixed

- The table of the most-supported statements uses the `sender` and `public_only` filters of the statement list.
- Word counts, person mentions, and debate reactions read only the words of the speaker: not the presiding officer
  after the speech, the page headers, or the quoted words of other persons, also when a note combines applause and a
  quote. Older full protocols no longer give the presiding officer's words instead of the speech.
- Person mentions leave out the person's own speeches, match the case of the surname, and keep particles such as
  "von". Hyphenated names and words, such as "Pracher-Hilander", are found again.
- The website-search preselection no longer skips full protocols that the search does not find, and a failed record
  or passage no longer fails a whole word count; the result reports it.
- The law status includes the National Council's approval of state treaties, and a motion that failed with a report
  that rejects it no longer counts as passed. Decision results on the next line of a record are read. The law status
  reads the gazette that the record names with one RIS request.
- The party counts of decisions include unanimous decisions without a party list, and Federal Council sittings no
  longer show the committee votes of the National Council.
- Speeches from the government bench no longer count as member speeches in word counts, and the speaker ranking by
  speeches counts members of the government without a club, as the ranking by speaking time does.
- The speech search finds the calls to order and other events of a person by the person's link, also when the search
  name has a title, and "Hammer" no longer finds "Hammerl". The transcript search of contributions reads every part of
  a continued speech.
- Dates without a legislative period no longer limit consultations, the overview, Court of Audit reports, and
  committee meetings to the current period. The tools use the periods of the dates.
- The answer rate of inquiries counts only inquiries that are due, not open inquiries before their deadline.
- A failed list of answer dates, committee report, or popular-initiative result no longer disappears without notice:
  the tools report it in `warnings`. The participation search reports the number of failures in `failedReads`
  instead of `failedRecords`.
- The Open Data record datasets, such as `government_bills` or `petitions`, send the record type of their catalog
  page. Before, they returned the records of all types.
- The term history finds the earliest document also when its period has more than 50 hits. It starts the search in
  the earliest decade with hits, which saves requests.

### Security

- Requests follow redirects only to the Parliament website and the RIS interface, and paths from Parliament data
  cannot lead to other hosts.

## [1.0.0] - 2026-11-04

### Added

- MCP server with read-only tools for the Austrian Parliament: website search, Open Data search, protocols, speeches,
  person mentions, contributions, calls to order, word counts, speaker rankings, agendas, vote results, legislative
  processes, people, and detail records.
- Website search tool for records, consultations, statements, transcript passages, and press releases, with filters
  for category, document type, and topic.
- Tools for review procedures on ministerial drafts and for all statements on a record, with a Markdown table to show
  in the chat.
- Server instructions that ask the client to show result tables directly in the chat.
- Federal Council support for word counts and speaker rankings (`rank_parliament_speakers`), and a composition tool for
  the National Council, the Federal Council, and the Federal Assembly.
- Federal Assembly (Bundesversammlung) sessions in protocol and agenda searches.
- Search for written inquiries and their answers, with overdue inquiries, answer rates, and answer days per addressee.
  The addressee filter finds the holder of a role on the date of each inquiry.
- Vote analysis: plenary and committee decisions with party positions, party agreement, postponed motions, and
  roll-call votes.
- Overview of a week (sittings, committee meetings, events, review periods, new bills, press releases) and a committee
  tool with meetings, decisions, press releases, and pending items.
- Person profiles with biography, mandates, committees, speeches, activities, and declarations, and a search of the
  declared positions and income categories of all members. Names that match more than one person prefer whole words.
- Law status from the ministerial draft to the Federal Law Gazette, with the gazette entry from the RIS, durations,
  and implemented EU law. The consultation search filters by topic and ministry code.
- Citizens' initiatives and petitions with supports, trend, sponsor, and status; popular initiatives with entries and
  turnout from the official text. The statement list shows the statements with the most supports.
- Debate analysis with approximate speaking time, applause by club, interjections, and laughter; turns of the
  presiding officer and procedural turns count separately; a speaker ranking by speaking time; special debates
  (current hours, question times, urgent inquiries); and the earliest use of a term.
- Investigative committees with subject, chair, sittings, persons questioned, reports, press releases, and a quote
  search in the hearing protocols.
- Expert information: publications of the Budget Office, the Research Service, and the legal monitoring, and the
  reports of the Court of Audit with their status in Parliament.
- History and records: presidents of both chambers since 1920, federal governments since 1918 and the holders of a
  ministry, legislative periods, and sitting records with the time in session. The composition tool lists the area
  spokespersons of the clubs.
- Prompts (slash commands) for a week briefing, a law, a person dossier, a vote analysis, calls to order, and the
  statements on a draft, with completion of person names. Resources for document types, the seven glossaries and
  their terms, committees, and legislative periods. When a name matches more than one person, the server asks the
  user with an MCP elicitation form, if the client supports forms.
- The overview, the person profile, and the participation search return the available parts when one source fails,
  and list the failures in `warnings`.
- Speech and contribution searches load only the person's sittings when earlier searches used the request burst.
- Word counts and person-mention searches use the website search to select the transcript passages that they read.
  If the website search is not available, they read every passage.
- Calls-to-order search with counts by club, recipient, and presiding officer, a Markdown table with one row for each
  member and session (including the presiding officer and protocol links), and an optional wording check.
- Comparison of speech search results with the official speech list of the person.
- Memory and disk cache with lifetimes that depend on the age of the data and on plenary days.
- Client-side rate limit for filter lists and record pages, user agent, MCP progress notifications, and cancellation
  of open requests. Transcript documents and link checks are not rate-limited, because the website does not delay
  them.
- Reachability checks for transcript links in speech, contribution, and call-to-order results.

[Unreleased]: https://github.com/austrolink/austrian-parliament-open-data-mcp/compare/v1.0.0...main
[1.0.0]: https://github.com/austrolink/austrian-parliament-open-data-mcp/releases/tag/v1.0.0
