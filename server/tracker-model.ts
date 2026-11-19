// The application tracker's row model and its CSV form. Pure, shared by the
// server (storage, upload, download) and the page (types, stage list).

import { parseCsv, toCsv, unescapeCell } from './csv.ts';

export const STAGES = [
  'Waiting',
  'OA',
  'Recruiter screen',
  'Technical',
  'Behavioral',
  'Final round',
  'Offer',
  'Rejected',
  'Withdrawn',
] as const;
export type Stage = (typeof STAGES)[number];

/** Stages that come in numbered rounds ("Technical, round 2"). */
export const ROUND_STAGES: ReadonlySet<Stage> = new Set<Stage>(['Technical', 'Behavioral']);

export interface TrackerRow {
  /** The listing id for rows added from the feed; generated for uploaded rows. */
  id: string;
  company: string;
  role: string;
  location: string;
  url: string;
  status: Stage;
  /** Interview round, only for ROUND_STAGES. */
  round: number | null;
  /** YYYY-MM-DD, or '' */
  applied: string;
  /** YYYY-MM-DD, or '' */
  updated: string;
  notes: string;
}

/**
 * Limits keep the tracker a tracker, not free file storage. A real row is
 * ~300 bytes; these allow a heavy season (1,000 applications) with room to
 * spare, and the store separately caps each user's file (MAX_FILE_BYTES in
 * tracker-store.ts) and all trackers together.
 */
export const MAX_ROWS = 1000;

const COLUMNS: { key: keyof TrackerRow; header: string; aliases: string[] }[] = [
  { key: 'company', header: 'Company', aliases: ['company', 'employer', 'organization', 'organisation', 'companyname'] },
  { key: 'role', header: 'Role', aliases: ['role', 'title', 'position', 'job', 'jobtitle', 'roletitle'] },
  { key: 'location', header: 'Location', aliases: ['location', 'locations', 'city'] },
  { key: 'status', header: 'Status', aliases: ['status', 'stage', 'applicationstatus'] },
  { key: 'round', header: 'Round', aliases: ['round', 'interviewround'] },
  { key: 'applied', header: 'Applied', aliases: ['applied', 'dateapplied', 'appliedon', 'applieddate', 'date'] },
  { key: 'updated', header: 'Updated', aliases: ['updated', 'lastupdated', 'updatedon', 'lastupdate'] },
  { key: 'notes', header: 'Notes', aliases: ['notes', 'note', 'comments', 'comment'] },
  { key: 'url', header: 'URL', aliases: ['url', 'link', 'applylink', 'joburl', 'posting', 'postingurl'] },
  { key: 'id', header: 'ID', aliases: ['id', 'listingid'] },
];

export const LIMITS = { company: 120, role: 200, location: 200, url: 600, notes: 500 } as const;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

/** Map free-form status text ("Technical round 2", "rejected :(", "OA") to a stage and round. */
export function parseStage(text: string): { status: Stage; round: number | null } {
  const t = text.trim().toLowerCase();
  const n = Number(t.match(/\b(\d{1,2})\b/)?.[1]);
  const exact = STAGES.find((s) => s.toLowerCase() === t);
  const status: Stage =
    exact ??
    (/withdr/.test(t) ? 'Withdrawn'
    : /reject|declin|unsuccess|not moving|no longer/.test(t) ? 'Rejected'
    : /offer/.test(t) ? 'Offer'
    : /final|onsite|on-site|super ?day/.test(t) ? 'Final round'
    : /\boa\b|assess|hackerrank|codesignal|online test/.test(t) ? 'OA'
    : /behav/.test(t) ? 'Behavioral'
    : /tech|coding/.test(t) ? 'Technical'
    : /recruit|phone|screen/.test(t) ? 'Recruiter screen'
    : /interview/.test(t) ? 'Technical'
    : 'Waiting');
  return { status, round: ROUND_STAGES.has(status) && n >= 1 ? n : null };
}

