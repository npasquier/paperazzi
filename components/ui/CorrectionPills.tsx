'use client';

import {
  CORRECTION_TYPES,
  describeCorrection,
  openCorrectionReport,
} from '@/utils/correctionForms';

/**
 * Row of one-click "pills" for OpenAlex corrections. Each pill composes a
 * report for that kind of problem (Title, Abstract, Duplicate) and opens it
 * for review — the user completes anything only they can know, then sends it.
 */
export function CorrectionPills({
  workId,
  doi,
  title,
  currentAbstract,
  label = 'Fix:',
  className = '',
}: {
  workId: string;
  /** Used for the ticket's DOI line and its evidence URL. */
  doi?: string | null;
  /** Quoted back as "Title as indexed" so OpenAlex sees what we saw. */
  title?: string | null;
  /**
   * The abstract the record CURRENTLY shows, if any. Drives which report the
   * Abstract pill drafts: a wrong-abstract replacement when there is one, a
   * missing-abstract request when there isn't.
   */
  currentAbstract?: string | null;
  label?: string;
  className?: string;
}) {
  const hasAbstract = !!currentAbstract && currentAbstract.trim().length > 0;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {label && <span className='text-xs text-stone-500'>{label}</span>}
      {CORRECTION_TYPES.map((type) => (
        <button
          key={type.id}
          type='button'
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openCorrectionReport({
              workId,
              doi,
              title,
              typeId: type.id,
              currentAbstract: type.needsAbstract ? currentAbstract : undefined,
            });
          }}
          title={`Draft a report to OpenAlex: ${describeCorrection(
            type.id,
            hasAbstract,
          )}`}
          className='rounded-full border border-app surface-muted px-2 py-0.5 text-[11px] text-stone-600 transition hover:border-app-strong hover:text-stone-900'
        >
          {type.pill}
        </button>
      ))}
    </div>
  );
}
