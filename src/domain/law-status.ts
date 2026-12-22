import { addDays, viennaDate } from "../api/cache.js";
import { getJsonRecord, toOfficialUrl } from "../api/parliament-api.js";
import type { GazetteEntry } from "../api/ris-api.js";
import { searchFederalLawGazette } from "../api/ris-api.js";
import { officialDate } from "../shared/dates.js";
import { asRecord, stringValue, stripHtml } from "../shared/values.js";
import { pageRecord } from "./sessions.js";
import { parseDecisionStage } from "./votes.js";

export type LawStepKind =
  | "draft"
  | "review_end"
  | "introduced"
  | "committee"
  | "committee_report"
  | "decision"
  | "received"
  | "gazette";

export interface LawStep {
  kind: LawStepKind;
  chamber: "NR" | "BR" | undefined;
  date: string | undefined;
  text: string;
  citation?: string | undefined;
  url?: string | undefined;
  outcome?: "accepted" | "rejected" | undefined;
  inFavor?: string[] | undefined;
  against?: string[] | undefined;
  unanimous?: boolean | undefined;
  protocolUrl?: string | undefined;
  decisionRecord?: string | undefined;
  decisionRecordUrl?: string | undefined;
}

export interface LawRecord {
  path: string;
  url: string | undefined;
  title: string | undefined;
  citation: string | undefined;
  type: string | undefined;
  documentType: string | undefined;
  recordType: string | undefined;
  legislativePeriod: string | undefined;
  received: string | undefined;
  status: string | undefined;
  draftPath: string | undefined;
  billPath: string | undefined;
  /** For a committee report: the bill or motion that the report is about. */
  mainRecordPath: string | undefined;
  /** The gazette numbers that the record names after the publication. */
  gazetteNumbers: string[];
  steps: LawStep[];
}

/** Reads "Bundesgesetzblatt I Nr. 91/2026" as "BGBl. I Nr. 91/2026". */
function gazetteNumbersOf(
  status: Record<string, unknown> | undefined,
): string[] {
  const links = Array.isArray(status?.bgbllinks) ? status.bgbllinks : [];
  return links.flatMap((rawLink) => {
    const match =
      /^Bundesgesetzblatt\s+(I{1,3})\s+Nr\.\s*(\d+)\/(\d{4})$/u.exec(
        stringValue(asRecord(rawLink)?.title)?.trim() ?? "",
      );
    return match === null
      ? []
      : [`BGBl. ${match[1]} Nr. ${Number(match[2])}/${match[3]}`];
  });
}

const LINK = /<a\s+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/iu;
const NON_LAW_DECISION =
  /Entschließungsantrag|Abänderungsantrag|Zusatzantrag|Rückverweisung|Fristsetzung|Verlangen/iu;

function plain(html: string): string {
  return stripHtml(html).replace(/\s+/gu, " ").trim();
}

function link(html: string): { url: string | undefined; label: string } {
  const match = LINK.exec(html);
  return {
    url: toOfficialUrl(match?.[1]?.replace(/&amp;/gu, "&")),
    label: plain(match?.[2] ?? ""),
  };
}