/** YYYY-MM-DD between 2000 and 2100, or ''. */
function isoDate(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) return '';
  const s = v.trim().slice(0, 40);
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(t)) return '';
  const iso = new Date(t).toISOString().slice(0, 10);
  return iso >= '2000-01-01' && iso <= '2100-12-31' ? iso : '';
}

// Control characters (incl. tabs and newlines: every field is one line),
// bidi overrides/isolates that make text display differently than it reads,
// and zero-width characters that hide content.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb]/g;

/** Plain one-line text: unsafe characters removed, whitespace collapsed, length capped. */
export function cleanField(v: unknown, max: number): string {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).slice(0, max * 4).replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const str = cleanField;

/** Only http(s) links, so a row can never carry a javascript: URL into an href. Over-long links are dropped, not cut. */
function httpUrl(v: unknown): string {
  const s = str(v, LIMITS.url + 1);
  if (s.length > LIMITS.url) return '';
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? s : '';
  } catch {
    return '';
  }
}

const ID_RE = /^[\w:.-]{1,80}$/;
export const newRowId = () => `r-${Math.random().toString(36).slice(2, 10)}`;

/** Validate and normalize anything that claims to be a row. Returns null if it has neither company nor role. */
export function sanitizeRow(input: Record<string, unknown>): TrackerRow | null {
  const company = str(input.company, LIMITS.company);
  const role = str(input.role, LIMITS.role);
  if (!company && !role) return null;
  const known = STAGES.includes(input.status as Stage);
  const parsed = known ? { status: input.status as Stage, round: null } : parseStage(str(input.status, 100));
  const roundNum = Number(input.round);
  const round = ROUND_STAGES.has(parsed.status)
    ? Number.isInteger(roundNum) && roundNum >= 1 && roundNum <= 20
      ? roundNum
      : (parsed.round ?? 1)
    : null;
  const id = typeof input.id === 'string' && ID_RE.test(input.id) ? input.id : newRowId();
  return {
    id,
    company,
    role,
    location: str(input.location, LIMITS.location),
    url: httpUrl(input.url),
    status: parsed.status,
    round,
    applied: isoDate(input.applied),
    updated: isoDate(input.updated),
    notes: str(input.notes, LIMITS.notes),
  };
}

export function rowsToCsv(rows: TrackerRow[]): string {
  return toCsv([
    COLUMNS.map((c) => c.header),
    ...rows.map((r) => COLUMNS.map((c) => (r[c.key] === null ? '' : String(r[c.key])))),
  ]);
}

export class CsvImportError extends Error {}

/**
 * Read a tracker CSV: ours, or the user's own spreadsheet with recognizable
 * headers (Company/Role/Status/...; extra columns are ignored).
 */
export function csvToRows(text: string): { rows: TrackerRow[]; skipped: number } {
  const table = parseCsv(text);
  if (!table.length) return { rows: [], skipped: 0 };
  const header = table[0]!.map(squash);
  const index = new Map<keyof TrackerRow, number>();
  for (const col of COLUMNS) {
    const i = header.findIndex((h) => col.aliases.includes(h));
    if (i !== -1) index.set(col.key, i);
  }
  if (!index.has('company') && !index.has('role')) {
    throw new CsvImportError('The first row needs column headers, including "Company" or "Role".');
  }
  if (table.length - 1 > MAX_ROWS) throw new CsvImportError(`That file has more than ${MAX_ROWS} rows.`);

  const rows: TrackerRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const line of table.slice(1)) {
    const raw: Record<string, unknown> = {};
    for (const [key, i] of index) raw[key] = unescapeCell(line[i] ?? '');
    const row = sanitizeRow(raw);
    if (!row) {
      skipped++;
      continue;
    }
    if (seen.has(row.id)) row.id = newRowId();
    seen.add(row.id);
    rows.push(row);
  }
  return { rows, skipped };
}
