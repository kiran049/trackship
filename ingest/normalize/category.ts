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
  // Non-software engineering ("Mechanical Engineering Co-op", "Process Engineer
  // Intern") would otherwise match "engineer" below. A title that also says
  // software/developer/QA/automation/etc. still counts as Software.
  [
    'Other',
    /^(?!.*\b(software|swe|sde|sdet|developer|programm\w*|full[- ]?stack|backend|back-end|frontend|front-end|devops|cloud|web|qa|quality assurance|automation|autonom\w*|data)\b).*\b(mechanical|manufacturing|biomedical|bioengineering|chemical|civil|industrial|process|materials?|quality|supply chain|environmental|aerospace|structural|packaging|facilities|construction|petroleum|nuclear|mining|metallurg\w*|healthcare|sustainability|safety|procurement)\b/i,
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
