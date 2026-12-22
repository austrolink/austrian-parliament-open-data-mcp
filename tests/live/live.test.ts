import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { configureResponseCache } from "../../src/api/cache.js";
import { registerParliamentPrompts } from "../../src/prompts/index.js";
import { registerParliamentResources } from "../../src/resources/index.js";
import { registerParliamentTools } from "../../src/tools/index.js";

// These tests send real requests to parlament.gv.at and the RIS. They check
// that each interface still has the structure that the server reads. They
// use historical data that does not change. Run them with
// `npm run test:live`; the weekly live-check workflow runs them too.

configureResponseCache({ directory: undefined });

const LIVE_TIMEOUT_MS = 180_000;
const live = { timeout: LIVE_TIMEOUT_MS };
const ORIGIN = "https://www.parlament.gv.at";

let client: Client;

before(async () => {
  const server = new McpServer({ name: "live-check", version: "0.0.0" });
  registerParliamentTools(server);
  registerParliamentPrompts(server);
  registerParliamentResources(server);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "live-check-client", version: "0.0.0" });
  await client.connect(clientTransport);
});

after(async () => {
  await client.close();
});

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args }, undefined, {
    timeout: LIVE_TIMEOUT_MS,
  });
  const text =
    (result.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
  assert.notEqual(result.isError, true, text);
  return JSON.parse(text) as Record<string, unknown>;
}

function list(value: unknown): Array<Record<string, unknown>> {
  assert.ok(Array.isArray(value), "Expected a list.");
  return value as Array<Record<string, unknown>>;
}

test("the people directory finds a member by name", live, async () => {
  const result = await call("search_parliament_people", {
    query: "Walter Rosenkranz",
  });
  assert.ok(
    list(result.items).some((item) => item.url === `${ORIGIN}/person/51570`),
  );
});

test("the protocol index lists the sittings of a month", live, async () => {
  const result = await call("search_parliament_protocols", {
    chamber: "national_council",
    start_date: "2021-03-01",
    end_date: "2021-03-31",
  });
  assert.deepEqual(
    list(result.items)
      .map((item) => item.citation)
      .sort(),
    [
      "87/NRSITZ",
      "88/NRSITZ",
      "89/NRSITZ",
      "90/NRSITZ",
      "91/NRSITZ",
      "92/NRSITZ",
      "93/NRSITZ",
      "94/NRSITZ",
    ],
  );
});

test("sitting records give the agenda", live, async () => {
  const result = await call("get_parliament_session_agenda", {
    date: "2026-10-14",
    chamber: "national_council",
  });
  const sessions = list(result.sessions);
  assert.deepEqual(sessions.map((session) => session.citation).sort(), [
    "101/NRSITZ",
    "102/NRSITZ",
  ]);
  assert.ok(
    sessions.some((session) => list(session.agendaSections).length > 0),
  );
});

test("speeches link to reachable transcripts", live, async () => {
  const result = await call("search_parliament_speeches", {
    speaker: "Lukas Hammer",
    start_date: "2021-03-01",
    end_date: "2021-03-31",
  });
  const speeches = list(result.speeches);
  assert.ok(speeches.length >= 1);
  for (const speech of speeches) {
    assert.match(
      String(speech.transcriptUrl),
      /^https:\/\/www\.parlament\.gv\.at\/dokument\/XXVII\/NRSITZ\/\d+\/.+\.html#/u,
    );
  }
  const links = result.protocolLinkSummary as Record<string, number>;
  assert.equal(links.unreachable, 0);
});

test("transcript texts give word counts", live, async () => {
  const result = await call("count_parliament_speech_word_occurrences", {
    word: "Klimaschutz",
    start_date: "2021-03-24",
    end_date: "2021-03-26",
  });
  assert.equal(result.transcriptTextReviewed, true);
  // 87 member uses; the 23 uses of members of the government do not count.
  assert.ok(Number(result.totalOccurrences) >= 80);
  assert.ok(Number(result.speakersWithMatches) >= 10);
});

test("the media library time line gives the speakers", live, async () => {
  const result = await call("analyze_parliament_debate", {
    date: "2026-10-14",
    chamber: "national_council",
    include_reactions: false,
  });
  assert.ok(Number(result.speeches) >= 100);
  assert.ok(list(result.debates).length >= 10);
});

