import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  getColumnValueByFieldName,
  getJsonRecord,
  searchFilter,
} from "../api/parliament-api.js";
import { getSessionTargets } from "../domain/sessions.js";
import {
  searchWebsite,
  searchWebsiteCompletely,
} from "../domain/site-search.js";
import type { Decision } from "../domain/votes.js";
import { extractSessionDecisions, partyAgreement } from "../domain/votes.js";
import {
  END_DATE_TEXT,
  MAX_PROTOCOL_RESPONSE_BYTES,
  SESSION_DETAIL_CONCURRENCY,
  START_DATE_TEXT,
} from "../shared/constants.js";
import { apiDateRange, validateDateRange } from "../shared/dates.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  mapWithConcurrency,
  normalizeSearchText,
  stringArrayValue,
  stringValue,
  textResult,
} from "../shared/values.js";

function agendaNumber(value: string | undefined): number {
  return Number(/(\d+)/u.exec(value ?? "")?.[1] ?? 999);
}

function decisionsTable(decisions: Decision[]): string {
  return markdownTable(
    ["Datum", "TOP", "Gegenstand", "Entscheidung", "Dafür", "Dagegen"],
    ["---", "---", "---", "---", "---", "---"],
    decisions.map((entry) => [
      formatDisplayDate(entry.date),
      markdownCell(entry.agendaItem ?? "–"),
      markdownLink(
        [entry.title, entry.record && `(${entry.record})`]
          .filter(Boolean)
          .join(" "),
        entry.recordUrl,
      ),
      markdownLink(
        [entry.committee, entry.decision].filter(Boolean).join(": "),
        entry.protocolUrl,
      ),
      entry.inFavor.length > 0
        ? markdownCell(entry.inFavor.join(", "))
        : entry.unanimous
          ? "einstimmig"
          : "–",
      markdownCell(entry.against.join(", ") || "–"),
    ]),
  );
}

export function registerVotesTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_votes",
    {
      title: "Search votes and decisions",
      description:
        "Use for the decisions of the National Council or Federal Council over up to 366 days. kind=decisions " +
        "(default) lists plenary and committee decisions with outcome, the parties in favor and against, " +
        "counts per party, and how often each pair of parties voted alike; filter by title words or a party's " +
        "position. Federal Council decisions include objections (Einspruch). kind=postponed_motions lists " +
        "motions that a committee postponed (vertagt), by party. kind=roll_call lists roll-call votes " +
        "(namentliche Abstimmungen). Show displayTable in the chat answer.",
      inputSchema: {
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        kind: z
          .enum(["decisions", "postponed_motions", "roll_call"])
          .default("decisions"),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        stage: z.enum(["plenary", "committee", "all"]).default("plenary"),
        query: z
          .string()
          .min(2)
          .max(200)
          .optional()
          .describe("Words in the title or decision."),
        party: z
          .string()
          .min(2)
          .max(20)
          .optional()
          .describe("Party code, for example GRÜNE."),
        position: z
          .enum(["in_favor", "against"])
          .optional()
          .describe(
            "With party: keep decisions where the party voted this way.",
          ),
        max_results: z.number().int().min(1).max(100).default(30),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async (args) => {
      validateDateRange(args.start_date, args.end_date);
      if (args.kind === "postponed_motions") return postponedMotions(args);
      if (args.kind === "roll_call") return rollCalls(args);

      const targets = await getSessionTargets(
        args.start_date,
        args.end_date,
        args.chamber,
      );
      const perSession = await mapWithConcurrency(
        targets,
        SESSION_DETAIL_CONCURRENCY,
        async (target) =>
          extractSessionDecisions(
            await getJsonRecord(target.path, { referenceDate: target.date }),
            target,
          ),
        "Session records",
      );
      const terms =
        args.query === undefined
          ? []
          : normalizeSearchText(args.query).split(/\s+/u).filter(Boolean);
      const party = args.party?.toUpperCase();
      const decisions = perSession
        .flat()
        .filter(
          (entry) =>
            (args.stage === "all" || entry.stage === args.stage) &&
            terms.every((term) =>
              normalizeSearchText(
                `${entry.title ?? ""} ${entry.record ?? ""} ${entry.decision} ${entry.committee ?? ""}`,
              ).includes(term),
            ) &&
            (party === undefined ||
              args.position === undefined ||
              (args.position === "in_favor"
                ? entry.inFavor.includes(party) ||
                  (entry.unanimous && entry.inFavor.length === 0)
                : entry.against.includes(party))),
        )
        .sort(
          (left, right) =>
            String(left.date ?? "").localeCompare(String(right.date ?? "")) ||
            left.session.localeCompare(right.session) ||
            agendaNumber(left.agendaItem) - agendaNumber(right.agendaItem),
        );

      const byParty = new Map<string, { inFavor: number; against: number }>();
      const knownParties = [
        ...new Set(
          decisions.flatMap((entry) => [...entry.inFavor, ...entry.against]),
        ),
      ];
      for (const entry of decisions) {
        // A unanimous decision without a party list counts for each party.
        const inFavor =
          entry.unanimous &&
          entry.inFavor.length === 0 &&
          entry.against.length === 0
            ? knownParties
            : entry.inFavor;
        for (const name of inFavor) {
          const counts = byParty.get(name) ?? { inFavor: 0, against: 0 };
          counts.inFavor += 1;
          byParty.set(name, counts);
        }
        for (const name of entry.against) {
          const counts = byParty.get(name) ?? { inFavor: 0, against: 0 };
          counts.against += 1;
          byParty.set(name, counts);
        }
      }
      const returned = decisions.slice(-args.max_results);

      return textResult({
        source: "https://www.parlament.gv.at/recherchieren/plenarsitzungen/",
        period: { start: args.start_date, end: args.end_date },
        chamber: args.chamber,
        stage: args.stage,
        sessionsChecked: targets.length,
        decisions: decisions.length,
        unanimous: decisions.filter((entry) => entry.unanimous).length,
        reportsRejectingMotions: decisions.filter(
          (entry) => entry.rejectsMotion,
        ).length,
        byParty: [...byParty]
          .map(([name, counts]) => ({ party: name, ...counts }))
          .sort((left, right) =>
            left.party.localeCompare(right.party, "de-AT"),
          ),
        partyAgreement: partyAgreement(decisions).map((pair) => ({
          parties: pair.parties.join(" – "),
          agreement: `${pair.agreement} %`,
          decisions: pair.decisions,
        })),
        note: "Unanimous decisions count as agreement of all parties. A report that rejects a motion (ablehnender Ausschussbericht) means that the motion failed.",
        returned: returned.length,
        resultsTruncated: decisions.length > returned.length,
        displayTable: decisionsTable(returned),
      });
    },
  );
}

