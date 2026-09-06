'use client';

// Review-and-send step for an OpenAlex correction report.
//
// Why a modal rather than the old one-click "open the prefilled form": the
// ticket is free-text prose submitted in the user's name, and half of it is
// text Paperazzi wrote. They should read it before it goes. It also gives the
// `[fill in: …]` spots somewhere to be filled.
//
// On sending — the important design constraint is that WE CANNOT KNOW whether
// this browser has a working mail handler. Plenty of people live in webmail,
// where a `mailto:` link does nothing at all and does so silently. So the
// send button never depends on it: clicking always copies the report and
// always reveals the address in plain sight, and the mailto: is a plain <a>
// that helps when a handler exists. A dead-end is impossible.
//
// Mounted once per route tree (PaperazziApp, CurateDashboard); it listens on
// the event bus, so call sites just emit a report and forget about it.

import { useEffect, useMemo, useState } from 'react';
import {
  Mail,
  Copy,
  Check,
  ExternalLink,
  X,
  AlertTriangle,
  UserPlus,
} from 'lucide-react';
import { on } from '@/utils/eventBus';
import {
  buildComposeUrl,
  reportNeedsInput,
  OPENALEX_CLAIM_AUTHOR_URL,
  OPENALEX_CONTACT_URL,
  OPENALEX_HOME_URL,
  OPENALEX_SUPPORT_EMAIL,
  type CorrectionReport,
} from '@/utils/correctionForms';

type CopyTarget = 'report' | 'address' | 'subject' | null;
/** Which send route the user picked; drives the help panel below the
 *  buttons. Null until they choose one. */
type Route = 'email' | 'form' | null;

