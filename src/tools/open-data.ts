import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { searchFilter, searchPlenarySessions } from "../api/parliament-api.js";
import { searchParliamentPeople } from "../domain/people.js";
import {
  MAX_PEOPLE_RESPONSE_BYTES,
  MAX_PROTOCOL_RESPONSE_BYTES,
} from "../shared/constants.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

interface DatasetConfig {
  listId: number;
  dimensions: string;
  // The record types of the dataset, from its page in the Open Data catalog.
  // Without them, list 101 returns the records of all types.
  preset?: Record<string, string[]>;
}

const DATASET_FILTERS = {
  proceedings: {
    listId: 101,
    dimensions:
      "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, DOKTYP, PAD_INTERN, INRNUM, SW, EUROVOC, FRAK_CODE",
  },
  applications: {
    listId: 101,
    preset: { VHG: ["ANTR"] },
    dimensions:
      "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, DOKTYP, PAD_INTERN, INRNUM, SW, EUROVOC, FRAK_CODE",
  },
  committee_reports: {
    listId: 101,
    preset: { VHG: ["AUB", "AUB-BR"] },
    dimensions: "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, INRNUM, SW, EUROVOC",
  },
  decisions: {
    listId: 101,
    preset: { VHG: ["BNR"] },
    dimensions:
      "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, DOKTYP, INRNUM, SW, EUROVOC",
  },
  federal_council_applications: {
    listId: 101,
    preset: { NRBR: ["NR"], VHG: ["GABR", "GABR13"] },
    dimensions: "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, INRNUM, SW, EUROVOC",
  },
  government_bills: {
    listId: 101,
    preset: { NRBR: ["NR"], VHG: ["RV"] },
    dimensions: "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, INRNUM, SW, EUROVOC",
  },
  written_inquiries_national_council: {
    listId: 101,
    preset: { NRBR: ["NR"], VHG: ["J_JPR_M"] },
    dimensions:
      "NRBR, THEMEN, GP_CODE, DATUM_VON, VHG, DOKTYP, PAD_INTERN, INRNUM, SW, EUROVOC, FRAK_CODE",
  },
  written_inquiries_federal_council: {
    listId: 101,
    preset: { NRBR: ["BR"], VHG: ["J_JPR_M-BR"] },
    dimensions:
      "NRBR, THEMEN, GP_CODE, DATUM_VON, VHG, VHG2, PAD_INTERN, INRNUM, SW, EUROVOC, FRAK_CODE",
  },
  eu_main_committee_statements: {
    listId: 101,
    preset: { VHG: ["EU"], VHG2: ["S"] },
    dimensions: "NRBR, GP_CODE, DATUM_VON, VHG, VHG2, INRNUM",
  },
  eu_subcommittee_notices: {
    listId: 101,
    preset: { VHG: ["EU"], VHG2: ["MTEU"] },
    dimensions: "NRBR, GP_CODE, DATUM_VON, VHG, VHG2, INRNUM",
  },
  eu_main_committee_subcommittee_statements: {
    listId: 101,
    preset: { VHG: ["EU"], VHG2: ["SEU"] },
    dimensions: "NRBR, GP_CODE, DATUM_VON, VHG, VHG2, INRNUM",
  },
  eu_federal_council_statements: {
    listId: 101,
    preset: { VHG: ["EU"], VHG2: ["S-BR"] },
    dimensions: "NRBR, GP_CODE, DATUM_VON, VHG, VHG2, INRNUM",
  },
  eu_federal_council_notices: {
    listId: 101,
    preset: { VHG: ["EU"], VHG2: ["MT-BR"] },
    dimensions: "NRBR, GP_CODE, DATUM_VON, VHG, VHG2, INRNUM",
  },
  citizen_initiatives: {
    listId: 101,
    preset: { NRBR: ["NR"], VHG: ["BI"] },
    dimensions: "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, INRNUM, SW, EUROVOC",
  },
  petitions: {
    listId: 101,
    preset: { VHG: ["PET"] },
    dimensions:
      "THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, PAD_INTERN, INRNUM, SW, EUROVOC, FRAK_CODE",
  },
  participations: {
    listId: 143,
    dimensions: "THEMEN, BEGUTTYP, AKTIV, GP_CODE, DOKTYP",
  },
  protocols: { listId: 211, dimensions: "NBVS, GP_CODE, DATUM" },
  plenary_sessions: { listId: 11070, dimensions: "NRBRBV, GP" },
  people: { listId: 10400, dimensions: "NAME, FUNKTION" },
  parliamentarians: {
    listId: 409,
    dimensions:
      "Gremium, Gesetzgebungsperiode, Fraktion, Wahlpartei, Bundesland, Wahlkreis, GESCHL_CODE, PRAES",
  },
  press_correspondence: { listId: 110, dimensions: "STW, SACHB, THEMEN, JAHR" },
  events: {
    listId: 600,
    dimensions: "GREMIUM, TERMINART, ORT, THEMEN, DATERANGE, FORMAT",
  },
  committees: { listId: 2008, dimensions: "GREMIUM, GP_CODE, AUS_ART, AKTIV" },
  committee_memberships: { listId: 250, dimensions: "PAD_INTERN" },
} satisfies Record<string, DatasetConfig>;

