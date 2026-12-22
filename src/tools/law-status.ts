import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { viennaDate } from "../api/cache.js";
import type { GazetteEntry } from "../api/ris-api.js";
import { getGazetteEntry, parseGazetteNumber } from "../api/ris-api.js";
import {
  getConsultationRecord,
  getStatements,
  parseRecordReference,
} from "../domain/consultations.js";
import type { LawRecord, LawStep } from "../domain/law-status.js";
import {
  daysBetween,
  findGazetteEntry,
  gazetteRecordPath,
  getLawRecord,
} from "../domain/law-status.js";
import { currentLegislativePeriod } from "../domain/sessions.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { textResult } from "../shared/values.js";

const CHAMBER_NAMES = { NR: "Nationalrat", BR: "Bundesrat" } as const;

/** Accepts a record path, "625 d.B.", "121/ME", or "1007/A(E)", each with an optional "XXVIII. GP". */
export function parseLawReference(
  value: string,
  defaultPeriod: string,
): string | undefined {
  const trimmed = value.trim().replace(/\s+/gu, " ");
  const period = /\b([IVXLCDM]+)\.? ?GP\b/iu.exec(trimmed)?.[1]?.toUpperCase();
  const withoutPeriod = trimmed
    .replace(/[,(]? ?\b[IVXLCDM]+\.? ?GP\b\)?/iu, "")
    .trim();
  const legislativePeriod = period ?? defaultPeriod;
  const beilage = /^(\d{1,5}) ?d\. ?B\.?$/iu.exec(withoutPeriod)?.[1];
  if (beilage !== undefined) {
    return `/gegenstand/${legislativePeriod}/I/${Number(beilage)}`;
  }
  const citation = /^(\d{1,6}) ?\/ ?([A-Z]{1,8})(?: ?\([A-Z]\))?$/iu.exec(
    withoutPeriod,
  );
  if (citation?.[1] !== undefined && citation[2] !== undefined) {
    return `/gegenstand/${legislativePeriod}/${citation[2].toUpperCase()}/${Number(citation[1])}`;
  }
  return parseRecordReference(withoutPeriod, legislativePeriod)?.path;
}

function stepLabel(step: LawStep): string {
  const chamber =
    step.chamber === undefined ? undefined : CHAMBER_NAMES[step.chamber];
  switch (step.kind) {
    case "decision":
      return [chamber, step.citation].filter(Boolean).join(", ");
    case "committee_report":
      return `Bericht: ${step.text}`;
    default:
      return step.text;
  }
}

