// Reporting OpenAlex data errors.
//
// HISTORY — why this file changed shape. OpenAlex used to take corrections
// through two Google Forms, and this module built prefilled links into them
// (entry.<id> params, a `emailAddress=` param, a multi-page merge flow). Both
// forms are now retired; they render only:
//
//   "This form is retired. To report or fix errors in OpenAlex,
//    see https://help.openalex.org/how-to/fixing-errors/"
//
// The replacement is a free-text ticket. OpenAlex's AI agents read every
// report, verify it against the evidence, and apply the fix — so there are no
// fields to prefill any more, only prose to get right. Their guidance: a
// report is actionable when it carries four things.
//
//   1. The record's ID or DOI — not just a title.
//   2. What's wrong — the specific field or claim.
//   3. What's right — the correct value.
//   4. Evidence — a URL they can check.
//
// So this module composes THAT, and the UI hands it to the user to send.
// Two delivery routes, deliberately in this order:
//
//   • mailto:support@openalex.org — no account needed, and the user's own
//     mail client supplies the return address, so OpenAlex can reply to the
//     person who actually saw the error. Paperazzi never handles an email
//     address at any point in this flow.
//   • https://openalex.org/contact — the web form. Same destination, but it
//     requires a free OpenAlex account, so it's offered second and labelled.
//
// Author profiles are the exception to all of this: they're self-serve now
// (claim the profile, fix it yourself), so there's no report to compose —
// see OPENALEX_CLAIM_AUTHOR_URL.
//
// Docs: https://help.openalex.org/access/fixing-errors/

import { normalizeId } from '@/utils/normalizeId';
import { emit } from '@/utils/eventBus';

/** Where reports go when the user has no OpenAlex account (or doesn't want
 *  to make one). Confirmed on openalex.org/contact: "Or skip the form and
 *  just email us at support@openalex.org — that works too." */
export const OPENALEX_SUPPORT_EMAIL = 'support@openalex.org';

/**
 * The ticket form. Requires a free OpenAlex account to submit.
 *
 * It does NOT accept prefill query params — verified against the live form:
 * `?subject=…` is ignored and the Subject box renders empty (placeholder "A
 * one-line summary", `<input id="sf-subject" maxlength="150">`). Don't add
 * one back. The form has two fields the user fills by hand — Subject and
 * "What's going on?" — so the UI hands them both values ready to paste.
 *
 * It also fills in the submitter itself ("Filing as <name> <email>") from the
 * signed-in account, which is why Paperazzi has no business storing an email
 * address anywhere in this flow.
 */
export const OPENALEX_CONTACT_URL = 'https://openalex.org/contact';

/** Reference page for the whole corrections process. Replaces the old
 *  Zendesk "Fix errors in OpenAlex" article, which is superseded. */
export const OPENALEX_FIX_ERRORS_URL =
  'https://help.openalex.org/access/fixing-errors/';

/** Where an account is made. OpenAlex's own instruction is "sign in at
 *  openalex.org (create a free account if you don't have one)", so link the
 *  site rather than guessing at a signup path that may move. */
export const OPENALEX_HOME_URL = 'https://openalex.org/';

/** Author profiles are fixed by claiming them, not by filing a ticket. */
export const OPENALEX_CLAIM_AUTHOR_URL =
  'https://help.openalex.org/access/fixing-errors/authors/';

/** Shown in the ticket footer so OpenAlex can trace a batch of reports back
 *  to the tool that generated them if the shape of them ever goes wrong. */
const PAPERAZZI_URL = 'https://paperazzi.vercel.app';

/**
 * Marks a spot only the user can fill in. Kept as a literal `[...]` so it is
 * obvious in a mail draft, and machine-detectable here (`reportNeedsInput`)
 * so the UI can nudge before sending rather than letting a half-written
 * ticket reach OpenAlex — who are explicit that vague reports are unfixable.
 */
const PLACEHOLDER_RE = /\[fill in:[^\]]*\]/;

