// Tolerant parser: Discord message -> zero or more postings.
//
// Handles, in order of preference:
//   1. Embeds (bot posts): author/title/fields/url, with the company taken from
//      a "# [Company](url)" heading in the message when the embed has no author
//   2. Labeled text: "Company: X", "Role: Y", "Location: Z", "Apply: <url>"
//   3. Several "Company: Role <url>" lines in one message
//   4. Free text: "Company - Role (City) <url>", "Role @ Company", "Company SWE intern apps are open <url>"
//   5. Link only: company/title recovered from the ATS URL
// If structured extraction fails but there is a job-looking URL, the posting is
// kept with `parseFailed: true` and the raw text, rather than dropped.

import { splitLocations } from '../../normalize/location.ts';
import { termsFromText } from '../../normalize/terms.ts';
import { cleanText } from '../../normalize/text.ts';
import { extractUrls, isLikelyJobUrl, parseUrl } from '../../normalize/url.ts';
import type { DiscordEmbed, DiscordMessage } from './types.ts';

export interface ParsedPosting {
  company: string;
  title: string;
  locations: string[];
  url: string | null;
  terms: string[];
  parseFailed: boolean;
  raw?: string;
}

const ROLE_WORDS =
  /\b(intern(ship)?s?|co-?op|engineer(ing)?|developer|swe|sde|scientist|analyst|research(er)?|programmer|apprentice|fellow(ship)?)\b/i;
const ROLE_START =
  /\b(software|swe|sde|engineer\w*|developer|ml|machine|ai|data|backend|back-end|frontend|front-end|full[- ]?stack|mobile|ios|android|quant\w*|research|hardware|firmware|embedded|product|security|infrastructure|platform|cloud|site|systems?|devops|new grad|intern(ship)?|co-?op|summer|fall|winter|spring|20\d\d)\b/i;

const LABELS: Record<'company' | 'title' | 'location' | 'url', RegExp> = {
  company: /^(company|employer|organization|org|firm)$/i,
  title: /^(role|position|title|job|job title|opening|posting)$/i,
  location: /^(locations?|where|office|city|📍)$/i,
  url: /^(apply|link|application|apply here|url|apply link|job link|posting link)$/i,
};

const HEADER_LINE =
  /^(new\b.*\b(postings?|internships?|roles?|jobs?|openings?)\b.*|.*\b(alert|update)s?\b.*|hiring!?|new postings?:?)$/i;

const SHORTENERS = /(^|\.)(bit\.ly|tinyurl\.com|t\.co|lnkd\.in|forms\.gle|ow\.ly|rb\.gy|cutt\.ly|go\.vansh\.nyc|simplify\.jobs)$/i;
const AGGREGATORS = /(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|github\.com|google\.com|ziprecruiter\.com|handshake\.com|joinhandshake\.com|wellfound\.com|ycombinator\.com|notion\.site)$/i;

// ---------------------------------------------------------------- helpers

const titleCase = (s: string) =>
  s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

/** Infer company from well-known ATS URL shapes or the domain. */
export function companyFromUrl(url: string): string | null {
  const u = parseUrl(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const seg = u.pathname.split('/').filter(Boolean);
  if (/greenhouse\.io$|lever\.co$|ashbyhq\.com$|smartrecruiters\.com$|workable\.com$|recruitee\.com$|bamboohr\.com$/.test(host)) {
    if (/greenhouse\.io$/.test(host) && seg[0] === 'embed') {
      const board = u.searchParams.get('for');
      return board ? titleCase(board) : null;
    }
    return seg[0] ? titleCase(decodeURIComponent(seg[0])) : null;
  }
  const wd = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/);
  if (wd) return titleCase(wd[1]!);
  if (SHORTENERS.test(host) || AGGREGATORS.test(host)) return null;
  // careers.acme.com / jobs.acme.co.uk / acme.com
  const parts = host.split('.').filter((p) => !/^(careers?|jobs?|apply|boards?|talent|recruiting|hire|www\d?)$/.test(p));
  const label = parts.length >= 3 && /^(co|com|ac|org)$/.test(parts.at(-2)!) ? parts.at(-3) : parts.at(-2);
  return label ? titleCase(label) : null;
}

/** Recover a title from a URL slug like ".../Software-Engineering-Intern--Summer-2027_JR1999999". */
export function titleFromUrl(url: string): string | null {
  const u = parseUrl(url);
  if (!u) return null;
  const segs = u.pathname.split('/').filter(Boolean).reverse();
  for (const seg of segs) {
    const s = decodeURIComponent(seg).replace(/_[A-Z]*-?\d[\w-]*$/i, '').replace(/[-_]+/g, ' ').trim();
    if (/\b(intern(ship)?|co ?op)\b/i.test(s) && /[a-z]{3}/i.test(s)) return titleCase(s);
  }
  return null;
}

