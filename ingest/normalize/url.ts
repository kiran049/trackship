// URL canonicalization used as the primary dedupe key.
//
// Two URLs pointing at the same posting should produce the same key, even if
// they differ in tracking params, locale segments, trailing "/apply", or which
// Greenhouse host they use.

/** Query params that identify a posting and must be kept. Everything else is dropped. */
const ID_PARAMS = new Set([
  'gh_jid', 'jobid', 'job_id', 'jid', 'id', 'jobreq', 'req', 'reqid', 'requisitionid',
  'pid', 'jk', 'oid', 'ajid', 'folderid', 'job', 'positionid', 'jobpostingid', 'postingid',
]);

const LOCALE_SEGMENT = /^[a-z]{2}(?:[-_][a-z]{2})?$/i;
const TRAILING_ACTION = /\/(?:apply|application|applynow|login)\/?$/i;

/** Parse a URL leniently; returns null for junk. */
export function parseUrl(input: string | null | undefined): URL | null {
  if (!input) return null;
  let s = input.trim().replace(/^<|>$/g, '');
  if (!/^https?:\/\//i.test(s)) {
    if (/^[\w-]+(\.[\w-]+)+\//.test(s)) s = 'https://' + s;
    else return null;
  }
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/** Strip tracking params and fragments; keep a URL suitable for linking. */
export function cleanUrl(input: string): string {
  const u = parseUrl(input);
  if (!u) return input;
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (/^utm_|^ref$|^source$|^src$|^gh_src$|^lever-|^fr$|^nl$/i.test(key)) u.searchParams.delete(key);
  }
  return u.toString();
}

/**
 * A canonical key for a posting URL, e.g.
 *   greenhouse:4663939006
 *   lever:ac0dc094-2480-43c2-8495-26ade227ff4f
 *   ashby:da19ed8a-...
 *   mizuho.wd1.myworkdayjobs.com/mizuho_confidential/job/nyc-1285/...
 */
export function canonicalUrlKey(input: string | null | undefined): string | null {
  const u = parseUrl(input);
  if (!u) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');

  // Greenhouse: any host with gh_jid, or *.greenhouse.io/<board>/jobs/<id>
  const ghJid = u.searchParams.get('gh_jid');
  if (ghJid && /^\d+$/.test(ghJid)) return `greenhouse:${ghJid}`;
  if (host.endsWith('greenhouse.io')) {
    const m = u.pathname.match(/\/jobs\/(\d+)/);
    if (m) return `greenhouse:${m[1]}`;
    const tokenId = u.searchParams.get('token');
    if (tokenId && /^\d+$/.test(tokenId)) return `greenhouse:${tokenId}`;
  }

  // Lever: jobs.lever.co/<company>/<uuid>[/apply]
  if (host.endsWith('lever.co')) {
    const m = u.pathname.match(/\/([0-9a-f]{8}-[0-9a-f-]{27,})/i);
    if (m) return `lever:${m[1]!.toLowerCase()}`;
  }

  // Ashby: jobs.ashbyhq.com/<company>/<uuid>[/application]
  if (host.endsWith('ashbyhq.com')) {
    const m = u.pathname.match(/\/([0-9a-f]{8}-[0-9a-f-]{27,})/i);
    if (m) return `ashby:${m[1]!.toLowerCase()}`;
  }

  // Workday: <tenant>.wdN.myworkdayjobs.com/.../job/<location>/<Title-Slug>_<REQ-ID>
  // The location/title slugs vary between sources; the requisition id does not.
  const wd = host.match(/^([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com$/);
  if (wd) {
    const last = u.pathname.replace(TRAILING_ACTION, '').split('/').filter(Boolean).at(-1) ?? '';
    const req = last.match(/_([A-Za-z]*-?\d[\w-]*)$/);
    if (req) return `workday:${wd[1]}:${req[1]!.toLowerCase()}`;
  }

  // Generic: host + path (without locale segments / trailing apply) + id params.
  let path = u.pathname.replace(TRAILING_ACTION, '');
  const segments = path
    .split('/')
    .filter(Boolean)
    .filter((seg, i) => !(i === 0 && LOCALE_SEGMENT.test(seg)));
  path = segments.join('/').toLowerCase();

  const kept = [...u.searchParams.entries()]
    .filter(([k]) => ID_PARAMS.has(k.toLowerCase()))
    .map(([k, v]) => `${k.toLowerCase()}=${v}`)
    .sort();

  return `${host}/${path}${kept.length ? '?' + kept.join('&') : ''}`;
}

/** Hosts that never point at a job posting (chat, CDN, images, etc). */
const NON_JOB_HOSTS = /(^|\.)(discord\.com|discord\.gg|discordapp\.com|discordapp\.net|tenor\.com|giphy\.com|imgur\.com|twitter\.com|x\.com|youtube\.com|youtu\.be)$/i;

export function isLikelyJobUrl(input: string): boolean {
  const u = parseUrl(input);
  if (!u) return false;
  if (NON_JOB_HOSTS.test(u.hostname)) return false;
  if (/\.(png|jpe?g|gif|webp|svg|mp4)$/i.test(u.pathname)) return false;
  return true;
}

const URL_RE = /https?:\/\/[^\s<>()\[\]"'`|]+[^\s<>()\[\]"'`|.,;:!?*_~]/gi;

/** All URLs in a block of text, in order, including markdown link targets. */
export function extractUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) out.push(m[0]);
  return out;
}
