import { toOfficialUrl } from "../api/parliament-api.js";
import { asRecord, normalizeSearchText, stripHtml } from "../shared/values.js";
import type { PersonSpeechReference } from "./person-activity.js";
import { isGovernmentSpeech, sessionSections } from "./sessions.js";

export function extractAiAssistanceMarker(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = normalizeSearchText(value).replace(/[‐‑‒–—]/gu, "-");
  return /\brede\s+von\s+ki-basiertem\s+sprachmodell\s+unterst(?:u|ue)tzt\b/u.test(
    normalized,
  )
    ? "Rede von KI-basiertem Sprachmodell unterstützt"
    : undefined;
}

export function createSpeechEvidenceAudit(
  speeches: Array<Record<string, unknown>>,
  maxResults: number,
) {
  const explicitlyMarkedForAiModelAssistance = speeches.filter(
    (speech) => speech.aiAssistanceStatus === "explicitly_marked",
  ).length;
  const returnedSpeeches = Math.min(speeches.length, maxResults);

  return {
    totalSpeechesFound: speeches.length,
    explicitlyMarkedForAiModelAssistance,
    withoutExplicitAiModelAssistanceMarker:
      speeches.length - explicitlyMarkedForAiModelAssistance,
    markerCountMatchesTotalSpeechCount:
      explicitlyMarkedForAiModelAssistance === speeches.length,
    returnedSpeeches,
    omittedSpeeches: speeches.length - returnedSpeeches,
    classificationSource: "Official speech reference title.",
    interpretationNote:
      "The marker documents AI-based language-model support, not that the recorded voice was synthetic. " +
      "An absent marker is not proof that AI assistance was not used.",
  };
}

export function rankSpeakersBySpeechCount(
  speakers: Array<{ speaker: string; speechCount: number }>,
  topCount: number,
): Array<{ rank: number; speaker: string; speechCount: number }> {
  const ordered = [...speakers].sort(
    (left, right) =>
      right.speechCount - left.speechCount ||
      left.speaker.localeCompare(right.speaker, "de-AT"),
  );
  const cutoffCount = ordered[topCount - 1]?.speechCount;
  let rank = 0;
  let previousCount: number | undefined;

  return ordered.flatMap((speaker, index) => {
    if (speaker.speechCount !== previousCount) rank = index + 1;
    previousCount = speaker.speechCount;
    if (index >= topCount && speaker.speechCount !== cutoffCount) return [];
    return [
      {
        rank,
        speaker: speaker.speaker,
        speechCount: speaker.speechCount,
      },
    ];
  });
}

function mentionsPerson(value: unknown, personId: string): boolean {
  return (
    typeof value === "string" &&
    new RegExp(`href=["']\\/person\\/${personId}["']`, "u").test(value)
  );
}

export function extractSessionSpeeches(
  payload: unknown,
  personId: string,
  sessionUrl: string,
): Array<Record<string, unknown>> {
  const sections = sessionSections(payload);
  const speeches: Array<Record<string, unknown>> = [];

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
      const stageDate =
        typeof stage?.date === "string" ? stage.date : undefined;
      const date =
        stageDate !== undefined && /^\d{2}\.\d{2}\.\d{4}$/u.test(stageDate)
          ? stageDate
          : (sessionDate ?? stageDate);
      const speechTable = asRecord(stage?.reden);
      const speechData = asRecord(speechTable?.data);
      if (!Array.isArray(speechData?.rows)) continue;

      for (const rawRow of speechData.rows) {
        if (!Array.isArray(rawRow) || !mentionsPerson(rawRow[0], personId))
          continue;
        const transcriptItems = Array.isArray(rawRow[2]) ? rawRow[2] : [];
        const transcript = asRecord(transcriptItems[0]);
        const transcriptUrl = toOfficialUrl(transcript?.url);
        const video = asRecord(rawRow[3]);
        const videoUrl = toOfficialUrl(video?.url);
        const subject =
          typeof transcript?.title === "string" ? transcript.title : undefined;
        const aiAssistanceEvidence = extractAiAssistanceMarker(subject);

        speeches.push({
          date,
          session: citation,
          speaker:
            typeof rawRow[0] === "string" ? stripHtml(rawRow[0]) : undefined,
          speechType: typeof rawRow[1] === "string" ? rawRow[1] : undefined,
          subject,
          aiAssistanceStatus: aiAssistanceEvidence
            ? "explicitly_marked"
            : "not_marked",
          ...(aiAssistanceEvidence ? { aiAssistanceEvidence } : {}),
          transcriptUrl,
          videoUrl,
          sessionUrl,
        });
      }
    }
  }

  return speeches;
}

/** Transcript links of all parts of a person's speeches, including continued speeches. */
export function extractPersonTranscriptPartUrls(
  payload: unknown,
  personId: string,
): string[] {
  const urls: string[] = [];
  for (const section of sessionSections(payload)) {
    if (!Array.isArray(section.stages)) continue;
    for (const rawStage of section.stages) {
      const speechData = asRecord(asRecord(asRecord(rawStage)?.reden)?.data);
      if (!Array.isArray(speechData?.rows)) continue;
      for (const rawRow of speechData.rows) {
        if (!Array.isArray(rawRow) || !mentionsPerson(rawRow[0], personId)) {
          continue;
        }
        for (const rawTranscript of Array.isArray(rawRow[2]) ? rawRow[2] : []) {
          const url = toOfficialUrl(asRecord(rawTranscript)?.url);
          if (url !== undefined) urls.push(url);
        }
      }
    }
  }
  return urls;
}

