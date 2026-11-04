import type { ConsultationRecord, Statement } from "../domain/consultations.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";

const MOST_SUPPORTED = 5;

/** The statements with the most online supports, if any have supports. */
export function mostSupportedStatements(statements: Statement[]): Statement[] {
  return statements
    .filter((statement) => statement.supports > 0)
    .sort(
      (left, right) =>
        right.supports - left.supports || left.sortNumber - right.sortNumber,
    )
    .slice(0, MOST_SUPPORTED);
}

export function statementsDisplayMarkdown(
  record: ConsultationRecord,
  statements: Statement[],
  today: string,
  filterNote?: string,
  mostSupported: Statement[] = [],
): string {
  const title = [record.title, record.citation && `(${record.citation})`]
    .filter(Boolean)
    .join(" ");
  return [
    `### Stellungnahmen: ${markdownCell(title || record.path)}`,
    "",
    `Quelle: ${record.url ?? record.path} (Stand ${formatDisplayDate(today)})` +
      (filterNote === undefined ? "" : `. ${filterNote}`),
    "",
    markdownTable(
      ["Nr.", "Datum", "Absender", "Link"],
      ["---", "---", "---", "---"],
      statements.map((statement) => [
        statement.number,
        formatDisplayDate(statement.date),
        markdownCell(statement.sender),
        statement.url ?? "",
      ]),
    ),
    ...(mostSupported.length === 0
      ? []
      : [
          "",
          "#### Meistunterstützte Stellungnahmen",
          "",
          markdownTable(
            ["Nr.", "Absender", "Unterstützungen"],
            ["---", "---", "---:"],
            mostSupported.map((statement) => [
              statement.number,
              markdownLink(statement.sender, statement.url),
              statement.supports.toLocaleString("de-AT"),
            ]),
          ),
        ]),
  ].join("\n");
}
