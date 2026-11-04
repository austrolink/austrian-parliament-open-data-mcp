import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { apiDateRange, officialDate } from "../shared/dates.js";
import { stringValue, stripHtml } from "../shared/values.js";

const EVENTS_LIST_ID = 600;
/** Guided tours and visits to sittings are offers for visitors. */
const VISITOR_TYPES = new Set(["Führung", "Besuch einer Plenarsitzung"]);

export interface ParliamentEvent {
  date: string | undefined;
  time: string | undefined;
  title: string;
  type: string;
  body: string | undefined;
  place: string | undefined;
  url: string | undefined;
  agendaUrl: string | undefined;
  livestreamUrl: string | undefined;
  mediaRelevant: boolean;
}

function href(value: unknown): string | undefined {
  const text = stringValue(value);
  if (text === undefined) return undefined;
  const link = /href\s*=\s*["']([^"']+)["']/iu.exec(text)?.[1] ?? text;
  return toOfficialUrl(link) ?? (/^https:\/\//u.test(link) ? link : undefined);
}

export function extractEvents(result: FilterResult): ParliamentEvent[] {
  return result.rows.flatMap((row) => {
    const title = stringValue(getColumnValue(result, row, "TEXT"));
    const type = stringValue(getColumnValue(result, row, "TERMINART"));
    if (title === undefined || type === undefined) return [];
    const time = stripHtml(
      stringValue(getColumnValue(result, row, "ZEIT")) ?? "",
    )
      .replace(/\s+/gu, " ")
      .trim();
    return [
      {
        date: officialDate(getColumnValue(result, row, "DATUM")),
        time: time === "" || time === "..:.." ? undefined : time,
        title: stripHtml(title),
        type,
        body: stringValue(getColumnValue(result, row, "GREMIUM")),
        place: stringValue(getColumnValue(result, row, "ORT")),
        url: href(getColumnValue(result, row, "Link")),
        agendaUrl: href(getColumnValue(result, row, "Link2")),
        livestreamUrl: href(getColumnValue(result, row, "LIVESTREAMLINK")),
        mediaRelevant: getColumnValue(result, row, "MEDIENRELEVANT") === "J",
      },
    ];
  });
}

export async function getEvents(
  startDate: string,
  endDate: string,
  includeVisitorOffers = false,
): Promise<ParliamentEvent[]> {
  const result = await searchFilter(
    EVENTS_LIST_ID,
    { DATERANGE: apiDateRange(startDate, endDate) },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  return extractEvents(result)
    .filter((event) => includeVisitorOffers || !VISITOR_TYPES.has(event.type))
    .filter(
      (event) =>
        event.date === undefined ||
        (event.date >= startDate && event.date <= endDate),
    )
    .sort(
      (left, right) =>
        String(left.date ?? "").localeCompare(String(right.date ?? "")) ||
        String(left.time ?? "").localeCompare(String(right.time ?? "")),
    );
}
