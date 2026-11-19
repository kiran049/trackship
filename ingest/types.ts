// Shared types for the ingestion pipeline and the frontend.

export const CATEGORIES = ['Software', 'AI/ML/Data', 'Quant', 'Hardware', 'Product', 'Other'] as const;
export type Category = (typeof CATEGORIES)[number];

export type WorkMode = 'remote' | 'hybrid' | 'onsite' | 'unknown';
export type Region = 'US' | 'Canada' | 'Remote' | 'Other';
export type Status = 'open' | 'closed';

/**
 * What a Source plugin emits. Sources should fill in as much as they know;
 * anything missing is inferred during normalization (category from the title,
 * terms from the title, work mode from locations, ...).
 */
export interface RawListing {
  /** Unique and stable within the source (e.g. Simplify UUID, Discord message id). */
  externalId: string;
  company: string;
  title: string;
  locations: string[];
  /** Application URL. May be null for Discord messages without a link. */
  url: string | null;
  /** Link to the listing *in the source* (Discord message, Simplify page, ATS posting). */
  sourceUrl: string;
  status: Status;
  /** ISO timestamp. */
  datePosted?: string | null;
  /** ISO timestamp of when the source says it closed (if known). */
  closedAt?: string | null;
  terms?: string[];
  category?: Category;
  workMode?: WorkMode;
  sponsorship?: string;
  degrees?: string[];
  /** Set by tolerant parsers when structured extraction failed. */
  parseFailed?: boolean;
  /** Original text, kept when parsing failed so nothing is lost. */
  raw?: string;
}

export interface SourceContext {
  env: Record<string, string | undefined>;
  /** Persistent per-source scratch space (cursors, caches). Mutate freely. */
  state: Record<string, unknown>;
  log: (...args: unknown[]) => void;
  fetch: typeof fetch;
  now: Date;
}

export interface FetchResult {
  listings: RawListing[];
  /**
   * For snapshot sources: externalId prefixes whose fetch failed this run.
   * Previously-seen entries under these prefixes are kept as-is instead of
   * being marked closed (e.g. one ATS board timing out).
   */
  preservePrefixes?: string[];
}

export interface Source {
  id: string;
  label: string;
  /**
   * snapshot: every run returns the full current set; entries that disappear are closed.
   * incremental: every run returns only new/changed entries; old ones are retained.
   */
  mode: 'snapshot' | 'incremental';
  /** Return true to run, or a string explaining why the source is skipped. */
  enabled(env: SourceContext['env']): true | string;
  /**
   * Optional own schedule, checked on every ingest run after `enabled`. Return
   * true to fetch now, or a string saying when it's next due; stored entries are
   * kept untouched in the meantime.
   */
  due?(env: SourceContext['env'], state: SourceContext['state'], now: Date): true | string;
  fetch(ctx: SourceContext): Promise<FetchResult>;
}

export interface ListingSource {
  id: string;
  label: string;
  url: string;
}

/** The normalized, deduplicated listing shipped to the frontend. */
export interface Listing {
  id: string;
  company: string;
  /** Company website, set only when a real favicon exists for it (see logos.ts). */
  domain?: string;
  /** The favicon is only 16px: show it at native size. */
  logoSmall?: boolean;
  title: string;
  locations: string[];
  regions: Region[];
  workMode: WorkMode;
  /** e.g. ["Summer 2027"]. Empty = unspecified. */
  terms: string[];
  category: Category;
  url: string;
  sources: ListingSource[];
  datePosted: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  status: Status;
  closedAt?: string;
  sponsorship?: string;
  degrees?: string[];
  parseFailed?: boolean;
  raw?: string;
}

export interface SourceRunInfo {
  id: string;
  label: string;
  /** ok = fetched this run; skipped = not configured or not due; error = fetch threw. */
  status: 'ok' | 'skipped' | 'error';
  message?: string;
  count: number;
}

export interface Feed {
  generatedAt: string;
  sources: SourceRunInfo[];
  listings: Listing[];
}