export default function CorrectionReportModal() {
  const [report, setReport] = useState<CorrectionReport | null>(null);
  // The body is editable — the user completes the [fill in: …] spots and can
  // rewrite anything they disagree with before it goes out under their name.
  const [body, setBody] = useState('');
  const [copied, setCopied] = useState<CopyTarget>(null);
  // Which route they picked. Each reveals what that route needs pasted:
  // the support address for email, the subject line for the web form.
  const [route, setRoute] = useState<Route>(null);

  useEffect(
    () =>
      on('correction-report', ({ report: r }) => {
        setReport(r);
        setBody(r.body);
        setCopied(null);
        setRoute(null);
      }),
    [],
  );

  useEffect(() => {
    if (!report) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReport(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [report]);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 2500);
    return () => window.clearTimeout(t);
  }, [copied]);

  // Recomputed from the edited body so the draft carries the user's edits,
  // not the text we generated. Safe when there's no report — the hook has to
  // run before the early return below.
  //
  // `compactBody` needs the same treatment. It is the pre-computed
  // abstract-dropped variant used when the full text won't fit a mailto:,
  // and it is only valid while the body is still ours — the moment the user
  // edits, sending it would silently ship the version without their changes.
  // So once edited, both variants become the edited text and the length
  // fallback degrades to trim-and-clipboard, which never loses an edit.
  const compose = useMemo(() => {
    if (!report) return null;
    const edited = body !== report.body;
    const current = {
      ...report,
      body,
      compactBody: edited ? body : report.compactBody,
    };
    return {
      mail: buildComposeUrl(current, 'mail'),
      gmail: buildComposeUrl(current, 'gmail'),
      outlook: buildComposeUrl(current, 'outlook'),
    };
  }, [report, body]);

  if (!report || !compose) return null;

  const incomplete = reportNeedsInput(body);

  const copy = async (text: string, what: CopyTarget) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  // Fires alongside the <a href="mailto:…"> — we do NOT preventDefault, so a
  // configured mail app still opens a prefilled draft. Everything here is the
  // fallback for when it doesn't.
  const handleEmailClick = () => {
    setRoute('email');
    void copy(body, 'report');
  };

  // The form ignores prefill params (see OPENALEX_CONTACT_URL), so opening
  // it is all the link can do. The panel below does the rest: it lays out the
  // form's two fields with a copy button each, in the order they're filled.
  // No pre-copy here — with two values and one clipboard, copying eagerly
  // would just decide wrongly which one they wanted.
  const handleFormClick = () => setRoute('form');

  return (
    <div
      className='fixed inset-0 overlay-soft flex items-center justify-center z-50'
      onClick={() => setReport(null)}
    >
      <div
        className='surface-card rounded-lg border border-app p-4 max-w-xl w-full mx-4 shadow-lg max-h-[85vh] overflow-y-auto'
        onClick={(e) => e.stopPropagation()}
        role='dialog'
        aria-modal='true'
        aria-label='Review correction report'
      >
        <div className='flex items-center justify-between mb-3'>
          <div className='flex items-center gap-2'>
            <Mail size={16} className='text-stone-500' />
            <h3 className='text-sm font-medium text-stone-900'>
              Report this to OpenAlex
            </h3>
          </div>
          <button
            onClick={() => setReport(null)}
            className='text-stone-400 hover:text-stone-600 transition'
            aria-label='Close'
          >
            <X size={18} />
          </button>
        </div>

        <p className='text-xs text-stone-600 leading-snug mb-2'>
          OpenAlex takes corrections as plain reports — their curators check
          the evidence and apply the fix. Read it over, fill in anything in
          brackets, then send it whichever way suits you.
        </p>

        {incomplete && (
          <p className='flex items-start gap-1.5 text-xs banner-warning rounded-md px-2 py-1.5 mb-2 text-stone-800'>
            <AlertTriangle size={13} className='mt-0.5 flex-shrink-0' />
            <span>
              Some parts are still marked <code>[fill in: …]</code>. A report
              without a specific correct value and a checkable URL usually
              can&apos;t be acted on.
            </span>
          </p>
        )}

        <label htmlFor='correction-report-body' className='sr-only'>
          Report text
        </label>
        <textarea
          id='correction-report-body'
          value={body}
          onChange={(e) => setBody(e.target.value)}
          spellCheck={false}
          rows={13}
          className='w-full rounded-md border border-app bg-white/70 p-2 font-mono text-[11px] leading-relaxed text-stone-800 focus:outline-none focus:ring-1 focus:ring-stone-400'
        />

        {/* Two equal routes, each with its cost stated under it. Email leads
            because it needs no account. The captions live inside the grid
            cells rather than in one row beneath, so they stay attached to
            their own button when the grid collapses to one column. */}
        <div className='grid grid-cols-1 sm:grid-cols-2 gap-x-2 gap-y-3 mt-3'>
          <div className='flex flex-col items-center gap-1'>
            <a
              href={compose.mail.url}
              onClick={handleEmailClick}
              className='w-full inline-flex items-center justify-center gap-1.5 rounded-lg banner-info px-3 py-2 text-xs font-medium text-accent-strong transition hover:brightness-95'
            >
              <Mail size={14} />
              Email it to OpenAlex
            </a>
            <span className='text-[11px] text-stone-500'>
              No account needed
            </span>
          </div>
          <div className='flex flex-col items-center gap-1'>
            <a
              href={OPENALEX_CONTACT_URL}
              onClick={handleFormClick}
              target='_blank'
              rel='noopener noreferrer'
              className='w-full inline-flex items-center justify-center gap-1.5 rounded-lg button-secondary px-3 py-2 text-xs font-medium transition'
            >
              <ExternalLink size={14} />
              Use the web form
            </a>
            <span className='text-[11px] text-stone-500'>
              Needs a free OpenAlex account
            </span>
          </div>
        </div>

        {/* Revealed on the email route. A `mailto:` does nothing at all when
            no handler is registered, and says nothing about it — so this
            panel assumes it failed and offers the two routes that don't
            depend on one: a webmail compose window (still fully prefilled,
            so still one click) or the address to send to by hand. */}
        {route === 'email' && (
          <div className='mt-3 rounded-md border border-app surface-muted px-3 py-2.5'>
            <p className='text-xs text-stone-700 leading-snug'>
              No mail app opened? That&apos;s normal if you use webmail —
              open a prefilled draft instead:
            </p>
            <div className='mt-1.5 flex flex-wrap items-center gap-2'>
              <a
                href={compose.gmail.url}
                target='_blank'
                rel='noopener noreferrer'
                className='inline-flex items-center gap-1.5 rounded-md border border-app bg-white/60 px-2.5 py-1 text-[11px] font-medium text-stone-700 transition hover:text-stone-900'
              >
                <ExternalLink size={12} />
                Gmail
              </a>
              <a
                href={compose.outlook.url}
                target='_blank'
                rel='noopener noreferrer'
                className='inline-flex items-center gap-1.5 rounded-md border border-app bg-white/60 px-2.5 py-1 text-[11px] font-medium text-stone-700 transition hover:text-stone-900'
              >
                <ExternalLink size={12} />
                Outlook
              </a>
            </div>

            <p className='mt-2.5 text-xs text-stone-700 leading-snug'>
              {copied === 'report'
                ? 'Or send it yourself — the report is on your clipboard:'
                : 'Or send it yourself, to:'}
            </p>
            <div className='mt-1.5 flex flex-wrap items-center gap-2'>
              <code className='select-all rounded bg-white/70 px-2 py-1 font-mono text-xs text-stone-800'>
                {OPENALEX_SUPPORT_EMAIL}
              </code>
              <button
                type='button'
                onClick={() => void copy(OPENALEX_SUPPORT_EMAIL, 'address')}
                className='inline-flex items-center gap-1 rounded-md border border-app bg-white/60 px-2 py-1 text-[11px] text-stone-700 transition hover:text-stone-900'
              >
                {copied === 'address' ? <Check size={12} /> : <Copy size={12} />}
                {copied === 'address' ? 'Copied' : 'Copy address'}
              </button>
            </div>
            {!compose.mail.fullText && (
              <p className='mt-1.5 text-[11px] leading-snug text-stone-500'>
                The mail-app draft could not hold the whole report
                {compose.gmail.fullText
                  ? ' — the Gmail and Outlook drafts can, and the full text is also on your clipboard.'
                  : ', so the full text is on your clipboard.'}
              </p>
            )}
          </div>
        )}

        {/* Revealed on the web-form route. The form has two fields the user
            fills by hand and ignores prefill params, so mirror those fields
            in the order they're filled, with a copy button each — one
            clipboard, two values, so they choose when to load which. */}
        {route === 'form' && (
          <div className='mt-3 rounded-md border border-app surface-muted px-3 py-2.5'>
            <p className='text-xs text-stone-700 leading-snug'>
              The form asks for two things. Copy each in turn:
            </p>

            <div className='mt-2 space-y-2'>
              <div>
                <p className='text-[11px] font-medium text-stone-600'>
                  1. Subject
                </p>
                <div className='mt-1 flex flex-wrap items-center gap-2'>
                  <code className='select-all rounded bg-white/70 px-2 py-1 font-mono text-xs text-stone-800'>
                    {report.subject}
                  </code>
                  <button
                    type='button'
                    onClick={() => void copy(report.subject, 'subject')}
                    className='inline-flex items-center gap-1 rounded-md border border-app bg-white/60 px-2 py-1 text-[11px] text-stone-700 transition hover:text-stone-900'
                  >
                    {copied === 'subject' ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                    {copied === 'subject' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              <div>
                <p className='text-[11px] font-medium text-stone-600'>
                  2. What&apos;s going on?
                </p>
                <div className='mt-1 flex flex-wrap items-center gap-2'>
                  <span className='text-[11px] text-stone-500'>
                    the report above
                  </span>
                  <button
                    type='button'
                    onClick={() => void copy(body, 'report')}
                    className='inline-flex items-center gap-1 rounded-md border border-app bg-white/60 px-2 py-1 text-[11px] text-stone-700 transition hover:text-stone-900'
                  >
                    {copied === 'report' ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                    {copied === 'report' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>

            <p className='mt-2 text-[11px] leading-snug text-stone-500'>
              You need to be signed in to submit. The form fills in your name
              and email from your account — you never type them.
            </p>
          </div>
        )}

        <div className='mt-3 flex items-center gap-2'>
          <button
            type='button'
            onClick={() => void copy(body, 'report')}
            className='inline-flex items-center gap-1.5 rounded-md border border-app px-2.5 py-1.5 text-xs text-stone-700 transition hover:text-stone-900'
          >
            {copied === 'report' ? <Check size={13} /> : <Copy size={13} />}
            {copied === 'report' ? 'Copied' : 'Copy report'}
          </button>
          <span className='text-[11px] text-stone-500'>
            Nothing is sent until you send it.
          </span>
        </div>

        {/* Account pitch. Placed last, and framed by what it unlocks rather
            than as a signup ask — this is the moment the user has a concrete
            reason to want one. */}
        <div className='mt-3 border-t border-app pt-3'>
          <p className='flex items-start gap-1.5 text-[11px] leading-snug text-stone-600'>
            <UserPlus
              size={13}
              className='mt-0.5 flex-shrink-0 text-stone-400'
            />
            <span>
              A free OpenAlex account is worth the minute it takes: you can
              file reports straight from their form instead of by email — and
              you can{' '}
              <a
                href={OPENALEX_CLAIM_AUTHOR_URL}
                target='_blank'
                rel='noopener noreferrer'
                className='underline underline-offset-2 hover:text-stone-800'
              >
                claim your own author profile
              </a>
              , which lets you fix your works, your name, and duplicate
              profiles yourself — no report needed.{' '}
              <a
                href={OPENALEX_HOME_URL}
                target='_blank'
                rel='noopener noreferrer'
                className='font-medium text-accent-strong underline underline-offset-2'
              >
                Create an account →
              </a>
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
