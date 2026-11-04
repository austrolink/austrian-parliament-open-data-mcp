import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValueByFieldName,
  getJsonRecord,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  getColumnByLabel,
  stringArrayValue,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import type { TransparencyDeclarations } from "./transparency.js";
import { parseTransparencyData } from "./transparency.js";

export interface PersonMandate {
  title: string;
  body: string | undefined;
  party: string | undefined;
  club: string | undefined;
  constituency: string | undefined;
  startDate: string | undefined;
  endDate: string | undefined;
  active: boolean;
}

export interface PersonTransparency extends TransparencyDeclarations {
  list: string | undefined;
  documentUrl: string | undefined;
}

export interface PersonProfile {
  personId: string;
  name: string;
  url: string | undefined;
  active: boolean;
  seat: string | undefined;
  born: string | undefined;
  died: string | undefined;
  occupation: string | undefined;
  career: string[];
  education: string[];
  politicalFunctions: string[];
  notes: string | undefined;
  mandates: PersonMandate[];
  transparency: PersonTransparency[];
  links: Array<{ type: string; url: string }>;
}

export interface PersonActivity {
  date: string | undefined;
  typeCode: string | undefined;
  type: string | undefined;
  number: string | undefined;
  title: string | undefined;
  status: string | undefined;
  chamber: string | undefined;
  url: string | undefined;
}

function textList(value: unknown): string[] {
  return stringArrayValue(value)
    .map((item) => stripHtml(item))
    .filter(Boolean);
}

function withoutPrefix(value: unknown, prefix: RegExp): string | undefined {
  const text = stringValue(value);
  return text === undefined ? undefined : text.replace(prefix, "").trim();
}

function extractMandates(value: unknown): PersonMandate[] {
  const mandates = asRecord(value)?.mandate;
  if (!Array.isArray(mandates)) return [];
  return mandates
    .flatMap((rawMandate) => {
      const mandate = asRecord(rawMandate);
      const title =
        stringValue(mandate?.bez) ?? stringValue(mandate?.funktion_text);
      if (mandate === undefined || title === undefined) return [];
      return [
        {
          title,
          body: stringValue(mandate.gremium),
          party: stringValue(mandate.wahlpartei),
          club: stringValue(mandate.klub),
          constituency: stringValue(mandate.wahlkreis),
          startDate: officialDate(
            stringValue(mandate.mandatVon) ?? stringValue(mandate.funktion_von),
          ),
          endDate: officialDate(
            stringValue(mandate.mandatBis) ?? stringValue(mandate.funktion_bis),
          ),
          active: mandate.aktiv === true,
        },
      ];
    })
    .sort(
      (left, right) =>
        Number(right.active) - Number(left.active) ||
        (right.startDate ?? "").localeCompare(left.startDate ?? ""),
    );
}

function extractTransparency(value: unknown): PersonTransparency[] {
  const section = asRecord(value);
  if (section === undefined) return [];
  const documentUrl = (
    Array.isArray(section.linkliste) ? section.linkliste : []
  )
    .flatMap((entry) => {
      const documents = asRecord(entry)?.documents;
      return Array.isArray(documents) ? documents : [];
    })
    .map((document) => stringValue(asRecord(document)?.link))
    .find((link) => link?.startsWith("/dokument/unvtrans/person/"));
  return Object.keys(section)
    .filter((key) => key.startsWith("unvtransData"))
    .map((key) => {
      const suffix = key.slice("unvtransData".length);
      return {
        list: stringValue(section[`header${suffix}`]),
        documentUrl: suffix === "" ? toOfficialUrl(documentUrl) : undefined,
        ...parseTransparencyData(section[key]),
      };
    });
}

function extractLinks(value: unknown): Array<{ type: string; url: string }> {
  const entries = asRecord(value)?.socialMedia;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((rawEntry) => {
    const entry = asRecord(rawEntry);
    const url = stringValue(entry?.url);
    return url === undefined || !/^https?:\/\//iu.test(url)
      ? []
      : [{ type: stringValue(entry?.type)?.toLowerCase() ?? "website", url }];
  });
}

export function extractPersonProfile(
  payload: unknown,
  personId: string,
): PersonProfile {
  const content = asRecord(asRecord(payload)?.content);
  const heading = asRecord(content?.headingbox);
  const info = asRecord(content?.personInfo);
  const biography = asRecord(content?.biografie);
  const short = asRecord(biography?.kurzbiografie);
  const name = stringValue(heading?.title_plain) ?? stringValue(heading?.title);
  if (content === undefined || name === undefined) {
    throw new Error(
      `The Parliament returned no person page for the ID ${personId}.`,
    );
  }
  const notes = stringValue(short?.sonstiges);
  return {
    personId,
    name: stripHtml(name),
    url: toOfficialUrl(`/person/${personId}`),
    active: info?.aktiv === true,
    seat: stringValue(info?.sitzplatz),
    born: withoutPrefix(short?.gebtext, /^Geb\.:\s*/u),
    died: withoutPrefix(short?.sterbtext, /^Verst\.:\s*/u),
    occupation: stringValue(short?.beruflicheTaetigkeit),
    career: textList(short?.beruflicherWerdegang),
    education: textList(short?.bildungsweg),
    politicalFunctions: textList(short?.politischeFunktionen),
    notes: notes === undefined ? undefined : stripHtml(notes) || undefined,
    mandates: extractMandates(biography?.mandatefunktionen),
    transparency: extractTransparency(content.unvtrans),
    links: extractLinks(content.kontakt),
  };
}

export async function getPersonProfile(
  personId: string,
): Promise<PersonProfile> {
  return extractPersonProfile(
    await getJsonRecord(`/person/${personId}`),
    personId,
  );
}

function activityStatus(row: unknown[]): string | undefined {
  for (const cell of row) {
    if (typeof cell !== "string" || !cell.includes("Status:")) continue;
    const status = /Status:\s*([\s\S]*?)\s*(?:<br|$)/u.exec(cell)?.[1];
    if (status !== undefined) return stripHtml(status) || undefined;
  }
  return undefined;
}

export function extractPersonActivities(
  result: FilterResult,
): PersonActivity[] {
  return result.rows
    .map((row) => {
      const sortDate = stringValue(getColumnByLabel(result, row, "sortdate"));
      const date = /^(\d{4})(\d{2})(\d{2})/u.exec(sortDate ?? "");
      return {
        date:
          date === null
            ? officialDate(getColumnByLabel(result, row, "Aktualisierung"))
            : `${date[1]}-${date[2]}-${date[3]}`,
        typeCode: stringValue(getColumnValueByFieldName(result, row, "ityp")),
        type: stringValue(getColumnByLabel(result, row, "Ityp Komm")),
        number: stringValue(getColumnByLabel(result, row, "Nr")),
        title: stringValue(getColumnByLabel(result, row, "Betreff")),
        status: activityStatus(row),
        chamber: stringValue(getColumnValueByFieldName(result, row, "gremium")),
        url: toOfficialUrl(getColumnByLabel(result, row, "Link")),
      };
    })
    .sort((left, right) => (right.date ?? "").localeCompare(left.date ?? ""));
}

export async function getPersonActivities(
  personId: string,
): Promise<{ activities: PersonActivity[]; complete: boolean }> {
  const result = await searchFilter(
    25,
    { PAD_INTERN: [personId] },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  return {
    activities: extractPersonActivities(result),
    complete: result.count <= result.rows.length,
  };
}
