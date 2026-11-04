import { getJsonRecord, toOfficialUrl } from "../api/parliament-api.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  personIdFromPath,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import type { MemberChamber } from "./composition.js";

export type DeclarationCategory =
  "leading_position" | "paid_activity" | "honorary_position";

export interface Declaration {
  category: DeclarationCategory;
  organization: string;
  activity: string;
  /** Marked with * in the official list: the position brings no income. */
  unpaid: boolean;
}

export type IncomeStatus =
  "reported" | "no_income" | "not_required" | "pending";

export interface IncomeCategory {
  year: number;
  /** 1 to 5 (since 2021: 1 = 1 to 1,150 euros ... 5 = over 12,000 euros a month). */
  level: number | undefined;
  status: IncomeStatus;
  text: string;
}

export interface TransparencyDeclarations {
  declarations: Declaration[];
  incomeCategories: IncomeCategory[];
}

export interface MemberDeclarations extends TransparencyDeclarations {
  chamber: MemberChamber;
  name: string;
  personId: string | undefined;
  url: string | undefined;
  asOf: string | undefined;
}

export const DECLARATION_LABELS: Record<DeclarationCategory, string> = {
  leading_position: "Leitende Stellung",
  paid_activity: "Tätigkeit mit Einkommen",
  honorary_position: "Leitendes Ehrenamt",
};

export const INCOME_CATEGORY_RANGES: Record<number, string> = {
  1: "1–1.150 €",
  2: "1.151–4.000 €",
  3: "4.001–8.000 €",
  4: "8.001–12.000 €",
  5: "über 12.000 €",
};

export const TRANSPARENCY_LIST_PATHS: Record<MemberChamber, string> = {
  national_council: "/person/unvtrans/BezBegrBVGPar9-NR.html",
  federal_council: "/person/unvtrans/BezBegrBVGPar9-BR.html",
};

const DECLARATION_TABLES: Array<[string, DeclarationCategory]> = [
  ["z1Table", "leading_position"],
  ["z2Table", "paid_activity"],
  ["z3Table", "honorary_position"],
];

function tableRows(value: unknown): unknown[][] {
  const rows = asRecord(asRecord(value)?.data)?.rows;
  return Array.isArray(rows)
    ? rows.filter((row): row is unknown[] => Array.isArray(row))
    : [];
}

function cellText(value: unknown): string {
  return stripHtml(String(value ?? ""))
    .replace(/\s+/gu, " ")
    .trim();
}

function incomeCategory(year: unknown, value: unknown): IncomeCategory[] {
  const numericYear = Number(year);
  if (!Number.isInteger(numericYear)) return [];
  const text = cellText(value);
  const level = /^([1-5])\b/u.exec(text)?.[1];
  const status: IncomeStatus =
    level !== undefined
      ? "reported"
      : text === "-" || text === "–"
        ? "no_income"
        : /keine meldepflicht/iu.test(text)
          ? "not_required"
          : "pending";
  return [
    {
      year: numericYear,
      level: level === undefined ? undefined : Number(level),
      status,
      text,
    },
  ];
}

/** Parses the declaration tables of a person page or of the full list. */
export function parseTransparencyData(
  value: unknown,
): TransparencyDeclarations {
  const data = asRecord(value) ?? {};
  const declarations = DECLARATION_TABLES.flatMap(([key, category]) =>
    tableRows(data[key]).flatMap((row) => {
      const rawActivity = String(row[1] ?? "");
      const organization = cellText(row[0]);
      const activity = cellText(rawActivity.replace(/\*/gu, " "));
      if (organization === "" && activity === "") return [];
      return [
        { category, organization, activity, unpaid: rawActivity.includes("*") },
      ];
    }),
  );
  const incomeCategories = tableRows(data.einkTable)
    .flatMap((row) => incomeCategory(row[0], row[1]))
    .sort((left, right) => left.year - right.year);
  return { declarations, incomeCategories };
}

export function extractTransparencyList(
  payload: unknown,
  chamber: MemberChamber,
): MemberDeclarations[] {
  const content = asRecord(payload)?.content;
  const items = Array.isArray(content) ? content : [];
  return items.flatMap((item) => {
    const record = asRecord(item);
    if (record?.rendertype !== "unvtrans") return [];
    const data = asRecord(record.data);
    const header = stringValue(data?.header);
    if (header === undefined) return [];
    const path = /href=["'](\/person\/\d+)["']/u.exec(
      stringValue(data?.headerText) ?? "",
    )?.[1];
    return [
      {
        chamber,
        name: header
          .replace(/^(?:Abgeordneter?|Bundesrat|Bundesrätin)\s+/u, "")
          .trim(),
        personId: personIdFromPath(path),
        url: toOfficialUrl(path),
        asOf: officialDate(
          /\d{2}\.\d{2}\.\d{4}/u.exec(
            stringValue(data?.headerLabel) ?? "",
          )?.[0],
        ),
        ...parseTransparencyData(data?.unvtransData),
      },
    ];
  });
}

export async function getTransparencyList(
  chamber: MemberChamber,
): Promise<MemberDeclarations[]> {
  const entries = extractTransparencyList(
    await getJsonRecord(TRANSPARENCY_LIST_PATHS[chamber]),
    chamber,
  );
  if (entries.length === 0) {
    throw new Error(
      "The Parliament returned an empty list of declarations. Try again later.",
    );
  }
  return entries;
}

/**
 * The latest year for which most members have reported their income
 * category. Members report a year by 30 June of the next year.
 */
export function latestReportedIncomeYear(
  entries: TransparencyDeclarations[],
): number | undefined {
  const years = new Map<number, { done: number; total: number }>();
  for (const entry of entries) {
    for (const income of entry.incomeCategories) {
      const counts = years.get(income.year) ?? { done: 0, total: 0 };
      counts.total += 1;
      if (income.status !== "pending") counts.done += 1;
      years.set(income.year, counts);
    }
  }
  return [...years.entries()]
    .filter(([, counts]) => counts.done * 2 > counts.total)
    .map(([year]) => year)
    .sort((left, right) => right - left)[0];
}
