import { stringValue } from "./values.js";

export function markdownCell(value: string): string {
  return value
    .replace(/\\/gu, "\\\\")
    .replace(/\|/gu, "\\|")
    .replace(/\r?\n/gu, " ");
}

export function markdownLink(label: string, url: unknown): string {
  const safeLabel = markdownCell(label).replace(/([[\]])/gu, "\\$1");
  const href = stringValue(url);
  return href === undefined ? safeLabel : `[${safeLabel}](${href})`;
}

export function formatDisplayDate(value: unknown): string {
  const date = stringValue(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date ?? "");
  return match === null ? (date ?? "–") : `${match[3]}.${match[2]}.${match[1]}`;
}

export function markdownTable(
  header: string[],
  separator: string[],
  rows: string[][],
): string {
  return [
    `| ${header.join(" | ")} |`,
    `|${separator.join("|")}|`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}
