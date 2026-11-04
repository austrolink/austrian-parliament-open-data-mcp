import { toOfficialUrl } from "../api/parliament-api.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  nestedRecords,
  normalizeSearchText,
  stripHtml,
} from "../shared/values.js";
import { pageRecord } from "./sessions.js";

function pageSessionInfo(
  payload: unknown,
): Record<string, unknown> | undefined {
  const root = asRecord(payload);
  const page = pageRecord(payload);
  const currentSession =
    asRecord(root?.current_session) ?? asRecord(page?.current_session);
  const directInfo =
    asRecord(root?.info) ??
    asRecord(page?.info) ??
    asRecord(asRecord(currentSession)?.info);
  return (
    nestedRecords(payload).find((record) =>
      Array.isArray(record.specialactivities),
    ) ?? directInfo
  );
}

function officialDocumentLinks(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  const documents: Array<Record<string, unknown>> = [];
  for (const rawItem of value) {
    const item = asRecord(rawItem);
    if (item === undefined) continue;
    const nestedDocuments = Array.isArray(item.documents)
      ? item.documents
      : [item];
    for (const rawDocument of nestedDocuments) {
      const document = asRecord(rawDocument);
      const url = toOfficialUrl(document?.link);
      if (url !== undefined) {
        documents.push({
          title: typeof item.title === "string" ? item.title : undefined,
          type: typeof document?.type === "string" ? document.type : undefined,
          url,
        });
      }
    }
  }
  return documents;
}

export function extractPlenaryAgenda(
  payload: unknown,
  sessionUrl: string,
): Record<string, unknown> {
  const root = asRecord(payload);
  const page = pageRecord(payload);
  const info = pageSessionInfo(payload);
  const allRecords = nestedRecords(payload);
  const agendaSections = allRecords
    .filter(
      (section) =>
        typeof section.text === "string" &&
        (Array.isArray(section.docs) || typeof section.topnr === "number"),
    )
    .map((agendaSection) => ({
      title:
        typeof agendaSection.text === "string"
          ? stripHtml(agendaSection.text)
          : undefined,
      helpText:
        typeof agendaSection.helptext === "string"
          ? stripHtml(agendaSection.helptext)
          : undefined,
      topNumber:
        typeof agendaSection.topnr === "number"
          ? agendaSection.topnr
          : undefined,
      items: Array.isArray(agendaSection.docs)
        ? agendaSection.docs.flatMap((rawItem) => {
            const item = asRecord(rawItem);
            return item === undefined
              ? []
              : [
                  {
                    type:
                      typeof item.type_text === "string"
                        ? item.type_text
                        : typeof item.type === "string"
                          ? item.type
                          : undefined,
                    title:
                      typeof item.plaintext === "string"
                        ? item.plaintext
                        : typeof item.text === "string"
                          ? stripHtml(item.text)
                          : undefined,
                    time: typeof item.time === "string" ? item.time : undefined,
                    url: toOfficialUrl(item.url),
                  },
                ];
          })
        : [],
    }));

  const specialActivities = Array.isArray(info?.specialactivities)
    ? info.specialactivities.map((rawGroup) => {
        const group = asRecord(rawGroup);
        return {
          title: typeof group?.title === "string" ? group.title : undefined,
          activities: Array.isArray(group?.activities)
            ? group.activities.map((rawActivity) => {
                const activity = asRecord(rawActivity);
                const linkedRecords = Array.isArray(activity?.ggstd_links)
                  ? activity.ggstd_links.map((rawLink) => {
                      const link = asRecord(rawLink);
                      return {
                        title:
                          typeof link?.title === "string"
                            ? link.title
                            : undefined,
                        url: toOfficialUrl(link?.link),
                      };
                    })
                  : [];
                return {
                  title:
                    typeof activity?.title === "string"
                      ? activity.title
                      : undefined,
                  description:
                    typeof activity?.text1 === "string"
                      ? stripHtml(activity.text1)
                      : undefined,
                  additionalDescription:
                    typeof activity?.text2 === "string"
                      ? stripHtml(activity.text2)
                      : undefined,
                  url: toOfficialUrl(activity?.link),
                  relatedRecords: linkedRecords,
                };
              })
            : [],
        };
      })
    : agendaSections
        .filter(
          (section) =>
            typeof section.title === "string" &&
            /^(Aktuelle Stunde|Sonderaktivitäten)$/iu.test(section.title),
        )
        .map((section) => ({
          title: section.title,
          activities: (section.items as Array<Record<string, unknown>>).map(
            (item) => ({
              title: item.type,
              description: item.title,
              scheduledTime: item.time,
              url: item.url,
              relatedRecords: [],
            }),
          ),
        }));

  const agendaDocuments = [
    ...new Map(
      allRecords
        .filter(
          (record) =>
            typeof record.title === "string" &&
            normalizeSearchText(record.title).includes("tagesordnung") &&
            Array.isArray(record.documents),
        )
        .flatMap((record) => officialDocumentLinks([record]))
        .map((document) => [String(document.url), document] as const),
    ).values(),
  ];
  const recordTitle =
    (typeof page?.title === "string" ? page.title : undefined) ??
    (typeof info?.title === "string" ? info.title : undefined);

  return {
    session: recordTitle,
    state: typeof info?.state === "string" ? info.state : undefined,
    sessionUrl,
    specialActivities,
    agendaSections,
    agendaDocuments,
    source: typeof root?.source === "string" ? root.source : sessionUrl,
  };
}