/** Split "Company | Role", "Company - Role", "Role at Company", "Role @ Company". */
export function splitCompanyRole(line: string): { company?: string; title?: string; rest?: string } {
  const s = line.trim();

  const at = s.match(/^(.+?)\s+(?:@|at)\s+(.+)$/i);
  if (at && ROLE_WORDS.test(at[1]!)) {
    const [company, rest] = splitOnce(at[2]!);
    return { title: at[1]!.trim(), company: company.trim(), rest };
  }

  const [left, right] = splitOnce(s);
  if (right !== undefined) {
    let [title, rest] = splitOnce(right);
    // "Role - Summer 2027": the right side is only a season, not a company.
    const isTerm = (x: string) => !x.replace(/\b(summer|fall|autumn|winter|spring|20\d\d|and|or)\b|[^a-z]/gi, '');
    if (isTerm(title) && ROLE_WORDS.test(left)) return { title: s };
    // "Company | Role - Winter 2027": keep the season in the title, not as a location.
    if (rest && isTerm(rest)) {
      title = `${title} - ${rest}`;
      rest = undefined;
    }
    if (ROLE_WORDS.test(title) && !ROLE_WORDS.test(left)) return { company: left, title, rest };
    if (ROLE_WORDS.test(left) && !ROLE_WORDS.test(title)) return { company: title, title: left, rest };
    return { company: left, title, rest };
  }

  // "Databricks SWE intern apps are open!" — company = words before the first role-ish word.
  const m = s.match(ROLE_START);
  if (m && m.index && m.index > 0 && ROLE_WORDS.test(s)) {
    const company = s.slice(0, m.index).replace(/\b(is|are|has|just|now)\b.*$/i, '').trim();
    const tail = s.slice(m.index);
    const end = tail.match(/^.*?\b(intern(ship)?s?|co-?ops?)\b(\s*\([^)]*\))?/i);
    if (company && company.split(/\s+/).length <= 4 && end) return { company, title: end[0].trim() };
  }
  return {};
}

function splitOnce(s: string): [string, string | undefined] {
  const m = s.match(/\s+[-–—|]\s+|\s*\|\s*|:\s+/);
  if (!m || m.index === undefined) return [s.trim(), undefined];
  return [s.slice(0, m.index).trim(), s.slice(m.index + m[0].length).trim()];
}

/** Pull a trailing "(NYC)" or "- Toronto, ON" location off a title. */
function extractLocation(title: string): { title: string; location?: string } {
  const paren = title.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (paren && !termsFromText(paren[2]!).length && !/\b(intern|phd|ms|bs|new grad)\b/i.test(paren[2]!)) {
    return { title: paren[1]!.trim(), location: paren[2]!.trim() };
  }
  return { title };
}

function labeled(lines: string[]): Partial<Record<keyof typeof LABELS, string>> {
  const out: Partial<Record<keyof typeof LABELS, string>> = {};
  for (const raw of lines) {
    const line = raw.replace(/^[\s>*•\-]+/, '');
    const pin = line.match(/^📍\s*(.+)$/u);
    if (pin) {
      out.location ??= cleanText(pin[1]!);
      continue;
    }
    const m = line.match(/^\**\s*([\p{L} ]{2,20}?)\s*\**\s*[:：]\s*\**\s*(.+)$/u);
    if (!m) continue;
    const key = cleanText(m[1]!);
    for (const [field, re] of Object.entries(LABELS) as [keyof typeof LABELS, RegExp][]) {
      if (re.test(key) && !out[field]) out[field] = field === 'url' ? (extractUrls(m[2]!)[0] ?? m[2]!.trim()) : cleanText(m[2]!);
    }
  }
  return out;
}

function finalize(p: { company?: string; title?: string; location?: string; url?: string | null }, raw: string): ParsedPosting | null {
  const url = p.url && isLikelyJobUrl(p.url) ? p.url : null;
  let company = p.company ? cleanText(p.company).replace(/[!.,:;]+$/, '') : undefined;
  let title = p.title ? cleanText(p.title).replace(/[!.,:;]+$/, '') : undefined;
  if (company && (company.length > 60 || company.split(/\s+/).length > 6)) company = undefined;
  if (title && title.length > 160) title = undefined;

  if (url) {
    company ||= companyFromUrl(url) ?? undefined;
    title ||= titleFromUrl(url) ?? undefined;
  }

  let locations: string[] = p.location ? splitLocations(p.location) : [];
  if (title) {
    const ex = extractLocation(title);
    title = ex.title;
    if (!locations.length && ex.location) locations = splitLocations(ex.location);
  }

  const terms = termsFromText(`${title ?? ''} ${raw}`);
  if (company && title && (url || p.company)) {
    return { company, title, locations, url, terms, parseFailed: false };
  }
  if (!url) return null; // chatter, not a posting
  const firstLine = cleanText(raw.split('\n').find((l) => cleanText(l.replace(/https?:\/\/\S+/g, ''))) ?? '').replace(/https?:\/\/\S+/g, '').trim();
  return {
    company: company ?? 'Unknown',
    title: title ?? (firstLine ? firstLine.slice(0, 120) : 'Discord post'),
    locations,
    url,
    terms,
    parseFailed: true,
    raw: raw.slice(0, 2000),
  };
}

