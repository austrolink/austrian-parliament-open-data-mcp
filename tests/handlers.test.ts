import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ProgressCallback } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  clearPlenaryDates,
  configureResponseCache,
  responseCache,
} from "../src/api/cache.js";
import { configureRequestRateLimit } from "../src/api/rate-limit.js";
import { configureRequestRetries } from "../src/api/retry.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { registerParliamentPrompts } from "../src/prompts/index.js";
import { registerParliamentResources } from "../src/resources/index.js";
import {
  APP_MIME_TYPE,
  APP_VIEW_META_KEY,
  TABLE_VIEW_URI,
  UI_EXTENSION_ID,
} from "../src/presentation/table-view.js";
import { registerParliamentTools } from "../src/tools/index.js";

configureResponseCache({ directory: undefined });
configureRequestRateLimit(0);
configureRequestRetries({ baseDelayMs: 0 });

beforeEach(() => {
  responseCache.clearMemory();
  clearPlenaryDates();
});

interface RecordedRequest {
  method: string;
  url: URL;
  body: Record<string, string[]> | undefined;
  headers: Headers;
  signal: AbortSignal | undefined;
}

type Route = (
  request: RecordedRequest,
) => Response | Promise<Response> | undefined;

const ORIGIN = "https://www.parlament.gv.at";

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  });
}

function filterRoute(
  listId: number,
  respond: (body: Record<string, string[]>) => unknown,
): Route {
  return (request) =>
    request.url.pathname === `/Filter/api/filter/data/${listId}`
      ? json(respond(request.body ?? {}))
      : undefined;
}

function recordRoute(path: string, payload: unknown): Route {
  return (request) =>
    request.url.pathname === path &&
    request.url.searchParams.get("json") === "TRUE"
      ? json(payload)
      : undefined;
}

function documentRoute(path: string, content: string | undefined): Route {
  return (request) => {
    if (request.url.pathname !== path) return undefined;
    if (content === undefined) return new Response(null, { status: 404 });
    if (request.headers.has("range"))
      return new Response(null, { status: 206 });
    return new Response(content, { headers: { "Content-Type": "text/html" } });
  };
}

async function withApi(
  routes: Route[],
  run: (client: Client, requests: RecordedRequest[]) => Promise<void>,
  options: {
    /** The client supports the MCP Apps extension. */
    appView?: boolean;
    /** Answers elicitation requests; without it, the client has no forms. */
    elicit?: (
      params: Record<string, unknown>,
      extra: { signal: AbortSignal },
    ) => ElicitResult | Promise<ElicitResult>;
  } = {},
): Promise<void> {
  const requests: RecordedRequest[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      body:
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, string[]>)
          : undefined,
      headers: new Headers(init?.headers),
      signal: init?.signal ?? undefined,
    };
    requests.push(request);
    for (const route of routes) {
      const response = route(request);
      if (response !== undefined) return response;
    }
    return new Response("Not found", { status: 404 });
  };

  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerParliamentTools(server);
  registerParliamentPrompts(server);
  registerParliamentResources(server);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client(
    { name: "test-client", version: "0.0.0" },
    {
      capabilities: {
        ...(options.elicit === undefined ? {} : { elicitation: {} }),
        ...(options.appView === true
          ? {
              extensions: {
                [UI_EXTENSION_ID]: { mimeTypes: [APP_MIME_TYPE] },
              },
            }
          : {}),
      },
    },
  );
  const { elicit } = options;
  if (elicit !== undefined) {
    client.setRequestHandler(ElicitRequestSchema, (request, extra) =>
      elicit(request.params as Record<string, unknown>, extra),
    );
  }
  await client.connect(clientTransport);
  try {
    await run(client, requests);
  } finally {
    await client.close();
    globalThis.fetch = originalFetch;
  }
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  onprogress?: ProgressCallback,
): Promise<Record<string, unknown>> {
  const result = await client.callTool(
    { name, arguments: args },
    undefined,
    onprogress === undefined ? undefined : { onprogress },
  );
  const content = result.content as Array<{ type: string; text: string }>;
  assert.notEqual(result.isError, true, content[0]?.text);
  return JSON.parse(content[0]?.text ?? "{}") as Record<string, unknown>;
}

const peopleDirectory = filterRoute(10400, () => ({
  count: 2,
  header: [{ label: "Name" }, { label: "Funktion" }, { label: "link" }],
  rows: [
    ["Hammer Lukas, Mag.", "Abgeordneter zum Nationalrat", "/person/65219"],
    ["Fürst Susanne, Dr.", "Abgeordnete zum Nationalrat", "/person/35518"],
  ],
}));

function connectionReset(): Promise<Response> {
  return Promise.reject(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("socket hang up"), {
        code: "ECONNRESET",
      }),
    }),
  );
}

test("requests follow redirects only within the allowed hosts", async () => {
  await withApi(
    [
      (request) =>
        request.url.pathname === "/gegenstand/XXVII/I/0001"
          ? new Response(null, {
              status: 303,
              headers: { Location: "/gegenstand/XXVII/I/1?json=TRUE" },
            })
          : undefined,
      (request) =>
        request.url.pathname === "/gegenstand/XXVII/I/2"
          ? new Response(null, {
              status: 302,
              headers: { Location: "https://example.com/gegenstand" },
            })
          : undefined,
      recordRoute("/gegenstand/XXVII/I/1", { content: { title: "Vorlage" } }),
    ],
    async (client, requests) => {
      const moved = await callTool(client, "get_parliament_record", {
        path: "/gegenstand/XXVII/I/0001",
      });
      assert.deepEqual(moved.record, { content: { title: "Vorlage" } });

      const away = await client.callTool({
        name: "get_parliament_record",
        arguments: { path: "/gegenstand/XXVII/I/2" },
      });
      assert.equal(away.isError, true);
      assert.match(
        (away.content as Array<{ text: string }>)[0]?.text ?? "",
        /not from https:\/\/example\.com/u,
      );
      assert.ok(requests.every((request) => request.url.origin === ORIGIN));
    },
  );
});

test("temporary failures of a request are retried", async () => {
  let attempts = 0;
  await withApi(
    [
      (request) => {
        if (request.url.pathname !== "/Filter/api/filter/data/10400") {
          return undefined;
        }
        attempts += 1;
        if (attempts === 1) {
          return new Response("Busy", {
            status: 503,
            headers: { "Retry-After": "0" },
          });
        }
        return attempts === 2 ? connectionReset() : peopleDirectory(request);
      },
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_people", {
        query: "Hammer",
      });
      assert.equal(attempts, 3);
      assert.equal(result.returned, 1);
    },
  );
});

test("a request stops after the last attempt or a permanent error", async () => {
  const statuses: number[] = [];
  let status = 503;
  await withApi(
    [
      (request) => {
        if (request.url.pathname !== "/Filter/api/filter/data/10400") {
          return undefined;
        }
        statuses.push(status);
        return new Response("Error", { status });
      },
    ],
    async (client) => {
      const busy = await client.callTool({
        name: "search_parliament_people",
        arguments: { query: "Hammer" },
      });
      assert.equal(busy.isError, true);
      assert.match(
        (busy.content as Array<{ text: string }>)[0]?.text ?? "",
        /HTTP 503/u,
      );
      assert.deepEqual(statuses, [503, 503, 503]);

      statuses.length = 0;
      status = 404;
      const missing = await client.callTool({
        name: "search_parliament_people",
        arguments: { query: "Fürst" },
      });
      assert.equal(missing.isError, true);
      assert.deepEqual(statuses, [404]);
    },
  );
});

const protocolIndex = filterRoute(211, () => ({
  count: 2,
  header: [
    { label: "Datum", feld_name: "DATUM" },
    { label: "uri", feld_name: "URI" },
  ],
  rows: [
    ["20.05.2026", "/gegenstand/XXVIII/NRSITZ/77"],
    ["21.05.2026", "/gegenstand/XXVIII/NRSITZ/79"],
  ],
}));

const session77 = recordRoute("/gegenstand/XXVIII/NRSITZ/77", {
  content: {
    zitation: "77/NRSITZ",
    einlangen: "2026-05-20T00:00:00",
    stages: [
      {
        date: "20.05.2026",
        reden: {
          data: {
            rows: [
              [
                '<a href="/person/65219">Mag. Lukas Hammer (G)</a>',
                "Pro",
                [
                  {
                    title: "12:27:13 - Lukas Hammer (Grüne) - TOP 2 (RN/48)",
                    url: "/dokument/XXVIII/NRSITZ/77/speech.html#48",
                  },
                ],
                { url: "/aktuelles/mediathek/XXVIII/NRSITZ/77?TS=1" },
              ],
            ],
          },
        },
      },
    ],
  },
});

const session79 = recordRoute("/gegenstand/XXVIII/NRSITZ/79", {
  content: {
    zitation: "79/NRSITZ",
    einlangen: "2026-05-21T00:00:00",
    stages: [
      {
        date: "21.05.2026",
        text: "Wortmeldung des Abgeordneten Mag. Lukas Hammer zur Geschäftsbehandlung (186/GO)",
        fsth: [
          {
            title:
              "17:16:38 - Lukas Hammer (Grüne) (zur Geschäftsbehandlung) (RN/116)",
            url: "/dokument/XXVIII/NRSITZ/79/missing.html#116",
          },
        ],
      },
    ],
  },
});

const speechList = filterRoute(251, () => ({
  count: 2,
  header: [
    { label: "GREMIUM", feld_name: "GREMIUM" },
    { label: "Sitzung", feld_name: "SITZUNG" },
    { label: "Rede", feld_name: "Rede" },
    { css_class: "buttons-col" },
    { css_class: "buttons-col" },
    { label: "fromDate" },
  ],
  rows: [
    [
      "N",
      '<a href="/sitzung/XXVIII/NRSITZ/77?selectedStage=111">77. Sitzung</a>',
      "Asyl- und Migrationspakt",
      '<a href="/dokument/XXVIII/NRSITZ/77/speech.html#48">Protokoll</a>',
      '<a href="/aktuelles/mediathek/XXVIII/NRSITZ/77?TS=1">Abspielen</a>',
      "2026-05-20T12:00:00",
    ],
    [
      "N",
      '<a href="/sitzung/XXVIII/NRSITZ/79?selectedStage=111">79. Sitzung</a>',
      "Rechtsextremismusbericht",
      '<a href="/dokument/XXVIII/NRSITZ/79/only-list.html#5">Protokoll</a>',
      "",
      "2026-05-21T12:00:00",
    ],
  ],
}));

const speechDocument = documentRoute(
  "/dokument/XXVIII/NRSITZ/77/speech.html",
  '<html><body><p class="randnummer"><a name="48"></a>48</p>' +
    "<p>Abgeordneter Lukas Hammer: Der Begriff Remigration ist ein Kampfbegriff.</p></body></html>",
);

test("speech search reconciles the official speech list and reports unreachable links", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      session77,
      session79,
      speechList,
      speechDocument,
      documentRoute("/dokument/XXVIII/NRSITZ/79/only-list.html", undefined),
      documentRoute("/dokument/XXVIII/NRSITZ/79/missing.html", undefined),
    ],
    async (client, requests) => {
      const progress: string[] = [];
      const result = await callTool(
        client,
        "search_parliament_speeches",
        {
          speaker: "Lukas Hammer",
          start_date: "2026-05-20",
          end_date: "2026-05-21",
        },
        (update) => progress.push(update.message ?? ""),
      );

      assert.equal(result.totalSpeeches, 1);
      assert.equal(result.totalOtherContributions, 1);
      assert.deepEqual(
        (result.sessionSelection as Record<string, unknown>).strategy,
        "all_sessions",
      );
      assert.deepEqual(
        {
          ...(result.officialSpeechList as Record<string, unknown>),
          note: undefined,
        },
        {
          entriesInRange: 2,
          matchingSpeeches: 1,
          continuationParts: 0,
          matchingOtherContributions: 0,
          notInSessionRecords: 1,
          note: undefined,
        },
      );
      const onlyInList = result.speechesOnlyInOfficialList as Array<
        Record<string, unknown>
      >;
      assert.equal(
        onlyInList[0]?.transcriptUrl,
        `${ORIGIN}/dokument/XXVIII/NRSITZ/79/only-list.html#5`,
      );
      assert.deepEqual(onlyInList[0]?.protocolLinkCheck, {
        reachable: false,
        httpStatus: 404,
        error: "HTTP 404",
      });
      assert.equal((result.unreachableProtocolLinks as unknown[]).length, 2);
      assert.equal(result.relatedActivityIncluded, false);
      assert.equal(result.committeeMemberships, undefined);

      const protocolRequest = requests.find((request) =>
        request.url.pathname.endsWith("/211"),
      );
      assert.deepEqual(protocolRequest?.body?.DATUM, [
        "2026-05-20",
        "2026-05-22",
      ]);
      assert.equal(
        requests.some((request) => request.url.search.includes("11070")),
        false,
      );
      assert.equal(
        requests.some((request) => request.url.pathname.endsWith("/101")),
        false,
      );
      assert.ok(
        requests.every((request) =>
          request.headers
            .get("user-agent")
            ?.startsWith("austrian-parliament-open-data-mcp/"),
        ),
      );
      assert.match(progress[0] ?? "", /^Session records: \d\/2$/u);
    },
  );
});

