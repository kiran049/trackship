// Company and title normalization for the fallback dedupe key.

const COMPANY_SUFFIX =
  /\b(incorporated|inc|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|s\.a|pbc|holdings|group)\b\.?/g;

/** Remove diacritics and lowercase. */
function fold(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** "Stripe, Inc." -> "stripe", "Hewlett Packard (HP)" -> "hewlett packard" */
export function normalizeCompany(name: string): string {
  return fold(name)
    .replace(/\(.*?\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(COMPANY_SUFFIX, ' ')
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

const SEASON_YEAR = /\b(summer|fall|autumn|winter|spring)\b[\s,\-–/]*(?:20)?\d{2}\b|\b(?:20)\d{2}\b[\s\-–]*(summer|fall|autumn|winter|spring)?/gi;

/**
 * "Software Engineer Intern (Summer 2027)" and "Software Engineering Internship - 2027"
 * both normalize to "software engineer intern".
 */
export function normalizeTitle(title: string): string {
  return fold(title)
    .replace(SEASON_YEAR, ' ')
    .replace(/\b(summer|fall|autumn|winter|spring)\b/g, ' ')
    .replace(/\binternship\b|\binterns\b/g, 'intern')
    .replace(/\bengineering\b/g, 'engineer')
    .replace(/\bco-?op\b/g, 'intern')
    .replace(/\bswe\b/g, 'software engineer')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip Discord/markdown decoration and collapse whitespace. */
export function cleanText(s: string): string {
  return s
    .replace(/<a?:\w+:\d+>/g, '') // custom emoji
    .replace(/<[@#&!]+\d+>/g, '') // mentions
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1') // markdown links -> text
    .replace(/\|\|/g, '') // spoiler markers; single "|" is a meaningful separator
    .replace(/[*~`>]+|(?<!\w)_+|_+(?!\w)/g, '')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}