/** Mail clients and browsers disagree on how long a mailto: URL may be;
 *  older Outlook truncates around 2048 characters. Stay clear of it. */
export const MAILTO_URL_BUDGET = 1800;

/** Webmail compose links are ordinary https URLs, which browsers carry far
 *  more of than a protocol handler will. Still bounded — a runaway URL is a
 *  broken page rather than a truncated draft. */
export const WEBMAIL_URL_BUDGET = 7000;

/** The web form's Subject box is `maxlength="150"`, so anything longer is
 *  silently clipped when pasted. Subjects are built short, but cap them here
 *  so a future change can't quietly overflow it. */
export const MAX_SUBJECT_LENGTH = 150;

/** CRLF: a plain \n collapses into one run-on paragraph in several clients. */
const NL = '\r\n';

/** The wording of one report variant. */
export interface CorrectionWording {
  /** Used in the subject line. */
  summary: string;
  /** Fills the ticket's "What's wrong" line. */
  whatsWrong: string;
  /** Fills "What's right" when Paperazzi can't supply the value itself. */
  whatsRight: string;
}

export interface CorrectionType extends CorrectionWording {
  id: string;
  /** Short label on the UI pill. */
  pill: string;
  /**
   * Wording to use when the record ALREADY HAS the thing in question, which
   * makes it a different report: "this is wrong" rather than "this is
   * missing". Only the abstract type distinguishes the two — a record either
   * has an abstract that needs replacing, or none that needs supplying, and
   * telling a curator the wrong one wastes their time.
   */
  whenPresent?: CorrectionWording;
  /** True for the one type that can carry abstract text. */
  needsAbstract?: boolean;
}

/**
 * The correction kinds Paperazzi can pre-compose. Ordered for the UI: the two
 * most common fixes first, then merges.
 *
 * Note what is NOT here: open-access status. It's the single most common
 * report OpenAlex receives and about half of those reports are wrong — the
 * usual cause being someone checking from inside their institution's network,
 * where a paywalled article looks free. Paperazzi can't tell the difference
 * from the browser, so it doesn't offer a one-click way to get it wrong.
 */
export const CORRECTION_TYPES: CorrectionType[] = [
  {
    id: 'title',
    pill: 'Title',
    summary: 'wrong title',
    whatsWrong: 'The title on this record is wrong or incomplete.',
    whatsRight: '[fill in: the correct title]',
  },
  {
    id: 'abstract',
    pill: 'Abstract',
    // Default: the record has no abstract at all.
    summary: 'missing abstract',
    whatsWrong: 'This record has no abstract.',
    whatsRight: '[fill in: the abstract text]',
    // The record does have one, so the ask is a replacement. The text it
    // currently shows is quoted into the report — that's the evidence of
    // the problem, and without it a curator can't see what we saw.
    whenPresent: {
      summary: 'wrong abstract',
      whatsWrong:
        'The abstract on this record is wrong — it is garbled, truncated, ' +
        'or belongs to a different work. It is quoted below as it currently ' +
        'appears.',
      whatsRight: '[fill in: the correct abstract text]',
    },
    needsAbstract: true,
  },
  {
    id: 'merge',
    pill: 'Duplicate',
    summary: 'duplicate records',
    whatsWrong: 'This work appears more than once in OpenAlex.',
    whatsRight: '[fill in: which record should be kept]',
  },
];

export const getCorrectionType = (id: string): CorrectionType | undefined =>
  CORRECTION_TYPES.find((t) => t.id === id);

/**
 * The wording a type resolves to for a given record. `hasValue` means the
 * record already holds the field being corrected (today: it has an abstract).
 */
export function correctionWording(
  type: CorrectionType | undefined,
  hasValue: boolean,
): CorrectionWording | undefined {
  if (!type) return undefined;
  return hasValue && type.whenPresent ? type.whenPresent : type;
}

/**
 * One-line description of what a pill will report, for its tooltip — so the
 * button says "wrong abstract" or "no abstract" before it's clicked, not
 * only inside the drafted report.
 */