test("call-to-order search groups results and separates unreadable wording", async () => {
  const orderDocument =
    '<html><body><p class="randnummer"><a name="47"></a>47</p>' +
    "<p>Präsidentin Doris Bures: Ich erteile Frau Abgeordneter Fürst für den Ausdruck Remigration einen Ordnungsruf.</p>" +
    "</body></html>";
  await withApi(
    [
      peopleDirectory,
      filterRoute(101, () => ({
        count: 3,
        header: [
          { label: "Datum", feld_name: "DATUM" },
          { label: "Zitation", feld_name: "ZITATION" },
          { label: "Titel", feld_name: "PFAD" },
          { label: "Link", feld_name: "HIS_URL" },
          { label: "NRBR", feld_name: "NRBR" },
          { label: "PAD_INTERN", feld_name: "PAD_INTERN" },
          { label: "Fraktion", feld_name: "FRAK_CODE" },
        ],
        rows: [
          [
            "20.05.2026",
            "798/GO",
            "Präsidentin Bures - Abg. Fürst",
            "/gegenstand/XXVIII/GO/798",
            "NR",
            '["35518"]',
            '["FPÖ"]',
          ],
          [
            "21.05.2026",
            "805/GO",
            "Präsident Haubner - Abg. Hammer",
            "/gegenstand/XXVIII/GO/805",
            "NR",
            '["65219"]',
            '["GRÜNE"]',
          ],
          [
            "20.05.2026",
            "806/GO",
            "Präsidentin Bures - Abg. Fürst",
            "/gegenstand/XXVIII/GO/806",
            "NR",
            '["35518"]',
            '["FPÖ"]',
          ],
        ],
      })),
      recordRoute("/gegenstand/XXVIII/GO/798", {
        content: {
          zitation: "798/GO",
          stages: [
            {
              fsth: [
                {
                  title: "13:05:17 - Susanne Fürst (FPÖ) - TOP 2-5 (RN/46.1)",
                  url: "/dokument/XXVIII/NRSITZ/77/fuerst.html#46.1",
                },
                {
                  title: "13:12:11 - Ordnungsrufe - TOP 2-5 (RN/47)",
                  url: "/dokument/XXVIII/NRSITZ/77/order.html#47",
                },
              ],
            },
          ],
          reference: [
            { zitation: "77/NRSITZ", url: "/gegenstand/XXVIII/NRSITZ/77" },
          ],
        },
      }),
      recordRoute("/gegenstand/XXVIII/GO/805", {
        content: {
          zitation: "805/GO",
          stages: [
            {
              fsth: [
                {
                  title: "12:00:00 - Ordnungsruf - TOP 3 (RN/60)",
                  url: "/dokument/XXVIII/NRSITZ/79/unpublished.html#60",
                },
              ],
            },
          ],
          reference: [
            { zitation: "79/NRSITZ", url: "/gegenstand/XXVIII/NRSITZ/79" },
          ],
        },
      }),
      recordRoute("/gegenstand/XXVIII/GO/806", {
        content: {
          zitation: "806/GO",
          stages: [
            {
              fsth: [
                {
                  title: "13:12:11 - Ordnungsruf - TOP 2-5 (RN/47)",
                  url: "/dokument/XXVIII/NRSITZ/77/order.html#47",
                },
              ],
            },
          ],
          reference: [
            { zitation: "77/NRSITZ", url: "/gegenstand/XXVIII/NRSITZ/77" },
          ],
        },
      }),
      recordRoute("/gegenstand/XXVIII/NRSITZ/77", {
        content: [
          {
            zitation: "77/NRSITZ",
            stdocuments: [
              {
                title: "Inhaltsverzeichnis der 77. Sitzung",
                documents: [
                  {
                    link: "/dokument/XXVIII/NRSITZ/77/protocol-index.html",
                    type: "HTML",
                  },
                ],
              },
            ],
          },
        ],
      }),
      recordRoute("/gegenstand/XXVIII/NRSITZ/79", {
        content: [
          {
            zitation: "79/NRSITZ",
            stdocuments: [
              {
                title: "Inhaltsverzeichnis der 79. Sitzung",
                documents: [
                  {
                    link: "/dokument/XXVIII/NRSITZ/79/protocol-index.html",
                    type: "HTML",
                  },
                ],
              },
            ],
          },
        ],
      }),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/77/protocol-index.html",
        "<html></html>",
      ),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/79/protocol-index.html",
        "<html></html>",
      ),
      documentRoute("/dokument/XXVIII/NRSITZ/77/order.html", orderDocument),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/77/fuerst.html",
        '<html><body><p class="randnummer"><a name="46.1"></a>46.1</p>' +
          "<p>Abgeordnete Susanne Fürst: Wir fordern Remigration.</p></body></html>",
      ),
      documentRoute("/dokument/XXVIII/NRSITZ/79/unpublished.html", undefined),
    ],
    async (client, requests) => {
      const defaultResult = await callTool(
        client,
        "search_parliament_calls_to_order",
        {
          start_date: "2026-05-01",
          end_date: "2026-05-31",
        },
      );
      assert.equal(defaultResult.transcriptTextReviewed, false);
      assert.equal(defaultResult.items, undefined);
      const displayTable = String(defaultResult.displayTable);
      assert.deepEqual(displayTable.split("\n"), [
        "| Abgeordnete/r | Anzahl | Datum | Vorsitz | Protokoll | Protokollstelle(n) |",
        "|---|---:|---|---|---|---|",
        `| [Fürst Susanne, Dr.](${ORIGIN}/person/35518) | 2 | 20.05.2026 | Präsidentin Bures | ` +
          `[77. Sitzung](${ORIGIN}/dokument/XXVIII/NRSITZ/77/protocol-index.html) | ` +
          `[RN/47](${ORIGIN}/dokument/XXVIII/NRSITZ/77/order.html#47) |`,
        `| [Hammer Lukas, Mag.](${ORIGIN}/person/65219) | 1 | 21.05.2026 | Präsident Haubner | ` +
          `[79. Sitzung](${ORIGIN}/dokument/XXVIII/NRSITZ/79/protocol-index.html) | ` +
          `[RN/60](${ORIGIN}/dokument/XXVIII/NRSITZ/79/unpublished.html#60) (nicht erreichbar) |`,
      ]);
      assert.deepEqual(defaultResult.byRecipient, [
        { recipient: "Fürst Susanne, Dr.", club: "FPÖ", count: 2 },
        { recipient: "Hammer Lukas, Mag.", club: "GRÜNE", count: 1 },
      ]);
      assert.deepEqual(defaultResult.unreachableProtocolLinks, [
        {
          url: `${ORIGIN}/dokument/XXVIII/NRSITZ/79/unpublished.html#60`,
          reachable: false,
          httpStatus: 404,
          error: "HTTP 404",
        },
      ]);
      assert.deepEqual(defaultResult.protocolLinkSummary, {
        checked: 4,
        reachable: 3,
        unreachable: 1,
        answeredFromCache: 0,
      });

      const result = await callTool(
        client,
        "search_parliament_calls_to_order",
        {
          start_date: "2026-05-01",
          end_date: "2026-05-31",
          wording_query: "Remigration",
        },
      );

      assert.equal(result.totalCallsToOrder, 3);
      assert.equal(result.matchingWordingQuery, 2);
      assert.equal(result.unreadableWording, 1);
      assert.deepEqual(result.byClub, [{ club: "FPÖ", count: 2 }]);
      assert.deepEqual(result.byPresidingOfficer, [
        { presidingOfficer: "Präsidentin Bures", count: 2 },
      ]);
      const item = (result.items as Array<Record<string, unknown>>).find(
        (candidate) =>
          Array.isArray(candidate.precedingPassageUrls) &&
          candidate.precedingPassageUrls.length > 0,
      );
      assert.equal(item?.recipient, "Fürst Susanne, Dr.");
      assert.equal(
        item?.protocolUrl,
        `${ORIGIN}/dokument/XXVIII/NRSITZ/77/order.html#47`,
      );
      assert.deepEqual((item?.wording as Record<string, unknown>).matchedIn, [
        "call_to_order_passage",
        "preceding_passage",
      ]);
      const [unreadable] = result.callsToOrderWithUnreadableWording as Array<
        Record<string, unknown>
      >;
      assert.equal(unreadable?.recipient, "Hammer Lukas, Mag.");

      const callsRequest = requests.find((request) =>
        request.url.pathname.endsWith("/101"),
      );
      assert.deepEqual(callsRequest?.body, {
        DOKTYP: ["GO09"],
        DATUM_VON: ["2026-05-01", "2026-06-01"],
      });
    },
  );
});

test("contribution transcript search keeps structured results when a transcript is missing", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      session77,
      session79,
      speechDocument,
      documentRoute("/dokument/XXVIII/NRSITZ/79/missing.html", undefined),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_contributions", {
        query: "Remigration",
        speaker: "Lukas Hammer",
        start_date: "2026-05-20",
        end_date: "2026-05-21",
        search_transcripts: true,
      });

      assert.equal(result.transcriptSearchStatus, "partial");
      assert.deepEqual(
        (result.transcriptSearchFailures as Array<Record<string, unknown>>).map(
          (failure) => failure.transcriptUrl,
        ),
        [`${ORIGIN}/dokument/XXVIII/NRSITZ/79/missing.html#116`],
      );
      const [match] = result.items as Array<Record<string, unknown>>;
      assert.deepEqual(match?.matchedIn, ["transcript"]);
      assert.match(String(match?.transcriptExcerpt), /Remigration/u);
    },
  );
});

test("contribution transcript search reads every part of a speech", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      recordRoute("/gegenstand/XXVIII/NRSITZ/77", {
        content: {
          zitation: "77/NRSITZ",
          einlangen: "2026-05-20T00:00:00",
          stages: [
            {
              date: "20.05.2026",
              reden: {
                data: {
                  rows: [
                    [
                      '<a href="/person/65219">Mag. Lukas Hammer (G)</a>',
                      "Pro",
                      [
                        {
                          title:
                            "12:27:13 - Lukas Hammer (Grüne) - TOP 2 (RN/48)",
                          url: "/dokument/XXVIII/NRSITZ/77/part1.html#48",
                        },
                        {
                          title:
                            "12:40:00 - Lukas Hammer (Grüne) (fortsetzend) - TOP 2 (RN/60)",
                          url: "/dokument/XXVIII/NRSITZ/77/part2.html#60",
                        },
                      ],
                      null,
                    ],
                  ],
                },
              },
            },
          ],
        },
      }),
      recordRoute("/gegenstand/XXVIII/NRSITZ/79", { content: {} }),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/77/part1.html",
        '<p class="randnummer"><a name="48"></a>48</p><p>Der erste Teil der Rede.</p>',
      ),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/77/part2.html",
        '<p class="randnummer"><a name="60"></a>60</p><p>Remigration ist ein Kampfbegriff.</p>',
      ),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_contributions", {
        query: "Remigration",
        speaker: "Lukas Hammer",
        start_date: "2026-05-20",
        end_date: "2026-05-21",
        search_transcripts: true,
      });
      assert.equal(result.transcriptSearchStatus, "complete");
      assert.deepEqual(
        (result.items as Array<Record<string, unknown>>).map(
          (item) => item.protocolUrl,
        ),
        [`${ORIGIN}/dokument/XXVIII/NRSITZ/77/part2.html#60`],
      );
    },
  );
});

test("protocol search sends an inclusive single-day range to the API", async () => {
  await withApi(
    [
      filterRoute(211, () => ({
        count: 1,
        header: [
          { label: "Datum", feld_name: "DATUM" },
          { label: "uri", feld_name: "URI" },
        ],
        rows: [["21.05.2026", "/gegenstand/XXVIII/NRSITZ/79"]],
      })),
    ],
    async (client, requests) => {
      const result = await callTool(client, "search_parliament_protocols", {
        start_date: "2026-05-21",
        end_date: "2026-05-21",
        chamber: "national_council",
      });

      assert.equal(result.total, 1);
      assert.deepEqual(requests[0]?.body, {
        NBVS: ["NRSITZ"],
        DATUM: ["2026-05-21", "2026-05-22"],
      });
    },
  );
});

test("a cancelled tool call aborts its open API request", async () => {
  let observedSignal: AbortSignal | undefined;
  await withApi(
    [
      (request) => {
        observedSignal = request.signal;
        return new Promise<Response>((_resolve, reject) => {
          request.signal?.addEventListener("abort", () =>
            reject(request.signal?.reason as Error),
          );
        });
      },
    ],
    async (client) => {
      const controller = new AbortController();
      const call = client.callTool(
        {
          name: "search_parliament_protocols",
          arguments: {
            start_date: "2026-05-01",
            end_date: "2026-05-31",
            chamber: "national_council",
          },
        },
        undefined,
        { signal: controller.signal },
      );
      setTimeout(() => controller.abort(), 20);
      await assert.rejects(call);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(observedSignal?.aborted, true);
    },
  );
});

test("website search sends the website search request and returns compact results", async () => {
  await withApi(
    [
      (request) =>
        request.url.pathname === "/Filter/api/filterform/vts/data"
          ? json({
              count: 2366,
              rows: [
                {
                  title: "Klimagesetz – KliG (137/ME)",
                  link: "/gegenstand/XXVIII/ME/137",
                  datetime: "2026-09-20T22:00:00.000Z",
                  category: ["Beteiligung"],
                  item_type: "PMGesch",
                  description:
                    '<span class="highlight">Klimagesetz</span> – KliG',
                },
              ],
            })
          : undefined,
    ],
    async (client, requests) => {
      const result = await callTool(client, "search_parliament_website", {
        query: "Klimagesetz",
        category: "participation",
        max_results: 5,
      });
      const [request] = requests;
      assert.equal(request?.method, "POST");
      assert.equal(request?.url.searchParams.get("FBEZ"), "VTS_01");
      assert.equal(request?.url.searchParams.get("page"), "1");
      assert.equal(request?.url.searchParams.get("pagesize"), "5");
      assert.deepEqual(request?.body, {
        searchType: ["all"],
        searchScope: ["all"],
        "s.sm.query": "Klimagesetz",
        category: ["Beteiligung"],
      });
      assert.equal(result.source, `${ORIGIN}/suche?searchMainNav=Klimagesetz`);
      assert.equal(result.totalHits, 2366);
      assert.deepEqual(result.results, [
        {
          title: "Klimagesetz – KliG (137/ME)",
          date: "2026-09-21",
          category: "Beteiligung",
          type: "PMGesch",
          url: `${ORIGIN}/gegenstand/XXVIII/ME/137`,
          snippet: "Klimagesetz – KliG",
        },
      ]);
    },
  );
});