function recordPath(url: string | undefined): string | undefined {
  return url === undefined
    ? undefined
    : /^https:\/\/www\.parlament\.gv\.at(\/gegenstand\/[^?#]+)$/u.exec(
        url,
      )?.[1];
}

function decisionStep(
  stage: Record<string, unknown>,
  html: string,
  chamber: "NR" | "BR",
  legislativePeriod: string | undefined,
): LawStep | undefined {
  const parsed = parseDecisionStage(html);
  if (
    parsed.outcome === undefined ||
    parsed.committee !== undefined ||
    NON_LAW_DECISION.test(parsed.decision)
  ) {
    return undefined;
  }
  const session = parsed.sessionNumber;
  const protocol = Array.isArray(stage.fsth)
    ? asRecord(stage.fsth[0])
    : undefined;
  return {
    kind: "decision",
    chamber,
    date: officialDate(stage.date),
    text: parsed.decision,
    citation: session === undefined ? undefined : `${session}. Sitzung`,
    url:
      session === undefined
        ? undefined
        : chamber === "BR"
          ? toOfficialUrl(`/gegenstand/BR/BRSITZ/${session}`)
          : legislativePeriod === undefined
            ? undefined
            : toOfficialUrl(
                `/gegenstand/${legislativePeriod}/NRSITZ/${session}`,
              ),
    protocolUrl: toOfficialUrl(protocol?.url),
    // An accepted report that rejects a motion means that the motion failed.
    outcome:
      parsed.rejectsMotion && parsed.outcome === "accepted"
        ? "rejected"
        : parsed.outcome,
    inFavor: parsed.inFavor,
    against: parsed.against,
    unanimous: parsed.unanimous,
  };
}

/** Reads the dated steps of a bill, motion, or ministerial draft. */
export function extractLawRecord(payload: unknown, path: string): LawRecord {
  const page = pageRecord(payload);
  if (page === undefined || stringValue(page.zitation) === undefined) {
    throw new Error(`The Parliament returned no record for ${path}.`);
  }
  const steps: LawStep[] = [];
  const legislativePeriod = stringValue(page.gp_code);
  let billPath: string | undefined;
  const decisions: Record<"NR" | "BR", LawStep[]> = { NR: [], BR: [] };
  let decisionRecord: { url: string | undefined; label: string } | undefined;

  const phases = Array.isArray(page.phase) ? page.phase : [];
  const flatStages = Array.isArray(page.stages)
    ? [{ name: undefined, stages: page.stages }]
    : [];
  for (const rawPhase of [...phases, ...flatStages]) {
    const phase = asRecord(rawPhase);
    const phaseName = stringValue(phase?.name) ?? "";
    const chamber: "NR" | "BR" = /\bBR$/u.test(phaseName) ? "BR" : "NR";
    const stages = Array.isArray(phase?.stages) ? phase.stages : [];
    for (const rawStage of stages) {
      const stage = asRecord(rawStage);
      const html = stringValue(stage?.text);
      if (html === undefined) continue;
      const date = officialDate(stage?.date);
      const text = plain(html);
      const target = link(html);

      if (/^(?:Einlangen|Einbringung) im Nationalrat/u.test(text)) {
        steps.push({ kind: "introduced", chamber: "NR", date, text });
      } else if (/^Einlangen im Bundesrat/u.test(text)) {
        steps.push({ kind: "received", chamber: "BR", date, text });
      } else if (/^Ende der Begutachtungsfrist/u.test(text)) {
        const deadline = /(\d{2}\.\d{2}\.\d{4})/u.exec(text)?.[1];
        steps.push({
          kind: "review_end",
          chamber: undefined,
          date: officialDate(deadline) ?? date,
          text,
        });
      } else if (/^Regierungsvorlage \(/u.test(text)) {
        billPath = recordPath(target.url);
      } else if (/Zuweisung an den /u.test(text) && target.url !== undefined) {
        steps.push({
          kind: "committee",
          chamber,
          date,
          text: `Zuweisung an den ${link(html.slice(html.indexOf("Zuweisung"))).label}`,
          url: link(html.slice(html.indexOf("Zuweisung"))).url,
        });
      } else if (/^[^:]+: Bericht /u.test(text) && target.url !== undefined) {
        steps.push({
          kind: "committee_report",
          chamber,
          date,
          text: text.split(":")[0] ?? text,
          citation: target.label,
          url: target.url,
        });
      } else if (/^Beschluss im Nationalrat/u.test(text)) {
        decisionRecord = target;
      } else if (
        /Sitzung/u.test(text) &&
        (phaseName === "" || /^Plenar/u.test(phaseName))
      ) {
        const decision = decisionStep(
          stage ?? {},
          html,
          chamber,
          legislativePeriod,
        );
        if (decision !== undefined) decisions[chamber].push(decision);
      }
    }
  }

  // The third reading decides a bill; the Federal Council decides once.
  const nationalCouncil =
    decisions.NR.find((step) => /dritter Lesung/u.test(step.text)) ??
    decisions.NR.at(-1);
  if (nationalCouncil !== undefined) {
    steps.push({
      ...nationalCouncil,
      decisionRecord: decisionRecord?.label || undefined,
      decisionRecordUrl: decisionRecord?.url,
    });
  }
  const federalCouncil =
    decisions.BR.find((step) => /Einspruch|Zustimmung/u.test(step.text)) ??
    decisions.BR.at(-1);
  if (federalCouncil !== undefined) steps.push(federalCouncil);

  const preconst = Array.isArray(page.preconst)
    ? asRecord(page.preconst[0])
    : undefined;
  const status = asRecord(page.status);
  const mainReference = (Array.isArray(page.reference) ? page.reference : [])
    .map(asRecord)
    .find((reference) =>
      /^Hauptgegenstand/u.test(stringValue(reference?.text) ?? ""),
    );
  return {
    path,
    url: toOfficialUrl(path),
    title: stringValue(page.title),
    citation: stringValue(page.zitation),
    type: stringValue(page.type),
    documentType: stringValue(page.doktyp),
    recordType: stringValue(page.ityp),
    legislativePeriod,
    received: officialDate(page.einlangen),
    status:
      stringValue(status?.description) === undefined
        ? undefined
        : plain(String(status?.description).replace(/<br\s*\/?>/giu, "; ")),
    draftPath: recordPath(toOfficialUrl(preconst?.url)),
    billPath,
    mainRecordPath: recordPath(toOfficialUrl(mainReference?.url)),
    gazetteNumbers: gazetteNumbersOf(status),
    steps: steps.sort((left, right) =>
      (left.date ?? "").localeCompare(right.date ?? ""),
    ),
  };
}

export async function getLawRecord(path: string): Promise<LawRecord> {
  return extractLawRecord(await getJsonRecord(path), path);
}

/** True if the gazette entry names the bill, motion, or committee report. */
export function gazetteMatchesRecord(
  entry: GazetteEntry,
  record: LawRecord,
): boolean {
  if (entry.legislativePeriod !== record.legislativePeriod) return false;
  const reference = /\/gegenstand\/[IVXLCDM]+\/([A-Z]+)\/(\d+)$/u.exec(
    record.path,
  );
  const reports = record.steps
    .filter((step) => step.kind === "committee_report" && step.chamber === "NR")
    .map((step) => /^(\d+) d\.B\./u.exec(step.citation ?? "")?.[1]);
  if (reference?.[1] === "I") {
    const number = reference[2] ?? "";
    if (
      entry.governmentBills.includes(number) ||
      entry.committeeReports.includes(number)
    ) {
      return true;
    }
  }
  if (
    reference?.[1] === "A" &&
    entry.motions.some(
      (motion) => motion.replace(/\(.*\)$/u, "") === `${reference[2]}/A`,
    )
  ) {
    return true;
  }
  return reports.some(
    (report) => report !== undefined && entry.committeeReports.includes(report),
  );
}

const GAZETTE_WINDOWS: Array<[number, number]> = [
  [0, 60],
  [61, 240],
];
const MAX_GAZETTE_PAGES = 4;

/** Finds the Federal Law Gazette that publishes a law after its decision. */
export async function findGazetteEntry(
  record: LawRecord,
  decisionDate: string,
): Promise<GazetteEntry | undefined> {
  const today = viennaDate();
  for (const [startOffset, endOffset] of GAZETTE_WINDOWS) {
    const from = addDays(decisionDate, startOffset);
    if (from > today) break;
    const to = addDays(decisionDate, endOffset);
    for (let page = 1; page <= MAX_GAZETTE_PAGES; page += 1) {
      const { hits, entries } = await searchFederalLawGazette({
        "Kundmachungsdatum.Von": from,
        "Kundmachungsdatum.Bis": to < today ? to : today,
        Seitennummer: String(page),
      });
      const match = entries.find((entry) =>
        gazetteMatchesRecord(entry, record),
      );
      if (match !== undefined) return match;
      if (page * 100 >= hits) break;
    }
  }
  return undefined;
}

/** The Parliament record of a gazette: the bill, the motion, or the committee report. */
export function gazetteRecordPath(entry: GazetteEntry): string | undefined {
  const period = entry.legislativePeriod;
  if (period === undefined || !/^[IVXLCDM]+$/u.test(period)) return undefined;
  const bill = entry.governmentBills[0];
  if (bill !== undefined) return `/gegenstand/${period}/I/${Number(bill)}`;
  const motion = /^(\d+)\/A/u.exec(entry.motions[0] ?? "")?.[1];
  if (motion !== undefined) return `/gegenstand/${period}/A/${Number(motion)}`;
  const report = entry.committeeReports[0];
  return report === undefined
    ? undefined
    : `/gegenstand/${period}/I/${Number(report)}`;
}

export function daysBetween(
  start: string | undefined,
  end: string | undefined,
): number | undefined {
  if (start === undefined || end === undefined) return undefined;
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  return Number.isFinite(days) ? Math.round(days) : undefined;
}
