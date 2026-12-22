export const MAX_PROTOCOL_RESPONSE_BYTES = 8 * 1024 * 1024;

export const MAX_PEOPLE_RESPONSE_BYTES = 2 * 1024 * 1024;

export const MAX_TRANSCRIPT_RESPONSE_BYTES = 8 * 1024 * 1024;

export const MAX_SESSIONS_PER_SEARCH = 100;

export const MAX_CONTRIBUTION_RANGE_DAYS = 3653;

export const MAX_CONTRIBUTION_SESSIONS = 500;

export const MAX_INDEXED_SESSIONS = 2500;

export const SESSION_DETAIL_CONCURRENCY = 8;

export const TRANSCRIPT_CONCURRENCY = 8;

export const MAX_CONTRIBUTION_TRANSCRIPTS = 400;

export const MAX_CALLS_TO_ORDER_WITH_WORDING = 150;

export const DAY_IN_MS = 24 * 60 * 60 * 1000;

export const MAX_TRANSCRIPT_DOCUMENTS = 5000;

export const MAX_COMMITTEE_PAGES_PER_SEARCH = 100;

export const MEDIA_REVIEW_NOTE =
  "Official video URLs are references only: this server does not play or analyze audio/video. " +
  "Transcript text alone cannot verify pronunciation, vocal delivery, gestures, or audience reactions.";

export const START_DATE_TEXT = "Inclusive start date (YYYY-MM-DD).";

export const END_DATE_TEXT = "Inclusive end date (YYYY-MM-DD).";

export const RECORD_PATH_TEXT =
  "Official relative record path from a search result.";

/** A review period ends at most this many days after the draft arrives. */
export const REVIEW_LOOKBACK_DAYS = 180;