export function describeCorrection(typeId: string, hasValue: boolean): string {
  return (
    correctionWording(getCorrectionType(typeId), hasValue)?.whatsWrong ??
    'Report a problem with this record.'
  );
}

/**
 * A composed, ready-to-send report.
 *
 * `body` is the full text. `compactBody` is the same report with any bulky
 * quoted material (a recovered abstract) dropped in favour of the evidence
 * URL that contains it — used when the full text would overflow a mailto:
 * URL. It is not a lesser report: the evidence URL is what OpenAlex verifies
 * against anyway.
 */
export interface CorrectionReport {
  /** OpenAlex work id the report is about, bare (e.g. `W2741809807`). */
  workId: string;
  subject: string;
  body: string;
  compactBody: string;
  /** True when the body still contains `[fill in: …]` spots. */
  needsInput: boolean;
}

export function reportNeedsInput(body: string): boolean {
  return PLACEHOLDER_RE.test(body);
}

/** Keep a subject inside the web form's 150-character field. */
function clipSubject(subject: string): string {
  return subject.length <= MAX_SUBJECT_LENGTH
    ? subject
    : subject.slice(0, MAX_SUBJECT_LENGTH - 1).trimEnd() + '…';
}

/** Strip the doi.org prefix so DOIs print bare in the ticket. */
function bareDoi(doi: string): string {
  return doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').trim();
}

/**
 * Best available evidence URL for a work, when the caller hasn't supplied a
 * better one. The DOI resolves to the publisher's page, which is what
 * OpenAlex would check by hand anyway.
 */
function defaultEvidence(doi?: string | null): string {
  return doi
    ? `https://doi.org/${bareDoi(doi)}`
    : '[fill in: a URL we can check]';
}

/**
 * Evidence for a recovered abstract. When the text came from Crossref, the
 * Crossref API record IS the evidence — it's machine-readable, so OpenAlex's
 * agent can verify (and re-extract) the abstract without trusting our copy.
 * A landing-page recovery falls back to the DOI.
 */
function abstractEvidence(doi?: string | null, source?: string): string {
  const d = doi ? bareDoi(doi) : '';
  if (!d) return '[fill in: a URL showing the abstract]';
  return source === 'crossref'
    ? `https://api.crossref.org/works/${d}`
    : `https://doi.org/${d}`;
}

export interface BuildReportOpts {
  workId: string;
  doi?: string | null;
  title?: string | null;
  /** A CORRECTION_TYPES id. Omit for a generic "something is wrong" report. */
  typeId?: string;
  /**
   * The abstract the record CURRENTLY shows, if any. Its presence is what
   * turns an abstract report from "this is missing" into "this is wrong",
   * and the text is quoted into the report as evidence.
   *
   * Kept strictly separate from `recoveredAbstract` below: conflating "what
   * OpenAlex has" with "what it should have" produced reports that told
   * curators the opposite of the truth.
   */
  currentAbstract?: string | null;
  /** An abstract obtained elsewhere that the record SHOULD carry. */
  recoveredAbstract?: string;
  /** Where `recoveredAbstract` came from — 'crossref' | 'landing-page'. */
  abstractSource?: string;
  /** OpenAlex ids of duplicate records (merge reports only). */
  duplicateIds?: string[];
}

/** True when a value is real text rather than an empty/whitespace stub. */
const hasText = (v?: string | null): v is string => !!v && v.trim().length > 0;

/**
 * Compose one report in OpenAlex's four-part shape.
 *
 * Everything Paperazzi actually knows is filled in; everything only the user
 * can know is left as a `[fill in: …]` marker for them to complete in the
 * draft. We never invent a "correct value" — an unverified guess submitted at
 * scale is exactly how a correction pipeline gets poisoned.
 */
