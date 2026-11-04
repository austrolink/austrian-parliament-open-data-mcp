import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  getJsonRecord,
  getOfficialHtml,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { throwIfCancelled } from "../api/request-context.js";
import type { CallToOrder } from "../domain/calls-to-order.js";
import {
  extractCallToOrderReferences,
  extractCallsToOrder,
  extractSessionProtocolReference,
} from "../domain/calls-to-order.js";
import {
  peopleNamesById,
  resolveParliamentPerson,
  searchParliamentPeople,
} from "../domain/people.js";
import {
  extractTranscriptPassage,
  findWording,
} from "../domain/transcripts.js";
import {
  END_DATE_TEXT,
  MAX_CALLS_TO_ORDER_WITH_WORDING,
  MAX_CONTRIBUTION_RANGE_DAYS,
  MAX_PROTOCOL_RESPONSE_BYTES,
  MAX_TRANSCRIPT_RESPONSE_BYTES,
  SESSION_DETAIL_CONCURRENCY,
  START_DATE_TEXT,
} from "../shared/constants.js";
import { apiDateRange, validateDateRange } from "../shared/dates.js";
import type { CallsToOrderTableRow } from "../presentation/calls-to-order-table.js";
import { callsToOrderDisplayTable } from "../presentation/calls-to-order-table.js";
import { auditProtocolLinks } from "../shared/protocol-links.js";
import {
  asRecord,
  countBy,
  mapWithConcurrency,
  normalizeSearchText,
  stringValue,
  textResult,
} from "../shared/values.js";

