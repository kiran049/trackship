import type { UserStatus } from './filters.ts';

const KEY = 'swe-tracker:status:v1';

export function loadStatuses(): Record<string, UserStatus> {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveStatuses(statuses: Record<string, UserStatus>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(statuses));
  } catch {
    /* private mode / quota: statuses just won't persist */
  }
}

export function getTheme(): 'dark' | 'light' {
  try {
    return localStorage.getItem('theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function setTheme(theme: 'dark' | 'light') {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  try {
    localStorage.setItem('theme', theme);
  } catch {}
}