const prefilterSession77 = recordRoute("/gegenstand/XXVIII/NRSITZ/77", {
  content: {
    zitation: "77/NRSITZ",
    einlangen: "2026-05-20T00:00:00",
    stages: [
      {
        date: "20.05.2026",
        reden: {
          data: {
            rows: [
              [
                '<a href="/person/65219">Mag. Lukas Hammer (G)</a>',
                "Pro",
                [
                  {
                    title:
                      "12:27:13 - Lukas Hammer (Grüne) - TOP 2 Bericht (RN/48)",
                    url: "/dokument/XXVIII/NRSITZ/77/A_-_12_27_13_00960001.html#48",
                  },
                ],
                { url: "/aktuelles/mediathek/XXVIII/NRSITZ/77?TS=1" },
              ],
              [
                '<a href="/person/35518">Dr. Susanne Fürst (F)</a>',
                "Contra",
                [
                  {
                    title:
                      "12:40:00 - Susanne Fürst (FPÖ) - TOP 2 Bericht (RN/50)",
                    url: "/dokument/XXVIII/NRSITZ/77/A_-_12_40_00_00960002.html#50",
                  },
                ],
                { url: "/aktuelles/mediathek/XXVIII/NRSITZ/77?TS=2" },
              ],
            ],
          },
        },
      },
    ],
  },
});

const hammerPassage = documentRoute(
  "/dokument/XXVIII/NRSITZ/77/A_-_12_27_13_00960001.html",
  '<html><body><p class="randnummer"><a name="48"></a>48</p>' +
    "<p>Abgeordneter Lukas Hammer: Remigration ist ein Kampfbegriff. Remigration!</p></body></html>",
);

const fuerstPassage = documentRoute(
  "/dokument/XXVIII/NRSITZ/77/A_-_12_40_00_00960002.html",
  '<html><body><p class="randnummer"><a name="50"></a>50</p>' +
    "<p>Abgeordnete Susanne Fürst: Kollege Hammer irrt sich.</p></body></html>",
);

function websiteSearchRoute(
  respond: (body: Record<string, unknown>) => Response,
): Route {
  return (request) =>
    request.url.pathname === "/Filter/api/filterform/vts/data"
      ? respond((request.body ?? {}) as Record<string, unknown>)
      : undefined;
}

test("word counts read only the passages that the website search selects", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      prefilterSession77,
      session79,
      hammerPassage,
      fuerstPassage,
      websiteSearchRoute(() =>
        json({
          count: 1,
          rows: [
            {
              title: "Teil des Protokolls: Lukas Hammer (Grüne)",
              link: "/dokument/XXVIII/NRSITZ/77/A_-_12_27_13_00960001.html",
              datetime: "2026-05-19T22:00:00.000Z",
              category: ["Protokolle"],
            },
          ],
        }),
      ),
    ],
    async (client, requests) => {
      const result = await callTool(
        client,
        "count_parliament_speech_word_occurrences",
        {
          word: "Remigration",
          start_date: "2026-05-01",
          end_date: "2026-05-31",
        },
      );
      const searchRequest = requests.find(
        (request) => request.url.pathname === "/Filter/api/filterform/vts/data",
      );
      assert.deepEqual(searchRequest?.body, {
        searchType: ["all"],
        searchScope: ["all"],
        "s.sm.query": "Remigration*",
        category: ["Protokolle"],
        gremium: ["Nationalrat"],
        date_range: ["2026-04-30T22:00:00.000Z", "2026-05-31T21:59:59.999Z"],
      });
      const paths = requests.map((request) => request.url.pathname);
      // Each record shows whether a sitting has single-speech documents.
      assert.ok(paths.includes("/gegenstand/XXVIII/NRSITZ/77"));
      assert.ok(paths.includes("/gegenstand/XXVIII/NRSITZ/79"));
      assert.ok(
        !paths.includes(
          "/dokument/XXVIII/NRSITZ/77/A_-_12_40_00_00960002.html",
        ),
      );
      assert.equal(result.totalOccurrences, 2);
      assert.equal(result.sessionsInRange, 2);
      assert.equal(result.sessionsLoaded, 2);
      assert.equal(result.speechTranscriptsChecked, 1);
      const selection = result.transcriptSelection as Record<string, unknown>;
      assert.equal(selection.method, "website_search");
      assert.equal(selection.websiteSearchHits, 1);
      const [speaker] = result.speakers as Array<Record<string, unknown>>;
      assert.equal(speaker?.personId, "65219");
      assert.equal(speaker?.count, 2);
    },
  );
});

test("word counts read full protocols that the website search does not find", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      prefilterSession77,
      recordRoute("/gegenstand/XXVIII/NRSITZ/79", {
        content: {
          zitation: "79/NRSITZ",
          einlangen: "2026-05-21T00:00:00",
          stages: [
            {
              date: "21.05.2026",
              reden: {
                data: {
                  rows: [
                    [
                      '<a href="/person/35518">Dr. Susanne Fürst (F)</a>',
                      "Contra",
                      [
                        {
                          title:
                            "13:00:00 - Susanne Fürst (FPÖ) - TOP 1 (RN/7)",
                          url: "/dokument/XXVIII/NRSITZ/79/fnameorig_1790000.html#RU_7",
                        },
                      ],
                      null,
                    ],
                  ],
                },
              },
            },
          ],
        },
      }),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/79/fnameorig_1790000.html",
        '<div class=WordSection1><p class=RB><a name="RU_7"></a>13.00</p>' +
          "<p class=StandardRB>Abgeordnete Dr. Susanne Fürst (FPÖ): Remigration ist unser Ziel.</p>" +
          "<p class=RE>13.05</p><p>Präsident: Remigration ist kein Wort des Vorsitzes.</p></div>",
      ),
      hammerPassage,
      websiteSearchRoute(() =>
        json({
          count: 1,
          rows: [
            {
              link: "/dokument/XXVIII/NRSITZ/77/A_-_12_27_13_00960001.html",
              datetime: "2026-05-19T22:00:00.000Z",
            },
          ],
        }),
      ),
    ],
    async (client) => {
      const result = await callTool(
        client,
        "count_parliament_speech_word_occurrences",
        {
          word: "Remigration",
          start_date: "2026-05-01",
          end_date: "2026-05-31",
        },
      );
      assert.equal(result.speechTranscriptsChecked, 2);
      assert.deepEqual(
        (result.speakers as Array<Record<string, unknown>>).map((speaker) => [
          speaker.personId,
          speaker.count,
        ]),
        [
          ["65219", 2],
          ["35518", 1],
        ],
      );
    },
  );
});

test("word counts read every passage when the website search fails", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      prefilterSession77,
      session79,
      hammerPassage,
      fuerstPassage,
      websiteSearchRoute(() => new Response("Error", { status: 500 })),
    ],
    async (client, requests) => {
      const result = await callTool(
        client,
        "count_parliament_speech_word_occurrences",
        {
          word: "Remigration",
          start_date: "2026-05-01",
          end_date: "2026-05-31",
        },
      );
      const paths = requests.map((request) => request.url.pathname);
      assert.ok(paths.includes("/gegenstand/XXVIII/NRSITZ/79"));
      assert.ok(
        paths.includes("/dokument/XXVIII/NRSITZ/77/A_-_12_40_00_00960002.html"),
      );
      assert.equal(result.totalOccurrences, 2);
      assert.equal(result.speechTranscriptsChecked, 2);
      const selection = result.transcriptSelection as Record<string, unknown>;
      assert.equal(selection.method, "all_passages");
      assert.match(String(selection.reason), /HTTP 500/u);
    },
  );
});

test("person mentions search both chambers and return compact matches", async () => {
  await withApi(
    [
      peopleDirectory,
      protocolIndex,
      prefilterSession77,
      session79,
      hammerPassage,
      fuerstPassage,
      websiteSearchRoute(() =>
        json({
          count: 2,
          rows: [
            {
              link: "/dokument/XXVIII/NRSITZ/77/A_-_12_27_13_00960001.html",
              datetime: "2026-05-19T22:00:00.000Z",
            },
            {
              link: "/dokument/XXVIII/NRSITZ/77/A_-_12_40_00_00960002.html",
              datetime: "2026-05-19T22:00:00.000Z",
            },
          ],
        }),
      ),
    ],
    async (client, requests) => {
      const result = await callTool(
        client,
        "search_parliament_person_mentions",
        {
          person: "Lukas Hammer",
          start_date: "2026-05-01",
          end_date: "2026-05-31",
        },
      );
      const searchRequest = requests.find(
        (request) => request.url.pathname === "/Filter/api/filterform/vts/data",
      );
      assert.equal(searchRequest?.body?.["s.sm.query"], "Hammer*");
      assert.equal(searchRequest?.body?.gremium, undefined);
      const matches = result.matches as Array<Record<string, unknown>>;
      // Hammer's own speech names him only in its heading.
      assert.deepEqual(
        matches.map((match) => match.speaker),
        ["Dr. Susanne Fürst (F)"],
      );
      const [fuerst] = matches;
      assert.equal(fuerst?.topic, "TOP 2 Bericht");
      assert.equal(fuerst?.sessionUrl, undefined);
      assert.equal(fuerst?.candidateLabels, undefined);
      assert.equal(
        fuerst?.transcriptUrl,
        `${ORIGIN}/dokument/XXVIII/NRSITZ/77/A_-_12_40_00_00960002.html#50`,
      );
    },
  );
});

const draftRecord = recordRoute("/gegenstand/XXVIII/ME/137", {
  content: {
    title: "Klimagesetz – KliG",
    zitation: "137/ME",
    type: "Ministerialentwurf Gesetz",
    einlangen: "2026-09-21T00:00:00",
    names: [
      {
        funktext: "Übermittelt von",
        name: "Mag. Norbert Totschnig, MSc",
        ltext:
          "Bundesministerium für Land- und Forstwirtschaft, Klima- und Umweltschutz, Regionen und Wasserwirtschaft",
      },
    ],
    statements: {
      filter: {
        data: {
          definition: {
            listeId: 142,
            fixedParams: {
              BEZUG_GP_CODE: ["XXVIII"],
              BEZUG_ITYP: ["ME"],
              BEZUG_INR: [137],
            },
          },
        },
      },
    },
    stages: [
      { date: "21.09.2026", text: "Einlangen im Nationalrat" },
      { date: "21.09.2026", text: "Ende der Begutachtungsfrist 30.10.2026" },
    ],
  },
});

test("consultation search finds a draft by title and end of the review period", async () => {
  await withApi(
    [
      draftRecord,
      filterRoute(143, () => ({
        count: 2,
        header: [
          { label: "Datum", feld_name: "Datum" },
          { label: "Betreff", feld_name: "Betreff" },
          { label: "Nr.", feld_name: "Nr." },
          { label: "b", feld_name: "b" },
          { label: "Stellungnahmen", feld_name: "Stellungnahmen" },
          { label: "AKTIV", feld_name: "AKTIV" },
          { label: "MIN", feld_name: "MIN" },
        ],
        rows: [
          [
            "21.09.2026",
            "Klimagesetz – KliG (137/ME)",
            "137/ME",
            "/gegenstand/XXVIII/ME/137",
            399,
            "N",
            "BMLUK",
          ],
          [
            "04.05.2026",
            "Unterstützungsfondsgesetz (101/ME)",
            "101/ME",
            "/gegenstand/XXVIII/ME/101",
            29,
            "N",
            "BMASGPK",
          ],
        ],
      })),
    ],
    async (client, requests) => {
      const result = await callTool(client, "search_parliament_consultations", {
        query: "Klimagesetz",
        deadline_from: "2026-10-30",
        deadline_to: "2026-10-30",
        legislative_period: "XXVIII",
      });
      assert.deepEqual(requests[0]?.body, {
        GP_CODE: ["XXVIII"],
        DOKTYP: ["MEG"],
      });
      assert.deepEqual(result.consultations, [
        {
          number: "137/ME",
          title: "Klimagesetz – KliG",
          ministry: "BMLUK",
          topics: [],
          received: "2026-09-21",
          reviewDeadline: "2026-10-30",
          status: "closed",
          statements: 399,
          url: `${ORIGIN}/gegenstand/XXVIII/ME/137`,
        },
      ]);
      assert.ok(
        !requests.some(
          (request) => request.url.pathname === "/gegenstand/XXVIII/ME/101",
        ),
      );
    },
  );
});

