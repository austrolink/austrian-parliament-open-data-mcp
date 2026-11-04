import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValueByFieldName,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  nestedRecords,
  stringArrayValue,
  stringValue,
} from "../shared/values.js";
import { pageRecord } from "./sessions.js";

export interface CallToOrder {
  date: string | undefined;
  chamber: string | undefined;
  record: string | undefined;
  recordPath: string | undefined;
  recordUrl: string | undefined;
  presidingOfficer: string | undefined;
  recipientLabel: string | undefined;
  recipientPersonId: string | undefined;
  club: string | undefined;
}

export function extractCallsToOrder(result: FilterResult): CallToOrder[] {
  return result.rows.map((row) => {
    const title = stringValue(getColumnValueByFieldName(result, row, "PFAD"));
    const separator = title?.indexOf(" - ") ?? -1;
    const recordPath = stringValue(
      getColumnValueByFieldName(result, row, "HIS_URL"),
    );
    return {
      date: officialDate(getColumnValueByFieldName(result, row, "DATUM")),
      chamber: stringValue(getColumnValueByFieldName(result, row, "NRBR")),
      record: stringValue(getColumnValueByFieldName(result, row, "ZITATION")),
      recordPath,
      recordUrl: toOfficialUrl(recordPath),
      presidingOfficer:
        title !== undefined && separator >= 0
          ? title.slice(0, separator).trim()
          : undefined,
      recipientLabel:
        title !== undefined && separator >= 0
          ? title.slice(separator + 3).trim()
          : title,
      recipientPersonId: stringArrayValue(
        getColumnValueByFieldName(result, row, "PAD_INTERN"),
      )[0],
      club: stringArrayValue(
        getColumnValueByFieldName(result, row, "FRAK_CODE"),
      )[0],
    };
  });
}

export interface CallToOrderReferences {
  callToOrderUrl: string | undefined;
  precedingUrls: string[];
  sessionCitation: string | undefined;
  sessionUrl: string | undefined;
  recipientName: string | undefined;
}

export interface SessionProtocolReference {
  sessionCitation: string | undefined;
  sessionProtocolUrl: string | undefined;
}

export function extractCallToOrderReferences(
  payload: unknown,
): CallToOrderReferences {
  const page = pageRecord(payload);
  const references: Array<{ title: string | undefined; url: string }> = [];
  for (const rawStage of Array.isArray(page?.stages) ? page.stages : []) {
    const stage = asRecord(rawStage);
    for (const rawReference of Array.isArray(stage?.fsth) ? stage.fsth : []) {
      const reference = asRecord(rawReference);
      const url = toOfficialUrl(reference?.url);
      if (url !== undefined) {
        references.push({ title: stringValue(reference?.title), url });
      }
    }
  }
  const callToOrder = references.find((reference) =>
    /\bOrdnungsrufe?\b/iu.test(reference.title ?? ""),
  );
  const session = (Array.isArray(page?.reference) ? page.reference : [])
    .map(asRecord)
    .find(
      (reference) =>
        typeof reference?.zitation === "string" &&
        /\/(?:NRSITZ|BRSITZ)$/u.test(reference.zitation),
    );
  const recipient = (Array.isArray(page?.names) ? page.names : [])
    .map(asRecord)
    .find((name) => typeof name?.name === "string");
  return {
    callToOrderUrl: callToOrder?.url,
    precedingUrls: references
      .filter((reference) => reference !== callToOrder)
      .map((reference) => reference.url),
    sessionCitation: stringValue(session?.zitation),
    sessionUrl: toOfficialUrl(session?.url),
    recipientName: stringValue(recipient?.name),
  };
}

export function extractSessionProtocolReference(
  payload: unknown,
): SessionProtocolReference {
  const records = nestedRecords(payload);
  const session =
    records.find(
      (record) =>
        typeof record.zitation === "string" &&
        /\/(?:NRSITZ|BRSITZ)$/u.test(record.zitation),
    ) ?? records.find((record) => Array.isArray(record.stdocuments));
  const protocolIndex = records.find(
    (record) =>
      typeof record.title === "string" &&
      /inhaltsverzeichnis der .+ sitzung/iu.test(record.title) &&
      Array.isArray(record.documents),
  );
  const documents = Array.isArray(protocolIndex?.documents)
    ? protocolIndex.documents
        .map(asRecord)
        .filter((document) => document !== undefined)
    : [];
  const protocolDocument = documents.find(
    (document) =>
      document.type === "HTML" && toOfficialUrl(document.link) !== undefined,
  );

  return {
    sessionCitation: stringValue(session?.zitation),
    sessionProtocolUrl: toOfficialUrl(protocolDocument?.link),
  };
}
