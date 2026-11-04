import { checkOfficialTranscriptLinks } from "../api/parliament-api.js";
import { officialDate } from "./dates.js";
import { asRecord } from "./values.js";

export async function auditProtocolLinks(
  response: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const referenceDates = new Map<string, string | undefined>();
  const collectLinks = (value: unknown, inheritedDate?: string): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectLinks(item, inheritedDate);
      return;
    }
    const record = asRecord(value);
    if (record === undefined) return;
    const date = officialDate(record.date) ?? inheritedDate;
    for (const [key, item] of Object.entries(record)) {
      if (
        (key === "transcriptUrl" ||
          key === "protocolUrl" ||
          key === "sessionProtocolUrl") &&
        typeof item === "string"
      ) {
        if (referenceDates.get(item) === undefined) {
          referenceDates.set(item, date);
        }
      } else {
        collectLinks(item, date);
      }
    }
  };
  collectLinks(response);

  const linkChecks = await checkOfficialTranscriptLinks(
    [...referenceDates.keys()],
    referenceDates,
  );
  const failuresByUrl = new Map(
    linkChecks
      .filter((check) => !check.reachable)
      .map((check) => [
        check.url,
        {
          reachable: false,
          ...(check.httpStatus === undefined
            ? {}
            : { httpStatus: check.httpStatus }),
          ...(check.error === undefined ? {} : { error: check.error }),
        },
      ]),
  );
  const annotateLinks = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(annotateLinks);
    const record = asRecord(value);
    if (record === undefined) return value;

    const annotated = Object.fromEntries(
      Object.entries(record).map(([key, item]) => [key, annotateLinks(item)]),
    );
    for (const [urlKey, checkKey] of [
      ["transcriptUrl", "protocolLinkCheck"],
      ["protocolUrl", "protocolLinkCheck"],
      ["sessionProtocolUrl", "sessionProtocolLinkCheck"],
    ] as const) {
      const link = record[urlKey];
      if (typeof link !== "string") continue;
      const failure = failuresByUrl.get(link);
      if (failure !== undefined) annotated[checkKey] = failure;
    }
    return annotated;
  };
  const result = asRecord(annotateLinks(response));
  if (result === undefined) {
    throw new Error("Protocol link audit returned an invalid result.");
  }

  return {
    ...result,
    protocolLinkSummary: {
      checked: linkChecks.length,
      reachable: linkChecks.length - failuresByUrl.size,
      unreachable: failuresByUrl.size,
      answeredFromCache: linkChecks.filter((check) => check.fromCache === true)
        .length,
    },
    unreachableProtocolLinks: [...failuresByUrl].map(([url, failure]) => ({
      url,
      ...failure,
    })),
  };
}