test("consultation statements return counts, late statements, and a display table", async () => {
  await withApi(
    [
      draftRecord,
      filterRoute(142, () => ({
        count: 3,
        header: [
          { label: "DATUM", feld_name: "DATUM" },
          { label: "Von", feld_name: "Von" },
          { label: "Nr", feld_name: "Nr" },
          { label: "Unterstützungen" },
        ],
        rows: [
          [
            "31.10.2026",
            '<a href="/gegenstand/XXVIII/SNME/6870/" target="_blank">Österreichische Landarbeiterkammer (400/SN-137/ME)</a>',
            "400/SN-137/ME",
            5,
          ],
          [
            "22.09.2026",
            "Nicht-öffentliche Stellungnahme (4/SN-137/ME)",
            "4/SN-137/ME",
            0,
          ],
          [
            "21.09.2026",
            '<a href="/gegenstand/XXVIII/SNME/6202/" target="_blank">Rittler, Paul | Wien (1/SN-137/ME)</a>',
            "1/SN-137/ME",
            70,
          ],
        ],
      })),
    ],
    async (client, requests) => {
      const result = await callTool(
        client,
        "get_parliament_consultation_statements",
        {
          record: "137/me",
          legislative_period: "XXVIII",
        },
      );
      const listRequest = requests.find(
        (request) => request.url.pathname === "/Filter/api/filter/data/142",
      );
      assert.equal(listRequest?.url.searchParams.get("showAll"), "true");
      assert.deepEqual(listRequest?.body, {
        BEZUG_GP_CODE: ["XXVIII"],
        BEZUG_ITYP: ["ME"],
        BEZUG_INR: ["137"],
      });
      assert.deepEqual(result.statements, {
        total: 3,
        public: 2,
        nonPublic: 1,
        afterReviewDeadline: 1,
        shown: 3,
      });
      assert.deepEqual(result.statementsAfterReviewDeadline, [
        {
          number: "400/SN",
          date: "2026-10-31",
          sender: "Österreichische Landarbeiterkammer",
        },
      ]);
      const record = result.record as Record<string, unknown>;
      assert.equal(record.reviewDeadline, "2026-10-30");
      assert.equal(record.submittedBy, "Mag. Norbert Totschnig, MSc");
      const lines = String(result.displayMarkdown).split("\n");
      assert.equal(lines[0], "### Stellungnahmen: Klimagesetz – KliG (137/ME)");
      assert.match(
        lines[2] ?? "",
        /^Quelle: https:\/\/www\.parlament\.gv\.at\/gegenstand\/XXVIII\/ME\/137 \(Stand \d{2}\.\d{2}\.\d{4}\)$/u,
      );
      assert.deepEqual(lines.slice(4, 9), [
        "| Nr. | Datum | Absender | Link |",
        "|---|---|---|---|",
        `| 1/SN | 21.09.2026 | Rittler, Paul \\| Wien | ${ORIGIN}/gegenstand/XXVIII/SNME/6202/ |`,
        "| 4/SN | 22.09.2026 | Nicht-öffentliche Stellungnahme |  |",
        `| 400/SN | 31.10.2026 | Österreichische Landarbeiterkammer | ${ORIGIN}/gegenstand/XXVIII/SNME/6870/ |`,
      ]);
      assert.deepEqual(
        (result.mostSupported as Array<Record<string, unknown>>).map(
          (statement) => [statement.number, statement.supports],
        ),
        [
          ["1/SN", 70],
          ["400/SN", 5],
        ],
      );

      const filtered = await callTool(
        client,
        "get_parliament_consultation_statements",
        {
          record: "/gegenstand/XXVIII/ME/137",
          public_only: true,
          sender: "landarbeiter",
        },
      );
      assert.equal((filtered.statements as Record<string, unknown>).shown, 1);
      // The most-supported table uses the same filter as the list.
      assert.deepEqual(
        (filtered.mostSupported as Array<Record<string, unknown>>).map(
          (statement) => statement.number,
        ),
        ["400/SN"],
      );
      assert.doesNotMatch(String(filtered.displayMarkdown), /Rittler/u);
      assert.match(
        String(filtered.displayMarkdown),
        /Filter: nur öffentliche Stellungnahmen, Absender enthält „landarbeiter“/u,
      );
    },
  );
});

test("a client with MCP Apps sees the statement table in the app view", async () => {
  const routes = [
    draftRecord,
    filterRoute(142, () => ({
      count: 1,
      header: [
        { label: "DATUM", feld_name: "DATUM" },
        { label: "Von", feld_name: "Von" },
        { label: "Nr", feld_name: "Nr" },
      ],
      rows: [
        [
          "21.09.2026",
          '<a href="/gegenstand/XXVIII/SNME/6202/" target="_blank">Rittler, Paul | Wien (1/SN-137/ME)</a>',
          "1/SN-137/ME",
        ],
      ],
    })),
  ];
  const args = { record: "137/ME", legislative_period: "XXVIII" };
  await withApi(
    routes,
    async (client) => {
      const { tools } = await client.listTools();
      const statements = tools.find(
        (tool) => tool.name === "get_parliament_consultation_statements",
      );
      assert.deepEqual(statements?._meta?.ui, { resourceUri: TABLE_VIEW_URI });
      const view = await client.readResource({ uri: TABLE_VIEW_URI });
      const html = view.contents[0] as { mimeType?: string; text?: string };
      assert.equal(html.mimeType, APP_MIME_TYPE);
      assert.match(html.text ?? "", /ui\/initialize/u);

      const result = await client.callTool({
        name: "get_parliament_consultation_statements",
        arguments: args,
      });
      const payload = JSON.parse(
        (result.content as Array<{ text: string }>)[0]?.text ?? "{}",
      ) as Record<string, unknown>;
      assert.equal(payload.displayMarkdown, undefined);
      assert.match(String(payload.appView), /Do not repeat the table/u);
      assert.match(String(payload.markdownShownInApp), /\| 1\/SN \|/u);
      const meta = result._meta?.[APP_VIEW_META_KEY] as { markdown: string };
      assert.match(meta.markdown, /SNME\/6202/u);
      assert.equal(result.structuredContent, undefined);
    },
    { appView: true },
  );
  await withApi(routes, async (client) => {
    const result = await client.callTool({
      name: "get_parliament_consultation_statements",
      arguments: args,
    });
    const payload = JSON.parse(
      (result.content as Array<{ text: string }>)[0]?.text ?? "{}",
    ) as Record<string, unknown>;
    assert.match(String(payload.displayMarkdown), /\| 1\/SN \|/u);
    assert.equal(result._meta?.[APP_VIEW_META_KEY], undefined);
  });
});

test("protocol search reaches the Federal Assembly over its whole history", async () => {
  await withApi(
    [
      filterRoute(211, () => ({
        count: 2,
        header: [
          { label: "Datum", feld_name: "Datum" },
          { label: "uri", feld_name: "uri" },
          { label: "Sitzung", feld_name: "Sitzung" },
          { label: "Zitation", feld_name: "Zitation" },
        ],
        rows: [
          [
            "08.07.2010",
            "/gegenstand/BV/BVSITZ/17",
            "17. Bundesversammlung",
            "17/BVSITZ",
          ],
          [
            "26.01.2023",
            "/gegenstand/BV/BVSITZ/19",
            "19. Bundesversammlung",
            "19/BVSITZ",
          ],
        ],
      })),
    ],
    async (client, requests) => {
      const result = await callTool(client, "search_parliament_protocols", {
        chamber: "federal_assembly",
        start_date: "1945-01-01",
        end_date: "2026-10-31",
      });
      assert.deepEqual(requests[0]?.body?.NBVS, ["BVSITZ"]);
      assert.deepEqual(
        (result.items as Array<Record<string, unknown>>).map(
          (item) => item.citation,
        ),
        ["19/BVSITZ", "17/BVSITZ"],
      );
    },
  );
});

test("a Federal Assembly agenda accepts a legislative period", async () => {
  await withApi(
    [
      filterRoute(211, (body) => {
        const rows =
          body.GP_CODE?.[0] === "XXVII"
            ? [["26.01.2023", "/gegenstand/BV/BVSITZ/19"]]
            : [];
        return {
          count: rows.length,
          header: [
            { label: "Datum", feld_name: "Datum" },
            { label: "uri", feld_name: "uri" },
          ],
          rows,
        };
      }),
      recordRoute("/gegenstand/BV/BVSITZ/19", { content: {} }),
    ],
    async (client, requests) => {
      const result = await callTool(client, "get_parliament_session_agenda", {
        date: "2023-01-26",
        chamber: "federal_assembly",
        legislative_period: "XXVII",
      });
      assert.deepEqual(requests[0]?.body?.NBVS, ["BVSITZ"]);
      assert.deepEqual(requests[0]?.body?.GP_CODE, ["XXVII"]);
      assert.deepEqual(
        (result.sessions as Array<Record<string, unknown>>).map(
          (session) => session.citation,
        ),
        ["19/BVSITZ"],
      );
    },
  );
});

test("inquiry search counts overdue inquiries and answer days per addressee", async () => {
  const inquiryHeader = [
    { label: "Datum", feld_name: "DATUM" },
    { label: "Titel", feld_name: "PFAD" },
    { label: "Zitation", feld_name: "ZITATION" },
    { label: "Status", feld_name: "STATUS" },
    { label: "Link", feld_name: "HIS_URL" },
    { label: "Personen", feld_name: "PAD_INTERN" },
    { label: "Fraktion", feld_name: "FRAK_CODE" },
    { label: "GP", feld_name: "GP_CODE" },
  ];
  let answersFail = false;
  await withApi(
    [
      (request) =>
        answersFail &&
        request.url.pathname === "/Filter/api/filter/data/101" &&
        request.body?.DOKTYP?.includes("AB") === true
          ? new Response(null, { status: 404 })
          : undefined,
      filterRoute(10400, () => ({
        count: 3,
        header: [{ label: "Name" }, { label: "Funktion" }, { label: "link" }],
        rows: [
          [
            "Hammer Lukas, Mag.",
            "Abgeordneter zum Nationalrat",
            "/person/65219",
          ],
          ["Sporrer Anna, Dr.", "Bundesministerin", "/person/32507"],
          [
            "Rosenkranz Walter, Dr.",
            "Abgeordneter zum Nationalrat, Präsident",
            "/person/51570",
          ],
        ],
      })),
      filterRoute(1717, () => ({
        count: 1,
        header: [
          { label: "pad_intern" },
          { label: "NAME" },
          { label: "FUNKTIONK" },
          { label: "RESSORT" },
          { label: "FUNKSTART" },
          { label: "FUNKEND" },
        ],
        rows: [
          [
            32507,
            "Dr. Anna Sporrer",
            "Bundesministerin",
            "Bundesministerium für Justiz",
            "03.03.2025",
            null,
          ],
        ],
      })),
      filterRoute(101, (body) =>
        body.DOKTYP?.includes("AB")
          ? {
              count: 1,
              header: inquiryHeader,
              rows: [
                [
                  "20.07.2026",
                  "Antwort",
                  "100/AB",
                  "5",
                  "/gegenstand/XXVIII/AB/100",
                  '["32507"]',
                  '["ÖVP"]',
                  "XXVIII",
                ],
              ],
            }
          : {
              count: 4,
              header: inquiryHeader,
              rows: [
                [
                  "20.05.2026",
                  "Haftbedingungen - beantwortet durch 100/AB (GRÜNE)",
                  "1/J",
                  "5",
                  "/gegenstand/XXVIII/J/1",
                  '["32507","65219"]',
                  '["GRÜNE"]',
                  "XXVIII",
                ],
                [
                  "01.06.2025",
                  "Gerichtsgebühren - Frist für die Beantwortung 01.08.2025 (GRÜNE)",
                  "2/J",
                  "3",
                  "/gegenstand/XXVIII/J/2",
                  '["32507","65219"]',
                  '["GRÜNE"]',
                  "XXVIII",
                ],
                [
                  "23.10.2026",
                  "Strafvollzug - Frist für die Beantwortung 01.12.2099 (GRÜNE)",
                  "3/J",
                  "3",
                  "/gegenstand/XXVIII/J/3",
                  '["32507","65219"]',
                  '["GRÜNE"]',
                  "XXVIII",
                ],
                [
                  "10.07.2026",
                  "Dinghofer-Symposium - beantwortet durch 26/ABPR (GRÜNE)",
                  "26/JPR",
                  "5",
                  "/gegenstand/XXVIII/JPR/26",
                  '["51570","65219"]',
                  '["GRÜNE"]',
                  "XXVIII",
                ],
              ],
            },
      ),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_inquiries", {
        start_date: "2025-11-01",
        end_date: "2026-10-31",
      });
      assert.equal(result.total, 4);
      assert.equal(result.answered, 2);
      assert.equal(result.open, 2);
      assert.equal(result.overdue, 1);
      const [justice, presidency] = result.byAddressee as Array<
        Record<string, unknown>
      >;
      assert.deepEqual(justice, {
        addressee: "Dr. Anna Sporrer",
        ministry: "Bundesministerium für Justiz",
        inquiries: 3,
        answered: 1,
        open: 2,
        overdue: 1,
        answerRate: "50 %",
        averageAnswerDays: 61,
      });
      assert.equal(presidency?.addressee, "Rosenkranz Walter, Dr.");
      const overdue = await callTool(client, "search_parliament_inquiries", {
        start_date: "2025-11-01",
        end_date: "2026-10-31",
        status: "overdue",
        addressee: "Justiz",
      });
      const [item] = overdue.inquiries as Array<Record<string, unknown>>;
      assert.equal(item?.number, "2/J");
      assert.equal(item?.status, "overdue");
      assert.deepEqual(item?.askers, ["Hammer Lukas, Mag."]);

      answersFail = true;
      responseCache.clearMemory();
      const withoutAnswers = await callTool(
        client,
        "search_parliament_inquiries",
        { start_date: "2025-11-01", end_date: "2026-10-31" },
      );
      assert.equal(withoutAnswers.total, 4);
      assert.match(
        String((withoutAnswers.warnings as string[])[0]),
        /^Answer dates:/u,
      );
    },
  );
});

