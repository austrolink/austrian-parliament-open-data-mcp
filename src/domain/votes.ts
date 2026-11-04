import { pageRecord, sessionSections } from "./sessions.js";
import type { SessionTarget } from "./sessions.js";
import { toOfficialUrl } from "../api/parliament-api.js";
import { officialDate } from "../shared/dates.js";
import { asRecord, stringValue, stripHtml } from "../shared/values.js";

export interface Decision {
  date: string | undefined;
  session: string;
  sessionUrl: string;
  agendaItem: string | undefined;
  record: string | undefined;
  title: string | undefined;
  recordUrl: string | undefined;
  stage: "plenary" | "committee";
  committee: string | undefined;
  decision: string;
  outcome: "accepted" | "rejected" | undefined;
  rejectsMotion: boolean;
  unanimous: boolean;
  inFavor: string[];
  against: string[];
  protocolUrl: string | undefined;
}

const POSITIONS = /Dafür\s*:\s*(.*?)\s*,\s*dagegen\s*:\s*(.*)$/iu;

function parties(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(",")
    .map((party) => party.trim())
    .filter((party) => party.length > 0 && party !== "-");
}

function outcomeOf(text: string): Decision["outcome"] {
  if (/\b(?:abgelehnt|nicht angenommen)\b/iu.test(text)) return "rejected";
  if (/\bangenommen\b/iu.test(text)) return "accepted";
  return undefined;
}

export interface ParsedStage {
  decision: string;
  sessionNumber: string | undefined;
  committee: string | undefined;
  committeeLink: boolean;
  inFavor: string[];
  against: string[];
  unanimous: boolean;
  outcome: Decision["outcome"];
  rejectsMotion: boolean;
}

/** Reads one stage text such as "Ausschuss: Antrag angenommen<br>Dafür: …, dagegen: …". */
export function parseDecisionStage(html: string): ParsedStage {
  const [headHtml = "", ...rest] = html.split(/<br\s*\/?>/iu);
  const head = stripHtml(headHtml).replace(/\s+/gu, " ").trim();
  const positionsText = stripHtml(rest.join(" ")).replace(/\s+/gu, " ");
  const committee = /^([^:]*ausschuss[^:]*):/iu.exec(head)?.[1]?.trim();
  const decision = head
    .replace(/^\d+\. Sitzung[^:]*:\s*/u, "")
    .replace(/^[^:]*ausschuss[^:]*:\s*/iu, "")
    .trim();
  const positions = POSITIONS.exec(positionsText);
  const inFavor = parties(positions?.[1]);
  const against = parties(positions?.[2]);
  return {
    decision,
    sessionNumber: /^(\d+)\. Sitzung/u.exec(head)?.[1],
    committee,
    committeeLink: /href\s*=\s*["']\/ausschuss\//iu.test(headHtml),
    inFavor,
    against,
    unanimous:
      /\beinstimmig\b/iu.test(positionsText) ||
      (positions !== null && inFavor.length > 0 && against.length === 0),
    outcome: outcomeOf(decision),
    rejectsMotion: /ablehnend/iu.test(decision),
  };
}

/**
 * Reads the decisions (resolutions) of one sitting: the plenary decisions of
 * this sitting and the committee decisions on its agenda items.
 */
export function extractSessionDecisions(
  payload: unknown,
  target: SessionTarget,
): Decision[] {
  const page = pageRecord(payload);
  const sectionWithResolutions =
    sessionSections(payload).find((section) =>
      Array.isArray(section.resolutions),
    ) ?? page;
  const resolutions = Array.isArray(sectionWithResolutions?.resolutions)
    ? sectionWithResolutions.resolutions
    : [];
  const sessionNumber = /^(\d+)\//u.exec(target.citation)?.[1];
  const decisions: Decision[] = [];
  const seen = new Set<string>();

  for (const rawItem of resolutions) {
    const item = asRecord(rawItem);
    if (item === undefined) continue;
    const agendaItem = stringValue(item.top);
    const materials = Array.isArray(item.materials) ? item.materials : [];
    const itemDecisions: Decision[] = [];
    for (const rawMaterial of materials) {
      const material = asRecord(rawMaterial);
      const stages = Array.isArray(material?.stages) ? material.stages : [];
      for (const rawStage of stages) {
        const stage = asRecord(rawStage);
        const html = stringValue(stage?.text);
        if (stage === undefined || html === undefined) continue;
        const parsed = parseDecisionStage(html);
        if (
          parsed.sessionNumber !== undefined &&
          parsed.sessionNumber !== sessionNumber
        ) {
          continue;
        }
        const date = officialDate(stage.date);
        const stageType: Decision["stage"] =
          parsed.sessionNumber !== undefined
            ? "plenary"
            : parsed.committeeLink || parsed.committee !== undefined
              ? "committee"
              : date !== undefined && date >= target.date
                ? "plenary"
                : "committee";
        const fsth = Array.isArray(stage.fsth)
          ? asRecord(stage.fsth[0])
          : undefined;
        itemDecisions.push({
          date,
          session: target.citation,
          sessionUrl: target.url,
          agendaItem,
          record: stringValue(material?.zitation) ?? stringValue(item.zitation),
          title: stringValue(material?.text) ?? stringValue(item.text),
          recordUrl: toOfficialUrl(material?.url ?? item.url),
          stage: stageType,
          committee: stageType === "committee" ? parsed.committee : undefined,
          decision: parsed.decision,
          outcome: parsed.outcome,
          rejectsMotion: parsed.rejectsMotion,
          unanimous: parsed.unanimous,
          inFavor: parsed.inFavor,
          against: parsed.against,
          protocolUrl: toOfficialUrl(fsth?.url),
        });
      }
    }
    const thirdReading = itemDecisions.some((entry) =>
      /dritter Lesung/iu.test(entry.decision),
    );
    for (const entry of itemDecisions) {
      if (thirdReading && /zweiter Lesung/iu.test(entry.decision)) continue;
      const key = [
        agendaItem ?? "",
        entry.stage,
        entry.committee ?? "",
        entry.decision,
        entry.inFavor.join(","),
        entry.against.join(","),
        entry.unanimous,
      ].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      decisions.push(entry);
    }
  }
  return decisions;
}

export interface PartyAgreement {
  parties: [string, string];
  agreement: number;
  decisions: number;
}

/** Share of decisions in which two parties voted the same way. */
export function partyAgreement(decisions: Decision[]): PartyAgreement[] {
  const allParties = [
    ...new Set(
      decisions.flatMap((entry) => [...entry.inFavor, ...entry.against]),
    ),
  ].sort((left, right) => left.localeCompare(right, "de-AT"));
  const position = (entry: Decision, party: string) =>
    entry.unanimous
      ? "yes"
      : entry.inFavor.includes(party)
        ? "yes"
        : entry.against.includes(party)
          ? "no"
          : undefined;
  const pairs: PartyAgreement[] = [];
  for (const [index, left] of allParties.entries()) {
    for (const right of allParties.slice(index + 1)) {
      let same = 0;
      let counted = 0;
      for (const entry of decisions) {
        const leftPosition = position(entry, left);
        const rightPosition = position(entry, right);
        if (leftPosition === undefined || rightPosition === undefined) continue;
        counted += 1;
        if (leftPosition === rightPosition) same += 1;
      }
      if (counted > 0) {
        pairs.push({
          parties: [left, right],
          agreement: Math.round((100 * same) / counted),
          decisions: counted,
        });
      }
    }
  }
  return pairs.sort((left, right) => right.agreement - left.agreement);
}