interface LegislativeStage {
  phase: string | undefined;
  date: string | undefined;
  text: string;
  protocolReferences: Array<Record<string, unknown>>;
  documents: Array<Record<string, unknown>>;
}

function legislativeStages(payload: unknown): LegislativeStage[] {
  const page = pageRecord(payload);
  const phases = Array.isArray(page?.phase) ? page.phase : [];
  const result: LegislativeStage[] = [];
  for (const rawPhase of phases) {
    const phase = asRecord(rawPhase);
    if (phase === undefined || !Array.isArray(phase.stages)) continue;
    const phaseName = typeof phase.name === "string" ? phase.name : undefined;
    for (const rawStage of phase.stages) {
      const stage = asRecord(rawStage);
      if (stage === undefined || typeof stage.text !== "string") continue;
      const references = Array.isArray(stage.fsth)
        ? stage.fsth.map((rawReference) => {
            const reference = asRecord(rawReference);
            return {
              title:
                typeof reference?.title === "string"
                  ? reference.title
                  : undefined,
              url: toOfficialUrl(reference?.url),
            };
          })
        : [];
      const documents = officialDocumentLinks(
        Array.isArray(stage.documents) ? stage.documents : [],
      );
      result.push({
        phase: phaseName,
        date: officialDate(stage.date),
        text: stripHtml(stage.text),
        protocolReferences: references,
        documents,
      });
    }
  }

  if (result.length > 0) return result;
  const rawStages = Array.isArray(page?.stages) ? page.stages : [];
  return rawStages.flatMap((rawStage) => {
    const stage = asRecord(rawStage);
    if (stage === undefined || typeof stage.text !== "string") return [];
    return [
      {
        phase: undefined,
        date: officialDate(stage.date),
        text: stripHtml(stage.text),
        protocolReferences: [],
        documents: officialDocumentLinks(
          Array.isArray(stage.documents) ? stage.documents : [],
        ),
      },
    ];
  });
}

export function extractParliamentaryProcess(
  payload: unknown,
): Record<string, unknown> {
  const page = pageRecord(payload);
  const references = Array.isArray(page?.reference)
    ? page.reference.map((rawReference) => {
        const reference = asRecord(rawReference);
        return {
          relation:
            typeof reference?.text === "string"
              ? stripHtml(reference.text)
              : undefined,
          title:
            typeof reference?.subject === "string"
              ? reference.subject
              : undefined,
          citation:
            typeof reference?.zitation === "string"
              ? reference.zitation
              : undefined,
          url: toOfficialUrl(reference?.url),
        };
      })
    : [];
  return {
    title: typeof page?.title === "string" ? page.title : undefined,
    citation: typeof page?.zitation === "string" ? page.zitation : undefined,
    type: typeof page?.type === "string" ? page.type : undefined,
    legislativePeriod:
      typeof page?.gp_code === "string" ? page.gp_code : undefined,
    received: officialDate(page?.einlangen),
    source:
      typeof asRecord(payload)?.source === "string"
        ? asRecord(payload)?.source
        : undefined,
    phases: legislativeStages(payload),
    relatedRecords: references,
  };
}

export function extractParliamentVoteResults(
  payload: unknown,
): Array<Record<string, unknown>> {
  return legislativeStages(payload).flatMap((stage) => {
    if (
      !/(?:\bDafür\s*:|\bDagegen\s*:|\bangenommen\b|\babgelehnt\b|\beinstimmig\b)/iu.test(
        stage.text,
      )
    ) {
      return [];
    }
    const supportingText = /\bDafür\s*:\s*([\s\S]*?)(?=\bDagegen\s*:|$)/iu.exec(
      stage.text,
    )?.[1];
    const opposingText = /\bDagegen\s*:\s*([\s\S]*)$/iu.exec(stage.text)?.[1];
    const toGroups = (value: string | undefined) =>
      value === undefined || value.trim() === "-"
        ? []
        : value
            .split(/[,;]/u)
            .map((group) => group.trim())
            .filter(Boolean);
    const outcome = /\b(?:nicht angenommen|abgelehnt)\b/iu.test(stage.text)
      ? "rejected"
      : /\bangenommen\b/iu.test(stage.text)
        ? "accepted"
        : undefined;
    return [
      {
        phase: stage.phase,
        date: stage.date,
        outcome,
        supportingGroups: toGroups(supportingText),
        opposingGroups: toGroups(opposingText),
        resultText: stage.text,
        protocolReferences: stage.protocolReferences,
        documents: stage.documents,
      },
    ];
  });
}
