// ListRow and StruckRow (04-UI-SPEC §9): a row of at least 44px with its title and tags on line 1,
// its facts on line 2 and its actions at the end, wrapping below in the panel; rows are split by
// hairlines, never cards in a card. A StruckRow is a retracted record, after a confirmed removal or
// revocation: line 1 struck through in ink-secondary with its tag ("Removed", "Revoked"), and no
// actions. It stays until the page reloads, and its tag takes focus (§16). Names wrap anywhere.
import type { ComponentChildren, Ref } from 'preact';
import './controls.css';

export type ListRowProps = {
  // Line 1's name, inserted as text.
  name: string;
  tags?: readonly string[];
  facts?: string | null;
  actions?: ComponentChildren;
  // An inline confirm that takes the row's full width below its lines.
  confirm?: ComponentChildren;
};

export function ListRow({ name, tags = [], facts = null, actions, confirm }: ListRowProps) {
  return (
    <li class="list-row">
      <div class="list-row-text">
        <p class="list-row-title">
          <span class="list-row-name">{name}</span>
          {tags.map((tag) => (
            <span key={tag} class="tag">
              {tag}
            </span>
          ))}
        </p>
        {facts !== null && <p class="list-row-facts">{facts}</p>}
      </div>
      {actions !== undefined && confirm === undefined && (
        <div class="list-row-actions">{actions}</div>
      )}
      {confirm !== undefined && <div class="list-row-confirm">{confirm}</div>}
    </li>
  );
}

export type StruckRowProps = {
  name: string;
  // "Removed" or "Revoked".
  tag: string;
  facts?: string | null;
  tagRef?: Ref<HTMLSpanElement>;
};

export function StruckRow({ name, tag, facts = null, tagRef }: StruckRowProps) {
  return (
    <li class="list-row is-struck">
      <div class="list-row-text">
        <p class="list-row-title">
          <span class="list-row-name">{name}</span>
          <span ref={tagRef} class="tag" tabIndex={-1}>
            {tag}
          </span>
        </p>
        {facts !== null && <p class="list-row-facts">{facts}</p>}
      </div>
    </li>
  );
}
