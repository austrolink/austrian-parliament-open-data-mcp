import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { addDays, daysBetween, viennaDate } from "../api/cache.js";
import type { GovernmentRole } from "../domain/government.js";
import {
  findGovernmentRoles,
  getGovernmentRoles,
  rolesAt,
} from "../domain/government.js";
import { getAnswerDates, getInquiries } from "../domain/inquiries.js";
import {
  peopleNamesById,
  resolveParliamentPerson,
  searchParliamentPeople,
} from "../domain/people.js";
import { END_DATE_TEXT, START_DATE_TEXT } from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import {
  normalizeSearchText,
  optionalPart,
  textResult,
} from "../shared/values.js";

/** Presidents and committee chairs answer inquiries of type JPR. */
function presidingOfficerIds(
  people: Awaited<ReturnType<typeof searchParliamentPeople>>,
): Set<string> {
  const functionIndex = people.header.findIndex(
    (column) => column.label === "Funktion",
  );
  const linkIndex = people.header.findIndex(
    (column) => column.label === "link",
  );
  const ids = new Set<string>();
  for (const row of people.rows) {
    const role = normalizeSearchText(String(row[functionIndex] ?? ""));
    const id = /^\/person\/(\d+)$/u.exec(String(row[linkIndex] ?? ""))?.[1];
    if (id !== undefined && /prasident|ausschussvorsitz/u.test(role)) {
      ids.add(id);
    }
  }
  return ids;
}

/** Answers can arrive months after the deadline; read answers this long after the range. */
const ANSWER_WINDOW_DAYS = 180;

