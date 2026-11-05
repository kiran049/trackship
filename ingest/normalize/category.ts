import type { Category } from '../types.ts';

/** Map a source's own category label onto ours. */
export function mapCategory(label: string | null | undefined): Category | undefined {
  if (!label) return undefined;
  const s = label.toLowerCase();
  if (/quant/.test(s)) return 'Quant';
  if (/\b(ai|ml|machine learning|data)\b/.test(s)) return 'AI/ML/Data';
  if (/hardware/.test(s)) return 'Hardware';
  if (/product/.test(s)) return 'Product';
  if (/software/.test(s)) return 'Software';
  return 'Other';
}

const RULES: [Category, RegExp][] = [
  ['Quant', /\b(quant(itative)?|trad(er|ing)|market making)\b/i],
  ['Product', /\b(product manag(er|ement)|associate product manager|apm|technical program manager|program manager)\b/i],
  [
    'Hardware',
    /\b(hardware|embedded|firmware|fpga|asic|rtl|silicon|vlsi|circuit|electrical|analog|pcb|chip design|physical design|verification engineer|mechatronics)\b/i,
  ],
  [
    'AI/ML/Data',
    /\b(machine learning|ml|ai|artificial intelligence|deep learning|data scien\w*|data engineer\w*|data analy\w*|analytics|computer vision|nlp|llm|research scientist|applied scien\w*|perception)\b/i,
  ],
  [
    'Software',
    /\b(software|swe|sde|developer|engineer\w*|backend|back-end|frontend|front-end|full[- ]?stack|mobile|ios|android|web|infrastructure|platform|devops|sre|site reliability|security|cloud|systems|programmer|tools)\b/i,
  ],
];

/** Classify by title keywords, for sources without a category. */
export function inferCategory(title: string): Category {
  for (const [cat, re] of RULES) if (re.test(title)) return cat;
  return 'Other';
}