async function postponedMotions(args: {
  start_date: string;
  end_date: string;
  chamber: "national_council" | "federal_council";
  party?: string | undefined;
  query?: string | undefined;
  max_results: number;
}) {
  const [search, motions] = await Promise.all([
    searchWebsiteCompletely(
      {
        query: args.query === undefined ? "vertagt" : `vertagt ${args.query}`,
        categories: ["records"],
        documentTypes:
          args.chamber === "federal_council"
            ? ["A(E)-BR", "A-BR"]
            : ["A(E)", "A"],
        startDate: args.start_date,
        endDate: args.end_date,
      },
      3000,
    ),
    searchFilter(
      101,
      {
        DOKTYP:
          args.chamber === "federal_council"
            ? ["A(E)-BR", "A-BR"]
            : ["A(E)", "A"],
        DATUM_VON: apiDateRange(args.start_date, args.end_date),
      },
      MAX_PROTOCOL_RESPONSE_BYTES,
    ),
  ]);
  const partiesByPath = new Map<string, string[]>();
  const citationsByPath = new Map<string, string>();
  for (const row of motions.rows) {
    const path = stringValue(
      getColumnValueByFieldName(motions, row, "HIS_URL"),
    );
    if (path === undefined) continue;
    partiesByPath.set(
      path,
      stringArrayValue(getColumnValueByFieldName(motions, row, "FRAK_CODE")),
    );
    const citation = stringValue(
      getColumnValueByFieldName(motions, row, "ZITATION"),
    );
    if (citation !== undefined) citationsByPath.set(path, citation);
  }
  const party = args.party?.toUpperCase();
  const items = search.hits
    .map((hit) => {
      const path = new URL(hit.url).pathname;
      return {
        date: hit.date,
        title: hit.title,
        record: citationsByPath.get(path),
        parties: partiesByPath.get(path) ?? [],
        url: hit.url,
      };
    })
    .filter((item) => party === undefined || item.parties.includes(party))
    .sort((left, right) =>
      String(right.date ?? "").localeCompare(String(left.date ?? "")),
    );
  const byParty = new Map<string, number>();
  for (const item of items) {
    for (const name of item.parties) {
      byParty.set(name, (byParty.get(name) ?? 0) + 1);
    }
  }
  return textResult({
    source: "https://www.parlament.gv.at/recherchieren/gegenstaende/",
    period: { start: args.start_date, end: args.end_date },
    chamber: args.chamber,
    method:
      "Motions introduced in the period whose record page says that a committee postponed them (vertagt), found with the website search.",
    postponedMotions: items.length,
    motionsIntroduced: motions.count,
    byParty: [...byParty]
      .map(([name, count]) => ({ party: name, postponed: count }))
      .sort(
        (left, right) =>
          right.postponed - left.postponed ||
          left.party.localeCompare(right.party, "de-AT"),
      ),
    returned: Math.min(args.max_results, items.length),
    motions: items.slice(0, args.max_results),
  });
}

async function rollCalls(args: {
  start_date: string;
  end_date: string;
  chamber: "national_council" | "federal_council";
  max_results: number;
}) {
  const search = await searchWebsite(
    {
      query: "namentliche Abstimmung",
      match: "phrase",
      categories: ["protocols"],
      chamber: args.chamber,
      startDate: args.start_date,
      endDate: args.end_date,
    },
    1,
    Math.min(100, args.max_results),
  );
  return textResult({
    source: "https://www.parlament.gv.at/recherchieren/protokolle/",
    period: { start: args.start_date, end: args.end_date },
    chamber: args.chamber,
    rollCallPassages: search.total,
    note: "Each item is a protocol passage that mentions a roll-call vote; read it for the motion and the result.",
    items: search.hits.map((hit) => ({
      date: hit.date,
      title: hit.title,
      excerpt: hit.snippet,
      url: hit.url,
    })),
  });
}
