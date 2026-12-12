import type { ReactNode } from 'react';
import { classNames } from '../../class-names';
import { ProvenanceGlyph } from '../provenance-glyph/ProvenanceGlyph';
import styles from './AreaCard.module.css';

/** One kind of thing an area holds: its label, how many, and the first few by name. */
export interface AreaCardSection {
  /** `Screens`, `API endpoints`, `Data`, `Jobs`, `Outside services`. */
  readonly label: string;
  readonly count: number;
  /** The first few, in order; "and N more" says the rest. */
  readonly names: readonly string[];
}

export interface AreaCardProps {
  /** The user's name for it, or the one found in the code. */
  readonly name: string;
  /** The name found in the code, when the user renamed it: shown beside theirs, so the code's word is never lost. */
  readonly foundName?: string | null;
  /** How many entry points it holds. */
  readonly size: number;
  /** What it was found from, in words ("Found from /polls, polls and 3 more"). */
  readonly why: string;
  /** Its sections, in order; empty ones are left out. */
  readonly sections: readonly AreaCardSection[];
  /** The areas the user merged into it, by name. */
  readonly includes?: readonly string[];
  /** Rename, merge and move. */
  readonly actions?: ReactNode;
  readonly className?: string;
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

/**
 * An area of the app map (build plan v2, phase 5): its name, where it was found in the code (a solid line, "found in
 * the code"), and what it holds, each kind with its first names: screens, API endpoints, data, jobs and outside
 * services.
 */
export function AreaCard({
  name,
  foundName = null,
  size,
  why,
  sections,
  includes = [],
  actions,
  className,
}: AreaCardProps) {
  const shown = sections.filter((section) => section.count > 0);
  return (
    <section className={classNames(styles.card, className)} aria-label={name}>
      <header className={styles.header}>
        <h3 className={styles.name}>{name}</h3>
        <span className={styles.size}>{plural(size, 'entry point', 'entry points')}</span>
        {actions !== undefined && <span className={styles.actions}>{actions}</span>}
      </header>
      {foundName !== null && <p className={styles.found}>Found as {foundName}</p>}
      <p className={styles.why}>
        <ProvenanceGlyph provenance="resolved" className={classNames(styles.glyph)} />
        <span>Found in the code · {why}</span>
      </p>
      {includes.length > 0 && <p className={styles.includes}>Includes {includes.join(', ')}</p>}
      {shown.length > 0 && (
        <dl className={styles.sections}>
          {shown.map((section) => {
            const more = section.count - section.names.length;
            return (
              <div key={section.label} className={styles.section}>
                <dt className={styles.label}>
                  {section.label} <span className={styles.count}>{section.count}</span>
                </dt>
                {section.names.map((each, i) => (
                  <dd key={`${String(i)}:${each}`} className={styles.item}>
                    {each}
                  </dd>
                ))}
                {more > 0 && <dd className={styles.more}>and {more} more</dd>}
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}
