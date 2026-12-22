import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { withAppView } from "../shared/app-view.js";
import { withToolContext } from "../shared/tool-context.js";
import { registerCountWordOccurrencesTool } from "./count-word-occurrences.js";
import { registerOpenDataTool } from "./open-data.js";
import { registerRankSpeakersTool } from "./rank-speakers.js";
import { registerSpeechesTool } from "./speeches.js";
import { registerPersonMentionsTool } from "./person-mentions.js";
import { registerContributionsTool } from "./contributions.js";
import { registerCallsToOrderTool } from "./calls-to-order.js";
import { registerSessionAgendaTool } from "./session-agenda.js";
import { registerVoteResultsTool } from "./vote-results.js";
import { registerLegislativeProcessTool } from "./legislative-process.js";
import { registerProtocolsTool } from "./protocols.js";
import { registerPeopleTool } from "./people.js";
import { registerRecordTool } from "./record.js";
import { registerWebsiteSearchTool } from "./website-search.js";
import { registerConsultationsTool } from "./consultations.js";
import { registerConsultationStatementsTool } from "./consultation-statements.js";
import { registerCompositionTool } from "./composition.js";
import { registerInquiriesTool } from "./inquiries.js";
import { registerVotesTool } from "./votes.js";
import { registerOverviewTool } from "./overview.js";
import { registerCommitteeTool } from "./committee.js";
import { registerInvestigationsTool } from "./investigations.js";
import { registerExpertInformationTool } from "./expert-information.js";
import { registerHistoryTool } from "./history.js";
import { registerPersonProfileTool } from "./person-profile.js";
import { registerTransparencyTool } from "./transparency.js";
import { registerLawStatusTool } from "./law-status.js";
import { registerParticipationTool } from "./participation.js";
import { registerDebateTool } from "./debate.js";
import { registerSpecialDebatesTool } from "./special-debates.js";
import { registerTermHistoryTool } from "./term-history.js";

/** Tools whose results have a Markdown table in displayMarkdown or displayTable. */
const TABLE_TOOLS: ReadonlySet<string> = new Set([
  "analyze_parliament_debate",
  "get_parliament_committee",
  "get_parliament_composition",
  "get_parliament_consultation_statements",
  "get_parliament_history",
  "get_parliament_investigative_committee",
  "get_parliament_law_status",
  "get_parliament_overview",
  "get_parliament_person_profile",
  "get_parliament_term_history",
  "search_parliament_calls_to_order",
  "search_parliament_expert_information",
  "search_parliament_participation",
  "search_parliament_special_debates",
  "search_parliament_transparency",
  "search_parliament_votes",
]);

export function registerParliamentTools(server: McpServer): void {
  const tools = withAppView(server, withToolContext(server), TABLE_TOOLS);
  registerWebsiteSearchTool(tools);
  registerOverviewTool(tools);
  registerExpertInformationTool(tools);
  registerConsultationsTool(tools);
  registerConsultationStatementsTool(tools);
  registerParticipationTool(tools);
  registerCountWordOccurrencesTool(tools);
  registerOpenDataTool(tools);
  registerRankSpeakersTool(tools);
  registerSpeechesTool(tools);
  registerPersonMentionsTool(tools);
  registerContributionsTool(tools);
  registerCallsToOrderTool(tools);
  registerDebateTool(tools);
  registerSpecialDebatesTool(tools);
  registerTermHistoryTool(tools);
  registerSessionAgendaTool(tools);
  registerVoteResultsTool(tools);
  registerLegislativeProcessTool(tools);
  registerLawStatusTool(tools);
  registerProtocolsTool(tools);
  registerPeopleTool(tools);
  registerPersonProfileTool(tools);
  registerCompositionTool(tools);
  registerHistoryTool(tools);
  registerTransparencyTool(tools);
  registerInquiriesTool(tools);
  registerVotesTool(tools);
  registerCommitteeTool(tools);
  registerInvestigationsTool(tools);
  registerRecordTool(tools);
}