/**
 * Compares the person's official speech list with the speeches found in the
 * session records. The list counts each transcript part separately.
 */
export function reconcileOfficialSpeechList(
  speechReferences: PersonSpeechReference[],
  startDate: string,
  endDate: string,
  chamber: "national_council" | "federal_council" | "all",
  found: {
    speechUrls: Set<string>;
    speechPartUrls: Set<string>;
    otherContributionUrls: Set<string>;
  },
): {
  summary: Record<string, number>;
  onlyInOfficialList: Array<Record<string, unknown>>;
} {
  const summary = {
    entriesInRange: 0,
    matchingSpeeches: 0,
    continuationParts: 0,
    matchingOtherContributions: 0,
    notInSessionRecords: 0,
  };
  const onlyInOfficialList: Array<Record<string, unknown>> = [];
  for (const reference of speechReferences) {
    if (
      reference.date < startDate ||
      reference.date > endDate ||
      (chamber !== "all" &&
        reference.chamberType !==
          (chamber === "national_council" ? "NRSITZ" : "BRSITZ"))
    ) {
      continue;
    }
    summary.entriesInRange += 1;
    const url = reference.transcriptUrl;
    if (url !== undefined && found.speechUrls.has(url)) {
      summary.matchingSpeeches += 1;
    } else if (url !== undefined && found.speechPartUrls.has(url)) {
      summary.continuationParts += 1;
    } else if (url !== undefined && found.otherContributionUrls.has(url)) {
      summary.matchingOtherContributions += 1;
    } else {
      summary.notInSessionRecords += 1;
      const [period, chamberType, number] = reference.sessionKey.split("/");
      onlyInOfficialList.push({
        date: reference.date,
        session: `${number}/${chamberType}`,
        topic: reference.topic,
        transcriptUrl: url,
        videoUrl: reference.videoUrl,
        sessionUrl: toOfficialUrl(
          `/gegenstand/${period}/${chamberType}/${number}`,
        ),
      });
    }
  }
  return { summary, onlyInOfficialList };
}

const CLUB_LABELS = new Map<string, string>([
  ["ovp", "ÖVP"],
  ["v", "ÖVP"],
  ["fpo", "FPÖ"],
  ["f", "FPÖ"],
  ["spo", "SPÖ"],
  ["s", "SPÖ"],
  ["neos", "NEOS"],
  ["n", "NEOS"],
  ["grune", "GRÜNE"],
  ["die grunen", "GRÜNE"],
  ["g", "GRÜNE"],
]);

function normalizedClub(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  // Federal Council labels add the state after the club, as in SPÖ/NÖ.
  const normalized = normalizeSearchText(value.split("/")[0] ?? value);
  if (normalized === "ohne klubzugehorigkeit" || normalized === "klublos") {
    return "Ohne Klubzugehörigkeit";
  }
  return CLUB_LABELS.get(normalized);
}

export function extractSpeechClub(
  speakerValue: unknown,
  subjectValue: unknown,
): string | undefined {
  const subject = typeof subjectValue === "string" ? subjectValue : undefined;
  const titleSpeaker = subject?.split(" - ")[1];
  const titleParty = titleSpeaker
    ? /\(([^()]+)\)/u.exec(titleSpeaker)?.[1]
    : undefined;
  const speaker =
    typeof speakerValue === "string" ? stripHtml(speakerValue) : undefined;
  const speakerParty =
    speaker === undefined ? undefined : /\(([^()]+)\)\s*$/u.exec(speaker)?.[1];
  const officialTitleClub = normalizedClub(titleParty);
  if (officialTitleClub !== undefined) return officialTitleClub;

  const abbreviatedClub = normalizedClub(speakerParty);
  return abbreviatedClub;
}

export interface SessionSpeechIdentity {
  personId: string | undefined;
  speaker: string | undefined;
  /** The club of a member; a member of the government speaks without one. */
  club: string | undefined;
  government: boolean;
  subject: string | undefined;
}

export function extractSessionSpeechIdentities(
  payload: unknown,
): SessionSpeechIdentity[] {
  const speeches: SessionSpeechIdentity[] = [];

  for (const section of sessionSections(payload)) {
    if (!Array.isArray(section.stages)) continue;
    for (const rawStage of section.stages) {
      const stage = asRecord(rawStage);
      const speechData = asRecord(asRecord(stage?.reden)?.data);
      if (!Array.isArray(speechData?.rows)) continue;

      for (const rawRow of speechData.rows) {
        if (!Array.isArray(rawRow)) continue;
        const speakerMarkup =
          typeof rawRow[0] === "string" ? rawRow[0] : undefined;
        const transcriptItems = Array.isArray(rawRow[2]) ? rawRow[2] : [];
        const transcript = asRecord(transcriptItems[0]);
        const subject =
          typeof transcript?.title === "string" ? transcript.title : undefined;
        speeches.push({
          personId:
            speakerMarkup === undefined
              ? undefined
              : /href=["']\/person\/(\d+)["']/u.exec(speakerMarkup)?.[1],
          speaker:
            speakerMarkup === undefined
              ? undefined
              : stripHtml(speakerMarkup).replace(/\s+\((?:V|F|S|N|G)\)$/u, ""),
          club: isGovernmentSpeech(speakerMarkup, rawRow[1])
            ? undefined
            : extractSpeechClub(speakerMarkup, subject),
          government: isGovernmentSpeech(speakerMarkup, rawRow[1]),
          subject,
        });
      }
    }
  }

  return speeches;
}
