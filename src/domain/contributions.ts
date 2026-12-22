import { toOfficialUrl } from "../api/parliament-api.js";
import { officialDate, timeOfDaySeconds } from "../shared/dates.js";
import {
  asRecord,
  nestedRecords,
  normalizeSearchText,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import { pageRecord, sessionSections } from "./sessions.js";

const words = (text: string): Set<string> =>
  new Set(normalizeSearchText(text).split(/[^\p{L}\p{N}]+/u));

/**
 * The named events of a person in a sitting, such as calls to order. A
 * record links the person in most events; otherwise all words of the
 * directory name, without titles, must occur as whole words.
 */
export function extractSessionOtherContributions(
  payload: unknown,
  person: { personId: string; officialName: string },
  sessionUrl: string,
): Array<Record<string, unknown>> {
  const sections = sessionSections(payload);
  const contributions: Array<Record<string, unknown>> = [];
  const speaker = person.officialName;
  const nameWords = [
    ...words(person.officialName.split(",", 1)[0] ?? person.officialName),
  ].filter((word) => word.length > 1);
  const personLink = new RegExp(
    `href\\s*=\\s*["']/person/${person.personId}["']`,
    "u",
  );
  const named = (text: string | undefined): boolean => {
    if (text === undefined || nameWords.length === 0) return false;
    const textWords = words(text);
    return nameWords.every((word) => textWords.has(word));
  };

  for (const section of sections) {
    const citation =
      typeof section.zitation === "string" ? section.zitation : undefined;
    const sessionDate =
      typeof section.einlangen === "string" &&
      /^\d{4}-\d{2}-\d{2}/u.test(section.einlangen)
        ? section.einlangen.slice(0, 10).split("-").reverse().join(".")
        : undefined;
    if (!Array.isArray(section.stages)) continue;

    for (const rawStage of section.stages) {
      const stage = asRecord(rawStage);
      if (!Array.isArray(stage?.fsth)) continue;
      const stageDate = typeof stage.date === "string" ? stage.date : undefined;
      const date =
        stageDate !== undefined && /^\d{2}\.\d{2}\.\d{4}$/u.test(stageDate)
          ? stageDate
          : (sessionDate ?? stageDate);
      const description =
        typeof stage.text === "string" ? stripHtml(stage.text) : undefined;
      const descriptionMatches =
        (typeof stage.text === "string" && personLink.test(stage.text)) ||
        named(description);

      for (const rawReference of stage.fsth) {
        const reference = asRecord(rawReference);
        if (reference === undefined) continue;
        const referenceTitle =
          typeof reference.title === "string" ? reference.title : undefined;
        const titleMatches = named(referenceTitle);
        if (!descriptionMatches && !titleMatches) continue;
        const protocolUrl = toOfficialUrl(reference.url);
        contributions.push({
          date,
          session: citation,
          speaker,
          description,
          referenceTitle,
          protocolUrl,
          sessionUrl,
        });
      }
    }
  }

  return contributions;
}

export function contributionMatchesTimeRange(
  item: Record<string, unknown>,
  startTime: string | undefined,
  endTime: string | undefined,
): boolean {
  if (startTime === undefined || endTime === undefined) return true;
  const time = stringValue(item.time);
  if (time === undefined) return false;
  const seconds = timeOfDaySeconds(time);
  const start = timeOfDaySeconds(startTime);
  const end = timeOfDaySeconds(endTime);
  return (
    seconds !== undefined &&
    start !== undefined &&
    end !== undefined &&
    seconds >= start &&
    seconds <= end
  );
}

export function uniqueSessionContributions(
  items: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const uniqueItems: Array<Record<string, unknown>> = [];
  const indexesByContribution = new Map<string, number>();

  for (const item of items) {
    const protocolUrl = stringValue(item.protocolUrl);
    if (protocolUrl === undefined) {
      uniqueItems.push(item);
      continue;
    }

    const key = [
      String(item.session ?? ""),
      String(item.kind ?? ""),
      protocolUrl,
      String(item.speaker ?? ""),
      item.kind === "other_contribution" ? String(item.description ?? "") : "",
      item.kind === "other_contribution"
        ? String(item.referenceTitle ?? "")
        : "",
    ].join("\u0000");
    if (indexesByContribution.has(key)) continue;

    indexesByContribution.set(key, uniqueItems.length);
    uniqueItems.push(item);
  }

  return uniqueItems;
}

export function contributionContext(
  match: Record<string, unknown>,
  allItems: Record<string, unknown>[],
  contextMinutes: number,
): Array<Record<string, unknown>> {
  if (contextMinutes === 0) return [];
  const matchTime = timeOfDaySeconds(stringValue(match.time) ?? "");
  if (matchTime === undefined) return [];

  return allItems
    .filter((candidate) => {
      if (candidate === match || candidate.session !== match.session)
        return false;
      const candidateTime = timeOfDaySeconds(stringValue(candidate.time) ?? "");
      return (
        candidateTime !== undefined &&
        Math.abs(candidateTime - matchTime) <= contextMinutes * 60
      );
    })
    .sort((left, right) =>
      String(left.time ?? "").localeCompare(String(right.time ?? "")),
    )
    .slice(0, 20);
}

function linkedPersonName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match =
    /<a\b[^>]*href=["']\/person\/\d+["'][^>]*>([\s\S]*?)<\/a>/iu.exec(value);
  return match?.[1] === undefined ? undefined : stripHtml(match[1]);
}

export function transcriptTime(title: unknown): string | undefined {
  return typeof title === "string"
    ? /^(\d{2}:\d{2}(?::\d{2})?)/u.exec(title)?.[1]
    : undefined;
}

/**
 * Returns the agenda part of a speech reference title such as
 * "11:24:08 - Lukas Hammer (Grüne) - TOP 1 Grüner Bericht (RN/23)".
 */
export function transcriptTopic(title: unknown): string | undefined {
  if (typeof title !== "string") return undefined;
  const match =
    /^\d{2}:\d{2}(?::\d{2})?\s+-\s+.+?\s+-\s+(.+?)(?:\s*\(RN\/[^)]*\))?$/u.exec(
      title.trim(),
    );
  return match?.[1] ?? title;
}