// ---------------------------------------------------------------- strategies

/**
 * Bots that put the company in a heading above an author-less embed, e.g.
 * northern.dev's: "# [Kira](<https://job.northern.dev/...>)".
 */
export function companyFromHeading(content: string): string | undefined {
  const first = content.split('\n').map((l) => l.trim()).find(Boolean);
  const m = first?.match(/^#{1,3}\s+(.+)$/);
  if (!m) return undefined;
  const name = cleanText(m[1]!).replace(/<?https?:\/\/\S+/g, '').trim();
  return name && name.length <= 60 && !HEADER_LINE.test(name) ? name : undefined;
}

function fromEmbed(e: DiscordEmbed, headingCompany?: string): ParsedPosting | null {
  const fieldLines = (e.fields ?? []).map((f) => `${f.name}: ${f.value}`);
  const descLines = (e.description ?? '').split('\n');
  const lab = labeled([...fieldLines, ...descLines]);
  const fromTitle = e.title ? splitCompanyRole(cleanText(e.title)) : {};
  const raw = [e.author?.name, e.title, e.description, ...fieldLines].filter(Boolean).join('\n');
  const url = lab.url ?? e.url ?? [...extractUrls(e.description ?? ''), ...fieldLines.flatMap(extractUrls)].find(isLikelyJobUrl) ?? null;

  let company = lab.company ?? e.author?.name ?? headingCompany;
  let title = lab.title;
  if (!title && e.title) {
    if (company) title = fromTitle.company && normalize(fromTitle.company) === normalize(company) ? fromTitle.title : cleanText(e.title);
    else ({ company, title } = fromTitle.title ? fromTitle : { company: undefined, title: cleanText(e.title) });
  }
  return finalize({ company, title, location: lab.location ?? fromTitle.rest, url }, raw);
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function meaningfulLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => {
      const c = cleanText(l.replace(/https?:\/\/\S+/g, ''));
      return c && !HEADER_LINE.test(c);
    });
}

function fromText(content: string): ParsedPosting[] {
  const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
  const urls = extractUrls(content).filter(isLikelyJobUrl);

  // Labeled block
  const lab = labeled(lines);
  if (lab.company || lab.title) {
    const p = finalize({ company: lab.company, title: lab.title, location: lab.location, url: lab.url ?? urls[0] ?? null }, content);
    return p ? [p] : [];
  }

  // One posting per line, when several lines each carry their own job URL
  const urlLines = lines.filter((l) => extractUrls(l).some(isLikelyJobUrl));
  if (urlLines.length >= 2 && new Set(urls).size >= 2) {
    return urlLines
      .map((l) => {
        const url = extractUrls(l).find(isLikelyJobUrl)!;
        const text = cleanText(l.replace(/https?:\/\/\S+/g, '').replace(/^[\s\-•*\d.)]+/, ''));
        const parts = text ? splitCompanyRole(text) : {};
        return finalize({ ...parts, location: parts.rest, url }, l);
      })
      .filter((p): p is ParsedPosting => !!p);
  }

  // Free text: first meaningful line
  const first = meaningfulLines(content)[0];
  const text = first ? cleanText(first.replace(/https?:\/\/\S+/g, '')) : '';
  const parts = text ? splitCompanyRole(text) : {};
  const p = finalize({ ...parts, location: parts.rest, url: urls[0] ?? null }, content);
  return p ? [p] : [];
}

/** Parse one message into postings. Returns [] for messages that aren't postings. */
export function parseMessage(msg: Pick<DiscordMessage, 'content' | 'embeds'>): ParsedPosting[] {
  const heading = companyFromHeading(msg.content ?? '');
  const fromEmbeds = (msg.embeds ?? [])
    .filter((e) => e.title || e.fields?.length || e.description)
    .map((e) => fromEmbed(e, heading))
    .filter((p): p is ParsedPosting => !!p);
  const good = fromEmbeds.filter((p) => !p.parseFailed);
  if (good.length) return good;

  const content = msg.content ?? '';
  const textPostings = content.trim() ? fromText(content) : [];
  if (textPostings.some((p) => !p.parseFailed)) return textPostings;
  // Prefer a failed embed parse (has more structure) over a failed text parse.
  return fromEmbeds.length ? fromEmbeds.slice(0, 1) : textPostings;
}
