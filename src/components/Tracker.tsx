import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Listing } from '../../ingest/types.ts';
import { LIMITS, ROUND_STAGES, STAGES, type Stage, type TrackerRow } from '../../server/tracker-model.ts';
import { companyHue } from '../lib/sources.ts';
import type { Tracker } from '../lib/tracker.ts';
import { ArrowUpRightIcon, DownloadIcon, GitHubIcon, GoogleIcon, UploadIcon, XIcon } from './icons.tsx';

const GRID = 'md:grid-cols-[minmax(0,1.4fr)_10rem_4.5rem_8.5rem_minmax(0,1fr)_1.75rem]';

const STAGE_DOT: Record<Stage, string> = {
  Waiting: 'bg-subtle',
  OA: 'bg-sky-500',
  'Recruiter screen': 'bg-sky-500',
  Technical: 'bg-accent',
  Behavioral: 'bg-accent',
  'Final round': 'bg-accent',
  Offer: 'bg-emerald-500',
  Rejected: 'bg-rose-500',
  Withdrawn: 'bg-subtle',
};

const STAGE_LABEL: Partial<Record<Stage, string>> = { Waiting: 'Waiting for reply' };

const SIGNIN_ERRORS: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  expired: 'That sign-in link expired. Try again.',
  failed: "Sign-in didn't work. Try again, or use the other provider.",
};

const input =
  'h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-fg placeholder:text-subtle hover:border-line-strong focus:border-line-strong focus:ring-4 focus:ring-ring focus:outline-none';
const toolButton =
  'inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] text-muted hover:border-line-strong hover:text-fg';

interface Props {
  tracker: Tracker;
  /** Listings marked applied in this browser that aren't tracked yet. */
  untrackedApplied: Listing[];
  signinError?: string;
}

export function TrackerView({ tracker, untrackedApplied, signinError }: Props) {
  const { account, rows } = tracker;
  if (!account) return <p class="mt-10 text-center text-[13px] text-muted">Loading…</p>;
  if (!account.user) return <SignIn providers={account.providers} error={signinError ? SIGNIN_ERRORS[signinError] : undefined} />;
  if (!rows) {
    return (
      <>
        {tracker.error && <ErrorBanner tracker={tracker} />}
        <p class="mt-10 text-center text-[13px] text-muted">Loading your applications…</p>
      </>
    );
  }
  return <Table tracker={tracker} rows={rows} untrackedApplied={untrackedApplied} />;
}

function SignIn({ providers, error }: { providers: { id: string; label: string }[]; error?: string }) {
  return (
    <div class="mx-auto mt-12 max-w-sm rounded-xl border border-line bg-surface px-6 py-8 text-center">
      <p class="text-[15px] font-semibold tracking-tight text-fg">Track your applications</p>
      <p class="mt-1.5 text-[13px] leading-relaxed text-muted">
        Keep one spreadsheet of where each application stands: waiting, OA, interview rounds, offer. Clicking Apply on Listings page adds the listing to the tracker.
      </p>
      {error && <p class="mt-4 rounded-lg bg-rose-500/10 px-3 py-2 text-[13px] text-rose-500">{error}</p>}
      {providers.length ? (
        <div class="mt-5 flex flex-col gap-2">
          {providers.map((p) => (
            <a
              key={p.id}
              href={`/auth/${p.id}`}
              class="inline-flex h-10 items-center justify-center gap-2.5 rounded-lg border border-line-strong bg-surface text-[13.5px] font-medium text-fg hover:bg-surface-2"
            >
              {p.id === 'google' ? <GoogleIcon /> : <GitHubIcon />}
              Continue with {p.label}
            </a>
          ))}
        </div>
      ) : (
        <p class="mt-5 rounded-lg bg-surface-2 px-3 py-2.5 text-[12.5px] text-muted">
          Sign-in isn't set up on this server yet. The site owner needs to add Google or GitHub OAuth credentials.
        </p>
      )}
      <p class="mt-4 text-[11.5px] text-subtle">
        Only your name and profile picture are used. Browsing listings never needs an account.{' '}
        <a href="/privacy-policy" class="underline underline-offset-2 hover:text-fg">
          Privacy policy
        </a>
      </p>
    </div>
  );
}

function ErrorBanner({ tracker }: { tracker: Tracker }) {
  return (
    <div class="mt-3 flex items-center justify-between gap-3 rounded-lg bg-rose-500/10 px-3 py-2 text-[13px] text-rose-500" role="alert">
      <span>{tracker.error}</span>
      <button type="button" aria-label="Dismiss" onClick={tracker.clearError} class="shrink-0 rounded p-0.5 hover:bg-rose-500/10">
        <XIcon size={14} />
      </button>
    </div>
  );
}

