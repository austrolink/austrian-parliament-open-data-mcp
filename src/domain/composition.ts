import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  searchFilter,
  searchFormList,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PEOPLE_RESPONSE_BYTES } from "../shared/constants.js";
import {
  personIdFromPath,
  stringArrayValue,
  stringValue,
  stripHtml,
} from "../shared/values.js";

export type MemberChamber = "national_council" | "federal_council";

export interface ChamberMember {
  personId: string | undefined;
  name: string;
  club: string;
  clubName: string | undefined;
  state: string | undefined;
  constituency: string | undefined;
  url: string | undefined;
}

export interface PresidiumMember {
  function: string;
  name: string;
  personId: string | undefined;
  url: string | undefined;
}

const PRESIDIUM_LIST_ID = 402;
const SPOKESPERSONS_LIST_ID = 403;

export interface Spokesperson {
  club: string;
  name: string;
  /** The areas as the club reports them, for example "Stv. Bildung". */
  areas: string[];
  personId: string | undefined;
  url: string | undefined;
}

const MEMBER_LISTS: Record<
  MemberChamber,
  { form: string; filters: Record<string, string[]> }
> = {
  national_council: {
    form: "WFW_002",
    filters: {
      STEP: ["1000"],
      NRBR: ["NR"],
      GP: ["AKT"],
      R_WF: ["FR"],
      R_PBW: ["WK"],
    },
  },
  federal_council: {
    form: "WFW_005",
    filters: { NRBR: ["BR"], GP: ["AKT"], R_WF: ["WP"] },
  },
};

function tooltipTitle(value: unknown): string | undefined {
  const text = stringValue(value);
  if (text === undefined) return undefined;
  const title = /title\s*=\s*"([^"]+)"/u.exec(text)?.[1];
  return title === undefined ? undefined : stripHtml(title);
}

function plainText(value: unknown): string | undefined {
  const text = stringValue(value);
  return text === undefined ? undefined : stripHtml(text) || undefined;
}

export function extractChamberMembers(
  result: FilterResult,
  chamber: MemberChamber,
): ChamberMember[] {
  return result.rows.flatMap((row) => {
    const name = plainText(getColumnValue(result, row, "Name"));
    const clubCell = getColumnValue(
      result,
      row,
      chamber === "national_council" ? "Klub" : "Fraktion",
    );
    const club = plainText(clubCell);
    if (name === undefined || club === undefined) return [];
    const stateCell = getColumnValue(result, row, "Bundesland");
    const link = getColumnValue(result, row, "link");
    return [
      {
        personId: personIdFromPath(link),
        name,
        club,
        clubName: tooltipTitle(clubCell),
        state: tooltipTitle(stateCell) ?? plainText(stateCell),
        constituency: plainText(getColumnValue(result, row, "Wahlkreis")),
        url: toOfficialUrl(link),
      },
    ];
  });
}

async function memberList(
  chamber: MemberChamber,
  gender: Record<string, string[]>,
): Promise<FilterResult> {
  const list = MEMBER_LISTS[chamber];
  const result = await searchFormList(
    list.form,
    { ...list.filters, ...gender },
    MAX_PEOPLE_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete member list. Try again later.",
    );
  }
  return result;
}

export async function getChamberMembers(
  chamber: MemberChamber,
): Promise<ChamberMember[]> {
  return extractChamberMembers(
    await memberList(chamber, { M: ["M"], W: ["W"] }),
    chamber,
  );
}

/** Numbers of women and men, from the gender filter of the member list. */
export async function getChamberGenderCounts(
  chamber: MemberChamber,
): Promise<{ women: number; men: number }> {
  const [women, men] = await Promise.all([
    memberList(chamber, { W: ["W"] }),
    memberList(chamber, { M: ["M"] }),
  ]);
  return { women: women.count, men: men.count };
}

export function extractPresidium(result: FilterResult): PresidiumMember[] {
  return result.rows
    .flatMap((row) => {
      const name = plainText(getColumnValue(result, row, "name"));
      const role = plainText(getColumnValue(result, row, "funktion"));
      if (name === undefined || role === undefined) return [];
      const link = getColumnValue(result, row, "biografie");
      const order = getColumnValue(result, row, "sortier");
      return [
        {
          order: typeof order === "number" ? order : 99,
          member: {
            function: role,
            name,
            personId: personIdFromPath(link),
            url: toOfficialUrl(link),
          },
        },
      ];
    })
    .sort((left, right) => left.order - right.order)
    .map(({ member }) => member);
}

export async function getPresidium(
  chamber: MemberChamber,
): Promise<PresidiumMember[]> {
  return extractPresidium(
    await searchFilter(
      PRESIDIUM_LIST_ID,
      { NRBR: [chamber === "national_council" ? "N" : "B"] },
      MAX_PEOPLE_RESPONSE_BYTES,
    ),
  );
}

export function extractSpokespersons(result: FilterResult): Spokesperson[] {
  return result.rows.flatMap((row) => {
    const club = plainText(getColumnValue(result, row, "Klub"));
    const name = plainText(getColumnValue(result, row, "Name"));
    if (club === undefined || name === undefined) return [];
    const link = getColumnValue(result, row, "Biografieseite");
    const areas = stringArrayValue(
      getColumnValue(result, row, "Bereich_JsonArray"),
    )
      .map((area) => stripHtml(area).trim())
      .filter(Boolean);
    return [
      {
        club,
        name,
        areas:
          areas.length > 0
            ? areas
            : (plainText(getColumnValue(result, row, "Bereich")) ?? "")
                .replace(/^[^-]+-\s*/u, "")
                .split(/;\s*/u)
                .filter(Boolean),
        personId: personIdFromPath(link),
        url: toOfficialUrl(link),
      },
    ];
  });
}

/** The area spokespersons (Bereichssprecher) that the clubs report. */
export async function getSpokespersons(): Promise<Spokesperson[]> {
  return extractSpokespersons(
    await searchFilter(
      SPOKESPERSONS_LIST_ID,
      { CODE: ["BS"] },
      MAX_PEOPLE_RESPONSE_BYTES,
    ),
  );
}
