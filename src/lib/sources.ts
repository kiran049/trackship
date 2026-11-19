/** Badge colors per source id. Unknown sources fall back to grey. */
const COLORS: Record<string, string> = {
  simplify: '#22c55e',
  vanshb03: '#f59e0b',
  discord: '#5865f2',
  greenhouse: '#14b8a6',
  lever: '#0ea5e9',
  ashby: '#a855f7',
  workday: '#f97316',
};

export const sourceColor = (id: string) => COLORS[id] ?? '#8b8f99';

/** Deterministic hue for a company's letter avatar. */
export function companyHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % 360;
}
