import { cacheKey, DAY_MS, MINUTE_MS } from "./cache.js";
import { cachedRequest } from "./parliament-api.js";
import { asRecord, stringValue } from "../shared/values.js";

/** Open Government Data interface of the RIS (Rechtsinformationssystem des Bundes). */
const RIS_API = "https://data.bka.gv.at/ris/api/v2.6/Bundesrecht";
const MAX_RIS_RESPONSE_BYTES = 4 * 1024 * 1024;
const RIS_ORIGIN = /^https:\/\/(?:www|ogd)\.ris\.bka\.gv\.at\//u;

export interface GazetteEntry {
  number: string;
  issued: string | undefined;
  type: string | undefined;
  shortTitle: string | undefined;
  title: string | undefined;
  url: string | undefined;
  pdfUrl: string | undefined;
  legislativePeriod: string | undefined;
  nationalCouncilDate: string | undefined;
  nationalCouncilSession: string | undefined;
  federalCouncilDate: string | undefined;
  federalCouncilSession: string | undefined;
  governmentBills: string[];
  motions: string[];
  committeeReports: string[];
  federalCouncilReports: string[];
  celex: string[];
}

function items(value: unknown): string[] {
  const item = asRecord(value)?.item;
  const list = Array.isArray(item) ? item : [item];
  return list.flatMap((entry) => {
    const text = typeof entry === "number" ? String(entry) : stringValue(entry);
    return text === undefined ? [] : [text];
  });
}

function risUrl(value: unknown): string | undefined {
  const url = stringValue(value);
  return url !== undefined && RIS_ORIGIN.test(url) ? url : undefined;
}

function documentList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

export function parseGazetteEntries(payload: unknown): {
  hits: number;
  entries: GazetteEntry[];
} {
  const result = asRecord(asRecord(payload)?.OgdSearchResult);
  if (result === undefined) {
    throw new Error("The RIS returned an unexpected response.");
  }
  const error = asRecord(result.Error);
  if (error !== undefined) {
    throw new Error(
      `The RIS rejected the search: ${stringValue(error.Message) ?? "unknown error"}.`,
    );
  }
  const documents = asRecord(result.OgdDocumentResults);
  const hits = Number(asRecord(documents?.Hits)?.["#text"] ?? 0);
  const entries = documentList(documents?.OgdDocumentReference).flatMap(
    (rawDocument) => {
      const data = asRecord(asRecord(rawDocument)?.Data);
      const law = asRecord(asRecord(data?.Metadaten)?.Bundesrecht);
      const gazette = asRecord(law?.BgblAuth);
      const number = stringValue(gazette?.Bgblnummer);
      if (law === undefined || gazette === undefined || number === undefined) {
        return [];
      }
      const content = asRecord(
        asRecord(asRecord(data?.Dokumentliste)?.ContentReference)?.Urls,
      );
      const pdf = documentList(content?.ContentUrl)
        .map(asRecord)
        .find((entry) => stringValue(entry?.DataType) === "Authentisch");
      return [
        {
          number,
          issued: stringValue(gazette.Ausgabedatum),
          type: stringValue(gazette.Typ),
          shortTitle: stringValue(law.Kurztitel),
          title: stringValue(law.Titel),
          url: risUrl(law.Eli),
          pdfUrl: risUrl(pdf?.Url),
          legislativePeriod: stringValue(gazette.Gesetzgebungsperiode),
          nationalCouncilDate: stringValue(gazette.DatumNationalrat),
          nationalCouncilSession: stringValue(gazette.NummerNationalrat),
          federalCouncilDate: stringValue(gazette.DatumBundesrat),
          federalCouncilSession: stringValue(gazette.NummerBundesrat),
          governmentBills: items(gazette.Regierungsvorlage),
          motions: items(gazette.Initiativantrag),
          committeeReports: items(gazette.AusschussberichtNationalrat),
          federalCouncilReports: items(gazette.AusschussberichtBundesrat),
          celex: items(gazette.CelexNummer),
        },
      ];
    },
  );
  return { hits: Number.isFinite(hits) ? hits : entries.length, entries };
}

/** Searches the authentic Federal Law Gazette (BGBl., since 2004) in the RIS. */
export async function searchFederalLawGazette(
  parameters: Record<string, string>,
): Promise<{ hits: number; entries: GazetteEntry[] }> {
  const url = new URL(RIS_API);
  url.searchParams.set("Applikation", "BgblAuth");
  url.searchParams.set("DokumenteProSeite", "OneHundred");
  for (const [key, value] of Object.entries(parameters)) {
    url.searchParams.set(key, value);
  }
  return cachedRequest({
    key: cacheKey("GET", url.href),
    url,
    init: { method: "GET", headers: { Accept: "application/json" } },
    maxBytes: MAX_RIS_RESPONSE_BYTES,
    parse: (text) => parseGazetteEntries(JSON.parse(text) as unknown),
    // A gazette does not change after it is issued; new issues appear daily.
    ttlMs: (text) =>
      /"#text"\s*:\s*"0"/u.test(text) ? 30 * MINUTE_MS : DAY_MS,
    failure: (status) => `The RIS search failed with HTTP ${status}.`,
    tooLarge: `The RIS response exceeds the ${MAX_RIS_RESPONSE_BYTES}-byte limit.`,
    empty: "The RIS returned an empty response.",
  });
}

/** Accepts "BGBl. I Nr. 91/2026", "I 91/2026", or "91/2026" (part I). */
export function parseGazetteNumber(value: string): string | undefined {
  const match =
    /^(?:BGBl\.?\s*)?(?:(I{1,3})\s*)?(?:Nr\.?\s*)?(\d{1,4})\s*\/\s*(\d{4})$/iu.exec(
      value.trim(),
    );
  if (match === null) return undefined;
  const part = (match[1] ?? "I").toUpperCase();
  return `BGBl. ${part} Nr. ${Number(match[2])}/${match[3]}`;
}

export async function getGazetteEntry(
  number: string,
): Promise<GazetteEntry | undefined> {
  const { entries } = await searchFederalLawGazette({ Bgblnummer: number });
  return entries.find((entry) => entry.number === number);
}