test("postponed motions combine the website search with the proposing parties", async () => {
  await withApi(
    [
      websiteSearchRoute((body) => {
        assert.deepEqual(body.doktyp, ["A(E)", "A"]);
        assert.equal(body["s.sm.query"], "vertagt");
        return json({
          count: 2,
          rows: [
            {
              title: "Medienkompetenz (1069/A(E))",
              link: "/gegenstand/XXVIII/A/1069",
              datetime: "2026-10-12T22:00:00.000Z",
            },
            {
              title: "Rettungsdienst (1027/A(E))",
              link: "/gegenstand/XXVIII/A/1027",
              datetime: "2026-09-21T22:00:00.000Z",
            },
          ],
        });
      }),
      filterRoute(101, () => ({
        count: 3,
        header: [
          { label: "Zitation", feld_name: "ZITATION" },
          { label: "Link", feld_name: "HIS_URL" },
          { label: "Fraktion", feld_name: "FRAK_CODE" },
        ],
        rows: [
          ["1069/A(E)", "/gegenstand/XXVIII/A/1069", '["GRÜNE"]'],
          ["1027/A(E)", "/gegenstand/XXVIII/A/1027", '["FPÖ"]'],
          ["1050/A", "/gegenstand/XXVIII/A/1050", '["ÖVP","SPÖ","NEOS"]'],
        ],
      })),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_votes", {
        kind: "postponed_motions",
        start_date: "2026-01-01",
        end_date: "2026-10-31",
      });
      assert.equal(result.postponedMotions, 2);
      assert.equal(result.motionsIntroduced, 3);
      assert.deepEqual(result.byParty, [
        { party: "FPÖ", postponed: 1 },
        { party: "GRÜNE", postponed: 1 },
      ]);
      const [latest] = result.motions as Array<Record<string, unknown>>;
      assert.equal(latest?.record, "1069/A(E)");
    },
  );
});

test("person profile lists candidates for an ambiguous name", async () => {
  await withApi(
    [
      filterRoute(10400, () => ({
        count: 2,
        header: [{ label: "Name" }, { label: "Funktion" }, { label: "link" }],
        rows: [
          ["Rosenkranz Barbara, MA", "Abgeordnete", "/person/14693"],
          ["Rosenkranz Walter, Dr.", "Präsident", "/person/51570"],
        ],
      })),
    ],
    async (client, requests) => {
      const result = await callTool(client, "get_parliament_person_profile", {
        person: "Rosenkranz",
      });
      assert.equal(result.ambiguous, true);
      assert.deepEqual(
        (result.candidates as Array<{ personId: string }>).map(
          (candidate) => candidate.personId,
        ),
        ["14693", "51570"],
      );
      assert.equal(requests.length, 1);
    },
  );
});

test("person profile combines the person page with speeches, activities, and committees", async () => {
  await withApi(
    [
      recordRoute("/person/51570", {
        content: {
          headingbox: { title: "Dr. Walter Rosenkranz" },
          personInfo: { pad_intern: 51570, aktiv: true },
          biografie: {
            kurzbiografie: { gebtext: "Geb.: 29.07.1962, Krems" },
            mandatefunktionen: {
              mandate: [
                {
                  bez: "Präsident des Nationalrates",
                  mandatVon: "24.10.2024",
                  aktiv: true,
                },
              ],
            },
          },
          unvtrans: {
            header: "Liste gemäß § 9 BezBegrBVG - Abgeordneter",
            unvtransData: {
              z3Table: { data: { rows: [["Museumsverein Krems", "Obmann"]] } },
              einkTable: { data: { rows: [[2025, "-"]] } },
            },
          },
        },
      }),
      speechList,
      filterRoute(25, () => ({
        count: 1,
        header: [
          { label: "Art", feld_name: "ityp" },
          { label: "Nr" },
          { label: "Betreff" },
          { label: "Link" },
          { label: "sortdate" },
          { label: "Ityp Komm" },
        ],
        rows: [
          [
            "GO",
            "1088/GO",
            "Dauer der Debatte",
            "/gegenstand/XXVIII/GO/1088",
            "20261014",
            "Gestaltung und Dauer der Redezeit",
          ],
        ],
      })),
      filterRoute(250, () => ({
        count: 3,
        header: [
          { label: "GP", feld_name: "GP" },
          { label: "Funktion", feld_name: "FUNKTION" },
          { label: "Ausschuss" },
          { label: "nrbr" },
          { label: "Beginn", feld_name: "BEGINNDATUM_ISO" },
        ],
        rows: [
          [
            "XXVIII",
            "Mitglied",
            "Hauptausschuss (24.10.2024)",
            "NR",
            "2024-10-24T00:00:00",
          ],
          [
            "XXVIII",
            "Obmann",
            "Hauptausschuss (24.10.2024)",
            "NR",
            "2024-10-24T00:00:00",
          ],
          [
            "XXIV",
            "Obmann",
            "Unterrichtsausschuss (10.12.2008 - 29.01.2010)",
            "NR",
            "2008-12-10T00:00:00",
          ],
        ],
      })),
    ],
    async (client, requests) => {
      const result = await callTool(client, "get_parliament_person_profile", {
        person: "/person/51570",
        recent_items: 1,
      });
      assert.equal(
        requests.some((request) => request.url.pathname.includes("10400")),
        false,
      );
      assert.deepEqual(result.currentFunctions, [
        "Präsident des Nationalrates",
      ]);
      assert.deepEqual(result.committees, { current: 1, allMemberships: 3 });
      assert.deepEqual(result.speeches, {
        total: 2,
        byChamber: { Nationalrat: 2 },
        first: "2026-05-20",
        last: "2026-05-21",
      });
      assert.deepEqual(result.activities, {
        total: 1,
        complete: true,
        byType: { "Gestaltung und Dauer der Redezeit": 1 },
      });
      const markdown = String(result.displayMarkdown);
      assert.match(markdown, /\| Hauptausschuss \| Obmann \| 24\.10\.2024 \|/u);
      assert.doesNotMatch(markdown, /Unterrichtsausschuss/u);
      assert.match(markdown, /79\. Sitzung Nationalrat, XXVIII\. GP/u);
      assert.doesNotMatch(markdown, /77\. Sitzung/u);
      assert.match(
        markdown,
        /\| Leitendes Ehrenamt \| Museumsverein Krems \| Obmann \|/u,
      );
      assert.match(markdown, /Einkommenskategorie: 2025: -/u);
    },
  );
});

test("transparency search filters declarations and counts members by club", async () => {
  const entry = (
    header: string,
    personId: string,
    rows: unknown[][],
    income: string,
  ) => ({
    rendertype: "unvtrans",
    data: {
      header,
      headerLabel: "Stand: 25.06.2026",
      headerText: `<a href="/person/${personId}">Zur Biografie</a>`,
      unvtransData: {
        z1Table: { data: { rows } },
        einkTable: {
          data: {
            rows: [
              [2025, income],
              [2026, "Meldefrist endet am 30.06.2027"],
            ],
          },
        },
      },
    },
  });
  await withApi(
    [
      recordRoute("/person/unvtrans/BezBegrBVGPar9-NR.html", {
        content: [
          entry(
            "Abgeordnete Mag. Zita Zander",
            "1",
            [["Landesbank AG", "Aufsichtsrat"]],
            "5&nbsp; (über 12.000 Euro)",
          ),
          entry(
            "Abgeordneter Dr. Anton Adler",
            "2",
            [["Volkshilfe GmbH", "Aufsichtsrat<b>*</b>"]],
            "-",
          ),
        ],
      }),
      (request) =>
        request.url.pathname === "/Filter/api/json/post" &&
        request.url.searchParams.get("FBEZ") === "WFW_002"
          ? json({
              count: 2,
              header: [{ label: "Name" }, { label: "Klub" }, { label: "link" }],
              rows: [
                ["Zander Zita, Mag.", "ÖVP", "/person/1"],
                ["Adler Anton, Dr.", "SPÖ", "/person/2"],
              ],
            })
          : undefined,
    ],
    async (client) => {
      const all = await callTool(client, "search_parliament_transparency", {
        chamber: "national_council",
        query: "Aufsichtsrat",
      });
      assert.equal(all.incomeYear, 2025);
      assert.equal(all.total, 2);
      const markdown = String(all.displayMarkdown);
      assert.ok(
        markdown.indexOf("Anton Adler") < markdown.indexOf("Zita Zander"),
      );
      assert.match(markdown, /Aufsichtsrat \(ohne Einkommen\)/u);
      assert.match(markdown, /5 \(über 12\.000 €\)/u);
      const summary = all.summary as Record<string, unknown>;
      assert.deepEqual(summary.incomeCategories, { "5": 1, no_income: 1 });
      assert.deepEqual(
        (summary.byClub as Array<Record<string, unknown>>).map((club) => [
          club.club,
          club.withPaidLeadingPositions,
          club.withIncome,
        ]),
        [
          ["NR ÖVP", 1, 1],
          ["NR SPÖ", 0, 0],
        ],
      );

      const paid = await callTool(client, "search_parliament_transparency", {
        chamber: "national_council",
        query: "Aufsichtsrat",
        paid_only: true,
      });
      assert.equal(paid.total, 1);
      const rich = await callTool(client, "search_parliament_transparency", {
        chamber: "national_council",
        min_income_category: 4,
        club: "övp",
      });
      assert.equal(rich.total, 1);
      assert.match(String(rich.displayMarkdown), /Zita Zander/u);
    },
  );
});

test("law status follows a draft to the bill, the decisions, and the gazette", async () => {
  const gazette = {
    OgdSearchResult: {
      OgdDocumentResults: {
        Hits: { "#text": "1" },
        OgdDocumentReference: [
          {
            Data: {
              Metadaten: {
                Bundesrecht: {
                  Kurztitel: "Strafvollzugsnovelle 2026",
                  Eli: "https://www.ris.bka.gv.at/eli/bgbl/I/2026/91/20261029",
                  BgblAuth: {
                    Bgblnummer: "BGBl. I Nr. 91/2026",
                    Ausgabedatum: "2026-10-29",
                    Gesetzgebungsperiode: "XXVIII",
                    Regierungsvorlage: { item: "625" },
                    CelexNummer: { item: "32016L0800" },
                  },
                },
              },
            },
          },
        ],
      },
    },
  };
  const routes = [
    recordRoute("/gegenstand/XXVIII/ME/121", {
      content: {
        zitation: "121/ME",
        ityp: "ME",
        gp_code: "XXVIII",
        einlangen: "2026-06-24T00:00:00",
        stages: [
          {
            date: "24.06.2026",
            text: "Ende der Begutachtungsfrist 05.08.2026",
          },
          {
            date: "22.09.2026",
            text: 'Regierungsvorlage (<a href="/gegenstand/XXVIII/I/625">625 d.B.</a>)',
          },
        ],
      },
    }),
    recordRoute("/gegenstand/XXVIII/I/625", {
      content: {
        title: "Strafvollzugsnovelle 2026",
        zitation: "625 d.B.",
        ityp: "I",
        gp_code: "XXVIII",
        einlangen: "2026-09-22T00:00:00",
        preconst: [{ zitation: "121/ME", url: "/gegenstand/XXVIII/ME/121" }],
        phase: [
          {
            name: "Plenarberatungen NR",
            stages: [
              {
                date: "14.10.2026",
                text: "101. Sitzung des Nationalrates: Gesetzesvorschlag in dritter Lesung <b>angenommen</b><br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
              },
            ],
          },
          {
            name: "Plenarberatungen BR",
            stages: [
              {
                date: "22.10.2026",
                text: "997. Sitzung: Antrag, keinen Einspruch zu erheben, <b>angenommen</b><br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
              },
            ],
          },
        ],
      },
    }),
    filterRoute(142, () => ({
      count: 2,
      header: [{ label: "Nr" }, { label: "Von" }, { label: "DATUM" }],
      rows: [
        ["1/SN-121/ME", "Rechtsanwaltskammer", "01.07.2026"],
        ["2/SN-121/ME", "Richtervereinigung", "02.07.2026"],
      ],
    })),
    (request: RecordedRequest) =>
      request.url.hostname === "data.bka.gv.at" &&
      request.url.pathname === "/ris/api/v2.6/Bundesrecht"
        ? json(gazette)
        : undefined,
  ];

  await withApi(routes, async (client, requests) => {
    const result = await callTool(client, "get_parliament_law_status", {
      record: "121/ME",
    });
    assert.deepEqual(result.durations, {
      draftToBill: 90,
      billToNationalCouncil: 22,
      nationalCouncilToFederalCouncil: 8,
      decisionToGazette: 7,
      total: 127,
    });
    assert.equal(
      (result.gazette as Record<string, unknown>).number,
      "BGBl. I Nr. 91/2026",
    );
    const markdown = String(result.displayMarkdown);
    assert.match(markdown, /Ende der Begutachtungsfrist \(2 Stellungnahmen\)/u);
    assert.match(
      markdown,
      /\[BGBl\. I Nr\. 91\/2026\]\(https:\/\/www\.ris\.bka\.gv\.at\/eli\/bgbl\/I\/2026\/91\/20261029\)/u,
    );
    assert.match(markdown, /CELEX 32016L0800/u);
    const ris = requests.find(
      (request) => request.url.hostname === "data.bka.gv.at",
    );
    assert.equal(
      ris?.url.searchParams.get("Kundmachungsdatum.Von"),
      "2026-10-14",
    );
    assert.equal(ris?.url.searchParams.get("Applikation"), "BgblAuth");
  });

  // After the publication, the record names the gazette.
  const published = recordRoute("/gegenstand/XXVIII/I/625", {
    content: {
      title: "Strafvollzugsnovelle 2026",
      zitation: "625 d.B.",
      ityp: "I",
      gp_code: "XXVIII",
      einlangen: "2026-09-22T00:00:00",
      status: {
        bgbllinks: [
          {
            title: "Bundesgesetzblatt I Nr. 91/2026",
            link: "http://www.ris.bka.gv.at/Dokument.wxe?Abfrage=BgblAuth&Dokumentnummer=BGBLA_2026_I_91",
          },
        ],
      },
      phase: [
        {
          name: "Plenarberatungen NR",
          stages: [
            {
              date: "14.10.2026",
              text: "101. Sitzung des Nationalrates: Gesetzesvorschlag in dritter Lesung <b>angenommen</b><br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
            },
          ],
        },
      ],
    },
  });
  responseCache.clearMemory();
  await withApi([published, ...routes], async (client, requests) => {
    const result = await callTool(client, "get_parliament_law_status", {
      record: "625 d.B.",
    });
    assert.equal(
      (result.gazette as Record<string, unknown>).number,
      "BGBl. I Nr. 91/2026",
    );
    const risRequests = requests.filter(
      (request) => request.url.hostname === "data.bka.gv.at",
    );
    assert.deepEqual(
      risRequests.map((request) => request.url.searchParams.get("Bgblnummer")),
      ["BGBl. I Nr. 91/2026"],
    );
  });

  responseCache.clearMemory();
  await withApi(routes, async (client, requests) => {
    const result = await callTool(client, "get_parliament_law_status", {
      gazette: "91/2026",
    });
    assert.equal(result.citation, "625 d.B.");
    const risRequests = requests.filter(
      (request) => request.url.hostname === "data.bka.gv.at",
    );
    assert.deepEqual(
      risRequests.map((request) => request.url.searchParams.get("Bgblnummer")),
      ["BGBl. I Nr. 91/2026"],
    );
  });
});