function Table({ tracker, rows, untrackedApplied }: { tracker: Tracker; rows: TrackerRow[]; untrackedApplied: Listing[] }) {
  const [picked, setStage] = useState<Stage | 'all'>('all');
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const user = tracker.account!.user!;

  const counts = useMemo(() => {
    const c = new Map<Stage, number>();
    for (const r of rows) c.set(r.status, (c.get(r.status) ?? 0) + 1);
    return c;
  }, [rows]);
  // Fall back to "All" once the last row of the picked stage moves on.
  const stage = picked !== 'all' && counts.get(picked) ? picked : 'all';
  const shown = useMemo(
    () =>
      rows
        .filter((r) => stage === 'all' || r.status === stage)
        .sort((a, b) => (b.applied || '').localeCompare(a.applied || '') || a.company.localeCompare(b.company)),
    [rows, stage],
  );

  const onUpload = async (e: Event) => {
    const el = e.target as HTMLInputElement;
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    if (rows.length && !confirm(`Replace your ${rows.length} tracked application${rows.length === 1 ? '' : 's'} with ${file.name}? Download a copy first if you want to keep them.`)) return;
    setNotice(await tracker.upload(file));
  };

  return (
    <>
      <div class="sticky top-0 z-20 -mx-4 flex flex-wrap items-center gap-2 border-b border-line bg-bg/85 px-4 py-3 backdrop-blur-md sm:-mx-6 sm:px-6">
        <div class="flex flex-wrap items-center gap-1.5">
          <Chip active={stage === 'all'} onClick={() => setStage('all')}>
            All <span class="tabular text-subtle">{rows.length}</span>
          </Chip>
          {STAGES.filter((s) => counts.get(s)).map((s) => (
            <Chip key={s} active={stage === s} onClick={() => setStage(stage === s ? 'all' : s)}>
              <span class={`size-1.5 rounded-full ${STAGE_DOT[s]}`} />
              {s} <span class="tabular text-subtle">{counts.get(s)}</span>
            </Chip>
          ))}
        </div>
        <div class="ml-auto flex items-center gap-1.5">
          <input ref={fileRef} type="file" accept=".csv,text/csv" class="hidden" onChange={onUpload} />
          <button type="button" class={toolButton} onClick={() => fileRef.current?.click()} title="Upload a CSV (replaces this tracker)">
            <UploadIcon size={14} />
            <span class="hidden sm:inline">Upload CSV</span>
          </button>
          <a class={toolButton} href="/api/tracker.csv" download title="Download as CSV">
            <DownloadIcon size={14} />
            <span class="hidden sm:inline">Download CSV</span>
          </a>
          <span class="mx-1 h-5 w-px bg-line" />
          {user.avatar ? (
            <img src={user.avatar} alt="" width={24} height={24} referrerpolicy="no-referrer" class="size-6 rounded-full ring-1 ring-line" />
          ) : null}
          <span class="hidden max-w-32 truncate text-[13px] text-muted md:inline" title={`Signed in with ${user.provider}`}>
            {user.name}
          </span>
          <button type="button" onClick={() => void tracker.signOut()} class="h-8 rounded-lg px-2 text-[13px] text-muted hover:text-fg">
            Sign out
          </button>
        </div>
      </div>

      {tracker.error && <ErrorBanner tracker={tracker} />}
      {notice && (
        <p class="mt-3 flex items-center justify-between rounded-lg bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-600 dark:text-emerald-400">
          {notice}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} class="rounded p-0.5">
            <XIcon size={14} />
          </button>
        </p>
      )}

      {untrackedApplied.length > 0 && (
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line-strong px-3 py-2 text-[13px] text-muted">
          <span>
            You marked {untrackedApplied.length} role{untrackedApplied.length === 1 ? '' : 's'} applied on this device before signing in.
          </span>
          <button type="button" class={toolButton} onClick={() => untrackedApplied.forEach(tracker.track)}>
            Add {untrackedApplied.length === 1 ? 'it' : 'them'} to the tracker
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <div class="mt-6 rounded-xl border border-dashed border-line-strong px-6 py-16 text-center">
          <p class="text-sm font-medium text-fg">Nothing tracked yet</p>
          <p class="mt-1 text-[13px] text-muted">Click Apply on a listing and it shows up here as "Waiting for reply". Or upload a CSV you already keep.</p>
        </div>
      ) : (
        <div class="mt-3 overflow-hidden rounded-xl border border-line bg-surface">
          <div class={`hidden border-b border-line px-4 py-2 text-[11px] font-medium tracking-wide text-subtle uppercase md:grid md:gap-x-3 ${GRID}`}>
            <span>Application</span>
            <span>Status</span>
            <span>Round</span>
            <span>Applied</span>
            <span>Notes</span>
            <span />
          </div>
          <ul>
            {shown.map((r) => (
              <Row key={r.id} row={r} onSave={tracker.save} onRemove={tracker.remove} />
            ))}
          </ul>
        </div>
      )}

      <p class="mt-6 text-center text-[12px] text-subtle">
        <button
          type="button"
          onClick={() =>
            confirm(
              `Delete all your tracker data${rows.length ? ` (${rows.length} application${rows.length === 1 ? '' : 's'})` : ''} from our server? This can't be undone. Download a CSV first if you want a copy.`,
            ) && void tracker.deleteAll()
          }
          class="underline decoration-line-strong underline-offset-2 hover:text-rose-500"
        >
          Delete my tracker data
        </button>
        {' · '}
        <a href="/privacy-policy" class="underline decoration-line-strong underline-offset-2 hover:text-fg">
          Privacy policy
        </a>
      </p>
    </>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ComponentChildren }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      class={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] ${
        active ? 'border-line-strong bg-surface-2 text-fg' : 'border-line bg-surface text-muted hover:border-line-strong hover:text-fg'
      }`}
    >
      {children}
    </button>
  );
}

function Row({ row, onSave, onRemove }: { row: TrackerRow; onSave: (r: TrackerRow) => void; onRemove: (id: string) => void }) {
  const [notes, setNotes] = useState(row.notes);
  useEffect(() => setNotes(row.notes), [row.notes]);
  // Notes save a second after typing stops (so closing the tab keeps them), and on blur.
  useEffect(() => {
    if (notes === row.notes) return;
    const t = setTimeout(() => onSave({ ...row, notes }), 1000);
    return () => clearTimeout(t);
  }, [notes, row]);
  const hasRound = ROUND_STAGES.has(row.status);
  const closed = row.status === 'Rejected' || row.status === 'Withdrawn';

  // Read the input itself: a blur can land before the last keystroke's re-render.
  const commitNotes = (e: FocusEvent) => {
    const value = (e.target as HTMLInputElement).value.trim();
    if (value !== row.notes) onSave({ ...row, notes: value });
  };
  const setStatus = (status: Stage) => onSave({ ...row, status, round: ROUND_STAGES.has(status) ? (row.round ?? 1) : null });

  return (
    <li
      class={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 last:border-0 md:gap-y-0 md:py-2 ${GRID} ${
        closed ? 'opacity-60' : ''
      }`}
    >
      {/* Application */}
      <div class="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          class="avatar flex size-6 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold"
          style={{ '--h': companyHue(row.company || row.role) }}
        >
          {(row.company || row.role).charAt(0).toUpperCase()}
        </span>
        <div class="min-w-0">
          <div class="truncate text-[13.5px] font-medium text-fg" title={row.company}>
            {row.company || '—'}
          </div>
          <div class="flex min-w-0 items-center gap-1 text-[12.5px] text-muted">
            {row.url ? (
              <a href={row.url} target="_blank" rel="noopener noreferrer" class="truncate hover:text-fg hover:underline" title={row.role}>
                {row.role || 'Posting'}
              </a>
            ) : (
              <span class="truncate" title={row.role}>
                {row.role}
              </span>
            )}
            {row.url && <ArrowUpRightIcon size={11} class="shrink-0 text-subtle" />}
          </div>
        </div>
      </div>

      {/* Remove (top-right on mobile, last column on desktop) */}
      <button
        type="button"
        aria-label={`Remove ${row.company} ${row.role}`}
        title="Remove"
        onClick={() => confirm(`Remove ${[row.company, row.role].filter(Boolean).join(' – ')} from your tracker?`) && onRemove(row.id)}
        class="col-start-2 row-start-1 flex size-7 items-center justify-center rounded-md text-subtle hover:bg-surface-2 hover:text-rose-500 md:col-start-6"
      >
        <XIcon size={14} />
      </button>

      {/* Status + round + applied: one line on mobile */}
      <div class="col-span-2 flex flex-wrap items-center gap-2 md:contents">
        <label class="relative flex w-44 min-w-0 items-center md:col-start-2 md:row-start-1 md:w-auto">
          <span class={`pointer-events-none absolute left-2.5 size-1.5 rounded-full ${STAGE_DOT[row.status]}`} />
          <select
            aria-label="Status"
            value={row.status}
            onChange={(e) => setStatus((e.target as HTMLSelectElement).value as Stage)}
            class={`${input} w-full min-w-0 pl-6`}
          >
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABEL[s] ?? s}
              </option>
            ))}
          </select>
        </label>
        <div class="md:col-start-3 md:row-start-1">
          {hasRound ? (
            <input
              type="number"
              aria-label="Interview round"
              title="Interview round"
              min={1}
              max={20}
              value={row.round ?? 1}
              onChange={(e) => {
                const n = Math.round(Number((e.target as HTMLInputElement).value));
                if (n >= 1 && n <= 20 && n !== row.round) onSave({ ...row, round: n });
              }}
              class={`${input} tabular w-16`}
            />
          ) : (
            <span class="hidden px-2 text-[13px] text-subtle md:inline">—</span>
          )}
        </div>
        <input
          type="date"
          aria-label="Date applied"
          value={row.applied}
          onChange={(e) => onSave({ ...row, applied: (e.target as HTMLInputElement).value })}
          class={`${input} tabular w-[8.5rem] md:col-start-4 md:row-start-1`}
        />
      </div>

      {/* Notes */}
      <input
        type="text"
        aria-label="Notes"
        placeholder="Notes"
        value={notes}
        maxLength={LIMITS.notes}
        onInput={(e) => setNotes((e.target as HTMLInputElement).value)}
        onBlur={commitNotes}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        title={row.notes}
        class={`${input} col-span-2 w-full min-w-0 md:col-span-1 md:col-start-5 md:row-start-1`}
      />
    </li>
  );
}