function referenceSpeaker(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const withoutTime = title.replace(/^\d{2}:\d{2}(?::\d{2})?\s*-\s*/u, "");
  const name = withoutTime.split(/\s+-\s+/u, 1)[0]?.trim();
  if (
    name === undefined ||
    /^(?:Präsidium|Ordnungsruf|Abstimmung|Sitzungsende|Sitzungsunterbrechung|Unterbrechung|Wahl)$/iu.test(
      name,
    )
  ) {
    return undefined;
  }
  return name
    .replace(/\s+\(RN\/[^)]+\)$/u, "")
    .replace(/\s+\(zur Geschäftsbehandlung\)$/u, "")
    .replace(/\s+\((?:FPÖ|ÖVP|SPÖ|NEOS|Grüne|V|S|F|N|G)\)$/u, "")
    .replace(/\s+\(fortsetzend\)$/u, "")
    .trim();
}

function sessionVideoUrlsByTime(payload: unknown): Map<string, string> {
  const videos = new Map<string, string>();
  for (const record of nestedRecords(payload)) {
    if (!Array.isArray(record.progress)) continue;
    for (const rawProgress of record.progress) {
      const progress = asRecord(rawProgress);
      if (progress === undefined) continue;
      const entries = [
        progress,
        ...(Array.isArray(progress.speeches) ? progress.speeches : []),
      ];
      for (const rawEntry of entries) {
        const entry = asRecord(rawEntry);
        if (entry === undefined || typeof entry.time !== "string") continue;
        const videoUrl = toOfficialUrl(entry.video);
        if (videoUrl !== undefined) videos.set(entry.time, videoUrl);
      }
    }
  }
  return videos;
}