test("participation search ranks popular initiatives by the entries in their text", async () => {
  const initiative = (number: number, title: string, entries: string) => [
    recordRoute(`/gegenstand/XXVIII/I/${number}`, {
      content: {
        zitation: `${number} d.B.`,
        status: { description: "Kenntnisnahme" },
        documents: [
          {
            documents: [{ link: `/dokument/XXVIII/I/${number}/text.html` }],
          },
        ],
      },
    }),
    documentRoute(
      `/dokument/XXVIII/I/${number}/text.html`,
      `<p>${title}</p><table><tr><td>&Ouml;sterreich</td><td>6.334.187</td><td>${entries}</td><td>${(
        (Number(entries.replace(/\./gu, "")) / 6334187) *
        100
      )
        .toFixed(2)
        .replace(".", ",")}</td></tr></table>`,
    ),
  ];
  await withApi(
    [
      filterRoute(101, (body) => {
        assert.deepEqual(body, { DOKTYP: ["VOLKBG"], GP_CODE: ["XXVIII"] });
        return {
          count: 2,
          header: [
            { label: "GP_CODE", feld_name: "GP_CODE" },
            { label: "Datum", feld_name: "DATUM" },
            { label: "Betreff", feld_name: "PFAD" },
            { label: "Nummer", feld_name: "ZITATION" },
            { label: "Link", feld_name: "HIS_URL" },
          ],
          rows: [
            [
              "XXVIII",
              "24.10.2024",
              "Kein NATO-Beitritt",
              "1 d.B.",
              "/gegenstand/XXVIII/I/1",
            ],
            [
              "XXVIII",
              "24.10.2024",
              "Essen nicht wegwerfen",
              "2 d.B.",
              "/gegenstand/XXVIII/I/2",
            ],
          ],
        };
      }),
      ...initiative(1, "Kein NATO-Beitritt", "109.089"),
      ...initiative(2, "Essen nicht wegwerfen", "126.767"),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_participation", {
        kind: "popular_initiatives",
        legislative_period: "XXVIII",
      });
      assert.deepEqual(
        (result.items as Array<Record<string, unknown>>).map((item) => [
          item.number,
          item.entries,
          item.percent,
        ]),
        [
          ["2 d.B.", 126767, 2],
          ["1 d.B.", 109089, 1.72],
        ],
      );
      assert.match(
        String(result.displayMarkdown),
        /\| Eintragungen \| Beteiligung \| Stand \|/u,
      );
    },
  );
});

test("participation search filters open initiatives and sorts by the trend", async () => {
  await withApi(
    [
      filterRoute(143, (body) => {
        assert.deepEqual(body, { DOKTYP: ["BI", "PET"], GP_CODE: ["XXVIII"] });
        return {
          count: 3,
          header: [
            { label: "Datum" },
            { label: "Betreff" },
            { label: "Nr." },
            { label: "DOKTYP", feld_name: "DOKTYP" },
            { label: "b" },
            { label: "Unterstützungen" },
            { label: "Trend" },
            { label: "Aktiv?", feld_name: "AKTIV" },
          ],
          rows: [
            [
              "01.01.2026",
              "Alt (1/BI)",
              "1/BI",
              "BI",
              "/gegenstand/XXVIII/BI/1",
              900,
              1,
              "N",
            ],
            [
              "02.01.2026",
              "Neu (2/BI)",
              "2/BI",
              "BI",
              "/gegenstand/XXVIII/BI/2",
              50,
              40,
              "J",
            ],
            [
              "03.01.2026",
              "Mitte (3/PET)",
              "3/PET",
              "PET",
              "/gegenstand/XXVIII/PET/3",
              70,
              5,
              "J",
            ],
          ],
        };
      }),
      recordRoute("/gegenstand/XXVIII/BI/2", {
        content: {
          zitation: "2/BI",
          names: [
            {
              funktext: "Erstunterzeichnerin/Erstunterzeichner",
              name: "Muster, Max",
            },
          ],
        },
      }),
      recordRoute("/gegenstand/XXVIII/PET/3", {
        content: { zitation: "3/PET" },
      }),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_participation", {
        open_only: true,
        sort: "trend",
        legislative_period: "XXVIII",
      });
      assert.deepEqual(result.summary, {
        citizensInitiatives: 1,
        petitions: 1,
        openForSupport: 2,
        supports: 120,
      });
      const items = result.items as Array<Record<string, unknown>>;
      assert.deepEqual(
        items.map((item) => item.number),
        ["2/BI", "3/PET"],
      );
      assert.equal(items[0]?.sponsor, "Muster, Max");
    },
  );
});

test("participation search keeps an item when its record fails", async () => {
  await withApi(
    [
      filterRoute(143, () => ({
        count: 1,
        header: [
          { label: "Datum" },
          { label: "Betreff" },
          { label: "Nr." },
          { label: "DOKTYP", feld_name: "DOKTYP" },
          { label: "b" },
          { label: "Unterstützungen" },
          { label: "Trend" },
          { label: "Aktiv?", feld_name: "AKTIV" },
        ],
        rows: [
          [
            "03.01.2026",
            "Mitte (3/PET)",
            "3/PET",
            "PET",
            "/gegenstand/XXVIII/PET/3",
            70,
            5,
            "J",
          ],
        ],
      })),
    ],
    async (client) => {
      const result = await callTool(client, "search_parliament_participation", {
        legislative_period: "XXVIII",
      });
      assert.deepEqual(
        (result.items as Array<Record<string, unknown>>).map(
          (item) => item.number,
        ),
        ["3/PET"],
      );
      assert.equal(result.failedReads, 1);
      assert.match(
        String((result.warnings as string[])[0]),
        /^Record 3\/PET:/u,
      );
    },
  );
});

const timeline77 = recordRoute("/aktuelles/mediathek/XXVIII/NRSITZ/77", {
  content: {
    mediumdata: {
      debatten: [
        {
          content: "TOP 2 Klimaschutz",
          redner: [
            { name: "Präsidium", time: "2026-05-20T12:20:00", ts: 1000 },
            {
              name: "Lukas Hammer (Grüne)",
              pad_intern: 65219,
              time: "2026-05-20T12:27:13",
              ts: 1100,
              protokoll: "/dokument/XXVIII/NRSITZ/77/hammer.html",
            },
            {
              name: "Gernot Darmann (FPÖ)",
              pad_intern: 35469,
              time: "2026-05-20T12:32:13",
              ts: 1400,
              protokoll: "/dokument/XXVIII/NRSITZ/77/darmann.html",
            },
            { name: "Abstimmung", time: "2026-05-20T12:38:13", ts: 1760 },
          ],
        },
      ],
    },
  },
});

test("debate analysis combines the video timeline with transcript reactions", async () => {
  await withApi(
    [
      protocolIndex,
      timeline77,
      documentRoute(
        "/dokument/XXVIII/NRSITZ/77/hammer.html",
        "<p>Lukas Hammer (Grüne): Herr Präsident!</p>" +
          "<p>(Beifall bei den Grünen. – Abg. Darmann [FPÖ]: Unsinn!)</p>" +
          "<p>(Zwischenruf des Abg. Darmann [FPÖ].)</p>" +
          "<p>(Beifall bei den Grünen sowie bei Abgeordneten der ÖVP.)</p>",
      ),
      documentRoute(
        "/dokument/XXVIII/NRSITZ/77/darmann.html",
        "<p>Gernot Darmann (FPÖ): Herr Präsident!</p>" +
          "<p>(Beifall bei der FPÖ. – Heiterkeit bei der FPÖ.)</p>",
      ),
    ],
    async (client) => {
      const result = await callTool(client, "analyze_parliament_debate", {
        date: "2026-05-20",
        debate: "Klimaschutz",
      });
      assert.equal(result.speeches, 2);
      assert.equal(result.interjections, 2);
      assert.deepEqual(result.topInterjectors, [
        { person: "Darmann [FPÖ]", count: 2 },
      ]);
      assert.deepEqual(result.applause, {
        Grüne: { Grüne: 2, ÖVP: 1 },
        FPÖ: { FPÖ: 1 },
      });
      assert.equal(result.laughter, 1);
      const markdown = String(result.displayMarkdown);
      assert.match(markdown, /\| Grüne \| 1 \| 5 \|/u);
      assert.match(markdown, /\| FPÖ \| 1 \| 6 \|/u);
      await assert.rejects(
        client
          .callTool({
            name: "analyze_parliament_debate",
            arguments: { date: "2026-05-20", debate: "Budget" },
          })
          .then((response) => {
            if (response.isError === true) {
              throw new Error(
                (response.content as Array<{ text: string }>)[0]?.text,
              );
            }
          }),
        /Debates: TOP 2 Klimaschutz/u,
      );
    },
  );
});

test("speaking time ranking skips sittings without a complete timeline", async () => {
  await withApi(
    [protocolIndex, session77, session79, timeline77],
    async (client) => {
      const result = await callTool(client, "rank_parliament_speakers", {
        start_date: "2026-05-20",
        end_date: "2026-05-21",
        metric: "speaking_time",
      });
      assert.equal(result.sessionsChecked, 2);
      assert.equal(result.sessionsWithTimeline, 1);
      assert.deepEqual(result.sessionsWithoutCompleteTimeline, [
        {
          date: "2026-05-21",
          session: "79/NRSITZ",
          timelineSpeeches: 0,
          speechEntries: 0,
        },
      ]);
      assert.deepEqual(
        (result.clubs as Array<Record<string, unknown>>).map((club) => [
          club.club,
          club.minutes,
          club.speeches,
        ]),
        [
          ["FPÖ", 6, 1],
          ["Grüne", 5, 1],
        ],
      );
    },
  );
});

test("term history narrows the period to the earliest documents", async () => {
  const documents = [
    {
      datetime: "2001-04-19T22:00:00.000Z",
      title: "Anfragebeantwortung",
      link: "/gegenstand/XXI/AB/1975",
    },
    {
      datetime: "2020-01-01T10:00:00.000Z",
      title: "Protokoll",
      link: "/gegenstand/XXVII/NRSITZ/9",
    },
    {
      datetime: "2024-06-01T10:00:00.000Z",
      title: "Pressemeldung",
      link: "/aktuelles/pk/jahr_2024/pk0001",
    },
  ];
  let searches = 0;
  await withApi(
    [
      (request) => {
        if (request.url.pathname !== "/Filter/api/filterform/vts/data") {
          return undefined;
        }
        searches += 1;
        const body = request.body as unknown as { date_range?: string[] };
        const [start = "", end = "9999"] = body.date_range ?? [];
        const rows = documents
          .filter(
            (document) =>
              document.datetime >= start && document.datetime <= end,
          )
          .map((document) => ({
            ...document,
            category: ["Verhandlungsgegenstände"],
          }));
        return json({ count: rows.length, rows });
      },
    ],
    async (client) => {
      const result = await callTool(client, "get_parliament_term_history", {
        term: "Remigration",
      });
      assert.equal(result.total, 3);
      const earliest = result.earliest as Array<Record<string, unknown>>;
      assert.equal(earliest[0]?.date, "2001-04-20");
      const window = result.earliestWindow as { start: string; end: string };
      assert.ok(window.start <= "2001-04-20" && window.end >= "2001-04-20");
      assert.deepEqual(
        result.decades,
        [
          { decade: "2000er", count: 1 },
          { decade: "2010er", count: 0 },
          { decade: "2020er", count: 2 },
        ].filter((decade) => decade.count > 0),
      );
      assert.ok(searches < 30);
    },
  );
});

test("term history finds the earliest document among more than one page of hits", async () => {
  const documents = Array.from({ length: 60 }, (_, index) => ({
    datetime: new Date(
      Date.UTC(2001, 3, 1 + Math.floor(index / 2), 10),
    ).toISOString(),
    title: `Anfrage ${index + 1}`,
    link: `/gegenstand/XXI/J/${index + 1}`,
  }));
  await withApi(
    [
      (request) => {
        if (request.url.pathname !== "/Filter/api/filterform/vts/data") {
          return undefined;
        }
        const body = request.body as unknown as { date_range?: string[] };
        const [start = "", end = "9999"] = body.date_range ?? [];
        const matching = documents
          .filter(
            (document) =>
              document.datetime >= start && document.datetime <= end,
          )
          .sort((left, right) => right.datetime.localeCompare(left.datetime));
        const pageSize = Number(request.url.searchParams.get("pagesize"));
        return json({
          count: matching.length,
          rows: matching.slice(0, pageSize).map((document) => ({
            ...document,
            category: ["Verhandlungsgegenstände"],
          })),
        });
      },
    ],
    async (client) => {
      const result = await callTool(client, "get_parliament_term_history", {
        term: "Remigration",
      });
      assert.equal(result.total, 60);
      const earliest = result.earliest as Array<Record<string, unknown>>;
      assert.equal(earliest[0]?.date, "2001-04-01");
    },
  );
});