export function registerCallsToOrderTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_calls_to_order",
    {
      title: "Search calls to order",
      description:
        "List calls to order (Ordnungsrufe) in both chambers over up to ten years, with counts by club, recipient, and presiding " +
        "officer. displayTable lists every returned call to order: one row per member and sitting in ascending date order, with " +
        "count, presiding officer, and links to the protocol and the exact transcript passages. Show displayTable directly in " +
        "the chat answer; do not save it to a file unless the user asks. " +
        "wording_query reads the call-to-order passage and the preceding passage and shows where an expression occurs; items " +
        "then contain the excerpts. Read them before you attribute a call to order to the expression. Unreadable passages are " +
        "listed and do not prove that the expression was absent.",
      inputSchema: {
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z
          .enum(["national_council", "federal_council", "all"])
          .default("all"),
        recipient: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Member who received the call to order."),
        presiding_officer: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Presiding officer, for example Rosenkranz."),
        wording_query: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Expression to find, for example Remigration."),
        include_wording: z
          .boolean()
          .default(false)
          .describe("Return transcript excerpts for all items."),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(200)
          .default(100)
          .describe("Maximum number of call records to return and group."),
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
      recipient,
      presiding_officer,
      wording_query,
      include_wording,
      max_results,
    }) => {
      validateDateRange(start_date, end_date, MAX_CONTRIBUTION_RANGE_DAYS);
      const person =
        recipient === undefined
          ? undefined
          : await resolveParliamentPerson(recipient);
      const filters: Record<string, string[]> = {
        DOKTYP: ["GO09"],
        DATUM_VON: apiDateRange(start_date, end_date),
      };
      if (chamber !== "all") {
        filters.NRBR = [chamber === "national_council" ? "NR" : "BR"];
      }
      if (person !== undefined) filters.PAD_INTERN = [person.personId];
      const [result, people] = await Promise.all([
        searchFilter(101, filters, MAX_PROTOCOL_RESPONSE_BYTES),
        searchParliamentPeople().catch(() => {
          throwIfCancelled();
          return undefined;
        }),
      ]);
      if (result.count > result.rows.length) {
        throw new Error(
          "The Parliament returned an incomplete call-to-order list. Narrow the date range and try again.",
        );
      }

      const namesById =
        people === undefined
          ? new Map<string, string>()
          : peopleNamesById(people);
      const presidingTerms =
        presiding_officer === undefined
          ? []
          : normalizeSearchText(presiding_officer)
              .split(/\s+/u)
              .filter(Boolean);
      const recordNumber = (call: CallToOrder) =>
        Number.parseInt(call.record ?? "", 10) || 0;
      const calls = extractCallsToOrder(result)
        .filter(
          (call) =>
            call.date === undefined ||
            (call.date >= start_date && call.date <= end_date),
        )
        .filter((call) =>
          presidingTerms.every((term) =>
            normalizeSearchText(call.presidingOfficer ?? "").includes(term),
          ),
        )
        .sort(
          (left, right) =>
            String(right.date ?? "").localeCompare(String(left.date ?? "")) ||
            recordNumber(right) - recordNumber(left),
        );

      const readWording = include_wording || wording_query !== undefined;
      if (readWording && calls.length > MAX_CALLS_TO_ORDER_WITH_WORDING) {
        throw new Error(
          `Reading the wording of ${calls.length} calls to order exceeds the limit of ${MAX_CALLS_TO_ORDER_WITH_WORDING}. ` +
            "Narrow the date range or add a recipient or presiding officer.",
        );
      }

      const callsWithProtocolLinks = new Set(calls.slice(0, max_results));
      const items = await mapWithConcurrency(
        calls,
        SESSION_DETAIL_CONCURRENCY,
        async (call): Promise<Record<string, unknown>> => {
          const item: Record<string, unknown> = {
            date: call.date,
            chamber: call.chamber,
            presidingOfficer: call.presidingOfficer,
            recipient:
              (call.recipientPersonId === undefined
                ? undefined
                : namesById.get(call.recipientPersonId)) ?? call.recipientLabel,
            recipientPersonUrl:
              call.recipientPersonId === undefined
                ? undefined
                : toOfficialUrl(`/person/${call.recipientPersonId}`),
            club: call.club,
          };
          if (!readWording && !callsWithProtocolLinks.has(call)) return item;
          if (call.recordPath === undefined) {
            const error = "The call-to-order record has no official path.";
            return {
              ...item,
              protocolLinkStatus: "unavailable",
              protocolLinkError: error,
              ...(readWording
                ? { wording: { status: "unavailable", errors: [error] } }
                : {}),
            };
          }

          try {
            const references = extractCallToOrderReferences(
              await getJsonRecord(call.recordPath, {
                referenceDate: call.date,
              }),
            );
            const itemWithReferences = {
              ...item,
              ...(references.sessionUrl === undefined
                ? {}
                : { sessionReferenceUrl: references.sessionUrl }),
              sessionCitation: references.sessionCitation,
              ...(references.callToOrderUrl === undefined
                ? {
                    protocolLinkStatus: "unavailable",
                    protocolLinkError:
                      "The call-to-order record has no official transcript passage.",
                  }
                : { protocolUrl: references.callToOrderUrl }),
            };
            if (!readWording) return itemWithReferences;

            const passages = [
              ...(references.callToOrderUrl === undefined
                ? []
                : [
                    {
                      role: "call_to_order_passage",
                      url: references.callToOrderUrl,
                    },
                  ]),
              ...references.precedingUrls.map((url) => ({
                role: "preceding_passage",
                url,
              })),
            ];
            const matchedIn: string[] = [];
            const errors: string[] = [];
            let excerpt: string | undefined;
            for (const passage of passages) {
              try {
                const url = new URL(passage.url);
                const html = await getOfficialHtml(
                  url.pathname,
                  MAX_TRANSCRIPT_RESPONSE_BYTES,
                  { referenceDate: call.date },
                );
                const text = extractTranscriptPassage(
                  html,
                  url.hash.length > 1
                    ? decodeURIComponent(url.hash.slice(1))
                    : undefined,
                );
                if (wording_query === undefined) {
                  if (passage.role === "call_to_order_passage") {
                    excerpt ??=
                      text.length > 600 ? `${text.slice(0, 600)}…` : text;
                  }
                  continue;
                }
                const found = findWording(text, wording_query);
                if (found !== undefined) {
                  matchedIn.push(passage.role);
                  excerpt ??= found;
                }
              } catch (error) {
                throwIfCancelled();
                errors.push(
                  `${passage.url}: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }
            const status =
              wording_query === undefined
                ? excerpt === undefined
                  ? "unavailable"
                  : "excerpt"
                : matchedIn.length > 0
                  ? "matched"
                  : errors.length > 0 || passages.length === 0
                    ? "unavailable"
                    : "not_found";
            return {
              ...itemWithReferences,
              precedingPassageUrls: references.precedingUrls,
              wording: {
                status,
                ...(matchedIn.length > 0 ? { matchedIn } : {}),
                ...(excerpt === undefined ? {} : { excerpt }),
                ...(errors.length > 0 ? { errors } : {}),
              },
            };
          } catch (error) {
            throwIfCancelled();
            const message =
              error instanceof Error ? error.message : String(error);
            return {
              ...item,
              protocolLinkStatus: "unavailable",
              protocolLinkError: message,
              ...(readWording
                ? { wording: { status: "unavailable", errors: [message] } }
                : {}),
            };
          }
        },
        "Calls to order",
      );

      const sessionReferenceDates = new Map<string, string | undefined>();
      for (const item of items) {
        const url = stringValue(item.sessionReferenceUrl);
        if (url !== undefined && !sessionReferenceDates.has(url)) {
          sessionReferenceDates.set(url, stringValue(item.date));
        }
      }
      const sessionUrls = [...sessionReferenceDates.keys()];
      const sessionProtocolReferences = await mapWithConcurrency(
        sessionUrls,
        SESSION_DETAIL_CONCURRENCY,
        async (url) => {
          try {
            const path = new URL(url).pathname;
            const reference = extractSessionProtocolReference(
              await getJsonRecord(path, {
                referenceDate: sessionReferenceDates.get(url),
              }),
            );
            return { url, ...reference };
          } catch (error) {
            throwIfCancelled();
            return {
              url,
              sessionCitation: undefined,
              sessionProtocolUrl: undefined,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
        "Session protocol indexes",
      );
      const sessionProtocolByUrl = new Map(
        sessionProtocolReferences.map((reference) => [
          reference.url,
          reference,
        ]),
      );
      const itemsWithSessionProtocols: Array<Record<string, unknown>> =
        items.map((item): Record<string, unknown> => {
          const sessionReferenceUrl = stringValue(item.sessionReferenceUrl);
          const sessionProtocol = sessionReferenceUrl
            ? sessionProtocolByUrl.get(sessionReferenceUrl)
            : undefined;
          const visibleItem = { ...item };
          delete visibleItem.sessionReferenceUrl;
          return {
            ...visibleItem,
            sessionCitation:
              stringValue(item.sessionCitation) ??
              sessionProtocol?.sessionCitation,
            ...(sessionProtocol?.sessionProtocolUrl === undefined
              ? {
                  sessionProtocolStatus: "unavailable",
                  sessionProtocolError:
                    sessionProtocol?.error ??
                    "No official session transcript index was found.",
                }
              : {
                  sessionProtocolUrl: sessionProtocol.sessionProtocolUrl,
                }),
          };
        });

      const wordingStatus = (item: Record<string, unknown>) =>
        asRecord(item.wording)?.status;
      const selected =
        wording_query === undefined
          ? itemsWithSessionProtocols
          : itemsWithSessionProtocols.filter(
              (item) => wordingStatus(item) === "matched",
            );
      const returnedItems = selected.slice(0, max_results);
      const unreadable =
        wording_query === undefined
          ? []
          : items
              .filter((item) => wordingStatus(item) === "unavailable")
              .map((item) => ({
                date: item.date,
                recipient: item.recipient,
                errors: asRecord(item.wording)?.errors,
              }));

      const audit = await auditProtocolLinks({ items: returnedItems });
      const auditedItems = Array.isArray(audit.items)
        ? audit.items
            .map(asRecord)
            .filter(
              (item): item is Record<string, unknown> => item !== undefined,
            )
        : [];
      const rows = new Map<string, CallsToOrderTableRow>();
      const linkIssues: Array<Record<string, unknown>> = [];
      for (const item of auditedItems) {
        const recipientName = stringValue(item.recipient) ?? "unknown";
        const personUrl = stringValue(item.recipientPersonUrl);
        const sessionCitation =
          stringValue(item.sessionCitation) ?? "unknown session";
        const sessionNumber = /^(\d+)\/(?:NR|BR)SITZ$/u.exec(
          sessionCitation,
        )?.[1];
        const date = stringValue(item.date);
        const key = `${personUrl ?? normalizeSearchText(recipientName)}|${date ?? ""}|${sessionCitation}`;
        const sessionProtocolUrl = stringValue(item.sessionProtocolUrl);
        const row = rows.get(key) ?? {
          recipient: recipientName,
          personUrl,
          date,
          session:
            sessionNumber === undefined
              ? sessionCitation
              : `${sessionNumber}. Sitzung`,
          sessionCitation,
          sessionProtocol:
            sessionProtocolUrl === undefined
              ? undefined
              : {
                  url: sessionProtocolUrl,
                  reachable: item.sessionProtocolLinkCheck === undefined,
                },
          presidingOfficers: [],
          count: 0,
          passages: [],
        };
        row.count += 1;
        const officer = stringValue(item.presidingOfficer);
        if (officer !== undefined && !row.presidingOfficers.includes(officer)) {
          row.presidingOfficers.push(officer);
        }
        const protocolUrl = stringValue(item.protocolUrl);
        if (
          protocolUrl !== undefined &&
          !row.passages.some((passage) => passage.url === protocolUrl)
        ) {
          row.passages.push({
            url: protocolUrl,
            reachable: item.protocolLinkCheck === undefined,
          });
        }
        rows.set(key, row);
        const passageIssue = stringValue(item.protocolLinkError);
        if (passageIssue !== undefined) {
          linkIssues.push({
            date,
            recipient: recipientName,
            issue: passageIssue,
          });
        }
        const sessionIssue = stringValue(item.sessionProtocolError);
        if (
          sessionIssue !== undefined &&
          !linkIssues.some((issue) => issue.session === sessionCitation)
        ) {
          linkIssues.push({
            date,
            session: sessionCitation,
            issue: sessionIssue,
          });
        }
      }

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/gegenstaende/?VHG=AKT&VHG2=GO09&DOKTYP=GO09",
        period: { start: start_date, end: end_date },
        chamber,
        recipient: person?.officialName,
        presidingOfficerFilter: presiding_officer,
        wordingQuery: wording_query,
        evidenceBasis: readWording
          ? "Official call-to-order records; wording from official transcript passages."
          : "Official call-to-order records. Transcript text was not read.",
        transcriptTextReviewed: readWording,
        audioVideoReviewed: false,
        totalCallsToOrder: calls.length,
        ...(wording_query === undefined
          ? {}
          : {
              matchingWordingQuery: selected.length,
              unreadableWording: unreadable.length,
              wordingNote:
                "Read each excerpt before attributing a call to order to the expression. A presiding officer can mention " +
                "the expression without it being the reason, and one statement can cover several calls to order. " +
                "A match only in the preceding passage shows that the expression was used there, not that it caused the call to order.",
            }),
        byClub: countBy(selected, (item) => stringValue(item.club)).map(
          ({ key, count }) => ({ club: key, count }),
        ),
        byRecipient: countBy(
          selected,
          (item) =>
            stringValue(item.recipientPersonUrl) ?? stringValue(item.recipient),
        ).map(({ count, example }) => ({
          recipient: example.recipient,
          club: example.club,
          count,
        })),
        byPresidingOfficer: countBy(selected, (item) =>
          stringValue(item.presidingOfficer),
        ).map(({ key, count }) => ({ presidingOfficer: key, count })),
        returned: returnedItems.length,
        resultsTruncated: selected.length > max_results,
        displayTable: callsToOrderDisplayTable([...rows.values()]),
        ...(readWording ? { items: auditedItems } : {}),
        ...(linkIssues.length === 0 ? {} : { linkIssues }),
        ...(unreadable.length === 0
          ? {}
          : { callsToOrderWithUnreadableWording: unreadable }),
        protocolLinkSummary: audit.protocolLinkSummary,
        unreachableProtocolLinks: audit.unreachableProtocolLinks,
      });
    },
  );
}