export function extractSessionContributions(
  payload: unknown,
  sessionUrl: string,
): Array<Record<string, unknown>> {
  const page = pageRecord(payload);
  const contributions: Array<Record<string, unknown>> = [];
  const videoUrlsByTime = sessionVideoUrlsByTime(payload);

  for (const section of sessionSections(payload)) {
    const citation =
      typeof section.zitation === "string"
        ? section.zitation
        : typeof page?.zitation === "string"
          ? page.zitation
          : undefined;
    const sessionDate =
      officialDate(section.einlangen) ??
      officialDate(page?.einlangen) ??
      (typeof section.date === "string"
        ? officialDate(section.date)
        : undefined);
    if (!Array.isArray(section.stages)) continue;

    for (const rawStage of section.stages) {
      const stage = asRecord(rawStage);
      if (stage === undefined) continue;
      const date = officialDate(stage.date) ?? sessionDate;
      const description =
        typeof stage.text === "string" ? stripHtml(stage.text) : "";
      const references = Array.isArray(stage.fsth) ? stage.fsth : [];
      const eventReferences = /\bOrdnungsruf\b/iu.test(description)
        ? references.filter((rawReference) => {
            const reference = asRecord(rawReference);
            return (
              typeof reference?.title === "string" &&
              /\bOrdnungsruf\b/iu.test(reference.title)
            );
          })
        : references;
      const selectedReferences =
        eventReferences.length > 0 ? eventReferences : references;

      for (const rawReference of selectedReferences) {
        const reference = asRecord(rawReference);
        if (reference === undefined) continue;
        const referenceTitle =
          typeof reference.title === "string" ? reference.title : undefined;
        const protocolUrl = toOfficialUrl(reference.url);
        const time = transcriptTime(referenceTitle);
        contributions.push({
          kind: "other_contribution",
          date,
          time,
          session: citation,
          speaker:
            linkedPersonName(stage.text) ??
            linkedPersonName(referenceTitle) ??
            referenceSpeaker(referenceTitle),
          description: description || referenceTitle,
          referenceTitle,
          protocolUrl,
          videoUrl: time === undefined ? undefined : videoUrlsByTime.get(time),
          sessionUrl,
        });
      }

      const speechTable = asRecord(stage.reden);
      const speechData = asRecord(speechTable?.data);
      if (!Array.isArray(speechData?.rows)) continue;
      for (const rawRow of speechData.rows) {
        if (!Array.isArray(rawRow)) continue;
        const speakerMarkup =
          typeof rawRow[0] === "string" ? rawRow[0] : undefined;
        const speaker =
          speakerMarkup === undefined ? undefined : stripHtml(speakerMarkup);
        const transcriptItems = Array.isArray(rawRow[2]) ? rawRow[2] : [];
        const transcript = asRecord(transcriptItems[0]);
        // A speech that continues later has more than one transcript part.
        const partUrls = transcriptItems.flatMap((item) => {
          const url = toOfficialUrl(asRecord(item)?.url);
          return url === undefined ? [] : [url];
        });
        const video = asRecord(rawRow[3]);
        const subject =
          typeof transcript?.title === "string" ? transcript.title : undefined;
        contributions.push({
          kind: "speech",
          date,
          time:
            typeof subject === "string"
              ? /^(\d{2}:\d{2}:\d{2})/u.exec(subject)?.[1]
              : undefined,
          session: citation,
          speaker,
          description:
            subject ?? (typeof rawRow[1] === "string" ? rawRow[1] : undefined),
          speechType: typeof rawRow[1] === "string" ? rawRow[1] : undefined,
          protocolUrl: toOfficialUrl(transcript?.url),
          ...(partUrls.length > 1 ? { transcriptPartUrls: partUrls } : {}),
          videoUrl: toOfficialUrl(video?.url),
          sessionUrl,
        });
      }
    }
  }

  return contributions;
}
