import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { CheckIcon, ChevronDownIcon } from './icons.tsx';

interface DropdownProps {
  label: string;
  /** Text shown after the label when something is selected, e.g. "Software +1". */
  summary?: string;
  active?: boolean;
  align?: 'left' | 'right';
  children: (close: () => void) => ComponentChildren;
}

export function Dropdown({ label, summary, active, align = 'left', children }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div class="relative" ref={ref}>
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        class={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] whitespace-nowrap transition-colors ${
          active
            ? 'border-line-strong bg-surface-2 text-fg'
            : 'border-line bg-surface text-muted hover:border-line-strong hover:text-fg'
        }`}
      >
        <span>{label}</span>
        {summary && <span class="font-medium text-fg">{summary}</span>}
        <ChevronDownIcon size={14} class={`text-subtle transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div
          role="menu"
          class={`absolute z-30 mt-1.5 max-h-80 min-w-52 overflow-auto rounded-xl border border-line-strong bg-surface p-1 shadow-2xl shadow-black/20 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

interface Option {
  value: string;
  label: string;
  count?: number;
  dot?: string;
}

interface MultiSelectProps {
  label: string;
  options: Option[];
  selected: string[];
  onChange: (next: string[]) => void;
  /** What an empty selection means, shown in the menu. */
  allLabel?: string;
}

export function MultiSelect({ label, options, selected, onChange, allLabel = 'All' }: MultiSelectProps) {
  const first = options.find((o) => o.value === selected[0]);
  const summary = selected.length
    ? `${first?.label ?? selected[0]}${selected.length > 1 ? ` +${selected.length - 1}` : ''}`
    : undefined;
  const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);

  return (
    <Dropdown label={label} summary={summary} active={selected.length > 0}>
      {() => (
        <>
          <MenuItem checked={selected.length === 0} onClick={() => onChange([])}>
            <span class="flex-1">{allLabel}</span>
          </MenuItem>
          <div class="my-1 h-px bg-line" />
          {options.map((o) => (
            <MenuItem key={o.value} checked={selected.includes(o.value)} onClick={() => toggle(o.value)}>
              {o.dot && <span class="size-2 shrink-0 rounded-full" style={{ background: o.dot }} />}
              <span class="flex-1 truncate">{o.label}</span>
              {o.count !== undefined && <span class="tabular text-xs text-subtle">{o.count.toLocaleString()}</span>}
            </MenuItem>
          ))}
        </>
      )}
    </Dropdown>
  );
}

export function MenuItem({ checked, onClick, children }: { checked: boolean; onClick: () => void; children: ComponentChildren }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={onClick}
      class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2"
    >
      <span
        class={`flex size-4 shrink-0 items-center justify-center rounded border ${
          checked ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong'
        }`}
      >
        {checked && <CheckIcon size={11} stroke-width={3} />}
      </span>
      {children}
    </button>
  );
}

interface SingleSelectProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  defaultValue: T;
  align?: 'left' | 'right';
}

export function SingleSelect<T extends string>({ label, value, options, onChange, defaultValue, align }: SingleSelectProps<T>) {
  const current = options.find((o) => o.value === value);
  return (
    <Dropdown label={label} summary={current?.label} active={value !== defaultValue} align={align}>
      {(close) =>
        options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="menuitemradio"
            aria-checked={o.value === value}
            onClick={() => {
              onChange(o.value);
              close();
            }}
            class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2"
          >
            <span class="w-4 text-accent">{o.value === value && <CheckIcon size={14} />}</span>
            {o.label}
          </button>
        ))
      }
    </Dropdown>
  );
}
