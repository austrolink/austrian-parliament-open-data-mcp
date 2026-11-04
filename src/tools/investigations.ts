import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { addDays, viennaDate } from "../api/cache.js";
import type {
  InvestigationPage,
  InvestigativeCommittee,
} from "../domain/investigations.js";
import {
  getInvestigationPage,
  getInvestigativeCommittees,
  matchInvestigativeCommittees,
} from "../domain/investigations.js";
import { searchWebsiteCompletely } from "../domain/site-search.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

const MAX_QUOTE_HITS = 10;
const MAX_QUOTE_SEARCH_HITS = 2000;
/** The committee publishes the last protocols some weeks after its end. */
const PUBLICATION_DAYS = 90;

function committeeRows(committees: InvestigativeCommittee[]): string[][] {
  return committees.map((committee) => [
    markdownLink(
      committee.name,
      `https://www.parlament.gv.at${committee.path}`,
    ),
    committee.legislativePeriod ?? "–",
    formatDisplayDate(committee.established),
    committee.active ? "aktiv" : formatDisplayDate(committee.ended),
  ]);
}

export function registerInvestigationsTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_investigative_committee",
    {
      title: "Get an investigative committee",
      description:
        "Get an investigative committee (Untersuchungsausschuss) of the National Council by name words, for example " +
        "Pilnacek, COFAG, or Ibiza: subject, chair, sittings, the persons questioned (Auskunftspersonen) with the " +
        "published protocols, and press releases. Set quote to find a phrase in the hearing protocols of the " +
        "committee. Without a name, the tool lists all investigative committees and shows the active one. Show " +
        "displayMarkdown directly in the chat answer.",
      inputSchema: {
        committee: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Name words, for example Pilnacek."),
        person: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Words in the name of a person questioned."),
        quote: z
          .string()
          .min(3)
          .max(200)
          .optional()
          .describe("Phrase to find in the hearing protocols."),
        max_hearings: z.number().int().min(0).max(80).default(15),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ committee, person, quote, max_hearings }) => {
      const committees = await getInvestigativeCommittees();
      const candidates =
        committee === undefined
          ? committees.filter((entry) => entry.active)
          : matchInvestigativeCommittees(committees, committee);
      const selected = candidates[0];
      if (committee !== undefined && selected === undefined) {
        throw new Error(
          `No investigative committee matches "${committee}". Committees: ${committees
            .map((entry) => `${entry.name} (${entry.legislativePeriod ?? "?"})`)
            .join("; ")}.`,
        );
      }

      const lines: string[] = [];
      let page: InvestigationPage | undefined;
      let quoteHits: Array<Record<string, unknown>> | undefined;
      let quoteSearch: { total: number; complete: boolean } | undefined;
      if (selected !== undefined) {
        const today = viennaDate();
        page = await getInvestigationPage(
          selected.path,
          selected.active ? today : (selected.ended ?? today),
        );
        const personTerms =
          person === undefined
            ? []
            : normalizeSearchText(person).split(/\s+/u).filter(Boolean);
        const hearings = page.hearings.filter((hearing) =>
          personTerms.every((term) =>
            normalizeSearchText(hearing.person).includes(term),
          ),
        );
        if (quote !== undefined) {
          // Hearing protocols are attachments of the committee's communiqués.
          const records = new Set(
            page.hearings.flatMap((hearing) =>
              hearing.record === undefined ? [] : [hearing.record],
            ),
          );
          const result = await searchWebsiteCompletely(
            {
              query: quote,
              match: "phrase",
              documentTypes: ["KOMMUSA"],
              ...(selected.legislativePeriod === undefined
                ? {}
                : { legislativePeriod: selected.legislativePeriod }),
              ...(selected.established === undefined
                ? {}
                : { startDate: selected.established }),
              ...(selected.ended === undefined
                ? {}
                : { endDate: addDays(selected.ended, PUBLICATION_DAYS) }),
            },
            MAX_QUOTE_SEARCH_HITS,
          );
          const recordOf = (path: string | undefined) => {
            const number = /\/dokument\/[IVXLCDM]+\/KOMM\/(\d+)\//u.exec(
              path ?? "",
            )?.[1];
            return number === undefined ? undefined : `${number}/KOMM`;
          };
          const ofCommittee = result.hits.filter((hit) =>
            records.has(recordOf(hit.documentPath) ?? ""),
          );
          // Newer committees publish the protocol as its own document; then
          // the communiqué only names the person. Older communiqués contain
          // the protocol text.
          const withProtocol = new Set(
            ofCommittee
              .filter((hit) => /^Befragungsprotokoll/u.test(hit.title))
              .map((hit) => recordOf(hit.documentPath)),
          );
          const matching = ofCommittee.filter(
            (hit) =>
              /^Befragungsprotokoll/u.test(hit.title) ||
              !withProtocol.has(recordOf(hit.documentPath)),
          );
          quoteSearch = {
            total: matching.length,
            complete: result.complete,
          };
          quoteHits = matching.slice(0, MAX_QUOTE_HITS).map((hit) => ({
            date: hit.date,
            title: hit.title,
            url: hit.url,
            snippet: hit.snippet,
          }));
        }
        const past = page.sittings.filter((sitting) => sitting.date <= today);
        const next = page.sittings.find((sitting) => sitting.date > today);
        lines.push(
          `### ${markdownLink(page.title ?? selected.name, page.url)}`,
          "",
          [
            page.subject,
            selected.active
              ? "aktiv"
              : `beendet ${formatDisplayDate(selected.ended)}`,
          ]
            .filter(Boolean)
            .join(" · "),
          "",
          page.officers
            .map((officer) => `${officer.role}: ${officer.name}`)
            .join("; "),
          "",
          `Sitzungen: ${past.length}` +
            (past.at(-1) === undefined
              ? ""
              : `, letzte am ${formatDisplayDate(past.at(-1)?.date)}`) +
            (next === undefined
              ? ""
              : `, nächste am ${formatDisplayDate(next.date)}${next.agendaUrl === undefined ? "" : ` (${markdownLink("Tagesordnung", next.agendaUrl)})`}`) +
            ".",
        );
        if (max_hearings > 0 && hearings.length > 0) {
          lines.push(
            "",
            `#### Befragungen mit veröffentlichtem Protokoll (${hearings.length})`,
            "",
            markdownTable(
              ["Veröffentlicht", "Auskunftsperson", "Kommuniqué"],
              ["---", "---", "---"],
              hearings
                .slice(0, max_hearings)
                .map((hearing) => [
                  formatDisplayDate(hearing.published),
                  markdownCell(hearing.person),
                  markdownLink(hearing.record ?? "Protokoll", hearing.url),
                ]),
            ),
          );
        }
        if (quoteHits !== undefined) {
          lines.push(
            "",
            `#### Fundstellen „${markdownCell(quote ?? "")}“ (${quoteSearch?.total ?? quoteHits.length}${(quoteSearch?.total ?? 0) > quoteHits.length ? `, die ersten ${quoteHits.length}` : ""})`,
            "",
            quoteHits.length === 0
              ? "Keine Fundstellen in den Befragungsprotokollen dieses Ausschusses."
              : markdownTable(
                  ["Datum", "Protokoll", "Auszug"],
                  ["---", "---", "---"],
                  quoteHits.map((hit) => [
                    formatDisplayDate(hit.date),
                    markdownLink(String(hit.title), hit.url),
                    markdownCell(String(hit.snippet ?? "–")),
                  ]),
                ),
          );
        }
        const reports = page.otherDocuments.filter((document) =>
          /d\.B\./u.test(document.record ?? ""),
        );
        if (reports.length > 0) {
          lines.push(
            "",
            "#### Berichte",
            "",
            ...reports.map(
              (report) =>
                `- ${formatDisplayDate(report.date)}: ${markdownLink(`${report.title} (${report.record ?? ""})`, report.url)}`,
            ),
          );
        }
        if (page.pressReleases.length > 0) {
          lines.push(
            "",
            "#### Parlamentskorrespondenz",
            "",
            ...page.pressReleases
              .slice(0, 5)
              .map(
                (release) =>
                  `- ${formatDisplayDate(release.date)}: ${markdownLink(release.title, release.url)}`,
              ),
          );
        }
      }
      if (committee === undefined) {
        lines.push(
          "",
          "#### Alle Untersuchungsausschüsse",
          "",
          markdownTable(
            ["Untersuchungsausschuss", "GP", "Eingesetzt", "Beendet"],
            ["---", "---", "---", "---"],
            committeeRows(committees),
          ),
        );
      }

      return textResult({
        committees:
          committee === undefined
            ? committees.map((entry) => ({
                name: entry.name,
                legislativePeriod: entry.legislativePeriod,
                established: entry.established,
                ended: entry.ended,
                active: entry.active,
              }))
            : undefined,
        otherMatches:
          committee === undefined
            ? undefined
            : candidates.slice(1).map((entry) => entry.name),
        committee:
          page === undefined || selected === undefined
            ? undefined
            : {
                name: page.title ?? selected.name,
                url: page.url,
                subject: page.subject,
                established: selected.established,
                ended: selected.ended,
                active: selected.active,
                sittings: page.sittings.length,
                hearings: page.hearings.length,
              },
        quoteSearch,
        quoteHits: quoteHits?.map((hit) => ({
          date: hit.date,
          title: hit.title,
          url: hit.url,
        })),
        note:
          "The list shows the persons questioned whose protocol the committee has published, with the publication " +
          "date of the protocol. Hearings without a published protocol do not appear.",
        displayMarkdown: lines.join("\n").trim(),
      });
    },
  );
}
