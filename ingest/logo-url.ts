// Shared by ingest (to check the icon exists) and the frontend (to show it),
// so both always use the exact same URL. No Node imports: this ships to the browser.
export function logoUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
}