test("investigative committee search keeps quote hits of the committee's protocols", async () => {
  await withApi(
    [
      filterRoute(2008, () => ({
        count: 1,
        header: [
          { label: "GP", feld_name: "GP_CODE" },
          { label: "Ausschuss", feld_name: "TITLE" },
          { label: "Link", feld_name: "LINK" },
          { label: "Aktiv", feld_name: "AKTIV" },
          { label: "Art", feld_name: "AUS_ART" },
          { label: "Von", feld_name: "AUS_VON" },
        ],
        rows: [
          [
            "XXVII",
            "COFAG-Untersuchungsausschuss eingesetzt am 15.12.2023 - beendet am 03.07.2024",
            "/ausschuss/XXVII/A-USA/4/00906",
            "N",
            "USA",
            "2023-12-15T00:00:00",
          ],
        ],
      })),
      recordRoute("/ausschuss/XXVII/A-USA/4/00906", {
        content: {
          title: "COFAG-Untersuchungsausschuss",
          zitation: "4/A-USA",
          reports: [
            {
              entries: [
                {
                  datum: "04.06.2024",
                  text: "Veröffentlichung des wörtlichen Protokolls über die öffentliche Befragung der Auskunftsperson René Benko",
                  zitation: "979/KOMM",
                  url: "/gegenstand/XXVII/KOMM/979",
                },
              ],
            },
          ],
        },
      }),
      (request) => {
        if (request.url.pathname !== "/Filter/api/filterform/vts/data")
          return undefined;
        const body = request.body as unknown as Record<string, string[]>;
        assert.deepEqual(body.doktyp, ["KOMMUSA"]);
        assert.deepEqual(body.gp_liste, ["XXVII"]);
        return json({
          count: 4,
          rows: [
            {
              title: "Befragungsprotokoll AP Benko (979/KOMM XXVII. GP)",
              link: "/dokument/XXVII/KOMM/979/a.pdf",
              datetime: "2024-06-03T22:00:00.000Z",
              description: "...Herr <span>Benko</span>!...",
            },
            {
              title: "Befragungsprotokoll AP Kurz (50/KOMM XXVII. GP)",
              link: "/dokument/XXVII/KOMM/50/a.pdf",
              datetime: "2020-07-15T22:00:00.000Z",
            },
            {
              // Another committee: 1979/KOMM ends with "979/KOMM".
              title: "Befragungsprotokoll AP Muster (1979/KOMM XXVII. GP)",
              link: "/dokument/XXVII/KOMM/1979/b.pdf",
              datetime: "2024-06-03T22:00:00.000Z",
            },
            {
              title: "Kommuniqué (979/KOMM XXVII. GP)",
              link: "/dokument/XXVII/KOMM/979/c.html",
              datetime: "2024-06-03T22:00:00.000Z",
            },
          ],
        });
      },
    ],
    async (client) => {
      const result = await callTool(
        client,
        "get_parliament_investigative_committee",
        { committee: "COFAG", quote: "Benko" },
      );
      assert.deepEqual(result.quoteHits, [
        {
          date: "2024-06-04",
          title: "Befragungsprotokoll AP Benko (979/KOMM XXVII. GP)",
          url: "https://www.parlament.gv.at/dokument/XXVII/KOMM/979/a.pdf",
        },
      ]);
      const markdown = String(result.displayMarkdown);
      assert.match(markdown, /\| 04\.06\.2024 \| René Benko \| \[979\/KOMM\]/u);
      assert.match(markdown, /beendet 03\.07\.2024/u);
    },
  );
});

test("record datasets keep their record type", async () => {
  await withApi(
    [
      filterRoute(101, () => ({
        count: 0,
        header: [{ label: "Datum", feld_name: "Datum" }],
        rows: [],
      })),
    ],
    async (client, requests) => {
      const bills = await callTool(client, "search_parliament_open_data", {
        dataset: "government_bills",
        filters: { GP_CODE: ["XXVII"] },
      });
      const expected = { GP_CODE: ["XXVII"], NRBR: ["NR"], VHG: ["RV"] };
      assert.deepEqual(requests[0]?.body, expected);
      assert.deepEqual(bills.filters, expected);

      const other = await client.callTool({
        name: "search_parliament_open_data",
        arguments: { dataset: "government_bills", filters: { VHG: ["ANTR"] } },
      });
      assert.equal(other.isError, true);
      assert.match(
        (other.content as Array<{ text: string }>)[0]?.text ?? "",
        /contains only VHG RV/u,
      );
      assert.equal(requests.length, 1);
    },
  );
});

test("dates without a legislative period select the periods of the dates", async () => {
  const empty = {
    count: 0,
    header: [{ label: "Datum", feld_name: "Datum" }],
    rows: [],
  };
  await withApi(
    [filterRoute(143, () => empty), filterRoute(101, () => empty)],
    async (client, requests) => {
      await callTool(client, "search_parliament_consultations", {
        deadline_from: "2024-12-01",
        deadline_to: "2024-12-31",
      });
      assert.deepEqual(requests[0]?.body?.GP_CODE, ["XXVII", "XXVIII"]);
      responseCache.clearMemory();
      await callTool(client, "search_parliament_consultations", {
        deadline_from: "2024-09-01",
      });
      assert.deepEqual(requests.at(-1)?.body?.GP_CODE, ["XXVII", "XXVIII"]);
      await callTool(client, "search_parliament_expert_information", {
        source: "audit_court",
        start_date: "2023-01-01",
        end_date: "2023-12-31",
      });
      assert.equal(requests.at(-1)?.body?.GP_CODE, undefined);
    },
  );
});

test("expert information combines publications and legal monitorings", async () => {
  await withApi(
    [
      filterRoute(616, (body) => {
        assert.deepEqual(body.TYP, [
          "budget",
          "fachinfos",
          "literaturtipps",
          "archivtipps",
        ]);
        return {
          count: 2,
          header: [
            { label: "Datum", feld_name: "DATUM" },
            { label: "Kategorie", feld_name: "KATEGORIE_ANZ" },
            { label: "Titel", feld_name: "TITEL" },
            { label: "uri" },
            { label: "Themen", feld_name: "THEMEN" },
            { label: "Typ", feld_name: "TYP" },
          ],
          rows: [
            [
              "10.09.2026",
              "Analysen zu Gesetzen",
              "Budgetrelevante Maßnahmen",
              "/fachinfos/budgetdienst/a",
              '["Gesundheit und Ernährung"]',
              "budget",
            ],
            [
              "22.10.2026",
              "Fachdossiers",
              "Landesverteidigung",
              "/fachinfos/rlw/b",
              null,
              "fachinfos",
            ],
          ],
        };
      }),
      filterRoute(614, () => ({
        count: 1,
        header: [
          { label: "Datum", feld_name: "DATUM" },
          { label: "Kategorie", feld_name: "KATEGORIE_ANZ" },
          { label: "uri", feld_name: "URI" },
          { label: "Titel", feld_name: "TITEL" },
          { label: "Typ", feld_name: "TYP" },
        ],
        rows: [
          [
            "16.10.2026",
            "Rechtsmonitorings",
            "/fachinfos/rlw/rechtsmonitorings/Klimagesetz-ME",
            "Klimagesetz (ME)",
            "rechtsmonitoring",
          ],
        ],
      })),
    ],
    async (client) => {
      const all = await callTool(
        client,
        "search_parliament_expert_information",
        {},
      );
      assert.equal(all.total, 3);
      assert.match(
        String(all.displayMarkdown),
        /\| 22\.10\.2026 \| Wissenschaftlicher Dienst \| Fachdossiers \| \[Landesverteidigung\]/u,
      );
      const health = await callTool(
        client,
        "search_parliament_expert_information",
        {
          topic: "Gesundheit",
        },
      );
      assert.equal(health.total, 1);
    },
  );
});

test("history tool lists presidents on a date and the holders of a ministry", async () => {
  await withApi(
    [
      (request) =>
        request.url.pathname === "/Filter/api/json/post" &&
        request.url.searchParams.get("FBEZ") === "WFW_003"
          ? json({
              count: 2,
              header: [
                { label: "Name" },
                { label: "Klub" },
                { label: "Funktion" },
                { label: "Amtszeit von" },
                { label: "Amtszeit bis" },
                { label: "mpol_code" },
                { label: "link" },
              ],
              rows: [
                [
                  "Pöder Rudolf",
                  "SPÖ",
                  "Präsident",
                  "19890228",
                  "19901104",
                  "1PNR",
                  "/person/1236",
                ],
                [
                  "Fischer Heinz, Dr.",
                  "SPÖ",
                  "Präsident",
                  "19901105",
                  "20021219",
                  "1PNR",
                  "/person/334",
                ],
              ],
            })
          : undefined,
      filterRoute(1717, () => ({
        count: 3,
        header: [
          { label: "pad_intern" },
          { label: "REGIERUNG" },
          { label: "NAME" },
          { label: "FUNKTIONK" },
          { label: "RESSORT" },
          { label: "REGSTART" },
          { label: "FUNKSTART" },
          { label: "FUNKEND" },
          { label: "PART_CODE" },
          { label: "REG_AKT" },
          { label: "FUNKTION_RNR" },
        ],
        rows: [
          [
            32506,
            "Stocker ",
            "Dr. Markus Marterbauer",
            "Bundesminister<br/>03.03.2025-",
            "Bundesministerium für Finanzen",
            "Mon Mar 03 01:00:00 CET 2025",
            "03.03.2025",
            null,
            "SPÖ",
            "aktuell",
            "C",
          ],
          [
            35547,
            "Stocker ",
            "MMag. Barbara Eibinger-Miedl",
            "Staatssekretärin<br/>03.03.2025-",
            "Bundesministerium für Finanzen",
            "Mon Mar 03 01:00:00 CET 2025",
            "03.03.2025",
            null,
            "ÖVP",
            "aktuell",
            "D",
          ],
          [
            55727,
            "Nehammer ",
            "Dr. Magnus Brunner, LL.M.",
            "Bundesminister<br/>06.12.2021-20.11.2024",
            "Bundesministerium für Finanzen",
            "Mon Dec 06 01:00:00 CET 2021",
            "06.12.2021",
            "20.11.2024",
            "ÖVP",
            null,
            "C",
          ],
        ],
      })),
    ],
    async (client) => {
      const presidents = await callTool(client, "get_parliament_history", {
        topic: "presidents",
        date: "1995-01-01",
      });
      assert.match(String(presidents.displayMarkdown), /Fischer Heinz/u);
      assert.doesNotMatch(String(presidents.displayMarkdown), /Pöder/u);
      assert.deepEqual(
        (presidents.longestInOffice as Array<{ name: string }>)[0]?.name,
        "Fischer Heinz, Dr.",
      );

      const ministers = await callTool(client, "get_parliament_history", {
        topic: "governments",
        query: "Finanzminister",
      });
      assert.equal(ministers.total, 2);
      const markdown = String(ministers.displayMarkdown);
      assert.match(markdown, /Marterbauer/u);
      assert.doesNotMatch(markdown, /Eibinger-Miedl/u);

      const current = await callTool(client, "get_parliament_history", {
        topic: "governments",
        date: "2026-01-01",
      });
      assert.equal(
        (current.government as Record<string, unknown>).name,
        "Stocker",
      );
      assert.equal(current.members, 2);
    },
  );
});

test("sitting records rank sittings by their time in session", async () => {
  const record = (
    path: string,
    progress: Array<[string, string, string]>,
    speeches: number,
  ) =>
    recordRoute(path, {
      content: [
        {
          stages: [
            {
              reden: {
                data: {
                  rows: Array.from({ length: speeches }, () => [
                    '<a href="/person/1">Abg. Muster (S)</a>',
                  ]),
                },
              },
            },
          ],
          progress: progress.map(([time, ts, text]) => ({ time, ts, text })),
        },
      ],
    });
  await withApi(
    [
      protocolIndex,
      record(
        "/gegenstand/XXVIII/NRSITZ/77",
        [
          ["09:05:00", "20-05-2026 09:05:00", "Sitzungsbeginn"],
          ["23:40:00", "20-05-2026 23:40:00", "Sitzungsende"],
        ],
        3,
      ),
      record(
        "/gegenstand/XXVIII/NRSITZ/79",
        [
          ["09:05:00", "21-05-2026 09:05:00", "Sitzungsbeginn"],
          ["00:30:00", "22-05-2026 00:30:00", "Sitzungsende"],
        ],
        5,
      ),
    ],
    async (client) => {
      const result = await callTool(client, "get_parliament_history", {
        topic: "sitting_records",
        start_date: "2026-05-20",
        end_date: "2026-05-21",
      });
      assert.equal(result.sittings, 2);
      assert.equal(result.sittingsWithTimes, 2);
      assert.deepEqual(result.latestEnd, {
        date: "2026-05-21",
        session: "79/NRSITZ",
        end: "00:30 (+1)",
      });
      const markdown = String(result.displayMarkdown);
      assert.ok(markdown.indexOf("79/NRSITZ") < markdown.indexOf("77/NRSITZ"));
      assert.match(markdown, /\| 15:25 \| 5 \|/u);
    },
  );
});

test("sitting records without a start date cover the year before the end date", async () => {
  await withApi(
    [filterRoute(211, () => ({ count: 0, header: [], rows: [] }))],
    async (client, requests) => {
      const result = await callTool(client, "get_parliament_history", {
        topic: "sitting_records",
        end_date: "2022-12-31",
      });
      assert.equal(result.sittings, 0);
      assert.deepEqual(requests[0]?.body?.DATUM, ["2021-12-31", "2023-01-01"]);
    },
  );
});

