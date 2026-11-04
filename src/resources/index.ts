import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toOfficialUrl } from "../api/parliament-api.js";
import { DOCUMENT_TYPES } from "../data/document-types.js";
import { getCommittees } from "../domain/committee-page.js";
import type { GlossaryName } from "../domain/glossary.js";
import {
  findGlossaryEntries,
  getGlossary,
  GLOSSARIES,
  isGlossaryName,
} from "../domain/glossary.js";
import { getLegislativePeriods } from "../domain/history.js";
import { currentLegislativePeriod } from "../domain/sessions.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { normalizeSearchText } from "../shared/values.js";

const MARKDOWN = "text/markdown";
const MAX_COMPLETIONS = 20;
const CHAMBERS = {
  "national-council": "national_council",
  "federal-council": "federal_council",
} as const;
const CHAMBER_TITLES: Record<keyof typeof CHAMBERS, string> = {
  "national-council": "Ausschüsse des Nationalrates",
  "federal-council": "Ausschüsse des Bundesrates",
};

type ChamberKey = keyof typeof CHAMBERS;

function variable(value: string | string[] | undefined): string {
  const text = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function markdownResource(uri: URL, text: string) {
  return { contents: [{ uri: uri.href, mimeType: MARKDOWN, text }] };
}

function glossaryName(value: string | string[] | undefined): GlossaryName {
  const name = variable(value);
  if (!isGlossaryName(name)) {
    throw new Error(
      `Unknown glossary "${name}". Glossaries: ${Object.keys(GLOSSARIES).join(", ")}.`,
    );
  }
  return name;
}

function chamberKey(value: string | string[] | undefined): ChamberKey {
  const key = variable(value);
  if (!Object.hasOwn(CHAMBERS, key)) {
    throw new Error(
      `Unknown chamber "${key}". Use national-council or federal-council.`,
    );
  }
  return key as ChamberKey;
}

function completeKeys(keys: string[], value: string): string[] {
  const wanted = normalizeSearchText(value);
  return keys.filter((key) => key.startsWith(wanted)).slice(0, MAX_COMPLETIONS);
}

async function completeTerm(
  value: string,
  context: { arguments?: Record<string, string> } | undefined,
): Promise<string[]> {
  const name = context?.arguments?.name;
  if (name === undefined || !isGlossaryName(name) || value.length === 0) {
    return [];
  }
  return findGlossaryEntries(await getGlossary(name), value)
    .slice(0, MAX_COMPLETIONS)
    .map((entry) => entry.title);
}

/** Reference data that users can add to the chat context. */
export function registerParliamentResources(server: McpServer): void {
  server.registerResource(
    "document-types",
    "parliament://document-types",
    {
      title: "Dokumenttypen der Websuche",
      description:
        "Codes of the document types for the document_types filter of search_parliament_website.",
      mimeType: MARKDOWN,
    },
    (uri) =>
      markdownResource(
        uri,
        [
          "# Dokumenttypen der Websuche",
          "",
          markdownTable(
            ["Code", "Dokumenttyp"],
            ["---", "---"],
            Object.entries(DOCUMENT_TYPES).map(([code, label]) => [
              markdownCell(code),
              markdownCell(label),
            ]),
          ),
        ].join("\n"),
      ),
  );

  server.registerResource(
    "glossary",
    new ResourceTemplate("parliament://glossary/{name}", {
      list: () => ({
        resources: Object.entries(GLOSSARIES).map(([name, title]) => ({
          uri: `parliament://glossary/${name}`,
          name: `glossary-${name}`,
          title,
          mimeType: MARKDOWN,
        })),
      }),
      complete: {
        name: (value) => completeKeys(Object.keys(GLOSSARIES), value),
      },
    }),
    {
      title: "Glossare des Parlaments",
      description:
        "The terms of a glossary of the Parliament with links. Use parliament://glossary/{name}/{term} for the text of one term.",
      mimeType: MARKDOWN,
    },
    async (uri, variables) => {
      const name = glossaryName(variables.name);
      const entries = await getGlossary(name);
      return markdownResource(
        uri,
        [
          `# ${GLOSSARIES[name]}`,
          "",
          `Quelle: ${toOfficialUrl(`/verstehen/glossare/${name}`) ?? ""}`,
          "",
          ...entries.map(
            (entry) => `- ${markdownLink(entry.title, entry.url)}`,
          ),
        ].join("\n"),
      );
    },
  );

  server.registerResource(
    "glossary-term",
    new ResourceTemplate("parliament://glossary/{name}/{term}", {
      list: undefined,
      complete: {
        name: (value) => completeKeys(Object.keys(GLOSSARIES), value),
        term: completeTerm,
      },
    }),
    {
      title: "Begriff aus einem Glossar",
      description:
        "The explanation of one term from a glossary of the Parliament.",
      mimeType: MARKDOWN,
    },
    async (uri, variables) => {
      const name = glossaryName(variables.name);
      const term = variable(variables.term);
      const [entry, ...others] = findGlossaryEntries(
        await getGlossary(name),
        term,
      );
      if (entry === undefined) {
        throw new Error(`The ${GLOSSARIES[name]} has no term "${term}".`);
      }
      return markdownResource(
        uri,
        [
          `# ${entry.title}`,
          "",
          entry.text,
          "",
          `Quelle: ${markdownLink(GLOSSARIES[name], entry.url)}`,
          ...(others.length === 0
            ? []
            : [
                "",
                `Weitere Begriffe: ${others
                  .slice(0, 10)
                  .map((other) => other.title)
                  .join(", ")}`,
              ]),
        ].join("\n"),
      );
    },
  );

  server.registerResource(
    "committees",
    new ResourceTemplate("parliament://committees/{chamber}", {
      list: () => ({
        resources: (Object.keys(CHAMBERS) as ChamberKey[]).map((key) => ({
          uri: `parliament://committees/${key}`,
          name: `committees-${key}`,
          title: CHAMBER_TITLES[key],
          mimeType: MARKDOWN,
        })),
      }),
      complete: {
        chamber: (value) => completeKeys(Object.keys(CHAMBERS), value),
      },
    }),
    {
      title: "Ausschüsse",
      description:
        "The committees of the National Council (current legislative period) or of the Federal Council, with codes and links.",
      mimeType: MARKDOWN,
    },
    async (uri, variables) => {
      const key = chamberKey(variables.chamber);
      const committees = await getCommittees(
        CHAMBERS[key],
        currentLegislativePeriod(),
      );
      return markdownResource(
        uri,
        [
          `# ${CHAMBER_TITLES[key]}`,
          "",
          markdownTable(
            ["Ausschuss", "Code"],
            ["---", "---"],
            committees.map((committee) => [
              markdownLink(committee.name, toOfficialUrl(committee.path)),
              markdownCell(committee.citation ?? "–"),
            ]),
          ),
        ].join("\n"),
      );
    },
  );

  server.registerResource(
    "legislative-periods",
    "parliament://legislative-periods",
    {
      title: "Gesetzgebungsperioden",
      description:
        "The legislative periods of the National Council since 1920 with their first and last sittings.",
      mimeType: MARKDOWN,
    },
    async (uri) => {
      const periods = await getLegislativePeriods();
      return markdownResource(
        uri,
        [
          "# Gesetzgebungsperioden des Nationalrates",
          "",
          markdownTable(
            ["GP", "Erste Sitzung", "Letzte Sitzung", "Sitzungen"],
            ["---", "---", "---", "---:"],
            [...periods]
              .reverse()
              .map((period) => [
                period.period,
                formatDisplayDate(period.firstSitting),
                formatDisplayDate(period.lastSitting),
                String(period.sittings),
              ]),
          ),
        ].join("\n"),
      );
    },
  );
}
