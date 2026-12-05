import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CATEGORIES, type Listing } from '../../ingest/types.ts';
import { useFeed } from '../lib/feed.ts';
import {
  DEFAULT_FILTERS,
  applyFilters,
  facetCounts,
  filtersFromSearch,
  filtersToSearch,
  index,
  isDefault,
  isNew,
  termsOf,
  UNSPECIFIED_REGION,
  type Filters,
  type Mine,
  type Posted,
  type RegionFilter,
  type Sort,
  type UserStatus,
} from '../lib/filters.ts';
import { sourceColor } from '../lib/sources.ts';
import { getTheme, loadStatuses, saveStatuses, setTheme } from '../lib/storage.ts';
import { fullDate, longAgo } from '../lib/time.ts';
import { useTracker } from '../lib/tracker.ts';
import { MultiSelect, SingleSelect } from './Dropdown.tsx';
import { MoonIcon, SearchIcon, SunIcon, XIcon } from './icons.tsx';
import { ListingRow, ROW_GRID } from './ListingRow.tsx';
import { TrackerView } from './Tracker.tsx';

const PAGE = 80;
const REGIONS: { value: RegionFilter; label: string }[] = [
  { value: 'US', label: 'US' },
  { value: 'Canada', label: 'Canada' },
  { value: 'Remote', label: 'Remote' },
  { value: 'Other', label: 'Other' },
  { value: UNSPECIFIED_REGION, label: 'Not listed' },
];

type Tab = 'listings' | 'tracker';