export function buildCorrectionReport(
  opts: BuildReportOpts,
): CorrectionReport {
  const workId = normalizeId(opts.workId);
  const type = opts.typeId ? getCorrectionType(opts.typeId) : undefined;
  const doi = opts.doi ? bareDoi(opts.doi) : '';

  // Does the record already hold the field we're correcting? Only the
  // abstract type varies on this today.
  const hasCurrent = hasText(opts.currentAbstract);
  const wording = correctionWording(type, hasCurrent);

  const head: string[] = [`Record: https://openalex.org/${workId}`];
  if (doi) head.push(`DOI: ${doi}`);
  if (opts.title) head.push(`Title as indexed: ${opts.title}`);

  let whatsWrong =
    wording?.whatsWrong ??
    '[fill in: the specific field or claim that is wrong]';
  let whatsRight = wording?.whatsRight ?? '[fill in: the correct value]';
  let evidence = defaultEvidence(opts.doi);
  const quoted: string[] = [];

  if (type?.id === 'abstract') {
    // What the record shows now — the evidence that it's wrong.
    if (hasCurrent) {
      quoted.push(
        `Abstract currently shown:${NL}${opts.currentAbstract!.trim()}`,
      );
    }
    // A better one we actually hold, which answers "what's right" outright.
    if (hasText(opts.recoveredAbstract)) {
      whatsRight = hasCurrent
        ? 'The correct abstract, from the publisher, is quoted below.'
        : 'The publisher-deposited abstract is available and is quoted below.';
      evidence = abstractEvidence(opts.doi, opts.abstractSource);
      quoted.push(
        `${hasCurrent ? 'Correct abstract' : 'Abstract'}:${NL}${opts.recoveredAbstract.trim()}`,
      );
    }
  } else if (type?.id === 'merge') {
    const dups = (opts.duplicateIds ?? []).map(normalizeId).filter(Boolean);
    if (dups.length > 0) {
      whatsWrong =
        `This work appears more than once in OpenAlex. ` +
        `${workId} and ${dups.join(', ')} are the same work.`;
      whatsRight =
        `Merge ${dups.length === 1 ? 'the duplicate' : 'the duplicates'} ` +
        `into one record.`;
      evidence = [
        `https://openalex.org/${workId}`,
        ...dups.map((d) => `https://openalex.org/${d}`),
      ].join(`${NL}          `);
    }
  }

  const sections = [
    head.join(NL),
    `What's wrong: ${whatsWrong}`,
    `What's right: ${whatsRight}`,
    `Evidence: ${evidence}`,
  ];

  const footer = `--${NL}Reported via Paperazzi (${PAPERAZZI_URL})`;
  const withQuote = [...sections, ...quoted, footer];
  const withoutQuote = [...sections, footer];

  const summary = wording?.summary ?? 'data error';
  return {
    workId,
    subject: clipSubject(`Correction: ${workId} — ${summary}`),
    body: withQuote.join(NL + NL),
    compactBody: withoutQuote.join(NL + NL),
    needsInput: reportNeedsInput(withQuote.join(NL)),
  };
}

/**
 * Fold several reports into one ticket.
 *
 * Worth doing because the web form now costs an account and every route
 * costs the user a send: twenty separate tickets for one journal's worth of
 * missing abstracts is worse for both sides than one listing twenty records.
 * OpenAlex's guidance asks for specificity, not for one record per ticket —
 * each entry below still carries its own four parts.
 */
export function buildBatchReport(
  reports: CorrectionReport[],
): CorrectionReport | null {
  if (reports.length === 0) return null;
  if (reports.length === 1) return reports[0];

  const footer = `--${NL}Reported via Paperazzi (${PAPERAZZI_URL})`;
  const strip = (s: string) => s.replace(footer, '').trimEnd();

  const intro =
    `${reports.length} corrections, one per record below. ` +
    `Each entry gives the record, what's wrong, what's right, and evidence.`;

  const join = (pick: (r: CorrectionReport) => string) =>
    [
      intro,
      ...reports.map(
        (r, i) => `── ${i + 1}/${reports.length} ──${NL}${strip(pick(r))}`,
      ),
      footer,
    ].join(NL + NL);

  const body = join((r) => r.body);
  return {
    workId: reports[0].workId,
    subject: clipSubject(`Corrections: ${reports.length} records`),
    body,
    compactBody: join((r) => r.compactBody),
    needsInput: reportNeedsInput(body),
  };
}