export function registerInquiriesTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_inquiries",
    {
      title: "Search written inquiries and answers",
      description:
        "Use for written parliamentary inquiries (schriftliche Anfragen) of the National Council or Federal " +
        "Council over up to 366 days, with their answers. Filter by asking member, addressed minister or " +
        "ministry, party, status (open, overdue after the two-month deadline, answered, urgent), and title " +
        "words. Returns counts, the answer rate and average answer days per addressee, and the inquiries with " +
        "links to the answers.",
      inputSchema: {
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        asker: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Member who asked."),
        addressee: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Minister or ministry, for example Karner or Justiz."),
        party: z
          .string()
          .min(2)
          .max(20)
          .optional()
          .describe("Party of the askers, for example FPÖ."),
        status: z
          .enum(["all", "open", "overdue", "answered", "urgent"])
          .default("all"),
        query: z
          .string()
          .min(2)
          .max(200)
          .optional()
          .describe("Words in the title."),
        max_results: z.number().int().min(1).max(100).default(20),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      start_date,
      end_date,
      chamber,
      asker,
      addressee,
      party,
      status,
      query,
      max_results,
    }) => {
      validateDateRange(start_date, end_date);
      const today = viennaDate();
      const [askerPerson, roles, people] = await Promise.all([
        asker === undefined ? undefined : resolveParliamentPerson(asker),
        getGovernmentRoles(),
        searchParliamentPeople(),
      ]);
      const addresseeRoles =
        addressee === undefined
          ? undefined
          : findGovernmentRoles(roles, addressee);
      if (addresseeRoles !== undefined && addresseeRoles.length === 0) {
        throw new Error(
          `No government member or ministry matches "${addressee}".`,
        );
      }
      // Inquiries name people, not roles: an inquiry matches only if one of
      // its people held a matching role on the inquiry date.
      const matchingRoles = new Set(addresseeRoles);
      const addresseeIds = new Set(
        addresseeRoles?.map((role) => role.personId),
      );
      const warnings: string[] = [];
      const [inquiries, answerDates] = await Promise.all([
        getInquiries({
          startDate: start_date,
          endDate: end_date,
          chamber,
          personId:
            askerPerson?.personId ??
            (addresseeIds.size === 1 ? [...addresseeIds][0] : undefined),
          party: party?.toUpperCase(),
        }),
        optionalPart(
          getAnswerDates(
            start_date,
            [addDays(end_date, ANSWER_WINDOW_DAYS), today].sort()[0] ?? today,
            chamber,
          ),
          new Map<string, string>(),
          "Answer dates",
          warnings,
        ),
      ]);
      const names = peopleNamesById(people);
      const presidingIds = presidingOfficerIds(people);
      const terms =
        query === undefined
          ? []
          : normalizeSearchText(query).split(/\s+/u).filter(Boolean);

      const described = inquiries.map((inquiry) => {
        const presidingId = /\/JPR$/u.test(inquiry.number)
          ? inquiry.personIds.find((id) => presidingIds.has(id))
          : undefined;
        const role: GovernmentRole | undefined =
          presidingId !== undefined
            ? {
                personId: presidingId,
                name: names.get(presidingId) ?? presidingId,
                function: "Presiding officer",
                ministry: "Präsidium des Nationalrates",
                party: undefined,
                government: "",
                start: undefined,
                end: undefined,
                url: undefined,
                rank: undefined,
                governmentStart: undefined,
                current: false,
              }
            : (() => {
                const held = inquiry.personIds.flatMap((id) =>
                  rolesAt(roles, id, inquiry.date),
                );
                return (
                  held.find((candidate) => matchingRoles.has(candidate)) ??
                  held[0]
                );
              })();
        const overdue =
          inquiry.status === "open" &&
          inquiry.deadline !== undefined &&
          inquiry.deadline < today;
        const answered =
          inquiry.answer === undefined
            ? undefined
            : answerDates.get(inquiry.answer);
        return {
          inquiry,
          role,
          overdue,
          answerDays:
            answered === undefined || inquiry.date === undefined
              ? undefined
              : daysBetween(inquiry.date, answered),
          askers: inquiry.personIds
            .filter((id) => id !== role?.personId)
            .map((id) => names.get(id) ?? id),
        };
      });
      const matching = described.filter(
        ({ inquiry, role, overdue }) =>
          (addresseeRoles === undefined ||
            (role !== undefined && matchingRoles.has(role))) &&
          (status === "all" ||
            (status === "overdue" ? overdue : inquiry.status === status)) &&
          terms.every((term) =>
            normalizeSearchText(inquiry.title).includes(term),
          ),
      );

      const byAddressee = new Map<
        string,
        {
          addressee: string;
          ministry: string | undefined;
          inquiries: number;
          answered: number;
          open: number;
          overdue: number;
          answerDays: number[];
        }
      >();
      for (const item of matching) {
        if (item.inquiry.status === "urgent") continue;
        const key = item.role?.personId ?? "unknown";
        const entry = byAddressee.get(key) ?? {
          addressee: item.role?.name ?? "unknown",
          ministry: item.role?.ministry,
          inquiries: 0,
          answered: 0,
          open: 0,
          overdue: 0,
          answerDays: [],
        };
        entry.inquiries += 1;
        if (item.inquiry.status === "answered") entry.answered += 1;
        if (item.inquiry.status === "open") entry.open += 1;
        if (item.overdue) entry.overdue += 1;
        if (item.answerDays !== undefined) {
          entry.answerDays.push(item.answerDays);
        }
        byAddressee.set(key, entry);
      }
      const byParty = new Map<string, number>();
      for (const item of matching) {
        for (const value of item.inquiry.parties) {
          byParty.set(value, (byParty.get(value) ?? 0) + 1);
        }
      }
      const sorted = [...matching].sort((left, right) =>
        String(right.inquiry.date ?? "").localeCompare(
          String(left.inquiry.date ?? ""),
        ),
      );
      const item = ({
        inquiry,
        role,
        overdue,
        answerDays,
        askers,
      }: (typeof described)[number]) => ({
        number: inquiry.number,
        date: inquiry.date,
        title: inquiry.title,
        askers,
        parties: inquiry.parties,
        addressee: role?.name,
        ministry: role?.ministry,
        status: overdue ? "overdue" : inquiry.status,
        ...(inquiry.deadline === undefined
          ? {}
          : { deadline: inquiry.deadline }),
        ...(inquiry.answer === undefined
          ? {}
          : { answer: inquiry.answer, answerUrl: inquiry.answerUrl }),
        ...(answerDays === undefined ? {} : { answerDays }),
        url: inquiry.url,
      });
      const count = (
        predicate: (entry: (typeof matching)[number]) => boolean,
      ) => matching.filter(predicate).length;

      return textResult({
        source: "https://www.parlament.gv.at/recherchieren/gegenstaende/",
        period: { start: start_date, end: end_date },
        chamber,
        asker: askerPerson?.officialName,
        addressee: addresseeRoles?.[0] === undefined ? undefined : addressee,
        total: matching.length,
        answered: count(({ inquiry }) => inquiry.status === "answered"),
        open: count(({ inquiry }) => inquiry.status === "open"),
        overdue: count(({ overdue }) => overdue),
        urgent: count(({ inquiry }) => inquiry.status === "urgent"),
        deadlineNote:
          "Ministers must answer written inquiries within two months. Urgent inquiries (Dringliche Anfragen) are answered orally in the sitting. The answer rate counts only inquiries that are due: answered / (answered + overdue).",
        byAddressee: [...byAddressee.values()]
          .map(({ answerDays, ...entry }) => ({
            ...entry,
            ...(entry.answered + entry.overdue === 0
              ? {}
              : {
                  answerRate: `${((100 * entry.answered) / (entry.answered + entry.overdue)).toFixed(0)} %`,
                }),
            ...(answerDays.length === 0
              ? {}
              : {
                  averageAnswerDays: Math.round(
                    answerDays.reduce((sum, days) => sum + days, 0) /
                      answerDays.length,
                  ),
                }),
          }))
          .sort((left, right) => right.inquiries - left.inquiries),
        byParty: [...byParty]
          .map(([key, inquiries]) => ({ party: key, inquiries }))
          .sort((left, right) => right.inquiries - left.inquiries),
        returned: Math.min(max_results, sorted.length),
        inquiries: sorted.slice(0, max_results).map(item),
        ...(warnings.length === 0 ? {} : { warnings }),
      });
    },
  );
}
