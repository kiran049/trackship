import { useEffect, useState } from 'preact/hooks';

// Feedback goes out as an ordinary email from the visitor's own mail app:
// nothing is sent to or stored on our server, and no mail service is needed.
export const SUPPORT_EMAIL = 'support@trackship.tech';

const TYPES = ['source', 'bug', 'feature', 'other'] as const;
type FeedbackType = (typeof TYPES)[number];

const INFO: Record<FeedbackType, { label: string; blurb: string; placeholder: string }> = {
  source: {
    label: 'New internship source',
    blurb: 'A GitHub list, job board, careers page, or Discord channel to pull from',
    placeholder: 'Link to the source, and what it covers (e.g. "new-grad + intern roles in Canada, updated daily")',
  },
  bug: {
    label: 'Bug',
    blurb: 'Something broken or wrong: a bad company name, dead link, page not loading',
    placeholder: 'What happened, what you expected, and where (which listing or page, phone or desktop)',
  },
  feature: {
    label: 'Feature request',
    blurb: 'Something that would make this more useful for your search',
    placeholder: 'What would you like to be able to do?',
  },
  other: { label: 'Other', blurb: 'Anything else, including privacy questions', placeholder: "What's on your mind?" },
};

// Some mail apps truncate long mailto: links; this keeps the whole message intact.
const MESSAGE_MAX = 1500;

const field =
  'w-full rounded-lg border border-line bg-surface px-3 text-[14px] text-fg placeholder:text-subtle hover:border-line-strong focus:border-line-strong focus:ring-4 focus:ring-ring focus:outline-none';

export default function FeedbackForm() {
  const [type, setType] = useState<FeedbackType>('source');
  const [message, setMessage] = useState('');
  const [opened, setOpened] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const t = new URLSearchParams(location.search).get('type');
    if (TYPES.includes(t as FeedbackType)) setType(t as FeedbackType);
  }, []);

  const subject = `[${INFO[type].label}] ${message.trim().split('\n')[0]!.slice(0, 60) || 'Feedback'}`;
  const body = `${message.trim()}\n\n(Sent from trackship.tech/feedback)`;
  const mailto = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  const send = (e: Event) => {
    e.preventDefault();
    location.href = mailto;
    setOpened(true);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`To: ${SUPPORT_EMAIL}\nSubject: ${subject}\n\n${body}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked: the text is still in the box to copy by hand
    }
  };

  return (
    <form onSubmit={send} class="flex flex-col gap-5">
      <fieldset>
        <legend class="mb-2 text-[13px] font-medium text-fg">What's it about?</legend>
        <div class="grid gap-2 sm:grid-cols-2">
          {TYPES.map((t) => (
            <label
              key={t}
              class={`flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2.5 transition-colors ${
                type === t ? 'border-accent bg-accent/8' : 'border-line bg-surface hover:border-line-strong'
              }`}
            >
              <span class="flex items-center gap-2 text-[13.5px] font-medium text-fg">
                <input type="radio" name="type" value={t} checked={type === t} onChange={() => setType(t)} class="accent-[var(--accent)]" />
                {INFO[t].label}
              </span>
              <span class="pl-5 text-[12.5px] leading-snug text-muted">{INFO[t].blurb}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label class="flex flex-col gap-1.5">
        <span class="flex items-baseline justify-between text-[13px] font-medium text-fg">
          Details
          <span class="tabular text-[11.5px] font-normal text-subtle">
            {message.length.toLocaleString()} / {MESSAGE_MAX.toLocaleString()}
          </span>
        </span>
        <textarea
          required
          maxLength={MESSAGE_MAX}
          rows={7}
          value={message}
          onInput={(e) => {
            setMessage((e.target as HTMLTextAreaElement).value);
            setOpened(false);
          }}
          placeholder={INFO[type].placeholder}
          class={`${field} resize-y py-2.5 leading-relaxed`}
        />
      </label>

      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-[12.5px] text-muted">
          Opens your email app, addressed to <span class="text-fg">{SUPPORT_EMAIL}</span>.
        </p>
        <div class="flex gap-2">
          <button
            type="button"
            onClick={copy}
            disabled={!message.trim()}
            class="h-10 rounded-lg border border-line px-3 text-[13.5px] text-muted hover:border-line-strong hover:text-fg disabled:opacity-50"
          >
            {copied ? 'Copied' : 'Copy message'}
          </button>
          <button type="submit" class="h-10 rounded-lg bg-fg px-4 text-[13.5px] font-medium text-bg hover:opacity-85">
            Send
          </button>
        </div>
      </div>

      {opened && (
        <p class="rounded-lg bg-surface-2 px-3 py-2.5 text-[13px] text-muted" role="status">
          Your email app should have opened with this message. Nothing happened? Click <strong class="text-fg">Copy message</strong> and
          paste it into an email to <span class="text-fg">{SUPPORT_EMAIL}</span> from Gmail or whatever you use.
        </p>
      )}
    </form>
  );
}
