import type { ReactNode } from "react";
import { glossaryEntries, glossaryPrompt, type GlossaryTerm } from "../lib/glossary";
import { ChevronGlyph } from "./glyphs";

/**
 * A closed-by-default disclosure that explains the abbreviations beside it.
 * It is a native `<details>`, so it opens on a tap or from the keyboard; nothing
 * here depends on hover. `children` adds view-specific lines (a column key).
 */
export function GlossaryNote({ terms = [], label, children, className }: {
  terms?: readonly GlossaryTerm[];
  /** Overrides the "What is …?" prompt, for a key that explains more than abbreviations. */
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  const entries = glossaryEntries(terms);
  if (entries.length === 0 && !children) return null;
  return (
    <details className={`glossary-note${className ? ` ${className}` : ""}`}>
      <summary><span>{label ?? glossaryPrompt(terms)}</span><ChevronGlyph /></summary>
      <dl>
        {entries.map((entry) => (
          <div key={entry.term}>
            <dt>{entry.term}</dt>
            <dd><b>{entry.name}.</b> {entry.meaning}</dd>
          </div>
        ))}
        {children}
      </dl>
    </details>
  );
}

/** One extra line inside a `GlossaryNote`: a column name and what it means. */
export function GlossaryLine({ term, children }: { term: string; children: ReactNode }) {
  return <div><dt>{term}</dt><dd>{children}</dd></div>;
}