/**
 * Where a composed report can be sent from.
 *
 * `mail` is the OS handler, which is the best experience when one exists and
 * completely silent when one doesn't — plenty of people live in webmail. So
 * the webmail targets aren't a nicety: they're what makes one-click sending
 * possible for those users at all. Each accepts recipient, subject and body
 * as query params, so the compose window opens fully populated.
 */
export type ComposeTarget = 'mail' | 'gmail' | 'outlook';

const COMPOSE_BASE: Record<
  ComposeTarget,
  { url: string; subjectParam: string; budget: number }
> = {
  mail: {
    url: `mailto:${OPENALEX_SUPPORT_EMAIL}?`,
    subjectParam: 'subject',
    budget: MAILTO_URL_BUDGET,
  },
  gmail: {
    url: `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(
      OPENALEX_SUPPORT_EMAIL,
    )}&`,
    subjectParam: 'su',
    budget: WEBMAIL_URL_BUDGET,
  },
  outlook: {
    url: `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(
      OPENALEX_SUPPORT_EMAIL,
    )}&`,
    subjectParam: 'subject',
    budget: WEBMAIL_URL_BUDGET,
  },
};

/**
 * Build a compose URL for a report, prefilled with subject and body.
 *
 * Degrades in two steps rather than producing a silently-truncated draft:
 * full body → compact body (quoted abstract dropped, evidence URL kept) →
 * compact body hard-trimmed with a pointer to the clipboard copy. `fullText`
 * tells the caller whether the draft carries the whole report, so the UI can
 * say so and put the complete text on the clipboard instead.
 */
export function buildComposeUrl(
  report: CorrectionReport,
  target: ComposeTarget = 'mail',
): { url: string; fullText: boolean } {
  const spec = COMPOSE_BASE[target];
  const base = `${spec.url}${spec.subjectParam}=${encodeURIComponent(
    report.subject,
  )}&body=`;
  const budget = spec.budget - base.length;

  const full = encodeURIComponent(report.body);
  if (full.length <= budget) return { url: base + full, fullText: true };

  const compact = encodeURIComponent(report.compactBody);
  if (compact.length <= budget) return { url: base + compact, fullText: false };

  // Still too long (a large batch). Trim on a character boundary — slicing
  // encoded text mid-escape would produce an invalid URL.
  const note = `${NL}${NL}[report truncated — full text is on your clipboard]`;
  let text = report.compactBody;
  while (encodeURIComponent(text + note).length > budget && text.length > 0) {
    text = text.slice(0, Math.floor(text.length * 0.9));
  }
  return { url: base + encodeURIComponent(text + note), fullText: false };
}

/**
 * Strip the OpenAlex URL prefix from a paper id so the user is left
 * with the bare work id (e.g. `W2741809807`).
 */
export const toOpenAlexWorkId = (paperId: string): string =>
  normalizeId(paperId);

/**
 * The duplicate Work IDs, normalised and comma-separated with no spaces.
 */
export function buildDuplicateIdList(duplicateIds: string[]): string {
  return duplicateIds.map(normalizeId).join(',');
}

/**
 * Compose a report and hand it to the review modal.
 *
 * This is what UI call sites use — a paper card's flag, a correction pill, a
 * curate row. Nothing opens a third-party page directly any more: the user
 * sees the exact words first, edits them, and chooses how to send. That
 * matters more than it did with the old forms, because a ticket is prose
 * written in their name.
 */
export function openCorrectionReport(opts: BuildReportOpts): void {
  emit('correction-report', { report: buildCorrectionReport(opts) });
}

/** Same, for several records folded into one ticket. No-op when empty. */
export function openBatchCorrectionReport(
  reports: CorrectionReport[],
): void {
  const batch = buildBatchReport(reports);
  if (batch) emit('correction-report', { report: batch });
}
