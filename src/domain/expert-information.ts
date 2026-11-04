import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  getColumnValueByFieldName,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { apiDateRange, officialDate } from "../shared/dates.js";
import { stringArrayValue, stringValue } from "../shared/values.js";

export type ExpertSource =
  | "budget_office"
  | "research_service"
  | "library_and_archive"
  | "legal_monitoring";

export interface ExpertPublication {
  source: ExpertSource;
  date: string | undefined;
  category: string | undefined;
  title: string;
  url: string | undefined;
  topics: string[];
}

export interface AuditReport {
  date: string | undefined;
  citation: string | undefined;
  title: string;
  series: string | undefined;
  path: string | undefined;
  url: string | undefined;
}

const PUBLICATIONS_LIST_ID = 616;
const LEGAL_MONITORING_LIST_ID = 614;
const RECORDS_LIST_ID = 101;
const TYPES: Record<Exclude<ExpertSource, "legal_monitoring">, string[]> = {
  budget_office: ["budget"],
  research_service: ["fachinfos"],
  library_and_archive: ["literaturtipps", "archivtipps"],
};

function sourceOf(type: string | undefined): ExpertSource | undefined {
  if (type === "rechtsmonitoring") return "legal_monitoring";
  return (Object.keys(TYPES) as Array<keyof typeof TYPES>).find((source) =>
    TYPES[source].includes(type ?? ""),
  );
}

export function extractExpertPublications(
  result: FilterResult,
): ExpertPublication[] {
  return result.rows.flatMap((row) => {
    const title = stringValue(getColumnValueByFieldName(result, row, "TITEL"));
    const source = sourceOf(
      stringValue(getColumnValueByFieldName(result, row, "TYP")),
    );
    if (title === undefined || source === undefined) return [];
    return [
      {
        source,
        date: officialDate(getColumnValueByFieldName(result, row, "DATUM")),
        category: stringValue(
          getColumnValueByFieldName(result, row, "KATEGORIE_ANZ"),
        ),
        title,
        url: toOfficialUrl(getColumnValue(result, row, "uri")),
        topics: stringArrayValue(
          getColumnValueByFieldName(result, row, "THEMEN"),
        ),
      },
    ];
  });
}

async function publicationList(
  listId: number,
  filters: Record<string, string[]>,
): Promise<ExpertPublication[]> {
  const result = await searchFilter(
    listId,
    filters,
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of publications. Narrow the period.",
    );
  }
  return extractExpertPublications(result);
}

/** Publications of the Budget Office, the Research Service, and others. */
export async function getExpertPublications(
  sources: ExpertSource[],
  startDate: string | undefined,
  endDate: string | undefined,
): Promise<ExpertPublication[]> {
  const dates =
    startDate === undefined && endDate === undefined
      ? {}
      : {
          DATERANGE: apiDateRange(
            startDate ?? "1990-01-01",
            endDate ?? "2100-12-31",
          ),
        };
  const types = sources.flatMap((source) =>
    source === "legal_monitoring" ? [] : TYPES[source],
  );
  const lists = await Promise.all([
    types.length === 0
      ? Promise.resolve([])
      : publicationList(PUBLICATIONS_LIST_ID, { TYP: types, ...dates }),
    sources.includes("legal_monitoring")
      ? publicationList(LEGAL_MONITORING_LIST_ID, dates)
      : Promise.resolve([]),
  ]);
  return lists
    .flat()
    .sort((left, right) => (right.date ?? "").localeCompare(left.date ?? ""));
}

export function extractAuditReports(result: FilterResult): AuditReport[] {
  return result.rows.flatMap((row) => {
    const subject = stringValue(getColumnValueByFieldName(result, row, "PFAD"));
    if (subject === undefined) return [];
    const series = /–\s*(Reihe\s+[A-ZÄÖÜ]+\s+\d{4}\/\d+)\s*$/u.exec(
      subject,
    )?.[1];
    const url = toOfficialUrl(
      getColumnValueByFieldName(result, row, "HIS_URL"),
    );
    return [
      {
        date: officialDate(getColumnValueByFieldName(result, row, "DATUM")),
        citation: stringValue(
          getColumnValueByFieldName(result, row, "ZITATION"),
        ),
        title: subject
          .replace(/^Bericht des Rechnungshofes betreffend\s+/u, "")
          .replace(/\s*–\s*Reihe\s+[A-ZÄÖÜ]+\s+\d{4}\/\d+\s*$/u, ""),
        series,
        path: url === undefined ? undefined : new URL(url).pathname,
        url,
      },
    ];
  });
}

/** Reports of the Court of Audit (Rechnungshof) to the National Council. */
export async function getAuditReports(
  legislativePeriod: string | undefined,
  startDate: string | undefined,
  endDate: string | undefined,
): Promise<AuditReport[]> {
  const filters: Record<string, string[]> = { DOKTYP: ["BRH"] };
  if (legislativePeriod !== undefined) filters.GP_CODE = [legislativePeriod];
  if (startDate !== undefined || endDate !== undefined) {
    filters.DATUM_VON = apiDateRange(
      startDate ?? "1945-01-01",
      endDate ?? "2100-12-31",
    );
  }
  const result = await searchFilter(
    RECORDS_LIST_ID,
    filters,
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of reports. Narrow the period.",
    );
  }
  return extractAuditReports(result).sort((left, right) =>
    (right.date ?? "").localeCompare(left.date ?? ""),
  );
}