function stepDetails(step: LawStep): string {
  if (step.kind !== "decision") return "–";
  const positions =
    step.inFavor !== undefined && step.inFavor.length > 0
      ? `; dafür: ${step.inFavor.join(", ")}; dagegen: ${step.against?.join(", ") || "–"}`
      : step.unanimous === true
        ? "; einstimmig"
        : "";
  return [
    markdownCell(`${step.text}${positions}`),
    step.protocolUrl === undefined
      ? undefined
      : markdownLink("Protokoll", step.protocolUrl),
    step.decisionRecord === undefined
      ? undefined
      : `Gesetzesbeschluss ${markdownLink(step.decisionRecord, step.decisionRecordUrl)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function stepRow(step: LawStep): string[] {
  const label = stepLabel(step);
  const citation =
    step.citation !== undefined && step.kind !== "decision"
      ? markdownLink(step.citation, step.url)
      : undefined;
  return [
    formatDisplayDate(step.date),
    step.kind === "decision" || citation === undefined
      ? markdownLink(label, step.url)
      : `${markdownCell(label)} ${citation}`,
    stepDetails(step),
  ];
}

function gazetteStep(entry: GazetteEntry): LawStep {
  return {
    kind: "gazette",
    chamber: undefined,
    date: entry.issued,
    text: "Kundmachung im Bundesgesetzblatt",
    citation: entry.number,
    url: entry.url,
  };
}

function decision(
  record: LawRecord | undefined,
  chamber: "NR" | "BR",
): LawStep | undefined {
  return record?.steps.find(
    (step) => step.kind === "decision" && step.chamber === chamber,
  );
}

/** The statements on a draft; the count is optional for the law status. */
async function statementsOf(draft: LawRecord) {
  const reference = parseRecordReference(
    draft.path,
    draft.legislativePeriod ?? currentLegislativePeriod(),
  );
  if (reference === undefined) return undefined;
  try {
    return await getStatements(
      await getConsultationRecord(draft.path),
      reference,
    );
  } catch {
    return undefined;
  }
}

/**
 * The gazette of a law: the record names it after the publication, which
 * needs one RIS request. Otherwise the RIS issues after the decision.
 */
async function gazetteOf(
  record: LawRecord,
  decisionDate: string,
): Promise<GazetteEntry | undefined> {
  for (const number of record.gazetteNumbers) {
    const entry = await getGazetteEntry(number);
    if (entry !== undefined) return entry;
  }
  return findGazetteEntry(record, decisionDate);
}

export function registerLawStatusTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_law_status",
    {
      title: "Get the status of a law",
      description:
        "Follow a law from the ministerial draft and its review period to the government bill or motion, the " +
        "committee report, the decisions of the National Council and the Federal Council, and the publication in the " +
        "Federal Law Gazette (BGBl., from the RIS) with durations. Accepts a record path or citation (625 d.B., " +
        "121/ME, 1007/A) or a gazette number (BGBl. I Nr. 91/2026). To find a record by words, use " +
        "search_parliament_website first. Show displayMarkdown directly in the chat answer.",
      inputSchema: {
        record: z
          .string()
          .min(3)
          .max(120)
          .optional()
          .describe("Record path or citation, for example 625 d.B. or 121/ME."),
        gazette: z
          .string()
          .min(3)
          .max(40)
          .optional()
          .describe("Gazette number, for example BGBl. I Nr. 91/2026."),
        legislative_period: z
          .string()
          .regex(/^[IVXLCDM]+$/u)
          .optional()
          .describe("Period of a citation; default is the current period."),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ record, gazette, legislative_period }) => {
      if (record === undefined && gazette === undefined) {
        throw new Error("Give a record path or citation, or a gazette number.");
      }
      let entry: GazetteEntry | undefined;
      let path: string | undefined;
      if (gazette !== undefined) {
        const number = parseGazetteNumber(gazette);
        if (number === undefined) {
          throw new Error(
            `"${gazette}" is not a gazette number such as BGBl. I Nr. 91/2026.`,
          );
        }
        entry = await getGazetteEntry(number);
        if (entry === undefined) {
          throw new Error(
            `The RIS has no ${number}. The authentic gazette starts in 2004.`,
          );
        }
        path = record === undefined ? gazetteRecordPath(entry) : undefined;
      }
      if (record !== undefined) {
        path = parseLawReference(
          record,
          legislative_period ?? currentLegislativePeriod(),
        );
        if (path === undefined) {
          throw new Error(
            `"${record}" is not a record path or a citation such as 625 d.B., 121/ME, or 1007/A.`,
          );
        }
      }

      let main: LawRecord | undefined;
      let draft: LawRecord | undefined;
      if (path !== undefined) {
        let first = await getLawRecord(path);
        if (first.mainRecordPath !== undefined) {
          first = await getLawRecord(first.mainRecordPath);
        }
        if (first.recordType === "ME") {
          draft = first;
          main =
            first.billPath === undefined
              ? undefined
              : await getLawRecord(first.billPath);
        } else {
          main = first;
          draft =
            first.draftPath === undefined
              ? undefined
              : await getLawRecord(first.draftPath);
        }
      }

      const nationalCouncil = decision(main, "NR");
      const federalCouncil = decision(main, "BR");
      const [statements, foundEntry] = await Promise.all([
        draft === undefined ? undefined : statementsOf(draft),
        entry !== undefined ||
        main === undefined ||
        nationalCouncil?.outcome !== "accepted" ||
        nationalCouncil.date === undefined
          ? undefined
          : gazetteOf(main, nationalCouncil.date),
      ]);
      entry ??= foundEntry;

      const steps: LawStep[] = [];
      if (draft !== undefined) {
        steps.push({
          kind: "draft",
          chamber: undefined,
          date: draft.received,
          text: "Ministerialentwurf",
          citation: draft.citation,
          url: draft.url,
        });
        for (const step of draft.steps) {
          if (step.kind !== "review_end") continue;
          steps.push({
            ...step,
            text:
              statements === undefined
                ? "Ende der Begutachtungsfrist"
                : `Ende der Begutachtungsfrist (${statements.length} Stellungnahmen)`,
          });
        }
      }
      if (main !== undefined) {
        steps.push({
          kind: "introduced",
          chamber: "NR",
          date: main.received,
          text: main.type ?? "Einlangen im Nationalrat",
          citation: main.citation,
          url: main.url,
        });
        steps.push(...main.steps.filter((step) => step.kind !== "introduced"));
      }
      if (entry !== undefined) steps.push(gazetteStep(entry));
      steps.sort((left, right) =>
        (left.date ?? "").localeCompare(right.date ?? ""),
      );

      const lawDate = federalCouncil?.date ?? nationalCouncil?.date;
      const durations = {
        draftToBill: daysBetween(draft?.received, main?.received),
        billToNationalCouncil: daysBetween(
          main?.received,
          nationalCouncil?.date,
        ),
        nationalCouncilToFederalCouncil: daysBetween(
          nationalCouncil?.date,
          federalCouncil?.date,
        ),
        decisionToGazette: daysBetween(lawDate, entry?.issued),
        total:
          nationalCouncil !== undefined || entry !== undefined
            ? daysBetween(steps[0]?.date, steps.at(-1)?.date)
            : undefined,
        pendingSinceIntroduction:
          nationalCouncil === undefined && entry === undefined
            ? daysBetween(main?.received ?? draft?.received, viennaDate())
            : undefined,
      };
      const title =
        main?.title ?? draft?.title ?? entry?.shortTitle ?? entry?.title;
      const status =
        entry !== undefined
          ? `Kundgemacht im ${entry.number} am ${formatDisplayDate(entry.issued)}`
          : main === undefined && draft !== undefined
            ? "Ministerialentwurf; keine Regierungsvorlage gefunden"
            : (main?.status ?? "Kein Beschluss des Nationalrates");
      const durationText = [
        ["Ministerialentwurf → Regierungsvorlage", durations.draftToBill],
        ["Einlangen → Nationalrat", durations.billToNationalCouncil],
        ["Nationalrat → Bundesrat", durations.nationalCouncilToFederalCouncil],
        ["Beschluss → BGBl.", durations.decisionToGazette],
        ["gesamt", durations.total],
        ["offen seit Einlangen", durations.pendingSinceIntroduction],
      ]
        .filter(([, days]) => days !== undefined)
        .map(([label, days]) => `${label} ${days} Tage`)
        .join(" · ");
      const reference = main ?? draft;
      const lines = [
        `### ${markdownLink(title ?? "Gesetz", reference?.url ?? entry?.url)}${reference?.citation === undefined ? "" : ` (${markdownCell(reference.citation)})`}`,
        "",
        `**Stand:** ${markdownCell(status)}`,
        "",
        markdownTable(
          ["Datum", "Schritt", "Details"],
          ["---", "---", "---"],
          steps.map(stepRow),
        ),
      ];
      if (durationText !== "") lines.push("", `Dauer: ${durationText}.`);
      if (entry !== undefined && entry.celex.length > 0) {
        lines.push(
          "",
          `Umsetzung von EU-Recht: ${entry.celex
            .map((celex) =>
              markdownLink(
                `CELEX ${celex}`,
                `https://eur-lex.europa.eu/legal-content/DE/ALL/?uri=CELEX:${encodeURIComponent(celex)}`,
              ),
            )
            .join(", ")}`,
        );
      }

      return textResult({
        title,
        record: reference?.url,
        citation: reference?.citation,
        status,
        gazette:
          entry === undefined
            ? undefined
            : {
                number: entry.number,
                issued: entry.issued,
                url: entry.url,
                pdfUrl: entry.pdfUrl,
                celex: entry.celex,
              },
        durations,
        steps,
        note:
          main === undefined && draft === undefined
            ? "The gazette names no parliamentary record, for example for a decision of the Constitutional Court."
            : "Gazette data comes from the RIS (Rechtsinformationssystem des Bundes). The RIS links show the law text.",
        displayMarkdown: lines.join("\n"),
      });
    },
  );
}