type OpenDataDataset = keyof typeof DATASET_FILTERS;

/** The user filters, limited to the record types of the dataset. */
export function datasetFilters(
  dataset: string,
  preset: Record<string, string[]> | undefined,
  filters: Record<string, string[]>,
): Record<string, string[]> {
  const merged = { ...filters };
  for (const [dimension, values] of Object.entries(preset ?? {})) {
    const requested = filters[dimension] ?? [];
    const allowed = requested.filter((value) => values.includes(value));
    if (requested.length > 0 && allowed.length === 0) {
      throw new Error(
        `The ${dataset} dataset contains only ${dimension} ${values.join(", ")}. ` +
          "Use the proceedings dataset for other record types.",
      );
    }
    merged[dimension] = allowed.length > 0 ? allowed : [...values];
  }
  return merged;
}

export function registerOpenDataTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_open_data",
    {
      title: "Search Parliament Open Data",
      description:
        "Use for a named Open Data dataset when no specific tool fits, for example lists of government bills, " +
        "motions, petitions, protocols, events, or committees with official filters. Never ask the user for a " +
        "filter ID. Filter dimensions: proceedings/applications THEMEN, NRBR, GP_CODE, DATUM_VON, VHG, " +
        "DOKTYP, PAD_INTERN, INRNUM, SW, EUROVOC, FRAK_CODE; protocols NBVS, GP_CODE, DATUM; plenary_sessions " +
        "NRBRBV, GP; people NAME, FUNKTION; press_correspondence STW, SACHB, THEMEN, JAHR; events GREMIUM, " +
        "TERMINART, ORT, THEMEN, DATERANGE, FORMAT; committees GREMIUM, GP_CODE, AUS_ART, AKTIV. Record " +
        "datasets keep their record type. `query` only filters the returned rows; use `filters` to reduce " +
        "large results. Date filters take [start, exclusive end]; one date means from that date on. For " +
        "people, use search_parliament_people, not `parliamentarians`.",
      inputSchema: {
        dataset: z
          .enum(
            Object.keys(DATASET_FILTERS) as [
              OpenDataDataset,
              ...OpenDataDataset[],
            ],
          )
          .describe("Dataset category from the user's question."),
        query: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Text to match in the returned rows."),
        filters: z
          .record(
            z.string().min(1).max(80),
            z.array(z.string().max(200)).max(20),
          )
          .refine((value) => Object.keys(value).length <= 20)
          .default({})
          .describe("Filter dimensions with string-array values."),
        max_results: z.number().int().min(1).max(25).default(10),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ dataset, query, filters: requestedFilters, max_results }) => {
      const datasetConfig: DatasetConfig = DATASET_FILTERS[dataset];
      const allowedDimensions = new Set(
        datasetConfig.dimensions.split(",").map((item) => item.trim()),
      );
      const unknownDimensions = Object.keys(requestedFilters).filter(
        (dimension) => !allowedDimensions.has(dimension),
      );
      if (unknownDimensions.length > 0) {
        throw new Error(
          `Unsupported filter dimension for ${dataset}: ${unknownDimensions.join(", ")}. ` +
            `Use only these dimensions: ${[...allowedDimensions].join(", ")}.`,
        );
      }

      if (
        dataset === "parliamentarians" &&
        Object.keys(requestedFilters).length === 0
      ) {
        throw new Error(
          "The parliamentarians dataset requires at least one documented filter. " +
            "For a person lookup, use search_parliament_people or the people dataset.",
        );
      }

      const filters = datasetFilters(
        dataset,
        datasetConfig.preset,
        requestedFilters,
      );
      const result =
        dataset === "people" &&
        query !== undefined &&
        Object.keys(filters).length === 0
          ? await searchParliamentPeople(query)
          : dataset === "plenary_sessions"
            ? await searchPlenarySessions(filters, MAX_PROTOCOL_RESPONSE_BYTES)
            : await searchFilter(
                datasetConfig.listId,
                filters,
                dataset === "people"
                  ? MAX_PEOPLE_RESPONSE_BYTES
                  : MAX_PROTOCOL_RESPONSE_BYTES,
              );
      if (result.count > result.rows.length) {
        throw new Error(
          `The Parliament returned an incomplete ${dataset} result. Narrow the filters and try again.`,
        );
      }
      const searchTerms =
        query === undefined ? [] : normalizeSearchText(query).split(/\s+/u);
      const matchedRows =
        searchTerms.length === 0
          ? result.rows
          : result.rows.filter((row) => {
              const normalizedRow = normalizeSearchText(JSON.stringify(row));
              return searchTerms.every((term) => normalizedRow.includes(term));
            });
      const items = matchedRows.slice(0, max_results);

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/index.html",
        dataset,
        ...(datasetConfig.preset === undefined ? {} : { filters }),
        sourceTotal: result.count,
        matched: matchedRows.length,
        returned: items.length,
        columns: result.header,
        rows: items,
      });
    },
  );
}