test("composition lists the spokespersons of an area", async () => {
  const memberList = (request: RecordedRequest) =>
    request.url.pathname === "/Filter/api/json/post"
      ? json({
          count: 1,
          header: [{ label: "Name" }, { label: "Klub" }, { label: "link" }],
          rows: [["Muster Max", "SPÖ", "/person/1"]],
        })
      : undefined;
  await withApi(
    [
      memberList,
      filterRoute(402, () => ({ count: 0, header: [], rows: [] })),
      filterRoute(403, (body) => {
        assert.deepEqual(body, { CODE: ["BS"] });
        return {
          count: 2,
          header: [
            { label: "Bereich" },
            { label: "Klub", feld_name: "KLUB" },
            { label: "Name" },
            { label: "Biografieseite" },
            { label: "Bereich_JsonArray", feld_name: "BEREICH" },
          ],
          rows: [
            [
              "SPÖ - Bildung",
              "SPÖ",
              "Himmer Heinrich, Mag.",
              "/person/30698",
              '["Bildung, Wissenschaft"]',
            ],
            ["ÖVP - Sport", "ÖVP", "Muster Erika", "/person/2", '["Sport"]'],
          ],
        };
      }),
    ],
    async (client) => {
      const result = await callTool(client, "get_parliament_composition", {
        spokesperson_area: "Bildung",
      });
      assert.equal(result.spokespersons, 1);
      assert.match(
        String(result.displayMarkdown),
        /\| SPÖ \| \[Himmer Heinrich, Mag\.\]\(https:\/\/www\.parlament\.gv\.at\/person\/30698\) \| Bildung, Wissenschaft \|/u,
      );
      assert.equal(result.members, undefined);
    },
  );
});

test("a failed spokesperson list returns an error and keeps the server", async () => {
  const delayedMembers = (request: RecordedRequest) =>
    request.url.pathname === "/Filter/api/json/post"
      ? new Promise<Response>((resolve) =>
          setTimeout(() => {
            resolve(
              json({
                count: 1,
                header: [
                  { label: "Name" },
                  { label: "Klub" },
                  { label: "link" },
                ],
                rows: [["Muster Max", "SPÖ", "/person/1"]],
              }),
            );
          }, 30),
        )
      : undefined;
  await withApi(
    [
      delayedMembers,
      filterRoute(402, () => ({ count: 0, header: [], rows: [] })),
      (request) =>
        request.url.pathname === "/Filter/api/filter/data/403"
          ? new Response("Error", { status: 500 })
          : undefined,
    ],
    async (client) => {
      const result = await client.callTool({
        name: "get_parliament_composition",
        arguments: { spokesperson_area: "Bildung" },
      });
      assert.equal(result.isError, true);
      assert.match(
        (result.content as Array<{ text: string }>)[0]?.text ?? "",
        /HTTP 500/u,
      );
    },
  );
});

const ambiguousDirectory = filterRoute(10400, () => ({
  count: 2,
  header: [{ label: "Name" }, { label: "Funktion" }, { label: "link" }],
  rows: [
    ["Rosenkranz Barbara, MA", "Abgeordnete zum Nationalrat", "/person/14693"],
    ["Rosenkranz Walter, Dr.", "Präsident", "/person/51570"],
  ],
}));

test("an ambiguous name asks the user when the client supports forms", async () => {
  const asked: Array<Record<string, unknown>> = [];
  await withApi(
    [
      ambiguousDirectory,
      recordRoute("/person/51570", {
        content: {
          headingbox: { title: "Dr. Walter Rosenkranz" },
          personInfo: { aktiv: true },
        },
      }),
      filterRoute(251, () => ({ count: 0, header: [], rows: [] })),
      filterRoute(25, () => ({ count: 0, header: [], rows: [] })),
      filterRoute(250, () => ({ count: 0, header: [], rows: [] })),
    ],
    async (client) => {
      const result = await callTool(client, "get_parliament_person_profile", {
        person: "Rosenkranz",
        recent_items: 0,
      });
      assert.equal(
        (result.person as Record<string, unknown>).name,
        "Dr. Walter Rosenkranz",
      );
      assert.equal(asked.length, 1);
      assert.match(
        String(asked[0]?.message),
        /Mehrere Personen passen zu „Rosenkranz“/u,
      );
    },
    {
      elicit: (params) => {
        asked.push(params);
        return { action: "accept", content: { choice: "51570" } };
      },
    },
  );
});

test("an open choice closes when the tool call ends", async () => {
  let asked = 0;
  let cancelled = false;
  await withApi(
    [
      ambiguousDirectory,
      (request) =>
        request.url.pathname === "/Filter/api/filter/data/211"
          ? new Promise<Response>((resolve) =>
              setTimeout(() => {
                resolve(new Response("Error", { status: 500 }));
              }, 50),
            )
          : undefined,
    ],
    async (client) => {
      // The SDK client ignores the cancellation of request ID 0, so a first
      // answered form uses that ID.
      const profile = await callTool(client, "get_parliament_person_profile", {
        person: "Rosenkranz",
      });
      assert.equal(profile.ambiguous, true);
      const result = await client.callTool({
        name: "search_parliament_person_mentions",
        arguments: {
          person: "Rosenkranz",
          start_date: "2026-05-20",
          end_date: "2026-05-21",
        },
      });
      assert.equal(result.isError, true);
      for (let wait = 0; wait < 50 && !cancelled; wait += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(asked, 2);
      assert.equal(cancelled, true);
    },
    {
      elicit: (_params, extra) => {
        asked += 1;
        if (asked === 1) return { action: "decline" };
        return new Promise<ElicitResult>((resolve) => {
          extra.signal.addEventListener("abort", () => {
            cancelled = true;
            resolve({ action: "cancel" });
          });
        });
      },
    },
  );
});

test("a contribution search does not ask for an ambiguous speaker", async () => {
  let asked = 0;
  await withApi(
    [ambiguousDirectory, protocolIndex, session77, session79],
    async (client) => {
      const result = await callTool(client, "search_parliament_contributions", {
        query: "TOP",
        speaker: "Rosenkranz",
        start_date: "2026-05-20",
        end_date: "2026-05-21",
      });
      assert.equal(asked, 0);
      assert.ok(Array.isArray(result.items));
    },
    {
      elicit: () => {
        asked += 1;
        return { action: "decline" };
      },
    },
  );
});

test("a declined choice keeps the list of candidates", async () => {
  await withApi(
    [ambiguousDirectory, protocolIndex],
    async (client) => {
      const result = await callTool(client, "get_parliament_person_profile", {
        person: "Rosenkranz",
      });
      assert.equal(result.ambiguous, true);
      const speeches = await client.callTool({
        name: "search_parliament_speeches",
        arguments: {
          speaker: "Rosenkranz",
          start_date: "2026-05-20",
          end_date: "2026-05-21",
        },
      });
      assert.equal(speeches.isError, true);
      assert.match(
        (speeches.content as Array<{ text: string }>)[0]?.text ?? "",
        /More than one parliamentary person matched "Rosenkranz"/u,
      );
    },
    { elicit: () => ({ action: "decline" }) },
  );
});

test("prompts build the task text and complete person names", async () => {
  await withApi([ambiguousDirectory], async (client) => {
    const { prompts } = await client.listPrompts();
    assert.deepEqual(
      prompts.map((prompt) => prompt.name),
      [
        "wochenbriefing",
        "gesetz-verfolgen",
        "personendossier",
        "abstimmungsanalyse",
        "ordnungsrufe",
        "stellungnahmen",
      ],
    );
    const briefing = await client.getPrompt({
      name: "wochenbriefing",
      arguments: { start: "2026-11-09" },
    });
    const text = (briefing.messages[0]?.content as { text: string }).text;
    assert.match(text, /für 2026-11-09 bis 2026-11-15/u);
    assert.match(text, /get_parliament_overview/u);
    const invalid = await client.getPrompt({
      name: "wochenbriefing",
      arguments: { start: "2026-13-01" },
    });
    const fallback = (invalid.messages[0]?.content as { text: string }).text;
    assert.doesNotMatch(fallback, /2026-13-01/u);
    assert.match(fallback, /für \d{4}-\d{2}-\d{2} bis \d{4}-\d{2}-\d{2}/u);

    const names = await client.complete({
      ref: { type: "ref/prompt", name: "personendossier" },
      argument: { name: "person", value: "rosenk" },
    });
    assert.deepEqual(names.completion.values, [
      "Rosenkranz Barbara",
      "Rosenkranz Walter",
    ]);
    const optional = await client.complete({
      ref: { type: "ref/prompt", name: "ordnungsrufe" },
      argument: { name: "person", value: "walter" },
    });
    assert.deepEqual(optional.completion.values, ["Rosenkranz Walter"]);
  });
});

test("resources list glossaries and read one term with decoded text", async () => {
  await withApi(
    [
      recordRoute("/verstehen/glossare/allgemein", {
        content: [
          { rendertype: "headingbox", data: { title: "Allgemeines Glossar" } },
          {
            rendertype: "glossar",
            data: {
              entries: {
                F: [
                  {
                    title: "Fristsetzungsantrag",
                    anchor: "fristsetzungsantrag",
                    html: "<p>Nationalrat und Bundesrat k&ouml;nnen ihren Aussch&uuml;ssen eine Frist setzen.</p><ul><li>Erste</li></ul>",
                  },
                  {
                    title: "Fristerstreckungsantrag",
                    anchor: "fristerstreckungsantrag",
                    html: "<p>Verlängerung.</p>",
                  },
                ],
              },
            },
          },
        ],
      }),
    ],
    async (client) => {
      const { resources } = await client.listResources();
      assert.ok(
        resources.some(
          (resource) => resource.uri === "parliament://glossary/eu",
        ),
      );
      const { resourceTemplates } = await client.listResourceTemplates();
      assert.ok(
        resourceTemplates.some(
          (template) =>
            template.uriTemplate === "parliament://glossary/{name}/{term}",
        ),
      );
      const term = await client.readResource({
        uri: "parliament://glossary/allgemein/Fristsetzungsantrag",
      });
      const text = (term.contents[0] as { text: string }).text;
      assert.match(text, /^# Fristsetzungsantrag/u);
      assert.match(text, /können ihren Ausschüssen eine Frist setzen\./u);
      assert.match(text, /\n- Erste/u);
      assert.match(
        text,
        /\(https:\/\/www\.parlament\.gv\.at\/verstehen\/glossare\/allgemein#fristsetzungsantrag\)/u,
      );
      const completion = await client.complete({
        ref: {
          type: "ref/resource",
          uri: "parliament://glossary/{name}/{term}",
        },
        argument: { name: "term", value: "frist" },
        context: { arguments: { name: "allgemein" } },
      });
      assert.deepEqual(completion.completion.values, [
        "Fristerstreckungsantrag",
        "Fristsetzungsantrag",
      ]);
      const types = await client.readResource({
        uri: "parliament://document-types",
      });
      assert.match(
        (types.contents[0] as { text: string }).text,
        /\| KOMMUSA \| /u,
      );
    },
  );
});

test("the addressee filter keeps only inquiries to a matching role on the date", async () => {
  const inquiryHeader = [
    { label: "Datum", feld_name: "DATUM" },
    { label: "Titel", feld_name: "PFAD" },
    { label: "Zitation", feld_name: "ZITATION" },
    { label: "Status", feld_name: "STATUS" },
    { label: "Link", feld_name: "HIS_URL" },
    { label: "Personen", feld_name: "PAD_INTERN" },
    { label: "Fraktion", feld_name: "FRAK_CODE" },
    { label: "GP", feld_name: "GP_CODE" },
  ];
  const inquiry = (number: string, date: string, personId: string) => [
    date,
    `Anfrage ${number} - Frist für die Beantwortung 01.12.2099 (SPÖ)`,
    `${number}/J`,
    "3",
    `/gegenstand/XXVII/J/${number}`,
    `["${personId}","99"]`,
    '["SPÖ"]',
    "XXVII",
  ];
  await withApi(
    [
      filterRoute(10400, () => ({
        count: 1,
        header: [{ label: "Name" }, { label: "Funktion" }, { label: "link" }],
        rows: [["Muster Max", "Abgeordneter zum Nationalrat", "/person/99"]],
      })),
      filterRoute(1717, () => ({
        count: 3,
        header: [
          { label: "pad_intern" },
          { label: "NAME" },
          { label: "FUNKTIONK" },
          { label: "RESSORT" },
          { label: "REGIERUNG" },
          { label: "FUNKSTART" },
          { label: "FUNKEND" },
        ],
        rows: [
          [
            1,
            "Karl Nehammer",
            "Bundesminister",
            "Bundesministerium für Inneres",
            "Kurz II ",
            "07.01.2020",
            "06.12.2021",
          ],
          [
            1,
            "Karl Nehammer",
            "Bundeskanzler",
            "Bundeskanzleramt",
            "Nehammer ",
            "06.12.2021",
            null,
          ],
          [
            2,
            "Gerhard Karner",
            "Bundesminister",
            "Bundesministerium für Inneres",
            "Nehammer ",
            "06.12.2021",
            null,
          ],
        ],
      })),
      filterRoute(101, (body) =>
        body.DOKTYP?.includes("AB")
          ? { count: 0, header: inquiryHeader, rows: [] }
          : {
              count: 3,
              header: inquiryHeader,
              rows: [
                inquiry("1", "01.02.2023", "1"),
                inquiry("2", "01.02.2023", "2"),
                inquiry("3", "01.02.2021", "1"),
              ],
            },
      ),
    ],
    async (client) => {
      // The mock returns all three inquiries; their dates decide the roles.
      const result = await callTool(client, "search_parliament_inquiries", {
        start_date: "2022-06-01",
        end_date: "2023-05-31",
        addressee: "Inneres",
      });
      assert.equal(result.total, 2);
      assert.deepEqual(
        (result.inquiries as Array<Record<string, unknown>>)
          .map((item) => item.number)
          .sort(),
        ["2/J", "3/J"],
      );
    },
  );
});