test("an Open Data record dataset keeps its record type", live, async () => {
  const result = await call("search_parliament_open_data", {
    dataset: "government_bills",
    filters: { GP_CODE: ["XXVII"] },
    max_results: 1,
  });
  assert.deepEqual(result.filters, {
    GP_CODE: ["XXVII"],
    NRBR: ["NR"],
    VHG: ["RV"],
  });
  assert.ok(Number(result.sourceTotal) >= 300);
  assert.ok(Number(result.sourceTotal) <= 500);
});

test("the website search finds records", live, async () => {
  const result = await call("search_parliament_website", {
    query: "Klimagesetz",
    max_results: 5,
  });
  assert.ok(Number(result.totalHits) >= 100);
  const results = list(result.results);
  assert.equal(results.length, 5);
  for (const hit of results) {
    assert.ok(String(hit.url).startsWith(`${ORIGIN}/`));
    assert.ok(String(hit.title).length > 0);
  }
});

test("sitting records give decisions with party positions", live, async () => {
  const result = await call("search_parliament_votes", {
    start_date: "2021-03-24",
    end_date: "2021-03-26",
  });
  assert.ok(Number(result.decisions) >= 50);
  assert.deepEqual(
    list(result.byParty)
      .map((party) => party.party)
      .sort(),
    ["FPÖ", "GRÜNE", "NEOS", "SPÖ", "ÖVP"],
  );
});

test("the statement list gives all statements on a draft", live, async () => {
  const result = await call("get_parliament_consultation_statements", {
    record: "137/ME",
    legislative_period: "XXVIII",
  });
  const statements = result.statements as Record<string, number>;
  assert.ok((statements.total ?? 0) >= 399);
  assert.ok((statements.public ?? 0) >= 300);
  assert.match(String(result.displayMarkdown), /\| Nr\. \| Datum \|/u);
});

test("written inquiries find the minister of a ministry", live, async () => {
  const result = await call("search_parliament_inquiries", {
    start_date: "2023-01-01",
    end_date: "2023-03-31",
    addressee: "Inneres",
  });
  const total = Number(result.total);
  assert.ok(total >= 150 && total <= 250, `total ${total}`);
  assert.equal(result.answered, total);
});

test(
  "the law status reaches the Federal Law Gazette in the RIS",
  live,
  async () => {
    const result = await call("get_parliament_law_status", {
      gazette: "BGBl. I Nr. 91/2026",
    });
    assert.equal(result.citation, "625 d.B.");
    assert.match(JSON.stringify(result.gazette), /ris\.bka\.gv\.at/u);
    assert.ok(list(result.steps).length >= 5);
  },
);

test("committee pages give officers and meetings", live, async () => {
  const result = await call("get_parliament_committee", {
    committee: "Budgetausschuss",
  });
  assert.equal(result.citation, "1/A-BU");
  assert.ok(list(result.officers).length >= 1);
  assert.ok(Number(result.meetingsHeld) >= 1);
});

test("participation lists give supports", live, async () => {
  const result = await call("search_parliament_participation", {
    legislative_period: "XXVII",
    max_results: 3,
  });
  const summary = result.summary as Record<string, number>;
  assert.ok((summary.citizensInitiatives ?? 0) >= 50);
  assert.ok((summary.supports ?? 0) >= 100_000);
});

test(
  "history lists give governments and presidents on a date",
  live,
  async () => {
    const government = await call("get_parliament_history", {
      topic: "governments",
      date: "2020-06-01",
    });
    assert.equal(
      (government.government as Record<string, unknown>).name,
      "Kurz II",
    );
    const presidents = await call("get_parliament_history", {
      topic: "presidents",
      date: "2015-01-01",
    });
    assert.match(String(presidents.displayMarkdown), /Bures Doris/u);
  },
);

test(
  "the composition counts the seats of the National Council",
  live,
  async () => {
    const result = await call("get_parliament_composition", {});
    assert.equal(result.seats, 183);
    assert.ok(list(result.byClub).length >= 4);
  },
);

test("a glossary resource gives one term", live, async () => {
  const resource = await client.readResource({
    uri: "parliament://glossary/allgemein/Fristsetzungsantrag",
  });
  const content = resource.contents[0] as { text?: string } | undefined;
  assert.match(content?.text ?? "", /Frist/u);
});
