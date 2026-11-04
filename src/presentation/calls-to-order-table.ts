import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { normalizeSearchText } from "../shared/values.js";

export interface LinkWithStatus {
  url: string;
  reachable: boolean;
}

export interface CallsToOrderTableRow {
  recipient: string;
  personUrl: string | undefined;
  date: string | undefined;
  session: string;
  sessionCitation: string;
  sessionProtocol: LinkWithStatus | undefined;
  presidingOfficers: string[];
  count: number;
  passages: LinkWithStatus[];
}

const UNREACHABLE = " (nicht erreichbar)";

function protocolPassageLabel(url: string): string {
  const fragment = new URL(url).hash.slice(1);
  if (fragment.length === 0) return "Protokollstelle";
  try {
    return `RN/${decodeURIComponent(fragment).replace(/^RN\//u, "")}`;
  } catch {
    return `RN/${fragment.replace(/^RN\//u, "")}`;
  }
}

function sessionNumber(citation: string): number | undefined {
  const match = /^(\d+)/u.exec(citation);
  return match === null ? undefined : Number(match[1]);
}

function linkCell(label: string, link: LinkWithStatus | undefined): string {
  return (
    markdownLink(label, link?.url) +
    (link === undefined || link.reachable ? "" : UNREACHABLE)
  );
}

/**
 * One row for each member and sitting, in ascending order of date and
 * sitting number, with links to the protocol and the exact passages.
 */
export function callsToOrderDisplayTable(rows: CallsToOrderTableRow[]): string {
  const sorted = [...rows].sort((left, right) => {
    const leftDate = left.date ?? "";
    const rightDate = right.date ?? "";
    if (leftDate !== rightDate) {
      if (leftDate.length === 0) return 1;
      if (rightDate.length === 0) return -1;
      return leftDate.localeCompare(rightDate);
    }
    const leftNumber = sessionNumber(left.sessionCitation);
    const rightNumber = sessionNumber(right.sessionCitation);
    if (
      leftNumber !== undefined &&
      rightNumber !== undefined &&
      leftNumber !== rightNumber
    ) {
      return leftNumber - rightNumber;
    }
    return normalizeSearchText(left.recipient).localeCompare(
      normalizeSearchText(right.recipient),
    );
  });
  return markdownTable(
    [
      "Abgeordnete/r",
      "Anzahl",
      "Datum",
      "Vorsitz",
      "Protokoll",
      "Protokollstelle(n)",
    ],
    ["---", "---:", "---", "---", "---", "---"],
    sorted.map((row) => [
      markdownLink(row.recipient, row.personUrl),
      String(row.count),
      formatDisplayDate(row.date),
      markdownCell(row.presidingOfficers.join(", ")) || "–",
      linkCell(row.session, row.sessionProtocol),
      row.passages
        .map((passage) => linkCell(protocolPassageLabel(passage.url), passage))
        .join("<br>") || "–",
    ]),
  );
}
