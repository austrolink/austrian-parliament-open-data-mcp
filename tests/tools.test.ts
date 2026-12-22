import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { beforeEach } from "node:test";
import vm from "node:vm";
import {
  extractCallToOrderReferences,
  extractCallsToOrder,
  extractSessionProtocolReference,
} from "../src/domain/calls-to-order.js";
import {
  extractCommitteeMeetings,
  extractCommitteeMemberships,
} from "../src/domain/committees.js";
import {
  transcriptTopic,
  extractSessionContributions,
  extractSessionOtherContributions,
  uniqueSessionContributions,
} from "../src/domain/contributions.js";
import {
  directorySurname,
  searchParliamentPeople,
} from "../src/domain/people.js";
import {
  chooseSessions,
  extractPersonSpeechReferences,
  selectPersonActivitySessions,
} from "../src/domain/person-activity.js";
import {
  extractParliamentVoteResults,
  extractParliamentaryProcess,
  extractPlenaryAgenda,
} from "../src/domain/records.js";
import {
  extractChamberMembers,
  extractPresidium,
} from "../src/domain/composition.js";
import {
  extractCommitteePage,
  matchCommittees,
} from "../src/domain/committee-page.js";
import { parseRecordReference } from "../src/domain/consultations.js";
import { extractEvents } from "../src/domain/events.js";
import {
  extractGovernmentRoles,
  findGovernmentRoles,
  roleAt,
} from "../src/domain/government.js";
import { extractInquiries } from "../src/domain/inquiries.js";
import {
  extractSessionDecisions,
  parseDecisionStage,
  partyAgreement,
} from "../src/domain/votes.js";
import {
  getChamberMemberIds,
  matchPersonCandidates,
} from "../src/domain/people.js";
import {
  extractPersonActivities,
  extractPersonProfile,
} from "../src/domain/person-profile.js";
import { parseGazetteEntries, parseGazetteNumber } from "../src/api/ris-api.js";
import {
  extractLawRecord,
  gazetteMatchesRecord,
  gazetteRecordPath,
} from "../src/domain/law-status.js";
import { parseLawReference } from "../src/tools/law-status.js";
import {
  extractParticipation,
  extractParticipationRecord,
  extractPopularInitiatives,
  parsePopularInitiativeResult,
} from "../src/domain/participation.js";
import { mostSupportedStatements } from "../src/presentation/statements-table.js";
import {
  createMarkdownRenderer,
  markdownTableRows,
  tableViewHtml,
  withoutLinks,
} from "../src/presentation/table-view.js";
import { toAppViewResult } from "../src/shared/app-view.js";
import {
  extractFederalCouncilPresidents,
  extractLegislativePeriods,
  extractNationalCouncilPresidents,
  extractSittingTimes,
  governmentAt,
  summarizeGovernments,
  termsAt,
} from "../src/domain/history.js";
import { extractSpokespersons } from "../src/domain/composition.js";
import { javaDate } from "../src/domain/government.js";
import {
  extractAuditReports,
  extractExpertPublications,
} from "../src/domain/expert-information.js";
import {
  extractInvestigationPage,
  extractInvestigativeCommittees,
  matchInvestigativeCommittees,
} from "../src/domain/investigations.js";
import {
  extractSpecialDebates,
  extractTimeline,
  parseReactions,
  parseTurnLabel,
} from "../src/domain/debate.js";
import {
  extractTransparencyList,
  latestReportedIncomeYear,
  parseTransparencyData,
} from "../src/domain/transparency.js";
import {
  compareSessionTargets,
  currentPeriodFrom,
  legislativePeriodsBetween,
  sessionTarget,
} from "../src/domain/sessions.js";
import {
  decodeHtmlEntities,
  matchNames,
  optionalPart,
} from "../src/shared/values.js";
import { prefilterQuery } from "../src/domain/transcript-scan.js";
import {
  parseSiteSearchHit,
  resolveDocumentTypes,
  siteSearchBody,
  viennaDayEndUtc,
  viennaDayStartUtc,
} from "../src/domain/site-search.js";
import {
  createSpeechEvidenceAudit,
  extractAiAssistanceMarker,
  extractPersonTranscriptPartUrls,
  extractSessionSpeechIdentities,
  extractSessionSpeeches,
  extractSpeechClub,
  rankSpeakersBySpeechCount,
  reconcileOfficialSpeechList,
} from "../src/domain/speeches.js";
import {
  countWordOccurrences,
  createTranscriptPassageReader,
  excludeAttributedInterjections,
  extractSessionTranscriptReferences,
  extractTranscriptPassage,
  extractTranscriptPersonMention,
  findWording,
  searchTranscriptCandidates,
  stripTranscriptHtml,
} from "../src/domain/transcripts.js";
import {
  apiDateRange,
  isCalendarDate,
  validateDateRange,
  validateTimeRange,
} from "../src/shared/dates.js";
import {
  mapWithConcurrency,
  normalizeSearchText,
} from "../src/shared/values.js";
import {
  checkOfficialTranscriptLinks,
  filterCacheTtlMs,
  getJsonRecord,
  getOfficialHtml,
  parseFilterResult,
  searchFilter,
  toOfficialUrl,
} from "../src/api/parliament-api.js";
import { runWithToolContext } from "../src/api/request-context.js";
import {
  cacheKey,
  clearPlenaryDates,
  configureResponseCache,
  DAY_MS,
  defaultCacheOptions,
  HOUR_MS,
  isPlenaryPeriod,
  MINUTE_MS,
  recencyTtlMs,
  recordPlenaryDates,
  ResponseCache,
  responseCache,
  viennaDate,
} from "../src/api/cache.js";
import {
  configureRequestRateLimit,
  DEFAULT_BURST,
  requestRateLimiter,
  requestsPerSecondFromEnvironment,
} from "../src/api/rate-limit.js";
import {
  configureRequestRetries,
  isTransientNetworkError,
  retryDelayMs,
} from "../src/api/retry.js";

configureResponseCache({ directory: undefined });
configureRequestRetries({ baseDelayMs: 0 });

beforeEach(() => {
  responseCache.clearMemory();
  clearPlenaryDates();
});

test("date range accepts valid inclusive dates up to 366 days", () => {
  assert.doesNotThrow(() => validateDateRange("2023-02-01", "2023-08-01"));
  assert.doesNotThrow(() => validateDateRange("2024-01-01", "2024-12-31"));
});

test("date range rejects invalid dates, reversed dates, and overly broad searches", () => {
  assert.throws(
    () => validateDateRange("2023-02-30", "2023-03-01"),
    /invalid calendar date/u,
  );
  assert.throws(
    () => validateDateRange("2023-03-02", "2023-03-01"),
    /on or after/u,
  );
  assert.throws(
    () => validateDateRange("2023-01-01", "2024-01-03"),
    /366 days/u,
  );
});

test("date range supports the extended contribution-search window when requested", () => {
  assert.doesNotThrow(() =>
    validateDateRange("2019-10-23", "2026-10-15", 3650),
  );
  assert.throws(
    () => validateDateRange("2016-01-01", "2026-01-02", 3650),
    /3650 days/u,
  );
});

test("time range validates complete 24-hour ranges", () => {
  assert.doesNotThrow(() => validateTimeRange(undefined, undefined));
  assert.doesNotThrow(() => validateTimeRange("21:40", "21:55:30"));
  assert.throws(
    () => validateTimeRange("21:40", undefined),
    /both start_time and end_time/u,
  );
  assert.throws(() => validateTimeRange("24:00", "23:59"), /HH:MM/u);
  assert.throws(() => validateTimeRange("22:00", "21:59"), /on or after/u);
});

test("people search normalization folds accents and case", () => {
  assert.equal(
    normalizeSearchText("  HÖFER, Österreich  "),
    "hofer, osterreich",
  );
});

