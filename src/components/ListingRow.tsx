import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { logoUrl } from '../../ingest/logo-url.ts';
import type { Listing } from '../../ingest/types.ts';
import { isNew, postedAt, type UserStatus } from '../lib/filters.ts';
import { companyHue, sourceColor } from '../lib/sources.ts';
import { fullDate, shortAgo } from '../lib/time.ts';
import { ArrowUpRightIcon, BookmarkIcon, CheckIcon, EyeIcon, EyeOffIcon } from './icons.tsx';

// Desktop: one dense grid row. Mobile: the same cells re-flow into a card.
export const ROW_GRID =
  'md:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,11rem)_3.5rem_minmax(0,9.5rem)_10.5rem]';

interface Props {
  listing: Listing;
  status?: UserStatus;
  /** In the signed-in user's tracker. */
  tracked: boolean;
  now: number;
  onStatus: (id: string, status: UserStatus | undefined) => void;
  onToggleApplied: (l: Listing) => void;
  /** Called when the Apply link is clicked (it still opens normally). */
  onApply: (l: Listing) => void;
}

export function ListingRow({ listing: l, status, tracked, now, onStatus, onToggleApplied, onApply }: Props) {
  const closed = l.status === 'closed';
  const fresh = isNew(l, now);
  const toggle = (s: UserStatus) => onStatus(l.id, status === s ? undefined : s);
  const applied = status === 'applied' || tracked;
  const extraLocs = l.locations.length - 1;

  return (
    <li
      class={`group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 border-b border-line px-4 py-3 transition-colors hover:bg-surface-2/60 md:gap-y-0 md:py-2.5 ${ROW_GRID} ${
        closed || status === 'hidden' ? 'opacity-55' : ''
      }`}
    >
      {/* Company */}
      {/* On mobile the company spans the card; the posted time sits over its right end. */}
      <div class="col-span-2 col-start-1 row-start-1 flex min-w-0 items-center gap-2.5 pr-12 md:col-span-1 md:pr-0">
        <CompanyLogo listing={l} />
        <span class="truncate text-[13.5px] font-medium text-fg" title={l.company}>
          {l.company}
        </span>
      </div>

      {/* Role */}
      <div class="col-span-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 md:col-span-1 md:col-start-2 md:row-start-1 md:flex-nowrap">
        <a
          href={l.url}
          target="_blank"
          rel="noopener noreferrer"
          class="min-w-0 text-[13.5px] text-fg decoration-line-strong underline-offset-4 hover:underline md:truncate"
          title={l.title}
        >
          {l.title}
        </a>
        {fresh && !closed && (
          <span class="shrink-0 rounded-full bg-accent/15 px-1.5 py-px text-[10.5px] font-semibold tracking-wide text-accent uppercase">
            New
          </span>
        )}
        {closed && (
          <span class="shrink-0 rounded-full border border-line-strong px-1.5 py-px text-[10.5px] font-medium text-muted">
            Closed
          </span>
        )}
        {l.parseFailed && (
          <span class="shrink-0 rounded-full border border-dashed border-line-strong px-1.5 py-px text-[10.5px] text-muted" title={l.raw}>
            Raw post
          </span>
        )}
        {l.terms.length > 0 && (
          <span class="shrink-0 text-xs whitespace-nowrap text-subtle" title={l.terms.join(', ')}>
            {l.terms.length > 2 ? `${l.terms[0]} +${l.terms.length - 1}` : l.terms.join(' · ')}
          </span>
        )}
      </div>

      {/* Location */}
      <div
        class="col-span-2 row-start-3 min-w-0 truncate text-[13px] text-muted md:col-span-1 md:col-start-3 md:row-start-1"
        title={l.locations.join('\n')}
      >
        {l.locations[0] ?? '—'}
        {extraLocs > 0 && <span class="ml-1 text-subtle">+{extraLocs}</span>}
      </div>

      {/* Posted */}
      <div
        class="tabular col-start-2 row-start-1 justify-self-end text-right text-xs text-subtle md:col-start-4 md:justify-self-stretch md:text-left md:text-[13px]"
        title={`Posted ${fullDate(postedAt(l))}\nFirst seen ${fullDate(l.firstSeenAt)}`}
      >
        {shortAgo(postedAt(l), now)}
      </div>

      {/* Sources */}
      <div class="col-start-1 row-start-4 flex min-w-0 flex-wrap gap-1 pt-1 md:col-start-5 md:row-start-1 md:pt-0">
        {l.sources.map((s) => (
          <a
            key={s.id}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`View on ${s.label}`}
            class="inline-flex h-5 items-center gap-1 rounded-md border border-line px-1.5 text-[11px] text-muted hover:border-line-strong hover:text-fg"
          >
            <span class="size-1.5 rounded-full" style={{ background: sourceColor(s.id) }} />
            {s.label}
          </a>
        ))}
      </div>

      {/* Actions */}
      <div class="col-start-2 row-start-4 flex items-center justify-end gap-0.5 pt-1 md:col-start-6 md:row-start-1 md:pt-0">
        <ActionButton label={status === 'saved' ? 'Unsave' : 'Save'} active={status === 'saved'} onClick={() => toggle('saved')}>
          <BookmarkIcon size={15} filled={status === 'saved'} />
        </ActionButton>
        <ActionButton
          label={tracked ? 'In your tracker (click to remove)' : applied ? 'Unmark applied' : 'Mark applied'}
          active={applied}
          tone="green"
          onClick={() => onToggleApplied(l)}
        >
          <CheckIcon size={15} />
        </ActionButton>
        <ActionButton label={status === 'hidden' ? 'Unhide' : 'Hide'} active={status === 'hidden'} onClick={() => toggle('hidden')}>
          {status === 'hidden' ? <EyeIcon size={15} /> : <EyeOffIcon size={15} />}
        </ActionButton>
        <a
          href={l.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onApply(l)}
          class="ml-1.5 inline-flex h-7 items-center gap-1 rounded-md bg-fg px-2.5 text-xs font-medium text-bg transition-opacity hover:opacity-85"
        >
          Apply
          <ArrowUpRightIcon size={13} />
        </a>
      </div>
    </li>
  );
}

/** Favicon on a white tile (so dark logos stay visible in dark mode); letter avatar if there's none. */
function CompanyLogo({ listing: l }: { listing: Listing }) {
  const [failed, setFailed] = useState(false);
  if (l.domain && !failed) {
    return (
      <span
        aria-hidden="true"
        class="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md bg-white ring-1 ring-black/8 dark:ring-white/10"
      >
        <img
          src={logoUrl(l.domain)}
          alt=""
          width={l.logoSmall ? 16 : 24}
          height={l.logoSmall ? 16 : 24}
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          onError={() => setFailed(true)}
          class={l.logoSmall ? 'size-4' : 'size-full object-contain p-0.5'}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      class="avatar flex size-6 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold"
      style={{ '--h': companyHue(l.company) }}
    >
      {l.company.charAt(0).toUpperCase()}
    </span>
  );
}

function ActionButton({
  label,
  active,
  tone,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  tone?: 'green';
  onClick: () => void;
  children: ComponentChildren;
}) {
  const activeCls = tone === 'green' ? 'text-emerald-500 bg-emerald-500/10' : 'text-accent bg-accent/10';
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      class={`flex size-7 items-center justify-center rounded-md transition-colors ${
        active ? activeCls : 'text-subtle hover:bg-surface-2 hover:text-fg'
      }`}
    >
      {children}
    </button>
  );
}