export default function App({ feedUrl }: { feedUrl: string }) {
  const load = useFeed(feedUrl);
  const tracker = useTracker();
  const [tab, setTab] = useState<Tab>('listings');
  const [signinError, setSigninError] = useState<string>();
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [statuses, setStatuses] = useState<Record<string, UserStatus>>({});
  const [limit, setLimit] = useState(PAGE);
  const [now, setNow] = useState(() => Date.now());
  const [theme, setThemeState] = useState<'dark' | 'light'>('dark');
  const searchRef = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Initial load: URL filters + tab, local statuses, theme. (The feed loads in useFeed.)
  useEffect(() => {
    setFilters(filtersFromSearch(location.search));
    setTab(location.hash === '#tracker' ? 'tracker' : 'listings');
    setSigninError(new URLSearchParams(location.search).get('signin') ?? undefined); // set by a failed sign-in redirect
    setStatuses(loadStatuses());
    setThemeState(getTheme());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  // Keep the URL in sync so filtered views (and the tracker tab) are shareable.
  useEffect(() => {
    const next = `${location.pathname}${filtersToSearch(filters)}${tab === 'tracker' ? '#tracker' : ''}`;
    if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, '', next);
  }, [filters, tab]);
  useEffect(() => setLimit(PAGE), [filters]);

  // "/" focuses search, Esc clears it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.key === '/' && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'Escape' && e.target === searchRef.current) {
        set({ q: '' });
        searchRef.current?.blur();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const feed = load.kind === 'ready' ? load.feed : null;
  const refreshing = load.kind === 'ready' && load.refreshing;
  const items = useMemo(() => (feed ? index(feed.listings) : []), [feed]);
  const results = useMemo(() => applyFilters(items, filters, statuses, now), [items, filters, statuses, now]);
  const counts = useMemo(
    () => ({
      categories: facetCounts(items, filters, 'categories', statuses, now),
      sources: facetCounts(items, filters, 'sources', statuses, now),
      regions: facetCounts(items, filters, 'regions', statuses, now),
      terms: facetCounts(items, filters, 'terms', statuses, now),
    }),
    [items, filters, statuses, now],
  );

  const termOptions = useMemo(() => {
    const all = new Set<string>();
    for (const i of items) termsOf(i.listing).forEach((t) => all.add(t));
    const order = (t: string) => {
      const m = t.match(/^(\w+) (\d{4})$/);
      return m ? Number(m[2]) * 10 + ['Winter', 'Spring', 'Summer', 'Fall'].indexOf(m[1]!) : Infinity;
    };
    return [...all].sort((a, b) => order(a) - order(b));
  }, [items]);

  const mineCounts = useMemo(() => {
    const c = { saved: 0, applied: 0, hidden: 0 };
    for (const s of Object.values(statuses)) c[s]++;
    return c;
  }, [statuses]);

  // Infinite scroll: grow the rendered slice when the sentinel is visible.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es[0]?.isIntersecting && setLimit((l) => l + PAGE), { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [feed, results.length > limit]);

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));

  const onStatus = (id: string, s: UserStatus | undefined) => {
    setStatuses((prev) => {
      const next = { ...prev };
      if (s) next[id] = s;
      else delete next[id];
      saveStatuses(next);
      return next;
    });
  };

  // ---- Tracker: signed in, Apply and ✓ add a row; signed out, they work locally as before.
  const signedIn = !!tracker.account?.user;
  const byId = useMemo(() => new Map(feed?.listings.map((l) => [l.id, l])), [feed]);
  const trackedIds = useMemo(() => new Set(tracker.rows?.map((r) => r.id)), [tracker.rows]);

  const onApply = (l: Listing) => {
    if (!signedIn || trackedIds.has(l.id)) return;
    tracker.track(l);
    if (statuses[l.id] !== 'hidden') onStatus(l.id, 'applied');
  };

  const onToggleApplied = (l: Listing) => {
    const row = tracker.rows?.find((r) => r.id === l.id);
    if (!row && statuses[l.id] !== 'applied') {
      onStatus(l.id, 'applied');
      if (signedIn) tracker.track(l);
      return;
    }
    if (row) {
      const progressed = row.status !== 'Waiting' || row.notes;
      if (progressed && !confirm(`Remove ${l.company} from your tracker? Its status (${row.status}) and notes will be lost.`)) return;
      tracker.remove(l.id);
    }
    if (statuses[l.id] === 'applied') onStatus(l.id, undefined);
  };

  // Removing a row on the Tracker tab also clears the listing's ✓.
  const trackerForView = {
    ...tracker,
    remove: (id: string) => {
      tracker.remove(id);
      if (statuses[id] === 'applied') onStatus(id, undefined);
    },
  };

  // Rows tracked on another device count as "applied" here too (for the List filter).
  useEffect(() => {
    if (!tracker.rows) return;
    setStatuses((prev) => {
      const add = tracker.rows!.filter((r) => !prev[r.id] && byId.has(r.id));
      if (!add.length) return prev;
      const next = { ...prev, ...Object.fromEntries(add.map((r) => [r.id, 'applied' as const])) };
      saveStatuses(next);
      return next;
    });
  }, [tracker.rows, byId]);

  const untrackedApplied = useMemo(
    () =>
      tracker.rows
        ? Object.entries(statuses)
            .filter(([id, s]) => s === 'applied' && !trackedIds.has(id))
            .map(([id]) => byId.get(id))
            .filter((l): l is Listing => !!l)
        : [],
    [tracker.rows, statuses, trackedIds, byId],
  );

  const toggleTheme = () => {
    const t = theme === 'dark' ? 'light' : 'dark';
    setTheme(t);
    setThemeState(t);
  };

  const newCount = useMemo(() => results.filter((l) => isNew(l, now) && l.status === 'open').length, [results, now]);
  const sourceErrors = feed?.sources.filter((s) => s.status === 'error') ?? [];

  return (
    <div class="mx-auto max-w-[1400px] px-4 pb-24 sm:px-6">
      {/* Header */}
      <header class="flex h-14 items-center justify-between gap-4">
        <div class="flex items-center gap-2.5">
          <span class="flex size-6 items-center justify-center rounded-md bg-accent text-accent-fg">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true">
              <path d="M5 7h14M5 12h10M5 17h6" />
            </svg>
          </span>
          <h1 class="hidden text-[14px] font-semibold tracking-tight sm:block">Internship Tracker</h1>
          <nav aria-label="View" class="ml-1 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 sm:ml-3">
            <TabButton active={tab === 'listings'} onClick={() => setTab('listings')}>
              Listings
            </TabButton>
            <TabButton active={tab === 'tracker'} onClick={() => setTab('tracker')}>
              Tracker
              {tracker.rows && tracker.rows.length > 0 && <span class="tabular text-subtle">{tracker.rows.length}</span>}
            </TabButton>
          </nav>
        </div>
        <div class="flex items-center gap-2">
          {feed && (
            <span
              class="hidden items-center gap-2 rounded-full border border-line px-2.5 py-1 text-xs text-muted sm:inline-flex"
              title={[
                `Generated ${fullDate(feed.generatedAt)}`,
                ...feed.sources.map((s) => `${s.label}: ${s.status}${s.message ? ` (${s.message})` : ''}`),
              ].join('\n')}
            >
              <span
                class={`size-1.5 rounded-full ${
                  refreshing ? 'animate-pulse bg-accent' : sourceErrors.length ? 'bg-amber-500' : 'bg-emerald-500'
                }`}
              />
              {refreshing ? 'Refreshing…' : `Updated ${longAgo(feed.generatedAt, now)}`}
            </span>
          )}
          <a
            href="/feedback"
            class="inline-flex h-8 items-center rounded-lg border border-line px-2.5 text-[13px] text-muted hover:border-line-strong hover:text-fg"
          >
            Feedback
          </a>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            class="flex size-8 items-center justify-center rounded-lg border border-line text-muted hover:border-line-strong hover:text-fg"
          >
            {theme === 'dark' ? <SunIcon size={15} /> : <MoonIcon size={15} />}
          </button>
        </div>
      </header>

      {tab === 'tracker' ? (
        <TrackerView tracker={trackerForView} untrackedApplied={untrackedApplied} signinError={signinError} />
      ) : (
        <>
          {/* Search + filters */}
          <div class="sticky top-0 z-20 -mx-4 border-b border-line bg-bg/85 px-4 pt-2 pb-3 backdrop-blur-md sm:-mx-6 sm:px-6">
            <label class="relative block">
              <SearchIcon size={16} class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-subtle" />
              <input
                ref={searchRef}
                type="search"
                value={filters.q}
                onInput={(e) => set({ q: (e.target as HTMLInputElement).value })}
                placeholder="Search company, role, or location"
                aria-label="Search listings"
                class="h-10 w-full rounded-xl border border-line bg-surface pr-10 pl-9 text-[14px] text-fg placeholder:text-subtle focus:border-line-strong focus:ring-4 focus:ring-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
              />
              {filters.q ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => set({ q: '' })}
                  class="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-subtle hover:text-fg"
                >
                  <XIcon size={14} />
                </button>
              ) : (
                <kbd class="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded border border-line px-1.5 text-[11px] text-subtle sm:block">
                  /
                </kbd>
              )}
            </label>

            <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
              <MultiSelect
                label="Category"
                allLabel="All categories"
                selected={filters.categories}
                onChange={(categories) => set({ categories: categories as Filters['categories'] })}
                options={CATEGORIES.map((c) => ({ value: c, label: c, count: counts.categories.get(c) ?? 0 }))}
              />
              <MultiSelect
                label="Season"
                allLabel="All upcoming"
                selected={filters.terms}
                onChange={(terms) => set({ terms })}
                options={termOptions.map((t) => ({ value: t, label: t, count: counts.terms.get(t) ?? 0 }))}
              />
              <MultiSelect
                label="Location"
                allLabel="Anywhere"
                selected={filters.regions}
                onChange={(regions) => set({ regions: regions as RegionFilter[] })}
                options={REGIONS.map((r) => ({ ...r, count: counts.regions.get(r.value) ?? 0 }))}
              />
              <MultiSelect
                label="Source"
                allLabel="All sources"
                selected={filters.sources}
                onChange={(sources) => set({ sources })}
                // Sources with nothing stored (turned off, not set up, or blocked) aren't useful to filter by.
                options={(feed?.sources ?? []).filter((s) => s.count > 0).map((s) => ({
                  value: s.id,
                  label: s.label,
                  dot: sourceColor(s.id),
                  count: counts.sources.get(s.id) ?? 0,
                }))}
              />
              <SingleSelect<Posted>
                label="Posted"
                value={filters.posted}
                defaultValue="all"
                onChange={(posted) => set({ posted })}
                options={[
                  { value: 'all', label: 'Any time' },
                  { value: '24h', label: 'Last 24h' },
                  { value: '3d', label: 'Last 3 days' },
                  { value: '7d', label: 'Last 7 days' },
                ]}
              />
              <SingleSelect<Mine>
                label="List"
                value={filters.mine}
                defaultValue="all"
                onChange={(mine) => set({ mine })}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'saved', label: `Saved (${mineCounts.saved})` },
                  { value: 'applied', label: `Applied (${mineCounts.applied})` },
                  { value: 'hidden', label: `Hidden (${mineCounts.hidden})` },
                ]}
              />
              <button
                type="button"
                role="switch"
                aria-checked={filters.hideClosed}
                onClick={() => set({ hideClosed: !filters.hideClosed })}
                class="inline-flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-muted hover:border-line-strong hover:text-fg"
              >
                <span
                  aria-hidden="true"
                  class={`flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                    filters.hideClosed ? 'justify-end bg-accent' : 'justify-start bg-line-strong'
                  }`}
                >
                  <span class="block size-3 rounded-full bg-white shadow" />
                </span>
                Hide closed
              </button>
              {!isDefault({ ...filters, sort: DEFAULT_FILTERS.sort }) && (
                <button
                  type="button"
                  onClick={() => setFilters({ ...DEFAULT_FILTERS, sort: filters.sort })}
                  class="h-8 rounded-lg px-2 text-[13px] text-muted hover:text-fg"
                >
                  Reset
                </button>
              )}
              <div class="ml-auto">
                <SingleSelect<Sort>
                  label="Sort"
                  align="right"
                  value={filters.sort}
                  defaultValue="newest"
                  onChange={(sort) => set({ sort })}
                  options={[
                    { value: 'newest', label: 'Newest' },
                    { value: 'company', label: 'Company A–Z' },
                  ]}
                />
              </div>
            </div>
          </div>

          {/* Results */}
          {load.kind === 'loading' && <Skeleton />}
          {load.kind === 'warming' && <Skeleton message={load.message} />}
          {load.kind === 'error' && <Empty title="Couldn't load listings" body={load.message} />}
          {feed && (
            <>
              <div class="flex items-center justify-between py-3 text-xs text-muted">
                <span class="tabular">
                  <span class="font-medium text-fg">{results.length.toLocaleString()}</span> roles
                  {newCount > 0 && (
                    <>
                      {' · '}
                      <span class="text-accent">{newCount.toLocaleString()} new</span> in the last 24h
                    </>
                  )}
                </span>
                {sourceErrors.length > 0 && (
                  <span class="text-amber-500" title={sourceErrors.map((s) => `${s.label}: ${s.message}`).join('\n')}>
                    {sourceErrors.map((s) => s.label).join(', ')} failed last run, showing cached data
                  </span>
                )}
              </div>

              {results.length === 0 ? (
                <Empty title="No roles match" body="Try clearing a filter or searching for something broader." />
              ) : (
                <div class="overflow-hidden rounded-xl border border-line bg-surface">
                  <div
                    class={`hidden border-b border-line px-4 py-2 text-[11px] font-medium tracking-wide text-subtle uppercase md:grid md:gap-x-4 ${ROW_GRID}`}
                  >
                    <span>Company</span>
                    <span>Role</span>
                    <span>Location</span>
                    <span>Posted</span>
                    <span>Source</span>
                    <span class="text-right">Actions</span>
                  </div>
                  <ul>
                    {results.slice(0, limit).map((l) => (
                      <ListingRow
                        key={l.id}
                        listing={l}
                        status={statuses[l.id]}
                        tracked={trackedIds.has(l.id)}
                        now={now}
                        onStatus={onStatus}
                        onToggleApplied={onToggleApplied}
                        onApply={onApply}
                      />
                    ))}
                  </ul>
                  {results.length > limit && <div ref={sentinelRef} class="h-12" />}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ComponentChildren }) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      class={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors ${
        active ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:text-fg'
      }`}
    >
      {children}
    </button>
  );
}

function Skeleton({ message }: { message?: string }) {
  return (
    <>
      {message && (
        <p class="mt-6 flex items-center gap-2 text-[13px] text-muted" role="status">
          <span class="size-1.5 animate-pulse rounded-full bg-accent" />
          {message}
        </p>
      )}
      <div
        class={`${message ? 'mt-3' : 'mt-12'} overflow-hidden rounded-xl border border-line bg-surface`}
        aria-busy="true"
        aria-label="Loading listings"
      >
      {Array.from({ length: 10 }, (_, i) => (
        <div key={i} class="flex items-center gap-4 border-b border-line px-4 py-3.5 last:border-0">
          <div class="size-6 animate-pulse rounded-md bg-surface-2" />
          <div class="h-3 w-32 animate-pulse rounded bg-surface-2" />
          <div class="h-3 flex-1 animate-pulse rounded bg-surface-2" />
          <div class="hidden h-3 w-24 animate-pulse rounded bg-surface-2 md:block" />
        </div>
      ))}
      </div>
    </>
  );
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div class="mt-6 rounded-xl border border-dashed border-line-strong px-6 py-16 text-center">
      <p class="text-sm font-medium text-fg">{title}</p>
      <p class="mt-1 text-[13px] text-muted">{body}</p>
    </div>
  );
}