test("people search filters full names at the Parliament API", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody: unknown;
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({
        count: 1,
        header: [{ label: "Name" }, { label: "link" }],
        rows: [["Fiedler Fiona, BEd", "/person/5684"]],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    const result = await searchParliamentPeople("Fiona Fiedler");
    assert.deepEqual(requestBody, {
      NAME: ["Fiona Fiedler", "Fiedler Fiona"],
    });
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0]?.[0], "Fiedler Fiona, BEd");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("people search keeps directory fallback for partial names", async () => {
  const originalFetch = globalThis.fetch;
  let requestBody: unknown;
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({
        count: 1,
        header: [{ label: "Name" }, { label: "link" }],
        rows: [["Fiedler Fiona, BEd", "/person/5684"]],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    const result = await searchParliamentPeople("Fiedler");
    assert.deepEqual(requestBody, {});
    assert.equal(result.rows.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("filter response parser rejects unexpected payloads", () => {
  assert.throws(
    () => parseFilterResult({ rows: [] }),
    /unexpected filter response/u,
  );
  assert.deepEqual(
    parseFilterResult({
      count: 1,
      header: [{ label: "Datum", feld_name: "DATUM" }],
      rows: [["2023-04-27"]],
    }),
    {
      count: 1,
      header: [{ label: "Datum", fieldName: "DATUM" }],
      rows: [["2023-04-27"]],
    },
  );
  assert.deepEqual(
    parseFilterResult({
      count: 1,
      header: [{ feld_name: "GREMIUM" }],
      rows: [["BR"]],
    }),
    {
      count: 1,
      header: [{ label: "GREMIUM", fieldName: "GREMIUM" }],
      rows: [["BR"]],
    },
  );
});

test("identical Parliament API searches reuse the short-lived response cache", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    return new Response(
      JSON.stringify({
        count: 1,
        header: [{ label: "Name" }],
        rows: [["Example"]],
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  };

  try {
    const filters = { CACHE_TEST: ["mcp-audit"] };
    const [first, concurrent] = await Promise.all([
      searchFilter(999999, filters, 1024),
      searchFilter(999999, filters, 1024),
    ]);
    assert.deepEqual(concurrent, first);
    const cached = await searchFilter(999999, filters, 1024);
    assert.deepEqual(cached, first);
    assert.equal(requestCount, 1);

    await searchFilter(999999, { CACHE_TEST: ["different"] }, 1024);
    assert.equal(requestCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("session target parser accepts Federal Council session paths", () => {
  assert.deepEqual(sessionTarget("/gegenstand/BR/BRSITZ/253", "2026-02-05"), {
    path: "/gegenstand/BR/BRSITZ/253",
    url: "https://www.parlament.gv.at/gegenstand/BR/BRSITZ/253",
    date: "2026-02-05",
    citation: "253/BRSITZ",
    legislativePeriod: "BR",
  });
});

test("official URL builder accepts only safe relative paths", () => {
  assert.equal(
    toOfficialUrl("/gegenstand/XXVII/A/709"),
    "https://www.parlament.gv.at/gegenstand/XXVII/A/709",
  );
  assert.equal(toOfficialUrl("//example.com/path"), undefined);
  assert.equal(toOfficialUrl("/../../etc/passwd"), undefined);
  assert.equal(toOfficialUrl("https://example.com"), undefined);
});

test("official URL builder preserves safe fragments and query strings", () => {
  assert.equal(
    toOfficialUrl("/dokument/XXVII/NRSITZ/87/transcript.html#40"),
    "https://www.parlament.gv.at/dokument/XXVII/NRSITZ/87/transcript.html#40",
  );
  assert.equal(
    toOfficialUrl("/aktuelles/mediathek/XXVII/NRSITZ/87?DEBATTE=3"),
    "https://www.parlament.gv.at/aktuelles/mediathek/XXVII/NRSITZ/87?DEBATTE=3",
  );
  assert.equal(toOfficialUrl("/path/../outside"), undefined);
});

test("transcript link checks report unavailable URLs and deduplicate fragments", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input, init) => {
    requestedUrls.push(String(input));
    assert.equal(init?.method, "GET");
    assert.equal(new Headers(init?.headers).get("range"), "bytes=0-0");
    return String(input).endsWith("/missing.html")
      ? new Response(null, { status: 404, statusText: "Not Found" })
      : new Response(null, { status: 200 });
  };

  try {
    const links = [
      "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/speech.html#40",
      "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/speech.html#41",
      "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/missing.html",
    ];
    const checks = await checkOfficialTranscriptLinks(links);

    assert.equal(requestedUrls.length, 2);
    assert.deepEqual(
      checks.map(({ url, reachable, httpStatus, error }) => ({
        url,
        reachable,
        httpStatus,
        error,
      })),
      [
        { url: links[0], reachable: true, httpStatus: 200, error: undefined },
        { url: links[1], reachable: true, httpStatus: 200, error: undefined },
        {
          url: links[2],
          reachable: false,
          httpStatus: 404,
          error: "HTTP 404 Not Found",
        },
      ],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("AI assistance marker matches only the explicit official speech label", () => {
  assert.equal(
    extractAiAssistanceMarker(
      "18:29:31 - Member, Rede von KI-basiertem Sprachmodell unterstützt - TOP 1",
    ),
    "Rede von KI-basiertem Sprachmodell unterstützt",
  );
  assert.equal(
    extractAiAssistanceMarker(
      "18:29:31 - Member, Rede von KI-basiertem Sprachmodell unterstuetzt - TOP 1",
    ),
    "Rede von KI-basiertem Sprachmodell unterstützt",
  );
  assert.equal(
    extractAiAssistanceMarker("18:29:31 - Member - TOP 1"),
    undefined,
  );
  assert.equal(extractAiAssistanceMarker(undefined), undefined);
});

test("speech evidence audit compares the marker count with all found speeches", () => {
  const audit = createSpeechEvidenceAudit(
    [
      { aiAssistanceStatus: "explicitly_marked" },
      { aiAssistanceStatus: "explicitly_marked" },
      { aiAssistanceStatus: "not_marked" },
    ],
    2,
  );

  assert.deepEqual(audit, {
    totalSpeechesFound: 3,
    explicitlyMarkedForAiModelAssistance: 2,
    withoutExplicitAiModelAssistanceMarker: 1,
    markerCountMatchesTotalSpeechCount: false,
    returnedSpeeches: 2,
    omittedSpeeches: 1,
    classificationSource: "Official speech reference title.",
    interpretationNote:
      "The marker documents AI-based language-model support, not that the recorded voice was synthetic. " +
      "An absent marker is not proof that AI assistance was not used.",
  });
});

test("speaker ranking includes ties at the requested cutoff", () => {
  assert.deepEqual(
    rankSpeakersBySpeechCount(
      [
        { speaker: "Zeta", speechCount: 8 },
        { speaker: "Charlie", speechCount: 5 },
        { speaker: "Alpha", speechCount: 5 },
        { speaker: "Beta", speechCount: 5 },
        { speaker: "Delta", speechCount: 1 },
      ],
      3,
    ),
    [
      { rank: 1, speaker: "Zeta", speechCount: 8 },
      { rank: 2, speaker: "Alpha", speechCount: 5 },
      { rank: 2, speaker: "Beta", speechCount: 5 },
      { rank: 2, speaker: "Charlie", speechCount: 5 },
    ],
  );
});

test("speech extractor returns only rows for the requested person", () => {
  const speeches = extractSessionSpeeches(
    {
      content: [
        {
          zitation: "87/NRSITZ",
          einlangen: "2026-07-07T00:00:00",
          stages: [
            {
              date: "TOP 4",
              reden: {
                data: {
                  rows: [
                    [
                      '<a href="/person/30661">Mag. Katayun Pracher-Hilander (F)</a>',
                      "Contra",
                      [
                        {
                          title: "11:22:21 - Katayun Pracher-Hilander - TOP 4",
                          url: "/dokument/XXVIII/NRSITZ/87/debate.html#40",
                        },
                      ],
                      {
                        url: "/aktuelles/mediathek/XXVIII/NRSITZ/87?DEBATTE=3",
                      },
                    ],
                    [
                      '<a href="/person/123">Another speaker</a>',
                      "Wortmeldung",
                      [],
                      null,
                    ],
                  ],
                },
              },
            },
          ],
        },
      ],
    },
    "30661",
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/87",
  );

  assert.deepEqual(speeches, [
    {
      date: "07.07.2026",
      session: "87/NRSITZ",
      speaker: "Mag. Katayun Pracher-Hilander (F)",
      speechType: "Contra",
      subject: "11:22:21 - Katayun Pracher-Hilander - TOP 4",
      aiAssistanceStatus: "not_marked",
      transcriptUrl:
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/87/debate.html#40",
      videoUrl:
        "https://www.parlament.gv.at/aktuelles/mediathek/XXVIII/NRSITZ/87?DEBATTE=3",
      sessionUrl: "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/87",
    },
  ]);
});

test("speech identity extractor classifies official clubs and retains unknown clubs", () => {
  const speeches = extractSessionSpeechIdentities({
    content: [
      {
        zitation: "100/NRSITZ",
        stages: [
          {
            reden: {
              data: {
                rows: [
                  [
                    '<a href="/person/101">Mag. Alice Alpha (V)</a>',
                    "Pro",
                    [
                      {
                        title: "12:30:00 - Alice Alpha (ÖVP) - TOP 1",
                      },
                    ],
                  ],
                  [
                    '<a href="/person/102">Bob Beta (N)</a>',
                    "Contra",
                    [
                      {
                        title: "13:00:00 - Bob Beta (NEOS) - TOP 2",
                      },
                    ],
                  ],
                  [
                    '<a href="/person/103">Chris Unknown (X)</a>',
                    "Pro",
                    [
                      {
                        title: "13:20:00 - Chris Unknown (A) - TOP 3 (RN/138)",
                      },
                    ],
                  ],
                ],
              },
            },
          },
        ],
      },
    ],
  });

  assert.deepEqual(speeches, [
    {
      personId: "101",
      speaker: "Mag. Alice Alpha",
      club: "ÖVP",
      government: false,
      subject: "12:30:00 - Alice Alpha (ÖVP) - TOP 1",
    },
    {
      personId: "102",
      speaker: "Bob Beta",
      club: "NEOS",
      government: false,
      subject: "13:00:00 - Bob Beta (NEOS) - TOP 2",
    },
    {
      personId: "103",
      speaker: "Chris Unknown (X)",
      club: undefined,
      government: false,
      subject: "13:20:00 - Chris Unknown (A) - TOP 3 (RN/138)",
    },
  ]);
  assert.equal(extractSpeechClub("Dana (F)", undefined), "FPÖ");
  assert.equal(
    extractSpeechClub(
      "Veit Valentin Dengler (A)",
      "10:30:11 - Veit Valentin Dengler (ohne Klubzugehörigkeit) - Aktuelle Stunde (RN/18)",
    ),
    "Ohne Klubzugehörigkeit",
  );
});

test("other contribution extractor returns named session events separately from speeches", () => {
  const contributions = extractSessionOtherContributions(
    {
      content: [
        {
          zitation: "79/NRSITZ",
          einlangen: "2026-05-21T00:00:00",
          stages: [
            {
              date: "21.05.2026",
              text: 'Zurückziehung einer Zusatzfrage durch Abg. Mag. Katayun Pracher-Hilander (<a href="/gegenstand/XXVIII/GO/836">836/GO</a>)',
              fsth: [
                {
                  title:
                    "10:16:50 - Katayun Pracher-Hilander (FPÖ) (89/M) - Fragestunde (RN/12)",
                  url: "/dokument/XXVIII/NRSITZ/79/A_-_10_16_50_00963812.html#12",
                },
              ],
            },
          ],
        },
      ],
    },
    { personId: "30661", officialName: "Pracher-Hilander Katayun, Mag." },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/79",
  );

  assert.deepEqual(contributions, [
    {
      date: "21.05.2026",
      session: "79/NRSITZ",
      speaker: "Pracher-Hilander Katayun, Mag.",
      description:
        "Zurückziehung einer Zusatzfrage durch Abg. Mag. Katayun Pracher-Hilander (836/GO)",
      referenceTitle:
        "10:16:50 - Katayun Pracher-Hilander (FPÖ) (89/M) - Fragestunde (RN/12)",
      protocolUrl:
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/79/A_-_10_16_50_00963812.html#12",
      sessionUrl: "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/79",
    },
  ]);
});

test("contribution extractor returns speeches and procedural session events", () => {
  const contributions = extractSessionContributions(
    {
      record: {
        content: {
          zitation: "99/NRSITZ",
          einlangen: "2026-09-28T00:00:00",
          stages: [
            {
              date: "28.09.2026",
              text: 'Ordnungsruf erteilt an Herbert Kickl (<a href="/person/35520">Herbert Kickl</a>)',
              fsth: [
                {
                  title: "12:26:04 - Ordnungsruf - TOP 1-2",
                  url: "/dokument/XXVIII/NRSITZ/99/order.html#5",
                },
              ],
              reden: {
                data: {
                  rows: [
                    [
                      '<a href="/person/35520">Herbert Kickl (FPÖ)</a>',
                      "Contra",
                      [
                        {
                          title: "12:25:00 - Herbert Kickl - TOP 1",
                          url: "/dokument/XXVIII/NRSITZ/99/speech.html#4",
                        },
                      ],
                      { url: "/aktuelles/mediathek/XXVIII/NRSITZ/99?TS=1" },
                    ],
                  ],
                },
              },
            },
          ],
        },
      },
    },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/99",
  );

  assert.equal(contributions.length, 2);
  assert.equal(contributions[0]?.kind, "other_contribution");
  assert.equal(contributions[0]?.date, "2026-09-28");
  assert.equal(contributions[0]?.speaker, "Herbert Kickl");
  assert.equal(contributions[0]?.time, "12:26:04");
  assert.equal(contributions[1]?.kind, "speech");
  assert.equal(contributions[1]?.speaker, "Herbert Kickl (FPÖ)");
  assert.equal(
    contributions[1]?.videoUrl,
    "https://www.parlament.gv.at/aktuelles/mediathek/XXVIII/NRSITZ/99?TS=1",
  );
});

test("contribution extractor identifies the recipient of an issued call to order", () => {
  const contributions = extractSessionContributions(
    {
      record: {
        content: [
          {
            zitation: "103/NRSITZ",
            einlangen: "2026-10-15T00:00:00",
            stages: [
              {
                text: 'Ordnungsruf erteilt an den Abgeordneten Mag. Lukas Hammer (<a href="/person/65219">Lukas Hammer</a>) (1080/GO)',
                fsth: [
                  {
                    title: "17:09:24 - Ordnungsruf - Dringliche Anfrage",
                    url: "/dokument/XXVIII/NRSITZ/103/A_-_17_09_24_01036430.html",
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/103",
  );

  assert.equal(contributions.length, 1);
  assert.equal(contributions[0]?.kind, "other_contribution");
  assert.equal(contributions[0]?.date, "2026-10-15");
  assert.equal(contributions[0]?.time, "17:09:24");
  assert.equal(contributions[0]?.speaker, "Lukas Hammer");
  assert.match(String(contributions[0]?.description), /Ordnungsruf erteilt/u);
  assert.equal(
    contributions[0]?.protocolUrl,
    "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/A_-_17_09_24_01036430.html",
  );
});

test("transcript search reports unavailable pages without aborting searchable pages", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/missing.html")) {
      return new Response(null, { status: 404, statusText: "Not Found" });
    }
    return new Response(
      '<html><body><a name="5"></a><p>Ordnungsruf erteilt.</p></body></html>',
      { headers: { "Content-Type": "text/html" } },
    );
  };

  try {
    const result = await searchTranscriptCandidates(
      [
        {
          protocolUrl:
            "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/missing.html#4",
        },
        {
          protocolUrl:
            "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/available.html#5",
          speaker: "Lukas Hammer",
        },
      ],
      ["ordnungsruf"],
    );

    assert.equal(result.checkedPassages, 1);
    assert.equal(result.matches.length, 1);
    assert.match(String(result.matches[0]?.transcriptExcerpt), /Ordnungsruf/u);
    assert.deepEqual(result.failures, [
      {
        transcriptUrl:
          "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/missing.html#4",
        error:
          "Parliament transcript request failed with HTTP 404 (https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/missing.html).",
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("procedural contribution extractor resolves speakers and video links from the session timeline", () => {
  const contributions = extractSessionContributions(
    {
      record: {
        content: [
          {
            zitation: "71/NRSITZ",
            einlangen: "2026-03-25T00:00:00",
            stages: [
              {
                date: "25.03.2026",
                text: "Wortmeldungen zur Geschäftsbehandlung",
                fsth: [
                  {
                    title:
                      "21:45:32 - Yannick Shetty (NEOS) (zur Geschäftsbehandlung) (RN/199)",
                    url: "/dokument/XXVIII/NRSITZ/71/A_-_21_45_32_00930670.html#199",
                  },
                ],
              },
            ],
          },
          {},
          {
            progress: [
              {
                speeches: [
                  {
                    time: "21:45:32",
                    video:
                      "/aktuelles/mediathek/XXVIII/NRSITZ/71?DEBATTE=403&TS=1774475140",
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/71",
  );

  assert.equal(contributions.length, 1);
  assert.equal(contributions[0]?.speaker, "Yannick Shetty");
  assert.equal(contributions[0]?.time, "21:45:32");
  assert.equal(
    contributions[0]?.videoUrl,
    "https://www.parlament.gv.at/aktuelles/mediathek/XXVIII/NRSITZ/71?DEBATTE=403&TS=1774475140",
  );
});

test("unique session contributions retain distinct events sharing a transcript link", () => {
  const unique = uniqueSessionContributions([
    {
      kind: "other_contribution",
      session: "71/NRSITZ",
      speaker: "Yannick Shetty",
      description: "Ordnungsruf erteilt an Yannick Shetty",
      referenceTitle: "21:45:32 - Ordnungsruf",
      protocolUrl: "https://www.parlament.gv.at/dokument/speech.html#202",
    },
    {
      kind: "speech",
      session: "71/NRSITZ",
      speaker: "Mag. Yannick Shetty",
      protocolUrl: "https://www.parlament.gv.at/dokument/speech.html#202",
    },
    {
      kind: "other_contribution",
      session: "71/NRSITZ",
      speaker: "Yannick Shetty",
      description: "Ordnungsruf erteilt an Yannick Shetty",
      referenceTitle: "21:45:32 - Ordnungsruf",
      protocolUrl: "https://www.parlament.gv.at/dokument/speech.html#202",
    },
    {
      kind: "speech",
      session: "71/NRSITZ",
      speaker: "Mag. Yannick Shetty",
      protocolUrl: "https://www.parlament.gv.at/dokument/speech.html#202",
    },
    {
      kind: "speech",
      session: "72/NRSITZ",
      speaker: "Yannick Shetty",
      protocolUrl: "https://www.parlament.gv.at/dokument/speech.html#202",
    },
  ]);

  assert.equal(unique.length, 3);
  assert.equal(unique[0]?.kind, "other_contribution");
  assert.equal(unique[1]?.kind, "speech");
  assert.equal(unique[2]?.session, "72/NRSITZ");
});

test("transcript reference extractor retains speaker, session, time, and safe transcript URL", () => {
  const references = extractSessionTranscriptReferences(
    {
      record: {
        content: [
          {
            zitation: "87/NRSITZ",
            einlangen: "2026-07-07T00:00:00",
            stages: [
              {
                date: "TOP 4",
                reden: {
                  data: {
                    rows: [
                      [
                        '<a href="/person/30661">Mag. Katayun Pracher-Hilander (F)</a>',
                        "Contra",
                        [
                          {
                            title:
                              "11:22:21 - Katayun Pracher-Hilander - TOP 4",
                            url: "/dokument/XXVIII/NRSITZ/87/A_-_11_22_21_00989440.html#40",
                          },
                        ],
                        {
                          url: "/aktuelles/mediathek/XXVIII/NRSITZ/87?DEBATTE=3&TS=1783423349",
                        },
                      ],
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
    },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/87",
  );

  assert.deepEqual(references, [
    {
      personId: "30661",
      speaker: "Mag. Katayun Pracher-Hilander (F)",
      government: false,
      path: "/dokument/XXVIII/NRSITZ/87/A_-_11_22_21_00989440.html",
      fragment: "40",
      title: "11:22:21 - Katayun Pracher-Hilander - TOP 4",
      videoUrl:
        "https://www.parlament.gv.at/aktuelles/mediathek/XXVIII/NRSITZ/87?DEBATTE=3&TS=1783423349",
      date: "2026-07-07",
      session: "87/NRSITZ",
      sessionUrl: "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/87",
    },
  ]);
});

test("committee membership extractor returns roles whose tenure overlaps the requested period", () => {
  const result = parseFilterResult({
    count: 2,
    header: [
      { label: "GP", feld_name: "GP" },
      { label: "Funktion", feld_name: "FUNKTION" },
      { label: "Ausschuss" },
      { label: "nrbr" },
      { label: "URL" },
      { label: "Beginn", feld_name: "BEGINNDATUM_ISO" },
    ],
    rows: [
      [
        "BR",
        "Stellvertretender Ausschussvorsitzender",
        "Wirtschaftsausschuss des Bundesrates (21.10.2025 - 24.03.2026)",
        "BR",
        "/PAKT/VHG/BR/A-WR-BR/index.shtml",
        "2025-10-21T00:00:00",
      ],
      [
        "BR",
        "Mitglied",
        "Sozialausschuss des Bundesrates (01.01.2023 - 30.06.2023)",
        "BR",
        "/PAKT/VHG/BR/A-SO-BR/index.shtml",
        "2023-01-01T00:00:00",
      ],
    ],
  });

  assert.deepEqual(
    extractCommitteeMemberships(result, "2026-01-01", "2026-02-01"),
    [
      {
        chamber: "BR",
        legislativePeriod: "BR",
        committee: "Wirtschaftsausschuss des Bundesrates",
        role: "Stellvertretender Ausschussvorsitzender",
        startDate: "2025-10-21",
        endDate: "2026-03-24",
        membershipRecordUrl:
          "https://www.parlament.gv.at/PAKT/VHG/BR/A-WR-BR/index.shtml",
      },
    ],
  );
});

test("committee meeting extractor returns dated agenda items and official agenda links", () => {
  const meetings = extractCommitteeMeetings(
    {
      record: {
        content: {
          phase: [
            {
              stages: [
                {
                  date: "14.07.2026",
                  text: "6. Sitzung",
                  sitzung_id: "6",
                  text_postfix: [
                    " ",
                    {
                      rendertype: "doklinklist",
                      data: {
                        links: [
                          {
                            title: "Tagesordnung",
                            documents: [
                              {
                                link: "/dokument/BR/A-WR-BR/1/00312/TO.html",
                                type: "HTML",
                              },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                  stages: {
                    data: {
                      rows: [
                        [
                          "TOP 1",
                          'Bundesgesetz gegen den unlauteren Wettbewerb (<a href="/gegenstand/XXVIII/I/528">528 d.B.</a>)',
                        ],
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    },
    "https://www.parlament.gv.at/ausschuss/BR/A-WR-BR/1/00312",
    "2026-07-01",
    "2026-07-31",
  );

  assert.deepEqual(meetings, [
    {
      date: "2026-07-14",
      session: "6. Sitzung",
      sessionId: "6",
      agendaDocuments: [
        {
          title: "Tagesordnung",
          format: "HTML",
          url: "https://www.parlament.gv.at/dokument/BR/A-WR-BR/1/00312/TO.html",
        },
      ],
      agendaItems: [
        {
          item: "TOP 1",
          title: "Bundesgesetz gegen den unlauteren Wettbewerb (528 d.B.)",
          recordUrls: ["https://www.parlament.gv.at/gegenstand/XXVIII/I/528"],
        },
      ],
      committeeUrl: "https://www.parlament.gv.at/ausschuss/BR/A-WR-BR/1/00312",
    },
  ]);
});

test("person mention extractor identifies exact surname forms and candidate compounds", () => {
  assert.deepEqual(
    extractTranscriptPersonMention(
      "Der Zillertaler Gender-Steiner wurde von Christoph Steiner erwähnt.",
      "Steiner",
    ),
    {
      occurrences: 2,
      excerpt:
        "Der Zillertaler Gender-Steiner wurde von Christoph Steiner erwähnt.",
      candidateLabels: ["Zillertaler Gender-Steiner"],
    },
  );
  assert.equal(
    extractTranscriptPersonMention(
      "Die Steinerin sprach über das Thema.",
      "Steiner",
    ),
    undefined,
  );
});

test("transcript text cleaner drops non-spoken page areas and counts exact word matches", () => {
  const text = stripTranscriptHtml(
    "<html><head><title>Remigration</title></head><body>" +
      "<nav>Remigration</nav><main><p>Remigration, remigration!</p>" +
      "<p>Remigrationsdebatte</p><p>&#82;emigration</p></main>" +
      "<script>Remigration</script></body></html>",
  );
  assert.equal(countWordOccurrences(text, "Remigration"), 3);
});

test("transcript passage extraction counts only the linked legacy speech section", () => {
  const html =
    '<html><body><div class=WordSection1><p><a name="RU_1">10.00</a></p>' +
    "<p>First speech says Remigration.</p></div>" +
    '<div class=WordSection2><p><a name="RU_2">10.01</a></p>' +
    "<p>Second speech also says Remigration.</p></div></body></html>";

  const firstSpeech = extractTranscriptPassage(html, "RU_1");
  assert.match(firstSpeech, /First speech says Remigration/u);
  assert.doesNotMatch(firstSpeech, /Second speech/u);
  assert.equal(countWordOccurrences(firstSpeech, "Remigration"), 1);
});

test("transcript passage extraction stops at the next speech in full-protocol HTML", () => {
  const html =
    '<p class="randnummer" id="20">RN/20</p><p>First speech.</p>' +
    '<p class="randnummer-placeholder-value randnummer" id="20.1">RN/20.1</p>' +
    "<p>Speech continues with Remigration.</p>" +
    '<p class="randnummer" id="21">RN/21</p><p>Next speech says Remigration.</p>';

  const firstSpeech = extractTranscriptPassage(html, "20");
  assert.match(firstSpeech, /Speech continues with Remigration/u);
  assert.doesNotMatch(firstSpeech, /Next speech/u);
  assert.equal(countWordOccurrences(firstSpeech, "Remigration"), 1);
});

test("speaker word counts exclude attributed interjections from other members", () => {
  const speech =
    "Main speaker says Remigration. (Abg. Steiner [FPÖ]: Remigration!) " +
    "(Zwischenruf des Abg. Hammer [Grüne]: Remigration?)";
  const mainSpeakerText = excludeAttributedInterjections(speech);

  assert.equal(countWordOccurrences(mainSpeakerText, "Remigration"), 1);
  assert.doesNotMatch(mainSpeakerText, /Abg\. Steiner/u);
  assert.doesNotMatch(mainSpeakerText, /Abg\. Hammer/u);
});

test("transcript passage extraction handles standalone speech documents and missing fragments", () => {
  const html =
    '<html><body><p id="175" class="randnummer">RN/175</p>' +
    "<p>Abgeordneter Christoph Steiner: Remigration.</p></body></html>";

  assert.equal(
    extractTranscriptPassage(html, "175"),
    "RN/175 Abgeordneter Christoph Steiner: Remigration.",
  );
  assert.throws(
    () => extractTranscriptPassage(html, "missing"),
    /fragment was not found/u,
  );
});

test("agenda extractor returns agenda amendments and special activities", () => {
  const agenda = extractPlenaryAgenda(
    {
      record: {
        title: "101. Sitzung des Nationalrats",
        content: [
          {
            agenda: [
              {
                text: "Sonderaktivitäten",
                helptext: "Dringliche Anträge",
                docs: [
                  {
                    type_text: "Dringlicher Antrag",
                    plaintext: "Krank sein darf kein Luxus werden",
                    time: "15:00",
                    url: "/dokument/XXVIII/NRAVISO/101/application.pdf",
                  },
                ],
              },
            ],
          },
        ],
      },
      current_session: {
        info: {
          state: "läuft",
          specialactivities: [
            {
              title: "Sonderaktivitäten",
              activities: [
                {
                  title: "Dringlicher Antrag",
                  text1: "Die Debatte beginnt um 15 Uhr.",
                  ggstd_links: [
                    { title: "1060/A(E)", link: "/gegenstand/XXVIII/A/1060" },
                  ],
                },
              ],
            },
          ],
          agendadocs: {
            data: {
              links: [
                {
                  title: "Tagesordnung",
                  documents: [
                    {
                      link: "/dokument/XXVIII/NRSITZ/101/agenda.html",
                      type: "HTML",
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/101",
  );

  assert.equal(agenda.state, "läuft");
  assert.deepEqual(agenda.agendaSections, [
    {
      title: "Sonderaktivitäten",
      helpText: "Dringliche Anträge",
      topNumber: undefined,
      items: [
        {
          type: "Dringlicher Antrag",
          title: "Krank sein darf kein Luxus werden",
          time: "15:00",
          url: "https://www.parlament.gv.at/dokument/XXVIII/NRAVISO/101/application.pdf",
        },
      ],
    },
  ]);
  assert.equal(
    (agenda.specialActivities as Array<{ title: string }>)[0]?.title,
    "Sonderaktivitäten",
  );
  assert.equal(
    (agenda.agendaDocuments as Array<{ url: string }>)[0]?.url,
    "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/agenda.html",
  );

  const fallbackAgenda = extractPlenaryAgenda(
    {
      record: {
        content: {
          title: "101. Sitzung des Nationalrats",
          agenda: [
            {
              text: "Sonderaktivitäten",
              docs: [
                {
                  type_text: "Dringlicher Antrag",
                  plaintext: "Krank sein darf kein Luxus werden",
                  time: "10:05",
                  url: "/dokument/XXVIII/NRAVISO/101/application.pdf",
                },
              ],
            },
          ],
        },
      },
    },
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/101",
  );
  assert.deepEqual(fallbackAgenda.specialActivities, [
    {
      title: "Sonderaktivitäten",
      activities: [
        {
          title: "Dringlicher Antrag",
          description: "Krank sein darf kein Luxus werden",
          scheduledTime: "10:05",
          url: "https://www.parlament.gv.at/dokument/XXVIII/NRAVISO/101/application.pdf",
          relatedRecords: [],
        },
      ],
    },
  ]);
});

test("legislative process and vote extractors retain published dates and party positions", () => {
  const record = {
    record: {
      content: {
        title: "Example bill",
        zitation: "123 d.B.",
        type: "Regierungsvorlage",
        gp_code: "XXVIII",
        einlangen: "2026-09-22T00:00:00",
        phase: [
          {
            name: "Plenarberatungen NR",
            stages: [
              {
                date: "14.10.2026",
                text: "Antrag auf Annahme<br><b>angenommen</b><br>Dafür: ÖVP, SPÖ; dagegen: FPÖ",
                fsth: [
                  {
                    title: "11:40:31 - Abstimmung",
                    url: "/dokument/XXVIII/NRSITZ/101/vote.html#3",
                  },
                ],
              },
            ],
          },
        ],
        reference: [
          {
            text: "Hauptgegenstand des Berichts",
            subject: "Related bill",
            zitation: "100 d.B.",
            url: "/gegenstand/XXVIII/I/100",
          },
        ],
      },
    },
  };

  assert.deepEqual(extractParliamentaryProcess(record), {
    title: "Example bill",
    citation: "123 d.B.",
    type: "Regierungsvorlage",
    legislativePeriod: "XXVIII",
    received: "2026-09-22",
    source: undefined,
    phases: [
      {
        phase: "Plenarberatungen NR",
        date: "2026-10-14",
        text: "Antrag auf Annahme angenommen Dafür: ÖVP, SPÖ; dagegen: FPÖ",
        protocolReferences: [
          {
            title: "11:40:31 - Abstimmung",
            url: "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/vote.html#3",
          },
        ],
        documents: [],
      },
    ],
    relatedRecords: [
      {
        relation: "Hauptgegenstand des Berichts",
        title: "Related bill",
        citation: "100 d.B.",
        url: "https://www.parlament.gv.at/gegenstand/XXVIII/I/100",
      },
    ],
  });
  assert.deepEqual(extractParliamentVoteResults(record), [
    {
      phase: "Plenarberatungen NR",
      date: "2026-10-14",
      outcome: "accepted",
      supportingGroups: ["ÖVP", "SPÖ"],
      opposingGroups: ["FPÖ"],
      resultText: "Antrag auf Annahme angenommen Dafür: ÖVP, SPÖ; dagegen: FPÖ",
      protocolReferences: [
        {
          title: "11:40:31 - Abstimmung",
          url: "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/vote.html#3",
        },
      ],
      documents: [],
    },
  ]);
});

test("mapWithConcurrency preserves order and respects its concurrency bound", async () => {
  let active = 0;
  let maxActive = 0;
  const results = await mapWithConcurrency(
    [0, 1, 2, 3, 4],
    2,
    async (value) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return value * 2;
    },
  );

  assert.deepEqual(results, [0, 2, 4, 6, 8]);
  assert.equal(maxActive, 2);
});

test("Vienna dates and inclusive API date ranges handle day boundaries", () => {
  assert.equal(viennaDate(Date.UTC(2026, 9, 26, 23, 30)), "2026-10-27");
  assert.equal(viennaDate(Date.UTC(2026, 6, 1, 22, 30)), "2026-07-02");
  assert.equal(viennaDate(Date.UTC(2026, 6, 1, 21, 30)), "2026-07-01");
  assert.deepEqual(apiDateRange("2026-10-15", "2026-10-15"), [
    "2026-10-15",
    "2026-10-16",
  ]);
  assert.deepEqual(apiDateRange("2025-12-01", "2025-12-31"), [
    "2025-12-01",
    "2026-01-01",
  ]);
  assert.deepEqual(apiDateRange("2024-02-01", "2024-02-28"), [
    "2024-02-01",
    "2024-02-29",
  ]);
});

test("cache lifetimes follow the age of the data and active plenary days", () => {
  const now = Date.UTC(2026, 9, 27, 10, 0);
  assert.equal(recencyTtlMs("2026-10-27", now), 5 * MINUTE_MS);
  assert.equal(recencyTtlMs("2026-10-20", now), 30 * MINUTE_MS);
  assert.equal(recencyTtlMs("2026-09-01", now), 6 * HOUR_MS);
  assert.equal(recencyTtlMs("2026-01-15", now), DAY_MS);
  assert.equal(recencyTtlMs("2020-01-15", now), 7 * DAY_MS);
  assert.equal(recencyTtlMs(undefined, now), 15 * MINUTE_MS);

  assert.equal(
    filterCacheTtlMs(211, { DATUM: ["2020-01-01", "2020-02-01"] }, "", now),
    7 * DAY_MS,
  );
  assert.equal(
    filterCacheTtlMs(211, { DATUM: ["2026-10-01", "2026-10-28"] }, "", now),
    5 * MINUTE_MS,
  );
  assert.equal(filterCacheTtlMs(10400, {}, "", now), 12 * HOUR_MS);
  assert.equal(
    filterCacheTtlMs(251, { PAD_INTERN: ["65219"] }, "", now),
    10 * MINUTE_MS,
  );

  recordPlenaryDates(["2026-10-25"], now);
  assert.equal(isPlenaryPeriod(now), false);
  assert.equal(
    filterCacheTtlMs(11070, { GP: ["XXVIII"] }, '{"Datum":"27.10.2026"}', now),
    MINUTE_MS,
  );
  assert.equal(isPlenaryPeriod(now), true);
  assert.equal(recencyTtlMs("2026-10-27", now), MINUTE_MS);
  assert.equal(
    filterCacheTtlMs(251, { PAD_INTERN: ["65219"] }, "", now),
    MINUTE_MS,
  );
});

test("disk cache keeps entries across instances and drops corrupt or short-lived entries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "parliament-cache-test-"));
  try {
    const options = { ...defaultCacheOptions({}), directory };
    const writer = new ResponseCache(options);
    const now = Date.now();
    const persistedKey = "a".repeat(64);
    const shortLivedKey = "b".repeat(64);
    writer.set(persistedKey, {
      body: "persisted",
      storedAt: now,
      expiresAt: now + HOUR_MS,
      etag: 'W/"1"',
    });
    writer.set(shortLivedKey, {
      body: "memory only",
      storedAt: now,
      expiresAt: now + MINUTE_MS,
    });
    await writer.flush();

    const reader = new ResponseCache(options);
    assert.deepEqual(await reader.get(persistedKey), {
      body: "persisted",
      storedAt: now,
      expiresAt: now + HOUR_MS,
      etag: 'W/"1"',
    });
    assert.equal(await reader.get(shortLivedKey), undefined);

    const corruptKey = "c".repeat(64);
    const corruptPath = join(directory, "cc", `${corruptKey}.gz`);
    await mkdir(join(directory, "cc"), { recursive: true });
    await writeFile(corruptPath, "not gzip");
    assert.equal(await reader.get(corruptKey), undefined);
    assert.equal(existsSync(corruptPath), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("disk cache pruning removes expired files and the oldest files above the size limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "parliament-cache-test-"));
  try {
    const cache = new ResponseCache({ ...defaultCacheOptions({}), directory });
    const now = Date.now();
    const keys = ["d", "e", "f", "0"].map((character) => character.repeat(64));
    for (const key of keys) {
      cache.set(key, {
        body: Array.from({ length: 2000 }, () =>
          Math.random().toString(36),
        ).join(""),
        storedAt: now,
        expiresAt: now + HOUR_MS,
      });
    }
    await cache.flush();
    const paths = keys.map((key) =>
      join(directory, key.slice(0, 2), `${key}.gz`),
    );
    const seconds = now / 1000;
    await utimes(paths[0] ?? "", seconds - 9 * 86_400, seconds - 9 * 86_400);
    await utimes(paths[1] ?? "", seconds - 3_000, seconds - 3_000);
    await utimes(paths[2] ?? "", seconds - 2_000, seconds - 2_000);
    await utimes(paths[3] ?? "", seconds - 1_000, seconds - 1_000);
    const sizes = await Promise.all(
      paths.slice(1).map(async (path) => (await stat(path)).size),
    );
    const largest = Math.max(...sizes);

    cache.configure({ maxDiskBytes: Math.floor(largest * 2.6) });
    await cache.prune(now);

    assert.deepEqual(
      paths.map((path) => existsSync(path)),
      [false, false, true, true],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("transcript fetches reuse the cache, revalidate with ETags, and answer link checks", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Headers[] = [];
  globalThis.fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    requests.push(headers);
    if (headers.get("if-none-match") === 'W/"v1"') {
      return new Response(null, { status: 304 });
    }
    return new Response(
      '<html><body><a name="5"></a><p>Text</p></body></html>',
      {
        headers: { ETag: 'W/"v1"', "Content-Type": "text/html" },
      },
    );
  };

  try {
    const path = "/dokument/XXVIII/NRSITZ/99/cached.html";
    const url = `https://www.parlament.gv.at${path}`;
    const hint = { referenceDate: "2020-01-01" };
    const first = await getOfficialHtml(path, 1024 * 1024, hint);
    assert.equal(await getOfficialHtml(path, 1024 * 1024, hint), first);
    assert.equal(requests.length, 1);

    const [check] = await checkOfficialTranscriptLinks([`${url}#5`]);
    assert.equal(check?.reachable, true);
    assert.equal(check?.fromCache, true);
    assert.equal(requests.length, 1);

    const key = cacheKey("GET", url);
    const entry = await responseCache.get(key);
    assert.ok(entry);
    responseCache.set(key, { ...entry, expiresAt: Date.now() - 1 });
    assert.equal(await getOfficialHtml(path, 1024 * 1024, hint), first);
    assert.equal(requests.length, 2);
    assert.equal(requests[1]?.get("if-none-match"), 'W/"v1"');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the rate limit applies to filter and record requests, not to transcript documents", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith("/Filter/")) {
      return new Response(JSON.stringify({ count: 0, header: [], rows: [] }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      '<html><body><a name="1"></a><p>Text</p></body></html>',
      {
        headers: { "Content-Type": "text/html" },
      },
    );
  };
  configureRequestRateLimit(1, 2);
  try {
    await getOfficialHtml("/dokument/XXVIII/NRSITZ/98/a.html", 1024 * 1024);
    await getOfficialHtml("/dokument/XXVIII/NRSITZ/98/b.html", 1024 * 1024);
    await checkOfficialTranscriptLinks([
      "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/98/c.html#1",
    ]);
    assert.equal(requestRateLimiter.availableTokens(), 2);
    await searchFilter(101, { GP_CODE: ["XXVIII"] }, 1024 * 1024);
    assert.equal(requestRateLimiter.availableTokens(), 1);
  } finally {
    configureRequestRateLimit(
      requestsPerSecondFromEnvironment(),
      DEFAULT_BURST,
    );
    globalThis.fetch = originalFetch;
  }
});

test("filter parser names unlabeled link columns", () => {
  const result = parseFilterResult({
    count: 1,
    header: [
      { label: "Rede", feld_name: "Rede" },
      { css_class: "buttons-col" },
    ],
    rows: [["Topic", '<a href="/dokument/x.html">Protokoll</a>']],
  });
  assert.deepEqual(result.header, [
    { label: "Rede", fieldName: "Rede" },
    { label: "column_2" },
  ]);
});

test("person speech list parser and session selection keep only sittings with activity", () => {
  const speechList = parseFilterResult({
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
        '<a href="/sitzung/XXVIII/NRSITZ/101?selectedStage=111">101. Sitzung</a>',
        "Elektrizitätswirtschaftsgesetz",
        '<a href="/dokument/XXVIII/NRSITZ/101/A_-_18_27_55_01032725.html#141">Protokoll</a>',
        '<a href="/aktuelles/mediathek/XXVIII/NRSITZ/101?DEBATTE=9&amp;TS=1">Abspielen</a>',
        "2026-10-14T12:00:00",
      ],
      [
        "N",
        '<a href="/sitzung/XXVIII/NRSITZ/105?selectedStage=111">105. Sitzung</a>',
        "Not yet indexed",
        '<a href="/dokument/XXVIII/NRSITZ/105/A_-_10_00_00_1.html#5">Protokoll</a>',
        "",
        "2026-10-20T12:00:00",
      ],
    ],
  });
  const speeches = extractPersonSpeechReferences(speechList);
  assert.deepEqual(speeches[0], {
    sessionKey: "XXVIII/NRSITZ/101",
    sessionPath: "/gegenstand/XXVIII/NRSITZ/101",
    chamberType: "NRSITZ",
    date: "2026-10-14",
    topic: "Elektrizitätswirtschaftsgesetz",
    transcriptUrl:
      "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/A_-_18_27_55_01032725.html#141",
    videoUrl:
      "https://www.parlament.gv.at/aktuelles/mediathek/XXVIII/NRSITZ/101?DEBATTE=9&TS=1",
  });

  const records = parseFilterResult({
    count: 2,
    header: [
      { label: "DATUM", feld_name: "DATUM" },
      { label: "NRBR", feld_name: "NRBR" },
    ],
    rows: [
      ["15.10.2026", "NR"],
      ["15.10.2026", "BR"],
    ],
  });
  const targets = [
    sessionTarget("/gegenstand/XXVIII/NRSITZ/104", "2026-10-15"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/103", "2026-10-15"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/102", "2026-10-14"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/101", "2026-10-14"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/90", "2026-07-01"),
  ].filter((target) => target !== undefined);

  const selection = selectPersonActivitySessions(
    targets,
    speeches,
    records,
    "2026-07-01",
    "2026-10-27",
    "national_council",
  );
  assert.equal(selection.speechesInRange, 2);
  assert.deepEqual(
    selection.targets.map((target) => target.citation),
    ["105/NRSITZ", "104/NRSITZ", "103/NRSITZ", "101/NRSITZ"],
  );

  const reconciliation = reconcileOfficialSpeechList(
    [
      ...speeches,
      {
        ...(speeches[0] as (typeof speeches)[number]),
        transcriptUrl:
          "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/A_-_18_40_00_1.html#142",
      },
    ],
    "2026-07-01",
    "2026-10-27",
    "all",
    {
      speechUrls: new Set([
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/A_-_18_27_55_01032725.html#141",
      ]),
      speechPartUrls: new Set([
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/A_-_18_27_55_01032725.html#141",
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/A_-_18_40_00_1.html#142",
      ]),
      otherContributionUrls: new Set(),
    },
  );
  assert.deepEqual(reconciliation.summary, {
    entriesInRange: 3,
    matchingSpeeches: 1,
    continuationParts: 1,
    matchingOtherContributions: 0,
    notInSessionRecords: 1,
  });
  assert.equal(reconciliation.onlyInOfficialList[0]?.session, "105/NRSITZ");
});

test("person transcript part extractor returns every part of a continued speech", () => {
  assert.deepEqual(
    extractPersonTranscriptPartUrls(
      {
        content: {
          stages: [
            {
              reden: {
                data: {
                  rows: [
                    [
                      '<a href="/person/35520">Herbert Kickl</a>',
                      "Contra",
                      [
                        { url: "/dokument/XXVII/NRSITZ/243/full.html#RU_1" },
                        { url: "/dokument/XXVII/NRSITZ/243/full.html#RU_2" },
                      ],
                    ],
                    [
                      '<a href="/person/1">Someone Else</a>',
                      "Pro",
                      [{ url: "/dokument/XXVII/NRSITZ/243/full.html#RU_3" }],
                    ],
                  ],
                },
              },
            },
          ],
        },
      },
      "35520",
    ),
    [
      "https://www.parlament.gv.at/dokument/XXVII/NRSITZ/243/full.html#RU_1",
      "https://www.parlament.gv.at/dokument/XXVII/NRSITZ/243/full.html#RU_2",
    ],
  );
});

test("call-to-order parser reads presiding officer, recipient, club, and protocol passages", () => {
  const result = parseFilterResult({
    count: 1,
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
        "15.10.2026",
        "1080/GO",
        "Präsident Haubner - Abg. Hammer",
        "/gegenstand/XXVIII/GO/1080",
        "NR",
        '["65219"]',
        '["GRÜNE"]',
      ],
    ],
  });
  assert.deepEqual(extractCallsToOrder(result), [
    {
      date: "2026-10-15",
      chamber: "NR",
      record: "1080/GO",
      recordPath: "/gegenstand/XXVIII/GO/1080",
      recordUrl: "https://www.parlament.gv.at/gegenstand/XXVIII/GO/1080",
      presidingOfficer: "Präsident Haubner",
      recipientLabel: "Abg. Hammer",
      recipientPersonId: "65219",
      club: "GRÜNE",
    },
  ]);

  assert.deepEqual(
    extractCallToOrderReferences({
      content: {
        zitation: "1080/GO",
        stages: [
          {
            date: "15.10.2026",
            fsth: [
              {
                url: "/dokument/XXVIII/NRSITZ/103/A_-_17_04_43_01036371.html#95.1",
                title:
                  "17:04:43 - Lukas Hammer (Grüne) - Dringliche Anfrage (RN/95.1)",
              },
              {
                url: "/dokument/XXVIII/NRSITZ/103/A_-_17_09_24_01036430.html#96",
                title: "17:09:24 - Ordnungsruf - Dringliche Anfrage (RN/96)",
              },
            ],
          },
        ],
        names: [{ funktext: "Ordnungsruf", name: "Mag. Lukas Hammer" }],
        reference: [
          { zitation: "103/NRSITZ", url: "/gegenstand/XXVIII/NRSITZ/103" },
          { zitation: "1079/GO", url: "/gegenstand/XXVIII/GO/1079" },
        ],
      },
    }),
    {
      callToOrderUrl:
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/A_-_17_09_24_01036430.html#96",
      precedingUrls: [
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/A_-_17_04_43_01036371.html#95.1",
      ],
      sessionCitation: "103/NRSITZ",
      sessionUrl: "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/103",
      recipientName: "Mag. Lukas Hammer",
    },
  );

  assert.deepEqual(
    extractSessionProtocolReference({
      record: {
        content: [
          {
            zitation: "103/NRSITZ",
            stdocuments: [
              {
                title: "Inhaltsverzeichnis der 103. Sitzung",
                documents: [
                  {
                    link: "/dokument/XXVIII/NRSITZ/103/protocol-index.html",
                    type: "HTML",
                  },
                  {
                    link: "/dokument/XXVIII/NRSITZ/103/protocol-index.pdf",
                    type: "PDF",
                  },
                ],
              },
            ],
          },
        ],
      },
    }),
    {
      sessionCitation: "103/NRSITZ",
      sessionProtocolUrl:
        "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/103/protocol-index.html",
    },
  );

  assert.equal(
    extractCallToOrderReferences({
      content: {
        zitation: "798/GO",
        stages: [
          {
            fsth: [
              {
                url: "/dokument/XXVIII/NRSITZ/77/A_-_13_05_17_00961348.html#46.1",
                title: "13:05:17 - Susanne Fürst (FPÖ) - TOP 2-5 (RN/46.1)",
              },
              {
                url: "/dokument/XXVIII/NRSITZ/77/A_-_13_12_11_00961394.html#47",
                title: "13:12:11 - Ordnungsrufe - TOP 2-5 (RN/47)",
              },
            ],
          },
        ],
      },
    }).callToOrderUrl,
    "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/77/A_-_13_12_11_00961394.html#47",
  );
});

test("wording search matches whole expressions and returns an excerpt", () => {
  const text =
    "Präsidentin Doris Bures: Für den Begriff Remigration erteile ich einen Ordnungsruf.";
  assert.match(
    findWording(text, "remigration") ?? "",
    /Begriff Remigration erteile/u,
  );
  assert.match(
    findWording(text, "einen  Ordnungsruf") ?? "",
    /einen Ordnungsruf/u,
  );
  assert.equal(
    findWording("Der Remigrationsplan wurde genannt.", "Remigration"),
    undefined,
  );
});

test("transcript passage reader isolates several speeches from one full protocol", () => {
  const html =
    '<html><body><p class="randnummer"><a name="10"></a>10</p><p>Erste Rede mit Remigration.</p>' +
    '<p class="randnummer"><a name="11"></a>11</p><p>Zweite Rede ohne den Begriff.</p>' +
    '<p class="randnummer"><a name="12"></a>12</p><p>Dritte Rede.</p></body></html>';
  const passages = createTranscriptPassageReader(html);
  assert.match(passages("11"), /Zweite Rede/u);
  assert.doesNotMatch(passages("11"), /Erste Rede|Dritte Rede/u);
  assert.match(passages("10"), /Erste Rede mit Remigration/u);
  assert.doesNotMatch(passages("10"), /Zweite Rede/u);
  assert.equal(passages("11"), extractTranscriptPassage(html, "11"));
  assert.throws(() => passages("99"), /fragment was not found/u);
});

test("website search converts Vienna days to UTC instants and builds the request body", () => {
  assert.equal(viennaDayStartUtc("2026-01-15"), "2026-01-14T23:00:00.000Z");
  assert.equal(viennaDayStartUtc("2026-07-15"), "2026-07-14T22:00:00.000Z");
  assert.equal(viennaDayEndUtc("2026-10-24"), "2026-10-24T21:59:59.999Z");
  assert.equal(viennaDayEndUtc("2026-10-25"), "2026-10-25T22:59:59.999Z");
  assert.deepEqual(
    siteSearchBody(
      {
        query: "Remigration",
        categories: ["protocols"],
        chamber: "national_council",
        startDate: "2026-05-01",
        endDate: "2026-05-31",
      },
      "2026-10-31",
    ),
    {
      searchType: ["all"],
      searchScope: ["all"],
      "s.sm.query": "Remigration",
      category: ["Protokolle"],
      gremium: ["Nationalrat"],
      date_range: ["2026-04-30T22:00:00.000Z", "2026-05-31T21:59:59.999Z"],
    },
  );
  assert.deepEqual(
    siteSearchBody(
      {
        query: "Klima",
        match: "phrase",
        titleOnly: true,
        startDate: "2026-10-01",
      },
      "2026-10-31",
    ).date_range,
    ["2026-09-30T22:00:00.000Z", "2026-10-31T22:59:59.999Z"],
  );
});

test("website search hits use absolute links, Vienna dates, and plain snippets", () => {
  assert.deepEqual(
    parseSiteSearchHit({
      title: "Teil des Stenogr. Protokolls: Ordnungsruf",
      link: "/dokument/XXVIII/NRSITZ/79/A_-_12_11_46_00964156.html",
      datetime: "2026-05-20T22:00:00.000Z",
      category: ["Protokolle"],
      item_type: "stteil",
      description:
        '...Leinfellner [FPÖ]: Nein, <span class="highlight">Remigration</span> nehme ich nicht zurück!)...',
    }),
    {
      title: "Teil des Stenogr. Protokolls: Ordnungsruf",
      url: "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/79/A_-_12_11_46_00964156.html",
      date: "2026-05-21",
      categories: ["Protokolle"],
      type: "stteil",
      snippet:
        "...Leinfellner [FPÖ]: Nein, Remigration nehme ich nicht zurück!)...",
      documentPath: "/dokument/XXVIII/NRSITZ/79/A_-_12_11_46_00964156.html",
    },
  );
  assert.equal(parseSiteSearchHit({ title: "Ohne Link" }), undefined);
  assert.equal(
    parseSiteSearchHit({
      title: "Klimagesetz",
      link: "/gegenstand/XXVIII/ME/137",
      description: "Klimagesetz – KliG (137&#x2F;ME)",
    })?.snippet,
    "Klimagesetz – KliG (137/ME)",
  );
  assert.equal(
    parseSiteSearchHit({
      title: "Klimagesetz – KliG (345/SN-137/ME)",
      link: "/gegenstand/XXVIII/SNME/6768",
      description:
        "...Klimagesetz – KliG (345/SN-137/ME) Exportieren Exportmöglichkeiten JSON Exportieren Details zur Schnittstelle...Inhalt Stellungnahme zum Klimagesetz...",
    })?.snippet,
    "...Inhalt Stellungnahme zum Klimagesetz...",
  );
  assert.equal(
    parseSiteSearchHit({
      title: "Kosten (4294/J)",
      link: "/gegenstand/XXVIII/J/4294",
      description:
        "...Kosten (4294/J) Exportieren Exportmöglichkeiten JSON Exportieren Details...Klima...",
    })?.snippet,
    "...Klima...",
  );
  assert.equal(
    parseSiteSearchHit({
      title: "Klimagesetz",
      link: "/gegenstand/XXVIII/ME/137",
      description: "Klimagesetz Exportieren Exportmöglichkeiten",
    })?.snippet,
    undefined,
  );
  assert.equal(
    parseSiteSearchHit({ title: "Unsicher", link: "javascript:alert(1)" }),
    undefined,
  );
});

test("transcript prefilter queries match whole words and skip unusual terms", () => {
  assert.deepEqual(prefilterQuery("Remigration"), {
    query: "Remigration*",
    match: "all",
  });
  // The website search finds nothing for a wildcard after a hyphen.
  assert.deepEqual(prefilterQuery("Meinl-Reisinger"), {
    query: "Reisinger*",
    match: "all",
  });
  assert.deepEqual(prefilterQuery("EU-Kommission"), {
    query: "Kommission*",
    match: "all",
  });
  assert.equal(prefilterQuery("A-1"), undefined);
  assert.deepEqual(prefilterQuery("Van der Bellen"), {
    query: "Van der Bellen",
    match: "phrase",
  });
  assert.equal(prefilterQuery("C++"), undefined);
  assert.equal(prefilterQuery("OR"), undefined);
  assert.equal(prefilterQuery("Klima*"), undefined);
});

test("speech topics drop the time, speaker, and paragraph number", () => {
  assert.equal(
    transcriptTopic(
      "16:33:03 - Amelie Muthsam (SPÖ/NÖ) - TOP 14 Schadensdatenbank für Naturereignisse (RN/91)",
    ),
    "TOP 14 Schadensdatenbank für Naturereignisse",
  );
  assert.equal(
    transcriptTopic("13:12:11 - Ordnungsrufe - TOP 2-5 (RN/47)"),
    "TOP 2-5",
  );
  assert.equal(transcriptTopic("Freier Titel"), "Freier Titel");
});

test("record references accept paths and record numbers", () => {
  assert.deepEqual(parseRecordReference("137/ME", "XXVIII"), {
    legislativePeriod: "XXVIII",
    type: "ME",
    number: "137",
    path: "/gegenstand/XXVIII/ME/137",
  });
  assert.deepEqual(
    parseRecordReference("/gegenstand/XXVII/RV/0012/", "XXVIII"),
    {
      legislativePeriod: "XXVII",
      type: "RV",
      number: "12",
      path: "/gegenstand/XXVII/RV/12",
    },
  );
  assert.equal(parseRecordReference("Klimagesetz", "XXVIII"), undefined);
  assert.equal(
    parseRecordReference("/gegenstand/XXVIII/ME/../1", "XXVIII"),
    undefined,
  );
});

test("session selection loads only the person's sittings when the request burst is used up", async () => {
  const targets = ["77", "78", "79"].map((number, index) => {
    const target = sessionTarget(
      `/gegenstand/XXVIII/NRSITZ/${number}`,
      `2026-05-2${index}`,
    );
    assert.ok(target);
    return target;
  });
  const person = Promise.resolve({ personId: "65219" });
  const activity = Promise.resolve({
    speechReferences: [
      {
        sessionKey: "XXVIII/NRSITZ/78",
        sessionPath: "/gegenstand/XXVIII/NRSITZ/78",
        chamberType: "NRSITZ",
        date: "2026-05-21",
        topic: undefined,
        transcriptUrl: undefined,
        videoUrl: undefined,
      },
    ],
    recordResult: { count: 0, header: [], rows: [] },
  });
  try {
    configureRequestRateLimit(0);
    const all = await chooseSessions(
      targets,
      person,
      activity,
      "2026-05-01",
      "2026-05-31",
      "national_council",
    );
    assert.equal(all.strategy, "all_sessions");
    assert.equal(all.targets.length, 3);

    configureRequestRateLimit(1, 2);
    const narrowed = await chooseSessions(
      targets,
      person,
      activity,
      "2026-05-01",
      "2026-05-31",
      "national_council",
    );
    assert.equal(narrowed.strategy, "person_activity");
    assert.deepEqual(
      narrowed.targets.map((target) => target.citation),
      ["78/NRSITZ"],
    );
    assert.match(narrowed.note ?? "", /request burst/u);
  } finally {
    configureRequestRateLimit(
      requestsPerSecondFromEnvironment(),
      DEFAULT_BURST,
    );
  }
});

test("website search accepts document type codes and German type names", () => {
  assert.deepEqual(resolveDocumentTypes(["ab", "KOMMUSA"]), {
    codes: ["AB", "KOMMUSA"],
  });
  assert.deepEqual(
    resolveDocumentTypes(["Kommuniqué Untersuchungsausschuss"]),
    {
      codes: ["KOMMUSA"],
    },
  );
  const ambiguous = resolveDocumentTypes(["Rechnungshof"]);
  assert.ok("error" in ambiguous);
  assert.match(ambiguous.error, /BRH \(Bericht des Rechnungshofes\)/u);
  assert.ok("error" in resolveDocumentTypes(["XYZ123"]));
  assert.deepEqual(
    siteSearchBody(
      {
        query: "Klimaschutz",
        documentTypes: ["BRH"],
        topics: ["Klima, Umwelt und Energie"],
      },
      "2026-10-31",
    ),
    {
      searchType: ["all"],
      searchScope: ["all"],
      "s.sm.query": "Klimaschutz",
      doktyp: ["BRH"],
      thema: ["Klima, Umwelt und Energie"],
    },
  );
});

test("chamber member lists, presidium, and member IDs cover both chambers", () => {
  const federalCouncil = parseFilterResult({
    count: 1,
    header: [
      { label: "pad_intern" },
      { label: "Name" },
      { label: "Fraktion" },
      { label: "Wahlkreis" },
      { label: "Bundesland" },
      { label: "link" },
    ],
    rows: [
      [
        "24110",
        "Arpa Claudia, Mag.<sup>a</sup>",
        '<span title="Bundesratsfraktion der SPÖ" class="zeigeTooltip">SPÖ</span>',
        "2 Kärnten",
        "Kärnten",
        "/person/24110",
      ],
    ],
  });
  assert.deepEqual(extractChamberMembers(federalCouncil, "federal_council"), [
    {
      personId: "24110",
      name: "Arpa Claudia, Mag.a",
      club: "SPÖ",
      clubName: "Bundesratsfraktion der SPÖ",
      state: "Kärnten",
      constituency: "2 Kärnten",
      url: "https://www.parlament.gv.at/person/24110",
    },
  ]);
  const nationalCouncil = parseFilterResult({
    count: 1,
    header: [
      { label: "Name" },
      { label: "Klub" },
      { label: "Wahlkreis" },
      { label: "Bundesland" },
      { label: "link" },
    ],
    rows: [
      [
        "Auer Katrin, Mag.",
        '<span title="SPÖ-Parlamentsklub" class="zeigeTooltip">SPÖ</span>',
        "4D Traunviertel",
        '<span title="Oberösterreich" class="zeigeTooltip">O</span>',
        "/person/1",
      ],
    ],
  });
  assert.equal(
    extractChamberMembers(nationalCouncil, "national_council")[0]?.state,
    "Oberösterreich",
  );
  const presidium = parseFilterResult({
    count: 2,
    header: [
      { label: "name" },
      { label: "biografie" },
      { label: "funktion" },
      { label: "sortier" },
    ],
    rows: [
      ["Daniel Schmid", "/person/22827", "Vizepräsident des Bundesrates", 2],
      [
        "Mag. Christine Schwarz-Fuchs",
        "/person/6534",
        "Präsidentin des Bundesrates",
        1,
      ],
    ],
  });
  assert.deepEqual(
    extractPresidium(presidium).map((entry) => entry.function),
    ["Präsidentin des Bundesrates", "Vizepräsident des Bundesrates"],
  );
  const people = parseFilterResult({
    count: 3,
    header: [{ label: "Funktion" }, { label: "link" }],
    rows: [
      ["Präsident des Nationalrates", "/person/51570"],
      ["Abgeordnete zum Nationalrat", "/person/1"],
      ["Mitglied des Bundesrates", "/person/33457"],
    ],
  });
  assert.deepEqual(
    [...getChamberMemberIds(people, "national_council")],
    ["51570", "1"],
  );
  assert.deepEqual(
    [...getChamberMemberIds(people, "federal_council")],
    ["33457"],
  );
});

test("Federal Council speech labels and Federal Assembly sessions are recognized", () => {
  assert.equal(extractSpeechClub("Amelie Muthsam (S/N)", undefined), "SPÖ");
  assert.equal(
    extractSpeechClub(
      undefined,
      "16:33:03 - Peter Samt (FPÖ/Stmk.) - TOP 1 (RN/5)",
    ),
    "FPÖ",
  );
  const target = sessionTarget("/gegenstand/BV/BVSITZ/19", "26.01.2023");
  assert.equal(target?.citation, "19/BVSITZ");
  assert.equal(target?.legislativePeriod, "BV");
});

test("inquiry parser reads status, deadline, answer, and urgent inquiries", () => {
  const result = parseFilterResult({
    count: 4,
    header: [
      { label: "Datum", feld_name: "DATUM" },
      { label: "Titel", feld_name: "PFAD" },
      { label: "Zitation", feld_name: "ZITATION" },
      { label: "Status", feld_name: "STATUS" },
      { label: "Link", feld_name: "HIS_URL" },
      { label: "Personen", feld_name: "PAD_INTERN" },
      { label: "Fraktion", feld_name: "FRAK_CODE" },
      { label: "GP", feld_name: "GP_CODE" },
    ],
    rows: [
      [
        "03.06.2026",
        "Behinderung im Ressort - beantwortet durch 5646/AB (FPÖ)",
        "6236/J",
        "5",
        "/gegenstand/XXVIII/J/6236",
        '["2998","32508"]',
        '["FPÖ"]',
        "XXVIII",
      ],
      [
        "01.10.2026",
        'Folgeanfrage zu 6357/J "UG 43" - Frist für die Beantwortung 01.12.2026 (FPÖ)',
        "7048/J",
        "3",
        "/gegenstand/XXVIII/J/7048",
        '["10778"]',
        '["FPÖ"]',
        "XXVIII",
      ],
      [
        "15.10.2026",
        "Krise im Justizressort - Dringliche Anfrage (FPÖ)",
        "4398/J-BR/2026",
        "3",
        "/gegenstand/BR/J-BR/4398",
        "[]",
        '["FPÖ"]',
        "XXVIII",
      ],
      [
        "01.03.2026",
        "Feldkirch (Teil 2) - beantwortet durch 4063/AB-BR/2026 (FPÖ)",
        "4384/J-BR/2026",
        "5",
        "/gegenstand/BR/J-BR/4384",
        "[]",
        '["FPÖ"]',
        "XXVIII",
      ],
    ],
  });
  const [answered, open, urgent, federal] = extractInquiries(result);
  assert.equal(answered?.status, "answered");
  assert.equal(answered?.title, "Behinderung im Ressort");
  assert.equal(
    answered?.answerUrl,
    "https://www.parlament.gv.at/gegenstand/XXVIII/AB/5646",
  );
  assert.deepEqual(answered?.personIds, ["2998", "32508"]);
  assert.equal(open?.status, "open");
  assert.equal(open?.deadline, "2026-12-01");
  assert.equal(open?.title, 'Folgeanfrage zu 6357/J "UG 43"');
  assert.equal(urgent?.status, "urgent");
  assert.equal(federal?.title, "Feldkirch (Teil 2)");
  assert.equal(
    federal?.answerUrl,
    "https://www.parlament.gv.at/gegenstand/BR/AB-BR/4063",
  );
});

test("government roles resolve the minister in office on a date", () => {
  const roles = extractGovernmentRoles(
    parseFilterResult({
      count: 2,
      header: [
        { label: "pad_intern" },
        { label: "NAME" },
        { label: "FUNKTIONK" },
        { label: "RESSORT" },
        { label: "REGIERUNG" },
        { label: "FUNKSTART" },
        { label: "FUNKEND" },
        { label: "PHREF" },
      ],
      rows: [
        [
          32507,
          "Dr. Anna Sporrer",
          "Bundesministerin<br/>03.03.2025-",
          "Bundesministerium für Justiz",
          "Stocker ",
          "03.03.2025",
          null,
          "/person/32507",
        ],
        [
          1,
          "Dr. Alma Zadić, LL.M.",
          "Bundesministerin für Justiz<br/>07.01.2020-03.03.2025",
          "Bundesministerium für Justiz",
          "Nehammer ",
          "07.01.2020",
          "03.03.2025",
          "/person/1",
        ],
      ],
    }),
  );
  assert.equal(
    roleAt(roles, "32507", "2026-05-01")?.ministry,
    "Bundesministerium für Justiz",
  );
  assert.equal(roleAt(roles, "32507", "2024-05-01"), undefined);
  assert.deepEqual(
    findGovernmentRoles(roles, "justiz").map((role) => role.personId),
    ["32507", "1"],
  );
  assert.equal(roles[1]?.function, "Bundesministerin für Justiz");
});

test("session decisions separate plenary, committee, and other sittings", () => {
  const target = sessionTarget("/gegenstand/BR/BRSITZ/997", "22.10.2026");
  assert.ok(target);
  const payload = {
    content: [
      {
        zitation: "997/BRSITZ",
        resolutions: [
          {
            top: "TOP 2",
            zitation: "639 d.B.",
            text: "Sozialversicherung",
            url: "/gegenstand/XXVIII/I/639",
            materials: [
              {
                zitation: "639 d.B.",
                text: "Sozialversicherung",
                url: "/gegenstand/XXVIII/I/639",
                stages: [
                  {
                    // The committee of the National Council is not a decision of this sitting.
                    date: "30.09.2026",
                    text: '<a href="/ausschuss/XXVIII/A-AS/1">Ausschuss für Arbeit und Soziales</a>: Antrag auf Annahme<br>Dafür: ÖVP, SPÖ, NEOS, GRÜNE, dagegen: FPÖ',
                  },
                  {
                    date: "20.10.2026",
                    text: '<a href="/ausschuss/BR/BRA-AS/1">Ausschuss für Arbeit, Soziales und Konsumentenschutz</a>: Antrag, keinen Einspruch zu erheben<br>Dafür: ÖVP, SPÖ, dagegen: FPÖ',
                  },
                  {
                    date: "14.10.2026",
                    text: "101. Sitzung des Nationalrates: Gesetzesvorschlag in dritter Lesung angenommen<br>Dafür: ÖVP, SPÖ, NEOS, GRÜNE, dagegen: FPÖ",
                  },
                  {
                    date: "22.10.2026",
                    text: '<a href="/gegenstand/BR/BRSITZ/997">997. Sitzung</a>: Antrag, keinen Einspruch zu erheben, <b>angenommen</b><br>Dafür: ÖVP, SPÖ, GRÜNE, NEOS, dagegen: FPÖ',
                    fsth: [
                      { url: "/dokument/BR/BRSITZ/997/A_-_10_00_00_01.html#5" },
                    ],
                  },
                ],
              },
            ],
          },
          {
            top: "TOP 3",
            zitation: "624 d.B.",
            text: "Strafrechtsänderungsgesetz 2026",
            materials: [
              {
                zitation: "624 d.B.",
                text: "Strafrechtsänderungsgesetz 2026",
                stages: [
                  {
                    date: "22.10.2026",
                    text: "997. Sitzung: Antrag, keinen Einspruch zu erheben, angenommen<br>Einstimmig",
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const decisions = extractSessionDecisions(payload, target);
  assert.deepEqual(
    decisions.map((entry) => [
      entry.agendaItem,
      entry.stage,
      entry.committee,
      entry.decision,
      entry.unanimous,
    ]),
    [
      [
        "TOP 2",
        "committee",
        "Ausschuss für Arbeit, Soziales und Konsumentenschutz",
        "Antrag, keinen Einspruch zu erheben",
        false,
      ],
      [
        "TOP 2",
        "plenary",
        undefined,
        "Antrag, keinen Einspruch zu erheben, angenommen",
        false,
      ],
      [
        "TOP 3",
        "plenary",
        undefined,
        "Antrag, keinen Einspruch zu erheben, angenommen",
        true,
      ],
    ],
  );
  assert.deepEqual(decisions[1]?.against, ["FPÖ"]);
  assert.equal(decisions[1]?.outcome, "accepted");
  assert.equal(
    decisions[1]?.protocolUrl,
    "https://www.parlament.gv.at/dokument/BR/BRSITZ/997/A_-_10_00_00_01.html#5",
  );

  const national = sessionTarget("/gegenstand/XXVIII/NRSITZ/103", "15.10.2026");
  assert.ok(national);
  const readings = extractSessionDecisions(
    {
      content: {
        zitation: "103/NRSITZ",
        resolutions: [
          {
            top: "TOP 5",
            materials: [
              {
                zitation: "620 d.B.",
                stages: [
                  {
                    date: "15.10.2026",
                    text: "103. Sitzung des Nationalrates: Gesetzesvorschlag in zweiter Lesung angenommen<br>Dafür: ÖVP, SPÖ, NEOS, GRÜNE, dagegen: FPÖ",
                  },
                  {
                    date: "15.10.2026",
                    text: "103. Sitzung des Nationalrates: Gesetzesvorschlag in dritter Lesung angenommen<br>Dafür: ÖVP, SPÖ, NEOS, GRÜNE, dagegen: FPÖ",
                  },
                  {
                    date: "15.10.2026",
                    text: "Festellung des politischen Zusammenhangs<br>Dafür: FPÖ, ÖVP, SPÖ, NEOS, GRÜNE, dagegen: -",
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    national,
  );
  assert.deepEqual(
    readings.map((entry) => [entry.decision, entry.stage, entry.unanimous]),
    [
      ["Gesetzesvorschlag in dritter Lesung angenommen", "plenary", false],
      ["Festellung des politischen Zusammenhangs", "plenary", true],
    ],
  );
  assert.deepEqual(
    partyAgreement(readings).find(
      (pair) => pair.parties.join() === "FPÖ,GRÜNE",
    ),
    { parties: ["FPÖ", "GRÜNE"], agreement: 50, decisions: 2 },
  );
});

test("events skip visitor offers and keep agenda and livestream links", () => {
  const events = extractEvents(
    parseFilterResult({
      count: 2,
      header: [
        { label: "DATUM" },
        { label: "ZEIT" },
        { label: "TEXT" },
        { label: "Link" },
        { label: "TERMINART" },
        { label: "Link2" },
        { label: "ORT" },
        { label: "GREMIUM" },
        { label: "MEDIENRELEVANT" },
        { label: "LIVESTREAMLINK" },
      ],
      rows: [
        [
          "05.11.2026",
          "09:30",
          "21. Sitzung Budgetausschuss",
          "/ausschuss/XXVIII/A-BU/1/00907?selectedSession=21",
          "Ausschusssitzung oder Ausschuss",
          '<a href="/dokument/XXVIII/A-BU/1/00907/TO_1.html">Tagesordnung</a>',
          "Bundesratssaal",
          "Nationalrat",
          "J",
          null,
        ],
        [
          "14.10.2026",
          "..:..",
          "102. Sitzung des Nationalrates",
          "/gegenstand/XXVIII/NRSITZ/102",
          "Plenarsitzung",
          null,
          "Nationalratssaal",
          "Nationalrat",
          "J",
          '<a href="/aktuelles/mediathek/XXVIII/NRSITZ/102">Live</a>',
        ],
      ],
    }),
  );
  assert.equal(
    events[0]?.agendaUrl,
    "https://www.parlament.gv.at/dokument/XXVIII/A-BU/1/00907/TO_1.html",
  );
  assert.equal(events[1]?.time, undefined);
  assert.equal(
    events[1]?.livestreamUrl,
    "https://www.parlament.gv.at/aktuelles/mediathek/XXVIII/NRSITZ/102",
  );
});

test("committee names match elided compounds and committee words", () => {
  const committees = [
    {
      name: "Ausschuss für Land- und Forstwirtschaft",
      path: "/ausschuss/XXVIII/A-LF/1/00931",
      citation: "A-LF",
    },
    {
      name: "Ständiger gemeinsamer Ausschuss im Sinne des § 9 des Finanz-Verfassungsgesetzes 1948",
      path: "/a",
      citation: "SA-P9",
    },
    {
      name: "Finanzausschuss",
      path: "/ausschuss/XXVIII/A-FI/1/00909",
      citation: "A-FI",
    },
    {
      name: "Ständiger Unterausschuss des Budgetausschusses",
      path: "/b",
      citation: "SA-BU",
    },
    { name: "Budgetausschuss", path: "/c", citation: "A-BU" },
  ];
  assert.equal(
    matchCommittees(committees, "Landwirtschaftsausschuss")[0]?.citation,
    "A-LF",
  );
  assert.equal(
    matchCommittees(committees, "Forstwirtschaft")[0]?.citation,
    "A-LF",
  );
  assert.equal(matchCommittees(committees, "Finanz")[0]?.citation, "A-FI");
  assert.equal(matchCommittees(committees, "budget")[0]?.citation, "A-BU");
  assert.equal(matchCommittees(committees, "a-lf")[0]?.citation, "A-LF");
  // A code can name a subcommittee with the same code; the main one comes first.
  assert.deepEqual(
    matchCommittees(
      [
        {
          name: "Unterausschuss des Budgetausschusses: Budgetvollzug",
          path: "/ausschuss/XXVIII/A-BU/2/00901",
          citation: "A-BU",
        },
        {
          name: "Budgetausschuss",
          path: "/ausschuss/XXVIII/A-BU/1/00900",
          citation: "A-BU",
        },
      ],
      "A-BU",
    ).map((committee) => committee.path),
    ["/ausschuss/XXVIII/A-BU/1/00900", "/ausschuss/XXVIII/A-BU/2/00901"],
  );
});

test("committee pages list meetings, decisions, reports, and pending items", () => {
  const page = extractCommitteePage(
    {
      content: {
        title: "Ausschuss für Land- und Forstwirtschaft",
        zitation: "1/A-LF",
        names: [
          {
            funktext: "Obmann",
            name: "Dipl.-Ing. Georg Strasser",
            url: "/person/83153",
          },
        ],
        resolutions: [
          {
            date: "26.06.2026",
            sitzung_id: 8,
            agenda: [
              {
                documents: [
                  {
                    link: "/dokument/XXVIII/A-LF/1/00931/TO_1.html",
                    type: "HTML",
                  },
                ],
              },
            ],
            tops: [
              {
                top: "TOP 1",
                materials: [
                  {
                    text: "AMA-Marketing",
                    zitation: "III-354 d.B.",
                    url: "/gegenstand/XXVIII/III/354",
                    stages: [
                      {
                        date: "26.06.2026",
                        text: '<a href="/ausschuss/XXVIII/A-LF/1/00931">Ausschuss für Land- und Forstwirtschaft</a>: Enderledigt durch Kenntnisnahme<br>Dafür: ÖVP, SPÖ, NEOS, GRÜNE, dagegen: FPÖ',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        phase: [
          {
            stages: [
              { date: "27.11.2026", sitzung_id: 10 },
              { date: "01.10.2026", sitzung_id: 9 },
            ],
          },
        ],
        reports: [
          {
            entries: [
              {
                datum: "01.10.2026",
                text: "Grüner Bericht 2026",
                zitation: "645 d.B.",
                url: "/gegenstand/XXVIII/I/645",
              },
            ],
          },
        ],
        correspondence: [
          {
            title: "Grüner Bericht im Ausschuss",
            date: "01.10.2026",
            url: "/aktuelles/pk/jahr_2026/pk0899",
          },
        ],
        negotiationitems: [
          {
            heading: "Im Ausschuss in Vorberatung bzw. in Beratung",
            entries: [
              {
                fraktion: "FPÖ",
                zitation: "28/A(E)",
                text: "Maßnahmenpaket",
                url: "/gegenstand/XXVIII/A/28",
              },
            ],
          },
        ],
      },
    },
    "/ausschuss/XXVIII/A-LF/1/00931",
    "2026-10-31",
  );
  assert.equal(page.officers[0]?.role, "Obmann");
  assert.deepEqual(page.plannedMeetings, [{ number: 10, date: "2026-11-27" }]);
  assert.deepEqual(page.pastMeetings, [{ number: 9, date: "2026-10-01" }]);
  assert.equal(
    page.meetings[0]?.agendaUrl,
    "https://www.parlament.gv.at/dokument/XXVIII/A-LF/1/00931/TO_1.html",
  );
  assert.equal(
    page.meetings[0]?.decisions[0]?.decision,
    "Enderledigt durch Kenntnisnahme",
  );
  assert.deepEqual(page.meetings[0]?.decisions[0]?.against, ["FPÖ"]);
  assert.equal(page.reports[0]?.record, "645 d.B.");
  assert.equal(page.pressReleases[0]?.date, "2026-10-01");
  assert.equal(page.pendingItems[0]?.party, "FPÖ");
});

const declarationTables = {
  z1Table: {
    data: {
      header: [{ label: "Rechtsträger" }, { label: "Leitende Stellung" }],
      rows: [
        ["Volkshilfe GmbH, FN 320759 f", "Aufsichtsratsvorsitzende<b>*</b>"],
        ["Landesbank AG", "Aufsichtsrat"],
      ],
    },
  },
  z2Table: { data: { header: [], rows: null } },
  z3Table: {
    data: { rows: [["Museumsverein Krems", "Obmann"]] },
  },
  einkTable: {
    data: {
      rows: [
        [2026, "Meldefrist endet am 30.06.2027"],
        [2024, "-"],
        [2025, "3&nbsp; (von 4.001 bis 8.000 Euro)"],
        [2023, "Keine Meldepflicht"],
      ],
    },
  },
};

test("transparency parser reads declarations, unpaid marks, and income categories", () => {
  const parsed = parseTransparencyData(declarationTables);
  assert.deepEqual(parsed.declarations, [
    {
      category: "leading_position",
      organization: "Volkshilfe GmbH, FN 320759 f",
      activity: "Aufsichtsratsvorsitzende",
      unpaid: true,
    },
    {
      category: "leading_position",
      organization: "Landesbank AG",
      activity: "Aufsichtsrat",
      unpaid: false,
    },
    {
      category: "honorary_position",
      organization: "Museumsverein Krems",
      activity: "Obmann",
      unpaid: false,
    },
  ]);
  assert.deepEqual(
    parsed.incomeCategories.map((income) => [
      income.year,
      income.level,
      income.status,
    ]),
    [
      [2023, undefined, "not_required"],
      [2024, undefined, "no_income"],
      [2025, 3, "reported"],
      [2026, undefined, "pending"],
    ],
  );
  assert.equal(
    parsed.incomeCategories[2]?.text,
    "3 (von 4.001 bis 8.000 Euro)",
  );
});

test("transparency list extractor reads members and the latest reported year", () => {
  const members = extractTransparencyList(
    {
      content: [
        { rendertype: "headingbox", data: { title: "Liste" } },
        {
          rendertype: "unvtrans",
          data: {
            header: "Abgeordnete Mag. Katrin Auer",
            headerLabel: "Stand: 25.06.2026",
            headerText: '<a href="/person/38385">Zur Biografie</a>',
            unvtransData: declarationTables,
          },
        },
        {
          rendertype: "unvtrans",
          data: {
            header: "Bundesrat Nikolaus Amhof",
            headerText: '<a href="/person/33457">Zur Biografie</a>',
            unvtransData: {
              einkTable: { data: { rows: [[2026, "-"]] } },
            },
          },
        },
      ],
    },
    "national_council",
  );
  assert.deepEqual(
    members.map((member) => [
      member.name,
      member.personId,
      member.url,
      member.asOf,
      member.declarations.length,
    ]),
    [
      [
        "Mag. Katrin Auer",
        "38385",
        "https://www.parlament.gv.at/person/38385",
        "2026-06-25",
        3,
      ],
      [
        "Nikolaus Amhof",
        "33457",
        "https://www.parlament.gv.at/person/33457",
        undefined,
        0,
      ],
    ],
  );
  // Most members have not reported 2026 yet.
  assert.equal(latestReportedIncomeYear([...members, members[0]!]), 2025);
});

test("person profile extractor reads biography, mandates, declarations, and links", () => {
  const profile = extractPersonProfile(
    {
      content: {
        headingbox: { title: "Dr. Walter Rosenkranz", titleSuffix: "(aktiv)" },
        personInfo: { pad_intern: 51570, aktiv: true, sitzplatz: "1/20" },
        biografie: {
          kurzbiografie: {
            gebtext: "Geb.: 29.07.1962, Krems an der Donau",
            beruflicheTaetigkeit: "Präsident des Nationalrates",
            beruflicherWerdegang: ["Verteidiger in Strafsachen"],
            bildungsweg: ["Bundesgymnasium Krems 1972-1980"],
            politischeFunktionen: ["Klubobmann 19.12.2017-27.5.2019"],
            sonstiges: "<p>Musiker.</p>",
          },
          mandatefunktionen: {
            mandate: [
              {
                bez: "Volksanwalt",
                gremium: "VA",
                mandatVon: "01.07.2019",
                mandatBis: "23.10.2024",
                aktiv: false,
              },
              {
                bez: "Abgeordneter zum Nationalrat (XXVIII. GP), FPÖ",
                gremium: "NR",
                wahlpartei: "FPÖ",
                klub: "Freiheitlicher Parlamentsklub",
                wahlkreis: "Bundeswahlvorschlag",
                mandatVon: "24.10.2024",
                mandatBis: "",
                aktiv: true,
              },
            ],
          },
        },
        unvtrans: {
          header:
            "Liste gemäß § 9 BezBegrBVG - Abgeordneter Dr. Walter Rosenkranz",
          linkliste: [
            {
              documents: [
                {
                  link: "/dokument/unvtrans/person/51570/BezBegrBVGPar9.pdf",
                  type: "PDF",
                },
              ],
            },
          ],
          unvtransData: declarationTables,
          "header-BReg": "Liste gemäß § 9 BezBegrBVG - Bundesregierung/StS",
          "unvtransData-BReg": {
            z3Table: { data: { rows: [["Tiroler Volkspartei", "Mitglied"]] } },
          },
        },
        kontakt: {
          socialMedia: [
            { url: "https://example.org", type: "WEBSITE" },
            { url: "javascript:alert(1)", type: "WEBSITE" },
          ],
        },
      },
    },
    "51570",
  );

  assert.equal(profile.name, "Dr. Walter Rosenkranz");
  assert.equal(profile.active, true);
  assert.equal(profile.born, "29.07.1962, Krems an der Donau");
  assert.equal(profile.notes, "Musiker.");
  assert.deepEqual(
    profile.mandates.map((mandate) => [
      mandate.title,
      mandate.startDate,
      mandate.endDate,
      mandate.active,
    ]),
    [
      [
        "Abgeordneter zum Nationalrat (XXVIII. GP), FPÖ",
        "2024-10-24",
        undefined,
        true,
      ],
      ["Volksanwalt", "2019-07-01", "2024-10-23", false],
    ],
  );
  assert.deepEqual(
    profile.transparency.map((list) => [
      list.list,
      list.documentUrl,
      list.declarations.length,
    ]),
    [
      [
        "Liste gemäß § 9 BezBegrBVG - Abgeordneter Dr. Walter Rosenkranz",
        "https://www.parlament.gv.at/dokument/unvtrans/person/51570/BezBegrBVGPar9.pdf",
        3,
      ],
      ["Liste gemäß § 9 BezBegrBVG - Bundesregierung/StS", undefined, 1],
    ],
  );
  assert.deepEqual(profile.links, [
    { type: "website", url: "https://example.org" },
  ]);
});

test("person activity extractor reads dates, types, status, and links", () => {
  const activities = extractPersonActivities(
    parseFilterResult({
      count: 2,
      header: [
        { label: "GP", feld_name: "gp_code" },
        { label: "Art", feld_name: "ityp" },
        { label: "?" },
        { label: "Nr" },
        { label: "Betreff" },
        { label: "Aktualisierung" },
        { label: "Link" },
        { label: "sortdate" },
        { label: "Ityp Komm" },
        { label: "?" },
        { label: "gremium", feld_name: "gremium" },
      ],
      rows: [
        [
          "XXVIII",
          "J",
          null,
          "7275/J",
          "Ist diese Bundesregierung noch handlungsfähig?",
          "15.10.2026",
          "/gegenstand/XXVIII/J/7275",
          "20261015",
          "Schriftliche Anfrage",
          "Art:\nSchriftliche Anfrage\n<br />\nStatus:\nMündliche Beantwortung\n<br /> Phase:\n05",
          "Nationalrat",
        ],
        [
          "XXVIII",
          "A",
          null,
          "26/A",
          "Bundesgesetz",
          "22.10.2026",
          "/gegenstand/XXVIII/A/26",
          "20261022",
          "Selbständiger Antrag",
          null,
          "Nationalrat",
        ],
      ],
    }),
  );
  assert.deepEqual(activities, [
    {
      date: "2026-10-22",
      typeCode: "A",
      type: "Selbständiger Antrag",
      number: "26/A",
      title: "Bundesgesetz",
      status: undefined,
      chamber: "Nationalrat",
      url: "https://www.parlament.gv.at/gegenstand/XXVIII/A/26",
    },
    {
      date: "2026-10-15",
      typeCode: "J",
      type: "Schriftliche Anfrage",
      number: "7275/J",
      title: "Ist diese Bundesregierung noch handlungsfähig?",
      status: "Mündliche Beantwortung",
      chamber: "Nationalrat",
      url: "https://www.parlament.gv.at/gegenstand/XXVIII/J/7275",
    },
  ]);
});

test("person candidates prefer whole-word name matches and skip people without a page", () => {
  const people = parseFilterResult({
    count: 4,
    header: [{ label: "Name" }, { label: "Funktion" }, { label: "link" }],
    rows: [
      ["Bures Doris", "Abgeordnete zum Nationalrat", "/person/145"],
      ["Buresch Karl, Dr.", "Bundeskanzler", "/person/147"],
      [
        "Rosenkranz Barbara, MA",
        "Abgeordnete zum Nationalrat",
        "/person/14693",
      ],
      ["Rosenkranz Walter, Dr.", "Präsident", "/person/51570"],
      ["Bures Anna", "Parlamentsdirektion", null],
    ],
  });
  assert.deepEqual(
    matchPersonCandidates(people, "Bures").map((person) => person.personId),
    ["145"],
  );
  assert.deepEqual(
    matchPersonCandidates(people, "Buresch").map((person) => person.personId),
    ["147"],
  );
  assert.deepEqual(
    matchPersonCandidates(people, "Rosenkranz").map(
      (person) => person.personId,
    ),
    ["14693", "51570"],
  );
  assert.deepEqual(
    matchPersonCandidates(people, "Walter Rosenkranz").map(
      (person) => person.personId,
    ),
    ["51570"],
  );
  assert.deepEqual(
    matchPersonCandidates(people, "Rosenk").map((person) => person.personId),
    ["14693", "51570"],
  );
});

test("committee memberships without an end date keep the plain committee name", () => {
  const result = parseFilterResult({
    count: 1,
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
        "Obmann",
        "Hauptausschuss (24.10.2024)",
        "NR",
        "2024-10-24T00:00:00",
      ],
    ],
  });
  const [membership] = extractCommitteeMemberships(
    result,
    "2026-01-01",
    "2026-12-31",
  );
  assert.equal(membership?.committee, "Hauptausschuss");
  assert.equal(membership?.startDate, "2024-10-24");
  assert.equal(membership?.endDate, undefined);
});

test("gazette numbers accept the official and short forms", () => {
  assert.equal(
    parseGazetteNumber("BGBl. I Nr. 91/2026"),
    "BGBl. I Nr. 91/2026",
  );
  assert.equal(parseGazetteNumber("91/2026"), "BGBl. I Nr. 91/2026");
  assert.equal(
    parseGazetteNumber("bgbl ii nr 300/2025"),
    "BGBl. II Nr. 300/2025",
  );
  assert.equal(parseGazetteNumber("625 d.B."), undefined);
});

test("law references accept paths, Beilagen, citations, and periods", () => {
  assert.equal(
    parseLawReference("625 d.B.", "XXVIII"),
    "/gegenstand/XXVIII/I/625",
  );
  assert.equal(
    parseLawReference("1572 d.B. XXVII. GP", "XXVIII"),
    "/gegenstand/XXVII/I/1572",
  );
  assert.equal(
    parseLawReference("121/ME", "XXVIII"),
    "/gegenstand/XXVIII/ME/121",
  );
  assert.equal(
    parseLawReference("1007/A(E)", "XXVIII"),
    "/gegenstand/XXVIII/A/1007",
  );
  assert.equal(
    parseLawReference("/gegenstand/XXVII/I/1572", "XXVIII"),
    "/gegenstand/XXVII/I/1572",
  );
  assert.equal(parseLawReference("Klimagesetz", "XXVIII"), undefined);
});

const gazettePayload = {
  OgdSearchResult: {
    OgdDocumentResults: {
      Hits: { "#text": "1" },
      OgdDocumentReference: {
        Data: {
          Metadaten: {
            Bundesrecht: {
              Kurztitel: "Strafvollzugsnovelle 2026",
              Eli: "https://www.ris.bka.gv.at/eli/bgbl/I/2026/91/20261029",
              BgblAuth: {
                Bgblnummer: "BGBl. I Nr. 91/2026",
                Ausgabedatum: "2026-10-29",
                Typ: "Bundesgesetz",
                Gesetzgebungsperiode: "XXVIII",
                DatumNationalrat: "2026-10-14",
                Regierungsvorlage: { item: "625" },
                AusschussberichtNationalrat: { item: ["638", "639"] },
                CelexNummer: { item: "32016L0800" },
              },
            },
          },
          Dokumentliste: {
            ContentReference: {
              Urls: {
                ContentUrl: [
                  {
                    DataType: "Authentisch",
                    Url: "https://ogd.ris.bka.gv.at/Dokumente/BgblAuth/BGBLA_2026_I_91/BGBLA_2026_I_91.pdf",
                  },
                ],
              },
            },
          },
        },
      },
    },
  },
};

test("gazette parser reads the parliamentary materials of a gazette", () => {
  const { hits, entries } = parseGazetteEntries(gazettePayload);
  assert.equal(hits, 1);
  assert.deepEqual(entries[0], {
    number: "BGBl. I Nr. 91/2026",
    issued: "2026-10-29",
    type: "Bundesgesetz",
    shortTitle: "Strafvollzugsnovelle 2026",
    title: undefined,
    url: "https://www.ris.bka.gv.at/eli/bgbl/I/2026/91/20261029",
    pdfUrl:
      "https://ogd.ris.bka.gv.at/Dokumente/BgblAuth/BGBLA_2026_I_91/BGBLA_2026_I_91.pdf",
    legislativePeriod: "XXVIII",
    nationalCouncilDate: "2026-10-14",
    nationalCouncilSession: undefined,
    federalCouncilDate: undefined,
    federalCouncilSession: undefined,
    governmentBills: ["625"],
    motions: [],
    committeeReports: ["638", "639"],
    federalCouncilReports: [],
    celex: ["32016L0800"],
  });
  assert.equal(gazetteRecordPath(entries[0]!), "/gegenstand/XXVIII/I/625");
  assert.throws(
    () =>
      parseGazetteEntries({ OgdSearchResult: { Error: { Message: "bad" } } }),
    /rejected the search: bad/u,
  );
});

const billPayload = {
  content: {
    title: "Strafvollzugsnovelle 2026",
    zitation: "625 d.B.",
    type: "Regierungsvorlage: Bundes(verfassungs)gesetz",
    doktyp: "RV",
    ityp: "I",
    gp_code: "XXVIII",
    einlangen: "2026-09-22T00:00:00",
    status: {
      description: "Beschlossen im Bundesrat<br>Dafür: ÖVP, dagegen: FPÖ",
    },
    preconst: [{ zitation: "121/ME", url: "/gegenstand/XXVIII/ME/121" }],
    phase: [
      {
        name: "Einlangen NR",
        stages: [{ date: "22.09.2026", text: "Einlangen im Nationalrat" }],
      },
      {
        name: "Ausschussberatungen NR",
        stages: [
          {
            date: "23.09.2026",
            text: '<a href="/gegenstand/XXVIII/NRSITZ/97">97. Sitzung des Nationalrates</a>: Zuweisung an den <a href="/ausschuss/XXVIII/A-JU/1/00926">Justizausschuss</a>',
          },
          {
            date: "30.09.2026",
            text: "Justizausschuss: auf Tagesordnung in der 10. Sitzung des Ausschusses, angenommen",
          },
          {
            date: "30.09.2026",
            text: 'Justizausschuss: Bericht <a href="/gegenstand/XXVIII/I/638">638 d.B.</a>',
          },
        ],
      },
      {
        name: "Plenarberatungen NR",
        stages: [
          {
            date: "14.10.2026",
            text: "101. Sitzung des Nationalrates: Gesetzesvorschlag in zweiter Lesung <b>angenommen</b><br>Getrennte Abstimmung",
          },
          {
            date: "14.10.2026",
            text: "101. Sitzung des Nationalrates: Gesetzesvorschlag in dritter Lesung <b>angenommen</b><br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
            fsth: [{ url: "/dokument/XXVIII/NRSITZ/101/vote.html#32" }],
          },
          {
            date: "14.10.2026",
            text: 'Beschluss im Nationalrat <a href="/gegenstand/XXVIII/BNR/212">212/BNR</a>',
          },
        ],
      },
      {
        name: "Einlangen BR",
        stages: [
          {
            date: "15.10.2026",
            text: "Einlangen im Bundesrat (Frist: 10.12.2026)",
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
          {
            date: "22.10.2026",
            text: "997. Sitzung: Unselbständiger Entschließungsantrag betreffend Haft <b>abgelehnt</b><br>Dafür: FPÖ, dagegen: ÖVP, SPÖ",
          },
        ],
      },
    ],
  },
};

test("law record extractor reads the steps and decisions of a bill", () => {
  const record = extractLawRecord(billPayload, "/gegenstand/XXVIII/I/625");
  assert.equal(record.draftPath, "/gegenstand/XXVIII/ME/121");
  assert.equal(
    record.status,
    "Beschlossen im Bundesrat; Dafür: ÖVP, dagegen: FPÖ",
  );
  assert.deepEqual(
    record.steps.map((step) => [step.kind, step.chamber, step.date]),
    [
      ["introduced", "NR", "2026-09-22"],
      ["committee", "NR", "2026-09-23"],
      ["committee_report", "NR", "2026-09-30"],
      ["decision", "NR", "2026-10-14"],
      ["received", "BR", "2026-10-15"],
      ["decision", "BR", "2026-10-22"],
    ],
  );
  const [nationalCouncil, federalCouncil] = record.steps.filter(
    (step) => step.kind === "decision",
  );
  assert.equal(
    nationalCouncil?.text,
    "Gesetzesvorschlag in dritter Lesung angenommen",
  );
  assert.deepEqual(nationalCouncil?.inFavor, ["ÖVP", "SPÖ"]);
  assert.equal(
    nationalCouncil?.url,
    "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/101",
  );
  assert.equal(
    nationalCouncil?.protocolUrl,
    "https://www.parlament.gv.at/dokument/XXVIII/NRSITZ/101/vote.html#32",
  );
  assert.equal(nationalCouncil?.decisionRecord, "212/BNR");
  assert.equal(
    federalCouncil?.text,
    "Antrag, keinen Einspruch zu erheben, angenommen",
  );
  assert.equal(
    federalCouncil?.url,
    "https://www.parlament.gv.at/gegenstand/BR/BRSITZ/997",
  );
  const report = record.steps.find((step) => step.kind === "committee_report");
  assert.equal(report?.citation, "638 d.B.");
  assert.equal(report?.text, "Justizausschuss");

  const entry = parseGazetteEntries(gazettePayload).entries[0]!;
  assert.equal(gazetteMatchesRecord(entry, record), true);
  assert.equal(
    gazetteMatchesRecord({ ...entry, legislativePeriod: "XXVII" }, record),
    false,
  );
  assert.equal(
    gazetteMatchesRecord(
      { ...entry, governmentBills: ["1"], committeeReports: ["638"] },
      record,
    ),
    true,
  );
});

test("law record extractor follows drafts and committee reports", () => {
  const draft = extractLawRecord(
    {
      content: {
        zitation: "121/ME",
        ityp: "ME",
        doktyp: "MEG",
        gp_code: "XXVIII",
        einlangen: "2026-06-24T00:00:00",
        stages: [
          { date: "24.06.2026", text: "Einlangen im Nationalrat" },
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
    },
    "/gegenstand/XXVIII/ME/121",
  );
  assert.equal(draft.recordType, "ME");
  assert.equal(draft.billPath, "/gegenstand/XXVIII/I/625");
  assert.deepEqual(
    draft.steps.find((step) => step.kind === "review_end")?.date,
    "2026-08-05",
  );

  const report = extractLawRecord(
    {
      content: {
        zitation: "638 d.B.",
        doktyp: "AUB",
        reference: [
          {
            text: "Hauptgegenstand des Berichts",
            url: "/gegenstand/XXVIII/I/625",
          },
        ],
      },
    },
    "/gegenstand/XXVIII/I/638",
  );
  assert.equal(report.mainRecordPath, "/gegenstand/XXVIII/I/625");
});

test("participation extractor reads initiatives and petitions with supports", () => {
  const items = extractParticipation(
    parseFilterResult({
      count: 3,
      header: [
        { label: "GP_CODE", feld_name: "GP_CODE" },
        { label: "Datum" },
        { label: "Betreff" },
        { label: "Nr." },
        { label: "DOKTYP", feld_name: "DOKTYP" },
        { label: "b" },
        { label: "Themen", feld_name: "THEMEN" },
        { label: "Stellungnahmen" },
        { label: "Unterstützungen" },
        { label: "Trend" },
        { label: "Aktiv?", feld_name: "AKTIV" },
      ],
      rows: [
        [
          "XXVIII",
          "29.04.2025",
          "Keine Zustimmung zum WHO-Pandemievertrag (6/PET)",
          "6/PET",
          "PET",
          "/gegenstand/XXVIII/PET/6",
          '["Gesundheit und Ernährung"]',
          246,
          12582,
          0,
          "N",
        ],
        [
          "XXVIII",
          "23.04.2026",
          "Austritt aus ESSI (34/BI)",
          "34/BI",
          "BI",
          "/gegenstand/XXVIII/BI/34",
          null,
          91,
          2735,
          10,
          "J",
        ],
        [
          "XXVIII",
          "01.01.2026",
          "Stellungnahme",
          "1/SN",
          "SN",
          null,
          null,
          0,
          5,
          0,
          "N",
        ],
      ],
    }),
  );
  assert.deepEqual(items, [
    {
      kind: "petition",
      number: "6/PET",
      title: "Keine Zustimmung zum WHO-Pandemievertrag",
      legislativePeriod: "XXVIII",
      date: "2025-04-29",
      path: "/gegenstand/XXVIII/PET/6",
      supports: 12582,
      statements: 246,
      trend: 0,
      open: false,
      topics: ["Gesundheit und Ernährung"],
    },
    {
      kind: "citizens_initiative",
      number: "34/BI",
      title: "Austritt aus ESSI",
      legislativePeriod: "XXVIII",
      date: "2026-04-23",
      path: "/gegenstand/XXVIII/BI/34",
      supports: 2735,
      statements: 91,
      trend: 10,
      open: true,
      topics: [],
    },
  ]);
});

test("popular initiative extractor drops the takeover note from titles", () => {
  const [item] = extractPopularInitiatives(
    parseFilterResult({
      count: 1,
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
          'Volksbegehren "Kein NATO-Beitritt" - Verhandlungsgegenstand gem. § 21 Abs. 1a GOG',
          "1 d.B.",
          "/gegenstand/XXVIII/I/1",
        ],
      ],
    }),
  );
  assert.equal(item?.title, 'Volksbegehren "Kein NATO-Beitritt"');
  assert.equal(item?.kind, "popular_initiative");
  assert.equal(item?.path, "/gegenstand/XXVIII/I/1");
});

test("participation record extractor reads status, sponsor, last step, and text", () => {
  const record = extractParticipationRecord({
    content: {
      zitation: "6/PET",
      status: {
        description:
          'Ausschussbericht <a href="/gegenstand/XXVIII/I/274">274 d.B.</a> zur Kenntnis genommen',
      },
      names: [
        {
          funktext: "Petition überreicht von",
          name: "Mag. Marie-Christine Giuliani-Sterrer, BA",
          frak_code: "F",
        },
      ],
      phase: [
        {
          stages: [
            { date: "03.04.2025", text: "Zuweisung an den Ausschuss" },
            { date: "19.11.2025", text: "<b>Kenntnisnahme</b>" },
          ],
        },
      ],
      documents: [
        {
          documents: [
            { link: "/dokument/XXVIII/PET/6/a.pdf" },
            { link: "/dokument/XXVIII/PET/6/a.html" },
          ],
        },
      ],
    },
  });
  assert.deepEqual(record, {
    status: "Ausschussbericht 274 d.B. zur Kenntnis genommen",
    sponsor: "Mag. Marie-Christine Giuliani-Sterrer, BA (F)",
    lastStep: { date: "2025-11-19", text: "Kenntnisnahme" },
    documentPath: "/dokument/XXVIII/PET/6/a.html",
  });
});

test("popular initiative results accept the formats of several decades", () => {
  assert.deepEqual(
    parsePopularInitiativeResult(
      "<td>&Ouml;sterreich</td><td>6.334.187</td><td>109.089</td><td>1,72</td>",
    ),
    { eligibleVoters: 6334187, entries: 109089, percent: 1.72 },
  );
  assert.deepEqual(
    parsePopularInitiativeResult(
      "<p>Summe Österreich 5 767 492 358 156 6,21</p>",
    ),
    { eligibleVoters: 5767492, entries: 358156, percent: 6.21 },
  );
  assert.deepEqual(
    parsePopularInitiativeResult("Österreich 6,335.137 261.056 4,12"),
    { eligibleVoters: 6335137, entries: 261056, percent: 4.12 },
  );
  // The percentage must agree with the numbers.
  assert.equal(
    parsePopularInitiativeResult("Österreich 6.334.187 109.089 9,99"),
    undefined,
  );
});

test("most supported statements keep statements with supports only", () => {
  const statement = (number: string, supports: number) => ({
    number,
    citation: `${number}-1/ME`,
    sortNumber: Number.parseInt(number, 10),
    date: undefined,
    sender: number,
    isPublic: true,
    url: undefined,
    supports,
  });
  assert.deepEqual(
    mostSupportedStatements([
      statement("1/SN", 0),
      statement("2/SN", 5),
      statement("3/SN", 70),
      statement("4/SN", 5),
    ]).map((entry) => entry.number),
    ["3/SN", "2/SN", "4/SN"],
  );
});

test("timeline labels separate the club from question numbers and continuations", () => {
  assert.deepEqual(parseTurnLabel("Kurt Egger (ÖVP) (72/M)"), {
    speaker: "Kurt Egger",
    club: "ÖVP",
    continued: false,
  });
  assert.deepEqual(parseTurnLabel("Peter Schmiedlechner (FPÖ) (fortsetzend)"), {
    speaker: "Peter Schmiedlechner",
    club: "FPÖ",
    continued: true,
  });
  assert.deepEqual(parseTurnLabel("Andrea Holzner (ÖVP/OÖ)"), {
    speaker: "Andrea Holzner",
    club: "ÖVP",
    continued: false,
  });
  assert.deepEqual(parseTurnLabel("Beate Meinl-Reisinger"), {
    speaker: "Beate Meinl-Reisinger",
    club: undefined,
    continued: false,
  });
});

test("timeline extractor orders turns and measures the time to the next turn", () => {
  const turns = extractTimeline({
    content: {
      mediumdata: {
        debatten: [
          {
            content: "Aktuelle Stunde",
            redner: [
              {
                name: "Yannick Shetty (NEOS)",
                pad_intern: 5687,
                time: "2026-10-14T09:06:46",
                ts: 1000,
                protokoll: "/dokument/XXVIII/NRSITZ/101/a.html",
              },
              { name: "Präsidium", time: "2026-10-14T09:05:14", ts: 900 },
              {
                name: "Abstimmung",
                time: "2026-10-14T12:00:00",
                ts: 1650 + 3 * 60 * 60,
              },
            ],
          },
          {
            content: "TOP 1",
            redner: [
              {
                name: "Gernot Darmann (FPÖ)",
                time: "2026-10-14T09:17:32",
                ts: 1650,
                protokoll: "https://example.org/x.html",
              },
            ],
          },
        ],
      },
    },
  });
  assert.deepEqual(
    turns.map((turn) => [turn.speaker, turn.kind, turn.seconds, turn.debate]),
    [
      ["Präsidium", "chair", 100, "Aktuelle Stunde"],
      ["Yannick Shetty", "speech", 650, "Aktuelle Stunde"],
      // A gap of three hours is a break, not a speech.
      ["Gernot Darmann", "speech", undefined, "TOP 1"],
      ["Abstimmung", "vote", undefined, "Aktuelle Stunde"],
    ],
  );
  assert.equal(turns[1]?.personId, "5687");
  assert.equal(turns[1]?.transcriptPath, "/dokument/XXVIII/NRSITZ/101/a.html");
  assert.equal(turns[2]?.transcriptPath, undefined);
});

test("reaction parser counts applause, interjections, shouts, and laughter", () => {
  const reactions = parseReactions(
    "Gernot Darmann (FPÖ): Herr Präsident! " +
      "( Rufe bei ÖVP, SPÖ und NEOS: Ah! He! Geh bitte! ) " +
      "( Beifall bei der FPÖ. – Zwischenbemerkung von Bundesministerin Meinl-Reisinger .) " +
      "(Zwischenruf des Abg. Oxonitsch [SPÖ]) " +
      "(Neuerlicher Zwischenruf des Abg. Oxonitsch [SPÖ].) " +
      "( Ruf bei der SPÖ: Gesenkt! – Heiterkeit bei der SPÖ ) " +
      "( Heiterkeit des Abg. Zarits [ÖVP] ) " +
      "(Abg. Lukas Hammer [Grüne]: Wollten Sie uns nicht verkaufen?) " +
      "( Beifall bei der FPÖ sowie des Abg. Zarits [ÖVP/NÖ]. – Zwischenrufe bei der SPÖ. ) " +
      "(Zwischenrufe der Abgeordneten Hafenecker [FPÖ] und Schnedlitz [FPÖ].)",
  );
  assert.deepEqual(reactions.applause, { FPÖ: 2, ÖVP: 1 });
  assert.equal(reactions.laughter, 2);
  assert.deepEqual(
    reactions.interjections.map((entry) => [entry.person, entry.club]),
    [
      [undefined, "ÖVP"],
      [undefined, "SPÖ"],
      [undefined, "NEOS"],
      ["Bundesministerin Meinl-Reisinger", undefined],
      ["Oxonitsch", "SPÖ"],
      ["Oxonitsch", "SPÖ"],
      [undefined, "SPÖ"],
      ["Lukas Hammer", "Grüne"],
      [undefined, "SPÖ"],
      ["Hafenecker", "FPÖ"],
      ["Schnedlitz", "FPÖ"],
    ],
  );
  assert.equal(
    reactions.interjections[7]?.wording,
    "Wollten Sie uns nicht verkaufen?",
  );
});

test("special debate extractor reads kinds, topics, and requesting clubs", () => {
  const debates = extractSpecialDebates({
    content: {
      info: {
        specialactivities: [
          {
            title: "Aktuelle Europastunde",
            activities: [
              {
                title: "Aktuelle Europastunde",
                text1:
                  'In der Aktuellen Europastunde geht es auf Wunsch der NEOS um das Thema "Ein Europa der großen Ideen".',
              },
            ],
          },
          {
            title: "Sonderaktivitäten",
            activities: [
              {
                title: "Dringlicher Antrag zum Kinderschutz",
                text1:
                  'Die Freiheitlichen verlangen, ihren Antrag betreffend "Strafen verschärfen." dringlich zu behandeln.',
              },
              {
                title: "Fragestunde",
                text1:
                  "Die Sitzung beginnt mit einer Fragestunde mit Innenminister Gerhard Karner.",
              },
            ],
          },
        ],
      },
    },
  });
  assert.deepEqual(
    debates.map((debate) => [debate.kind, debate.topic, debate.club]),
    [
      ["europe_hour", "Ein Europa der großen Ideen", "NEOS"],
      ["urgent_motion", "Strafen verschärfen.", "FPÖ"],
      ["question_time", undefined, undefined],
    ],
  );
});

test("investigative committee list reads names, periods, and the real end date", () => {
  const committees = extractInvestigativeCommittees(
    parseFilterResult({
      count: 3,
      header: [
        { label: "GP", feld_name: "GP_CODE" },
        { label: "Ausschuss", feld_name: "TITLE" },
        { label: "Link", feld_name: "LINK" },
        { label: "Aktiv", feld_name: "AKTIV" },
        { label: "Art", feld_name: "AUS_ART" },
        { label: "Von", feld_name: "AUS_VON" },
        { label: "Bis", feld_name: "AUS_BIS" },
      ],
      rows: [
        [
          "XXVII",
          "COFAG-Untersuchungsausschuss eingesetzt am 15.12.2023 - beendet am 03.07.2024",
          "/ausschuss/XXVII/A-USA/4/00906",
          "N",
          "USA",
          "2023-12-15T00:00:00",
          "2024-10-23T00:00:00",
        ],
        [
          "XXVIII",
          "Pilnacek-Untersuchungsausschuss eingesetzt am 22.10.2025",
          "/ausschuss/XXVIII/A-USA/2/00944",
          "J",
          "USA",
          "2025-10-22T00:00:00",
          null,
        ],
        [
          "XXVIII",
          "Budgetausschuss",
          "/ausschuss/XXVIII/A-BU/1/00900",
          "J",
          "A",
          null,
          null,
        ],
      ],
    }),
  );
  assert.deepEqual(
    committees.map((entry) => [
      entry.name,
      entry.active,
      entry.established,
      entry.ended,
    ]),
    [
      ["COFAG-Untersuchungsausschuss", false, "2023-12-15", "2024-07-03"],
      ["Pilnacek-Untersuchungsausschuss", true, "2025-10-22", undefined],
    ],
  );
  assert.deepEqual(
    matchInvestigativeCommittees(
      committees,
      "Pilnacek-Untersuchungsausschuss",
    ).map((entry) => entry.name),
    ["Pilnacek-Untersuchungsausschuss"],
  );
  assert.deepEqual(
    matchInvestigativeCommittees(committees, "cofag u-ausschuss").map(
      (entry) => entry.name,
    ),
    ["COFAG-Untersuchungsausschuss"],
  );
});

test("investigation page extractor reads hearings, sittings, reports, and press releases", () => {
  const page = extractInvestigationPage(
    {
      content: {
        title: "COFAG-Untersuchungsausschuss",
        zitation: "4/A-USA",
        description:
          "Untersuchungsausschuss betreffend Zwei-Klassen-Verwaltung <br><br>eingesetzt am 15. Dezember 2023",
        aus_von: "2023-12-15T00:00:00",
        names: [{ funktext: "Vorsitzender", name: "Mag. Wolfgang Sobotka" }],
        phase: [
          {
            stages: [
              {
                date: "01.07.2024",
                sitzung_id: 17,
                text: "17. Sitzung",
                text_postfix: [
                  {
                    data: {
                      links: [
                        {
                          title: "Tagesordnung",
                          documents: [
                            { link: "/dokument/XXVII/A-USA/4/00906/TO_1.html" },
                          ],
                        },
                      ],
                    },
                  },
                ],
              },
              {
                date: "29.05.2024",
                text: "Aussendung der Parlamentskorrespondenz",
              },
            ],
          },
        ],
        reports: [
          {
            heading: "Ausschussberichte",
            entries: [
              {
                datum: "01.07.2024",
                text: "COFAG-Untersuchungsausschuss (6/US)",
                zitation: "2670 d.B.",
                url: "/gegenstand/XXVII/I/2670",
              },
            ],
          },
          {
            heading: "Kommuniqués & Protokolle",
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
        correspondence: [
          {
            title: "Abschlussbericht liegt vor",
            date: "01.07.2024",
            url: "/aktuelles/pk/jahr_2024/pk0762",
          },
        ],
      },
    },
    "/ausschuss/XXVII/A-USA/4/00906",
  );
  assert.equal(
    page.subject,
    "Untersuchungsausschuss betreffend Zwei-Klassen-Verwaltung eingesetzt am 15. Dezember 2023",
  );
  assert.deepEqual(page.officers, [
    { role: "Vorsitzender", name: "Mag. Wolfgang Sobotka" },
  ]);
  assert.deepEqual(page.sittings, [
    {
      number: 17,
      date: "2024-07-01",
      agendaUrl:
        "https://www.parlament.gv.at/dokument/XXVII/A-USA/4/00906/TO_1.html",
    },
  ]);
  assert.deepEqual(page.hearings, [
    {
      person: "René Benko",
      published: "2024-06-04",
      record: "979/KOMM",
      url: "https://www.parlament.gv.at/gegenstand/XXVII/KOMM/979",
    },
  ]);
  assert.equal(page.otherDocuments[0]?.record, "2670 d.B.");
  assert.equal(page.pressReleases[0]?.title, "Abschlussbericht liegt vor");
});

test("expert publication extractor maps list types to sources", () => {
  const publications = extractExpertPublications(
    parseFilterResult({
      count: 3,
      header: [
        { label: "Datum", feld_name: "DATUM" },
        { label: "Kategorie", feld_name: "KATEGORIE_ANZ" },
        { label: "Titel", feld_name: "TITEL" },
        { label: "uri" },
        { label: "Themen", feld_name: "THEMEN" },
        { label: "Typ(Param)", feld_name: "TYP" },
      ],
      rows: [
        [
          "15.10.2026",
          "Analysen zu Gesetzen",
          "Budgetmaßnahmengesetz 2026",
          "/fachinfos/budgetdienst/Budgetmassnahmengesetz-2026",
          '["Budget und Finanzen"]',
          "budget",
        ],
        [
          "16.10.2026",
          "Rechtsmonitorings",
          "Klimagesetz (ME)",
          "/fachinfos/rlw/rechtsmonitorings/Klimagesetz-ME",
          null,
          "rechtsmonitoring",
        ],
        [
          "01.10.2026",
          "Blick ins Archiv",
          "Tarockkarten",
          "/fachinfos/parlamentsarchiv/x",
          null,
          "archivtipps",
        ],
      ],
    }),
  );
  assert.deepEqual(
    publications.map((entry) => [
      entry.source,
      entry.date,
      entry.category,
      entry.title,
    ]),
    [
      [
        "budget_office",
        "2026-10-15",
        "Analysen zu Gesetzen",
        "Budgetmaßnahmengesetz 2026",
      ],
      [
        "legal_monitoring",
        "2026-10-16",
        "Rechtsmonitorings",
        "Klimagesetz (ME)",
      ],
      ["library_and_archive", "2026-10-01", "Blick ins Archiv", "Tarockkarten"],
    ],
  );
  assert.equal(
    publications[0]?.url,
    "https://www.parlament.gv.at/fachinfos/budgetdienst/Budgetmassnahmengesetz-2026",
  );
  assert.deepEqual(publications[0]?.topics, ["Budget und Finanzen"]);
});

test("audit report extractor separates title and series", () => {
  const [report] = extractAuditReports(
    parseFilterResult({
      count: 1,
      header: [
        { label: "Datum", feld_name: "DATUM" },
        { label: "Nummer", feld_name: "ZITATION" },
        { label: "Betreff", feld_name: "PFAD" },
        { label: "Link", feld_name: "HIS_URL" },
      ],
      rows: [
        [
          "30.10.2026",
          "III-416 d.B.",
          "Bericht des Rechnungshofes betreffend Salzburger Festspielbezirk 2030: Projektvorbereitung – Reihe BUND 2026/35",
          "/gegenstand/XXVIII/III/416",
        ],
      ],
    }),
  );
  assert.deepEqual(report, {
    date: "2026-10-30",
    citation: "III-416 d.B.",
    title: "Salzburger Festspielbezirk 2030: Projektvorbereitung",
    series: "Reihe BUND 2026/35",
    path: "/gegenstand/XXVIII/III/416",
    url: "https://www.parlament.gv.at/gegenstand/XXVIII/III/416",
  });
});

test("a search of an older period does not change the current period", () => {
  assert.equal(
    currentPeriodFrom({ period: "XXVII", date: "2024-09-18" }, "2026-11-04"),
    "XXVIII",
  );
  assert.equal(
    currentPeriodFrom({ period: "XXIX", date: "2029-11-05" }, "2029-11-06"),
    "XXIX",
  );
  assert.equal(currentPeriodFrom(undefined, "2026-11-04"), "XXVIII");
  assert.equal(currentPeriodFrom(undefined, "2018-01-01"), "XXVI");
});

test("a date range selects the legislative periods it overlaps", () => {
  assert.deepEqual(legislativePeriodsBetween("2023-01-01", "2023-12-31"), [
    "XXVII",
  ]);
  assert.deepEqual(legislativePeriodsBetween("2024-06-01", "2024-12-31"), [
    "XXVII",
    "XXVIII",
  ]);
  assert.deepEqual(legislativePeriodsBetween("2019-10-23", "2019-10-23"), [
    "XXVII",
  ]);
  assert.deepEqual(legislativePeriodsBetween("1945-12-18", "1945-12-19"), [
    "IV",
    "V",
  ]);
});

test("president lists read offices, clubs, and terms of both chambers", () => {
  const national = extractNationalCouncilPresidents(
    parseFilterResult({
      count: 2,
      header: [
        { label: "pad_intern" },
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
          "51570",
          "Rosenkranz Walter, Dr.",
          '<span title="Freiheitlicher Parlamentsklub" class="zeigeTooltip">FPÖ</span>',
          "Präsident",
          "20241024",
          null,
          "1PNR",
          "/person/51570",
        ],
        [
          "145",
          "Bures Doris",
          '<span title="SPÖ-Klub">SPÖ</span>',
          "Zweite Präsidentin",
          "20171109",
          "20241023",
          "2PNR",
          "/person/145",
        ],
      ],
    }),
  );
  assert.deepEqual(
    national.map((term) => [
      term.office,
      term.rank,
      term.club,
      term.clubName,
      term.start,
      term.end,
    ]),
    [
      [
        "Präsident",
        1,
        "FPÖ",
        "Freiheitlicher Parlamentsklub",
        "2024-10-24",
        undefined,
      ],
      ["Zweite Präsidentin", 2, "SPÖ", "SPÖ-Klub", "2017-11-09", "2024-10-23"],
    ],
  );
  assert.deepEqual(
    termsAt(national, "2020-01-01").map((term) => term.name),
    ["Bures Doris"],
  );

  const federal = extractFederalCouncilPresidents(
    parseFilterResult({
      count: 2,
      header: [
        { label: "Name", feld_name: "name" },
        { label: "biografieLink" },
        { label: "Funktion" },
        { label: "Amtszeit", feld_name: "amtszeit" },
        { label: "Fraktion", feld_name: "fraktion" },
        { label: "fraktionscode", feld_name: "fraktionscode" },
        { label: "Bundesland", feld_name: "bundesland" },
        { label: "funktionstyp_rnr", feld_name: "funktionstyp_rnr" },
      ],
      rows: [
        [
          "Schwarz-Fuchs Christine, Mag.",
          "/person/6534",
          "Präsidentin des Bundesrates",
          "01.07.2026 - ",
          "ÖVP-Fraktion",
          "ÖVP",
          "Vorarlberg",
          "1",
        ],
        [
          "Gassner Johann, Ing.",
          "/person/362",
          "Stellvertretender Vorsitzender des Bundesrates",
          "06.12.1973 - 04.11.1975",
          "ÖVP",
          "ÖVP",
          "Niederösterreich",
          "4",
        ],
      ],
    }),
  );
  assert.deepEqual(
    federal.map((term) => [term.rank, term.state, term.start, term.end]),
    [
      [1, "Vorarlberg", "2026-07-01", undefined],
      [2, "Niederösterreich", "1973-12-06", "1975-11-04"],
    ],
  );
});

test("government summaries name heads, parties, and the end of each government", () => {
  const role = (
    government: string,
    name: string,
    rank: string,
    party: string | undefined,
    governmentStart: string,
    extra: Partial<Record<string, unknown>> = {},
  ) => ({
    personId: name,
    name,
    function:
      rank === "E"
        ? "Betraut mit dem Vorsitz in der einstweiligen Bundesregierung"
        : "Bundesminister",
    ministry: undefined,
    party,
    government,
    start: governmentStart,
    end: undefined,
    url: undefined,
    rank,
    governmentStart,
    current: false,
    ...extra,
  });
  const governments = summarizeGovernments([
    role("Stocker", "Stocker", "A", "ÖVP", "2025-03-03", { current: true }),
    role("Stocker", "Marterbauer", "C", "SPÖ", "2025-03-03", { current: true }),
    role("Stocker", "Expertin", "C", "OP", "2025-03-03", { current: true }),
    role(
      "Einstweilige Bundesregierung Schallenberg",
      "Schallenberg",
      "E",
      "ÖVP",
      "2025-01-10",
    ),
    role("Kreisky I", "Kreisky", "A", "X", "1970-04-21"),
  ]);
  assert.deepEqual(
    governments.map((entry) => [
      entry.name,
      entry.start,
      entry.end,
      entry.heads,
      entry.current,
    ]),
    [
      ["Kreisky I", "1970-04-21", "2025-01-10", ["Kreisky"], false],
      [
        "Einstweilige Bundesregierung Schallenberg",
        "2025-01-10",
        "2025-03-03",
        ["Schallenberg"],
        false,
      ],
      ["Stocker", "2025-03-03", undefined, ["Stocker"], true],
    ],
  );
  assert.deepEqual(governments[2]?.parties, [
    { party: "ÖVP", members: 1 },
    { party: "parteilos", members: 1 },
    { party: "SPÖ", members: 1 },
  ]);
  assert.deepEqual(governments[0]?.parties, []);
  assert.equal(
    governmentAt(governments, "2025-02-01")?.name,
    "Einstweilige Bundesregierung Schallenberg",
  );
  assert.equal(governmentAt(governments, "2025-03-03")?.name, "Stocker");
  assert.equal(javaDate("Mon Mar 03 01:00:00 CET 2025"), "2025-03-03");
  assert.equal(javaDate("Wed Oct 30 01:00:00 CET 1918"), "1918-10-30");
  assert.equal(javaDate("03.03.2025"), undefined);
});

test("legislative periods come from the first and last sitting of each period", () => {
  const periods = extractLegislativePeriods(
    parseFilterResult({
      count: 4,
      header: [
        { label: "gp_code", feld_name: "GP_CODE" },
        { label: "datum2", feld_name: "DATUM" },
      ],
      rows: [
        ["XXVIII", "2026-10-15T00:00:00"],
        ["XXVII", "2019-10-23T00:00:00"],
        ["XXVIII", "2024-10-24T00:00:00"],
        ["XXVII", "2024-09-18T00:00:00"],
      ],
    }),
  );
  assert.deepEqual(periods, [
    {
      period: "XXVII",
      firstSitting: "2019-10-23",
      lastSitting: "2024-09-18",
      sittings: 2,
    },
    {
      period: "XXVIII",
      firstSitting: "2024-10-24",
      lastSitting: "2026-10-15",
      sittings: 2,
    },
  ]);
});

test("sitting times leave out interruptions and count the sitting days", () => {
  const progress = (entries: Array<[string, string | null, string]>) => ({
    content: [
      {
        progress: entries.map(([time, ts, text]) => ({ time, ts, text })),
      },
    ],
  });
  assert.deepEqual(
    extractSittingTimes(
      progress([
        ["14:36:31", "08-07-2026 14:36:31", "Sitzungsbeginn"],
        ["23:11:44", "08-07-2026 23:11:44", "Präsidium"],
        ["23:12:00", "08-07-2026 23:12:00", "Sitzungsunterbrechung"],
        ["09:05:11", "09-07-2026 09:05:11", "Fortsetzung der Sitzung"],
        ["14:59:00", "09-07-2026 14:59:00", "Sitzungsunterbrechung"],
        ["15:00:00", "09-07-2026 15:00:00", "Dringlicher Antrag"],
        ["16:37:33", "09-07-2026 16:37:33", "Sitzungsende"],
      ]),
    ),
    // 14:36–23:12 and 09:05–14:59 and 15:00–16:37.
    {
      begin: "14:36",
      end: "16:37",
      minutes: 516 + 354 + 97,
      days: 2,
      endOfDay: 997,
    },
  );
  assert.deepEqual(
    extractSittingTimes(
      progress([
        ["09:05:00", null, "Sitzungsbeginn"],
        ["23:50:00", null, "TOP 9"],
        ["02:05:00", null, "Sitzungsende"],
      ]),
    ),
    {
      begin: "09:05",
      end: "02:05",
      minutes: 17 * 60,
      days: 1,
      endOfDay: 26 * 60 + 5,
    },
  );
  assert.deepEqual(
    extractSittingTimes(
      progress([
        ["09:06:00", null, "Sitzungsbeginn"],
        ["21:00:00", null, "TOP 7"],
        ["09:05:00", null, "Fortsetzung der Sitzung (27. Mai 2020)"],
        ["09:17:00", null, "Sitzungsende"],
      ]),
    ),
    { begin: "09:06", end: "09:17", minutes: 714 + 12, days: 2, endOfDay: 557 },
  );
  assert.deepEqual(extractSittingTimes({ content: [] }), {
    begin: undefined,
    end: undefined,
    minutes: undefined,
    days: 1,
    endOfDay: undefined,
  });
});

test("spokespersons keep the areas that the clubs report", () => {
  const [person] = extractSpokespersons(
    parseFilterResult({
      count: 1,
      header: [
        { label: "Bereich" },
        { label: "Klub", feld_name: "KLUB" },
        { label: "Name" },
        { label: "Biografieseite" },
        { label: "Code", feld_name: "CODE" },
        { label: "Bereich_JsonArray", feld_name: "BEREICH" },
      ],
      rows: [
        [
          "FPÖ - Religionspolitischer Sprecher; Stv. Bildung",
          "FPÖ",
          "Schandor Christian, Dipl.-Ing.",
          "/person/1971",
          "BS",
          '["Religionspolitischer Sprecher","Stv. Bildung"]',
        ],
      ],
    }),
  );
  assert.deepEqual(person, {
    club: "FPÖ",
    name: "Schandor Christian, Dipl.-Ing.",
    areas: ["Religionspolitischer Sprecher", "Stv. Bildung"],
    personId: "1971",
    url: "https://www.parlament.gv.at/person/1971",
  });
});

test("HTML entities are decoded once, also named German entities", () => {
  assert.equal(
    decodeHtmlEntities(
      "Aussch&uuml;sse &bdquo;Fristsetzung&ldquo; &#8211; &#x20AC; &sect;&nbsp;9",
    ),
    "Ausschüsse „Fristsetzung“ – € § 9",
  );
  assert.equal(decodeHtmlEntities("&amp;ouml; bleibt"), "&ouml; bleibt");
  assert.equal(decodeHtmlEntities("&unbekannt; bleibt"), "&unbekannt; bleibt");
  assert.equal(
    decodeHtmlEntities("&constructor; &toString; &amp;"),
    "&constructor; &toString; &",
  );
});

test("inquiries answered by the President link to the ABPR record", () => {
  const [inquiry] = extractInquiries(
    parseFilterResult({
      count: 1,
      header: [
        { label: "Datum", feld_name: "DATUM" },
        { label: "Titel", feld_name: "PFAD" },
        { label: "Zitation", feld_name: "ZITATION" },
        { label: "Status", feld_name: "STATUS" },
        { label: "GP", feld_name: "GP_CODE" },
      ],
      rows: [
        [
          "10.07.2026",
          "Dinghofer-Symposium - beantwortet durch 26/ABPR (GRÜNE)",
          "26/JPR",
          "5",
          "XXVIII",
        ],
      ],
    }),
  );
  assert.equal(inquiry?.title, "Dinghofer-Symposium");
  assert.equal(inquiry?.answer, "26/ABPR");
  assert.equal(
    inquiry?.answerUrl,
    "https://www.parlament.gv.at/gegenstand/XXVIII/ABPR/26",
  );
});

test("debate titles prefer exact titles and whole words", () => {
  const titles = [
    "Aktuelle Stunde",
    "Aktuelle Europastunde",
    "TOP 1-2 Entlastung des Strafvollzugs",
    "TOP 3 Strafrechtlicher Schutz",
  ];
  assert.deepEqual(matchNames(titles, "aktuelle stunde"), ["Aktuelle Stunde"]);
  assert.deepEqual(matchNames(titles, "Stunde"), ["Aktuelle Stunde"]);
  assert.deepEqual(matchNames(titles, "Strafvollzug"), [
    "TOP 1-2 Entlastung des Strafvollzugs",
  ]);
  assert.deepEqual(matchNames(titles, "Budget"), []);
});

test("procedural turns and the chair do not count as speeches", () => {
  const turns = extractTimeline({
    content: {
      mediumdata: {
        debatten: [
          {
            content: "Sitzungsunterbrechung",
            redner: [
              {
                name: "Walter Rosenkranz",
                time: "2026-10-14T14:59:00",
                ts: 100,
              },
            ],
          },
          {
            content: "TOP 1 Strafvollzug",
            redner: [
              {
                name: "Berichterstatter Thomas Schmid",
                time: "2026-10-14T15:00:00",
                ts: 160,
              },
              {
                name: "Wortmeldung zur Geschäftsbehandlung",
                time: "2026-10-14T15:01:00",
                ts: 220,
              },
              { name: "Ordnungsruf", time: "2026-10-14T15:02:00", ts: 280 },
              { name: "Anna Sporrer", time: "2026-10-14T15:03:00", ts: 340 },
              {
                name: "Walter Rosenkranz",
                time: "2026-10-14T15:10:00",
                ts: 760,
              },
            ],
          },
        ],
      },
    },
  });
  assert.deepEqual(
    turns.map((turn) => [turn.speaker, turn.kind]),
    [
      ["Walter Rosenkranz", "chair"],
      ["Berichterstatter Thomas Schmid", "procedure"],
      ["Wortmeldung zur Geschäftsbehandlung", "procedure"],
      ["Ordnungsruf", "procedure"],
      ["Anna Sporrer", "speech"],
      // In a debate, a turn under a person's name is a speech, for example of a minister.
      ["Walter Rosenkranz", "speech"],
    ],
  );
});

test("an optional part turns a failure into a warning", async () => {
  const warnings: string[] = [];
  assert.equal(await optionalPart(Promise.resolve(3), 0, "Count", warnings), 3);
  assert.deepEqual(
    await optionalPart(
      Promise.reject(new Error("HTTP 500")),
      [],
      "Press releases",
      warnings,
    ),
    [],
  );
  assert.deepEqual(warnings, ["Press releases: HTTP 500"]);
});

test("sittings on the same day have a fixed order", () => {
  const targets = [
    sessionTarget("/gegenstand/XXVIII/NRSITZ/89", "2026-07-08"),
    sessionTarget("/gegenstand/BR/BRSITZ/980", "2026-07-08"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/91", "2026-07-08"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/92", "2026-07-09"),
    sessionTarget("/gegenstand/XXVIII/NRSITZ/90", "2026-07-08"),
  ].filter((target) => target !== undefined);
  assert.deepEqual(
    targets.sort(compareSessionTargets).map((target) => target.citation),
    ["92/NRSITZ", "91/NRSITZ", "90/NRSITZ", "89/NRSITZ", "980/BRSITZ"],
  );
});

test("government names match exact names before parts of words", () => {
  const names = [
    "Kurz I",
    "Kurz II",
    "Vranitzky IV",
    "Vranitzky V",
    "Dollfuß II - Schuschnigg I",
    "Schuschnigg II",
    "Schallenberg",
    "Einstweilige Bundesregierung Schallenberg",
  ];
  assert.deepEqual(matchNames(names, "Kurz I"), ["Kurz I"]);
  assert.deepEqual(matchNames(names, "kurz"), ["Kurz I", "Kurz II"]);
  assert.deepEqual(matchNames(names, "Vranitzky V"), ["Vranitzky V"]);
  assert.deepEqual(matchNames(names, "Schuschnigg I"), [
    "Dollfuß II - Schuschnigg I",
  ]);
  assert.deepEqual(matchNames(names, "Schallenberg"), ["Schallenberg"]);
  assert.deepEqual(matchNames(names, "Vranitz"), [
    "Vranitzky IV",
    "Vranitzky V",
  ]);
});

test("a government ends with its last role when no government follows at once", () => {
  const role = (
    government: string,
    name: string,
    start: string,
    end: string,
    governmentStart: string,
  ) => ({
    personId: name,
    name,
    function: "Bundesminister",
    ministry: undefined,
    party: undefined,
    government,
    start,
    end,
    url: undefined,
    rank: "C",
    governmentStart,
    current: false,
  });
  const governments = summarizeGovernments([
    role("Schuschnigg IV", "A", "1938-02-16", "1938-03-11", "1938-02-16"),
    role("Schuschnigg IV", "B", "1938-02-16", "1938-03-11", "1938-02-16"),
    role("Renner IV", "C", "1945-04-27", "1945-12-20", "1945-04-27"),
    // A minister who stays belongs to the first government of the term.
    role("Figl I", "D", "1945-12-20", "1953-04-02", "1945-12-20"),
    role("Figl II", "E", "1949-11-08", "1953-04-02", "1949-11-08"),
  ]);
  assert.deepEqual(
    governments.map((entry) => [entry.name, entry.end]),
    [
      ["Schuschnigg IV", "1938-03-11"],
      ["Renner IV", "1945-12-20"],
      ["Figl I", "1949-11-08"],
      ["Figl II", "1953-04-02"],
    ],
  );
  assert.equal(governmentAt(governments, "1940-06-01"), undefined);
  assert.equal(governmentAt(governments, "1938-03-11")?.name, "Schuschnigg IV");
  assert.equal(governmentAt(governments, "1945-12-20")?.name, "Figl I");
});

test("calendar dates reject impossible days", () => {
  assert.equal(isCalendarDate("2024-02-29"), true);
  assert.equal(isCalendarDate("2025-02-29"), false);
  assert.equal(isCalendarDate("2025-13-01"), false);
  assert.equal(isCalendarDate("2025-1-01"), false);
});

test("retry delays follow Retry-After and grow without it", () => {
  configureRequestRetries({});
  try {
    const half = () => 0.5;
    assert.equal(retryDelayMs(1, "2"), 2000);
    assert.equal(
      retryDelayMs(
        1,
        "Wed, 21 Oct 2026 07:28:05 GMT",
        half,
        Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"),
      ),
      5000,
    );
    // A wait beyond ten seconds makes the request fail at once.
    assert.equal(retryDelayMs(1, "60"), undefined);
    assert.equal(retryDelayMs(1, null, half), 500);
    assert.equal(retryDelayMs(2, null, half), 1500);
    assert.equal(
      retryDelayMs(1, null, () => 0),
      400,
    );
    assert.equal(retryDelayMs(3, null, half), undefined);
  } finally {
    configureRequestRetries({ baseDelayMs: 0 });
  }
});

test("only failed connections count as transient network errors", () => {
  const coded = (code: string) =>
    Object.assign(new Error(code), { code }) as Error;
  assert.equal(
    isTransientNetworkError(
      new TypeError("fetch failed", { cause: coded("ECONNRESET") }),
    ),
    true,
  );
  assert.equal(
    isTransientNetworkError(
      new TypeError("fetch failed", {
        cause: new AggregateError([coded("ECONNREFUSED")]),
      }),
    ),
    true,
  );
  assert.equal(
    isTransientNetworkError(
      new TypeError("fetch failed", { cause: coded("ENOTFOUND") }),
    ),
    false,
  );
  assert.equal(
    isTransientNetworkError(new DOMException("Timeout", "TimeoutError")),
    false,
  );
  assert.equal(isTransientNetworkError(new TypeError("Invalid URL")), false);
});

test("the table view renders the Markdown of the tools safely", () => {
  const render = createMarkdownRenderer();
  const html = render(
    [
      "### Stellungnahmen: Klimagesetz <b>",
      "",
      "Quelle: https://www.parlament.gv.at/gegenstand/XXVIII/ME/137 (Stand 22.12.2026)",
      "",
      "| Nr. | Absender | Stimmen |",
      "|---|---|---:|",
      "| 1/SN | [Rittler, Paul \\| Wien \\[Gemeinde\\]](https://www.parlament.gv.at/a/) | 1.234 |",
      "| 2/SN | <script>alert(1)</script> | [x](javascript:alert(1)) |",
      "",
      "- **Stand:** offen",
    ].join("\n"),
  );
  assert.match(html, /^<h3>Stellungnahmen: Klimagesetz &lt;b&gt;<\/h3>/u);
  assert.match(
    html,
    /Quelle: <a href="https:\/\/www\.parlament\.gv\.at\/gegenstand\/XXVIII\/ME\/137" title="https:[^"]+" [^>]*>gegenstand\/XXVIII\/ME\/137<\/a> \(Stand/u,
  );
  assert.match(
    html,
    /<td><a href="https:\/\/www\.parlament\.gv\.at\/a\/" [^>]*>Rittler, Paul \| Wien \[Gemeinde\]<\/a><\/td><td class="right">1\.234<\/td>/u,
  );
  assert.match(html, /<td>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/td>/u);
  assert.doesNotMatch(html, /href="javascript/u);
  assert.match(html, /<ul><li><strong>Stand:<\/strong> offen<\/li><\/ul>$/u);
});

test("the view script compiles with and without development helpers", () => {
  const html = tableViewHtml("9.9.9");
  const script = /<script>([\s\S]*)<\/script>/u.exec(html)?.[1] ?? "";
  assert.ok(script.includes("ui/initialize"));
  // Compiles only; running it needs a browser.
  assert.doesNotThrow(() => new vm.Script(script));
  const factory = vm.runInNewContext(
    `var __name = function (target) { return target; }; (${createMarkdownRenderer.toString()})`,
  ) as typeof createMarkdownRenderer;
  assert.equal(factory()("| a |\n|---|\n| b |").includes("<td>b</td>"), true);
});

test("long tables reach the model without links", () => {
  const rows = Array.from(
    { length: 31 },
    (_value, index) =>
      `| ${index + 1}/SN | [Absender ${index + 1}](https://www.parlament.gv.at/s/${index}/) | https://www.parlament.gv.at/d/${index}.pdf |`,
  );
  const markdown = ["| Nr. | Absender | Link |", "|---|---|---|", ...rows].join(
    "\n",
  );
  assert.equal(markdownTableRows(markdown), 31);
  assert.equal(
    withoutLinks("[A \\[x\\]](https://a.at/b_(c)) und https://a.at/x |"),
    "A \\[x\\] und  |",
  );
  const result = toAppViewResult({
    content: [
      {
        type: "text",
        text: JSON.stringify({ total: 31, displayMarkdown: markdown }),
      },
    ],
  });
  const payload = JSON.parse(
    (result.content[0] as { text: string }).text,
  ) as Record<string, unknown>;
  assert.equal(payload.total, 31);
  assert.match(String(payload.appView), /This copy has no links/u);
  assert.doesNotMatch(String(payload.markdownShownInApp), /https:/u);
  assert.match(
    String(payload.markdownShownInApp),
    /\| 31\/SN \| Absender 31 \|/u,
  );
  assert.match(
    (result._meta?.["io.github.austrolink/table-view"] as { markdown: string })
      .markdown,
    /\/s\/30\//u,
  );
  const error = {
    content: [{ type: "text" as const, text: "{}" }],
    isError: true,
  };
  assert.equal(toAppViewResult(error), error);
  const plain = { content: [{ type: "text" as const, text: '{"total":1}' }] };
  assert.equal(toAppViewResult(plain), plain);
});

/** A fetch that answers when the test releases it, or fails when aborted. */
function heldFetch(body: string) {
  const state = {
    calls: 0,
    signals: [] as Array<AbortSignal | undefined>,
    release: () => undefined as void,
  };
  let releaseAll: (() => void) | undefined;
  const released = new Promise<void>((resolve) => {
    releaseAll = resolve;
  });
  state.release = () => releaseAll?.();
  const fetch = async (_input: unknown, init?: RequestInit) => {
    state.calls += 1;
    const signal = init?.signal ?? undefined;
    state.signals.push(signal);
    await new Promise<void>((resolve, reject) => {
      void released.then(resolve);
      signal?.addEventListener("abort", () => {
        reject(signal.reason as Error);
      });
    });
    return new Response(body, {
      headers: { "Content-Type": "application/json" },
    });
  };
  return { state, fetch: fetch as typeof globalThis.fetch };
}

test("a cancelled caller does not fail others that wait for the same request", async () => {
  const originalFetch = globalThis.fetch;
  const held = heldFetch('{"content":{}}');
  globalThis.fetch = held.fetch;
  try {
    const first = new AbortController();
    const second = new AbortController();
    const load = (signal: AbortSignal) =>
      runWithToolContext({ signal, progress: undefined }, () =>
        getJsonRecord("/gegenstand/XXVIII/I/1"),
      );
    const firstCall = load(first.signal);
    const secondCall = load(second.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The MCP SDK aborts with the text of the client's reason.
    first.abort("AbortError: This operation was aborted");
    await assert.rejects(firstCall, { name: "AbortError" });
    held.state.release();
    assert.deepEqual(await secondCall, { content: {} });
    assert.equal(held.state.calls, 1);
    assert.equal(held.state.signals[0]?.aborted, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a shared request stops when all its callers cancel", async () => {
  const originalFetch = globalThis.fetch;
  const held = heldFetch('{"content":{}}');
  globalThis.fetch = held.fetch;
  try {
    const callers = [new AbortController(), new AbortController()];
    const calls = callers.map((controller) =>
      runWithToolContext(
        { signal: controller.signal, progress: undefined },
        () => getJsonRecord("/gegenstand/XXVIII/I/2"),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    for (const controller of callers) controller.abort("cancelled");
    for (const call of calls)
      await assert.rejects(call, { name: "AbortError" });
    assert.equal(held.state.signals[0]?.aborted, true);
    // A later call starts a new request.
    const later = getJsonRecord("/gegenstand/XXVIII/I/2");
    held.state.release();
    assert.deepEqual(await later, { content: {} });
    assert.equal(held.state.calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("callers with a larger size limit do not share a smaller request", async () => {
  const originalFetch = globalThis.fetch;
  const held = heldFetch("x".repeat(3000));
  globalThis.fetch = held.fetch;
  try {
    const path = "/dokument/XXVIII/NRSITZ/90/large.html";
    const small = getOfficialHtml(path, 2000);
    const large = getOfficialHtml(path, 8000);
    await new Promise((resolve) => setTimeout(resolve, 10));
    held.state.release();
    await assert.rejects(small, /exceeds the 2000-byte limit/u);
    assert.equal((await large).length, 3000);
    assert.equal(held.state.calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mapWithConcurrency starts no new items after a failure", async () => {
  let started = 0;
  await assert.rejects(
    mapWithConcurrency(
      Array.from({ length: 40 }, (_value, index) => index),
      8,
      async (index) => {
        started += 1;
        if (index === 3) {
          await Promise.resolve();
          throw new Error("item 3 failed");
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        return index;
      },
    ),
    /item 3 failed/u,
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(started, 8);
});

test("speech passages end before the presiding officer and skip the heading", () => {
  const html =
    "<html><body><p class=randnummer id=15>RN/15</p><p class=_RB>10.12</p>" +
    "<p>Abgeordneter Thomas Spalt (FPÖ): Danke, Herr Präsident! " +
    "(Beifall bei der FPÖ. – Abg. Wöginger [ÖVP]: Das passt – euch nicht! – Heiterkeit.) Danke.</p>" +
    "<p class=_RE>10.16</p><p>Präsident Dr. Walter Rosenkranz: Als Nächste zu Wort gemeldet: " +
    "Frau Abgeordnete Reiter.</p><p class=autorisierungsstatus>Die angezeigte Rede ist noch nicht autorisiert.</p>" +
    "</body></html>";
  const speech = createTranscriptPassageReader(html, { speechOnly: true })(
    "15",
  );
  assert.equal(
    speech,
    "Danke, Herr Präsident! (Beifall bei der FPÖ. – Abg. Wöginger [ÖVP]: Das passt – euch nicht! – Heiterkeit.) Danke.",
  );
  assert.equal(
    excludeAttributedInterjections(speech),
    "Danke, Herr Präsident! (Beifall bei der FPÖ. – Heiterkeit.) Danke.",
  );
  assert.match(
    createTranscriptPassageReader(html)("15"),
    /Als Nächste zu Wort gemeldet/u,
  );
  assert.equal(extractTranscriptPersonMention(speech, "Reiter"), undefined);
});

test("an anchor at the end of a section reads the speech in the next section", () => {
  const html =
    "<div class=WordSection5><p>Präsidentin Doris Bures: Als Erster zu Wort gemeldet ist Herr Klubobmann Lugar. – Bitte.</p>" +
    '<p class=RB><a name="RU_163806"><span style="display:none">&nbsp;</span></a></p></div>' +
    "<div class=WordSection6><p class=RB>9.07</p>" +
    "<p class=StandardRB>Abgeordneter Ing. Robert Lugar (STRONACH): Frau Präsidentin! Hohes Haus!</p>" +
    "<p class=StandardRE>Das muss aufhören. (Beifall beim Team Stronach.)</p><p class=RE>9.17</p></div>" +
    "<div class=WordSection7><p>Präsidentin Doris Bures: Zu Wort gemeldet ist Frau Staatssekretärin Duzdar.</p></div>";
  assert.equal(
    createTranscriptPassageReader(html)("RU_163806"),
    "9.07 Abgeordneter Ing. Robert Lugar (STRONACH): Frau Präsidentin! Hohes Haus! Das muss aufhören. (Beifall beim Team Stronach.) 9.17",
  );
  assert.equal(
    createTranscriptPassageReader(html, { speechOnly: true })("RU_163806"),
    "Frau Präsidentin! Hohes Haus! Das muss aufhören. (Beifall beim Team Stronach.)",
  );
});

test("person mentions match the case and all words of the surname", () => {
  assert.equal(
    extractTranscriptPersonMention(
      "Die schwarz-blaue Regierung, schwarz auf weiß.",
      "Schwarz",
    ),
    undefined,
  );
  assert.equal(
    extractTranscriptPersonMention(
      "Frau Abgeordnete von Künsberg Sarre hat recht, Frau von  Künsberg!",
      "von Künsberg",
    )?.occurrences,
    2,
  );
});

test("directory surnames keep their particles", () => {
  assert.equal(directorySurname("Rosenkranz Walter, Dr."), "Rosenkranz");
  assert.equal(
    directorySurname("von Künsberg Sarre Martina, Mag."),
    "von Künsberg",
  );
  assert.equal(
    directorySurname("Van der Bellen Alexander, Dr."),
    "Van der Bellen",
  );
  assert.equal(
    directorySurname("Pracher-Hilander Katayun"),
    "Pracher-Hilander",
  );
  assert.equal(directorySurname("von"), undefined);
});

test("decision outcomes include treaties, a result on the next line, and failed motions", () => {
  assert.equal(
    parseDecisionStage(
      "101. Sitzung des Nationalrates: Genehmigung<br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
    ).outcome,
    "accepted",
  );
  const nextLine = parseDecisionStage(
    "Entschließung 27/AEA<br><b>angenommen</b><br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
  );
  assert.equal(nextLine.decision, "Entschließung 27/AEA angenommen");
  assert.equal(nextLine.outcome, "accepted");
  const failed = extractLawRecord(
    {
      content: {
        zitation: "502/A(E)",
        gp_code: "XXVIII",
        stages: [
          {
            date: "14.10.2026",
            text: "101. Sitzung des Nationalrates: Antrag, den ablehnenden Ausschussbericht zur Kenntnis zu nehmen: angenommen<br>Dafür: ÖVP, SPÖ, dagegen: FPÖ",
          },
        ],
      },
    },
    "/gegenstand/XXVIII/A/502",
  );
  assert.equal(
    failed.steps.find((step) => step.kind === "decision")?.outcome,
    "rejected",
  );
});

test("speeches from the government bench count without a club", () => {
  const record = {
    content: {
      stages: [
        {
          reden: {
            data: {
              rows: [
                [
                  '<a href="/person/1">BM Mag. Norbert Totschnig, MSc (V)</a>',
                  "Regierungsbank",
                  [
                    {
                      title:
                        "10:31:56 - Norbert Totschnig, Bundesminister - TOP 1",
                    },
                  ],
                ],
                [
                  '<a href="/person/2">BK Mag. Christian Kern (S)</a>',
                  "Wortmeldung",
                  [{ title: "Seite 77 des Stenographischen Protokolls" }],
                ],
                [
                  '<a href="/person/3">Thomas Spalt (F)</a>',
                  "Pro",
                  [{ title: "10:12:30 - Thomas Spalt (FPÖ) - TOP 1" }],
                ],
              ],
            },
          },
        },
      ],
    },
  };
  assert.deepEqual(
    extractSessionSpeechIdentities(record).map((speech) => [
      speech.personId,
      speech.club,
      speech.government,
    ]),
    [
      ["1", undefined, true],
      ["2", undefined, true],
      ["3", "FPÖ", false],
    ],
  );
});

test("other contributions match the linked person and whole name words", () => {
  const record = {
    content: [
      {
        zitation: "110/NRSITZ",
        stages: [
          {
            date: "10.12.2026",
            text: 'Ordnungsruf erteilt an den Abgeordneten <a href="/person/87001">David Stögmüller</a> (1153/GO)',
            fsth: [{ title: "22:06:38 - Ordnungsruf - TOP 27-29 (RN/212)" }],
          },
          {
            date: "10.12.2026",
            text: "Wortmeldung des Abgeordneten Hammerl Lukas zur Geschäftsbehandlung",
            fsth: [{ title: "22:10:00 - Lukas Hammerl (RN/215)" }],
          },
        ],
      },
    ],
  };
  const url = "https://www.parlament.gv.at/gegenstand/XXVIII/NRSITZ/110";
  assert.equal(
    extractSessionOtherContributions(
      record,
      { personId: "87001", officialName: "Stögmüller David, Mag." },
      url,
    ).length,
    1,
  );
  assert.equal(
    extractSessionOtherContributions(
      record,
      { personId: "65219", officialName: "Hammer Lukas, Mag." },
      url,
    ).length,
    0,
  );
});
