// The value picker (UI-SPEC §9.3): a popover anchored to its chip with CSS anchor positioning,
// flipping above the chip when there is no room below, holding a listbox of values with their
// keycaps, labels and descriptions. A key on a keycap chooses at once; ↑ ↓ Home End move and Enter
// chooses; Esc closes with no change; Tab closes and moves on. The record card mounts it while it is
// open and puts focus back on the chip. Fixture-safe: no Firebase or router import.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';

export type PickerOption = { value: string; label: string; description: string; keycap: string };

// How the picker closed: Esc (focus goes back to the chip), or focus or a click went elsewhere.
export type PickerClose = 'escape' | 'away';

export type ValuePickerProps = {
  // The listbox's name: "Change category" or "Change urgency".
  label: string;
  options: readonly PickerOption[];
  // The value the chip shows, marked aria-selected.
  current: string | null;
  // The option active when the picker opens (High when Confirm opens it); else the current one.
  initial?: string | null;
  // The chip's CSS anchor name, a dashed ident.
  anchor: string;
  onChoose(value: string): void;
  onClose(how: PickerClose): void;
};

function CheckGlyph() {
  return (
    <svg class="picker-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M2 6.5 4.75 9.25 10 3.5"
        fill="none"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="square"
      />
    </svg>
  );
}

export function ValuePicker(props: ValuePickerProps) {
  const { label, options, current, anchor } = props;
  const popover = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const start = options.findIndex((option) => option.value === (props.initial ?? current));
  const [active, setActive] = useState(start === -1 ? 0 : start);
  // The latest handlers, and whether this picker has already closed, so a light dismiss that the
  // browser reports after Esc or a choice is ignored.
  const handlers = useRef(props);
  handlers.current = props;
  const closed = useRef(false);

  function close(how: PickerClose) {
    if (closed.current) return;
    closed.current = true;
    handlers.current.onClose(how);
  }

  function choose(value: string) {
    if (closed.current) return;
    closed.current = true;
    handlers.current.onChoose(value);
  }

  useLayoutEffect(() => {
    const element = popover.current;
    if (element === null) return;
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === 'closed') close('away');
    };
    element.addEventListener('toggle', onToggle);
    element.showPopover();
    list.current?.focus();
    return () => {
      element.removeEventListener('toggle', onToggle);
      if (element.isConnected && element.matches(':popover-open')) element.hidePopover();
    };
  }, []);

  const optionId = (index: number) => `${id}-option-${index}`;
  useEffect(() => {
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function onKeyDown(event: KeyboardEvent) {
    // The picker owns the keyboard while it is open: nothing reaches the card's shortcuts.
    event.stopPropagation();
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const last = options.length - 1;
    const keyed = options.findIndex((option) => option.keycap === event.key);
    if (keyed !== -1) {
      event.preventDefault();
      choose(options[keyed]?.value ?? '');
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive((index) => Math.min(last, index + 1));
        return;
      case 'ArrowUp':
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
        return;
      case 'Home':
        event.preventDefault();
        setActive(0);
        return;
      case 'End':
        event.preventDefault();
        setActive(last);
        return;
      case 'Enter':
      case ' ':
        event.preventDefault();
        choose(options[active]?.value ?? '');
        return;
      case 'Escape':
        event.preventDefault();
        close('escape');
        return;
      case 'Tab':
        // Focus moves on as usual; the picker closes behind it.
        close('away');
        return;
    }
  }

  return (
    <div
      ref={popover}
      popover="auto"
      class="picker"
      style={`position-anchor: ${anchor}`}
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && popover.current?.contains(next)) return;
        if (next !== null) close('away');
      }}
    >
      <div
        ref={list}
        role="listbox"
        aria-label={label}
        aria-activedescendant={optionId(active)}
        tabIndex={0}
        class="picker-list"
        onKeyDown={onKeyDown}
        // A click keeps focus on the listbox, which owns the active option (aria-activedescendant).
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          const option = (event.target as Element).closest('[role="option"]');
          const index = option === null ? -1 : Number(option.getAttribute('data-index'));
          const value = options[index]?.value;
          if (value !== undefined) choose(value);
        }}
      >
        {options.map((option, index) => {
          const selected = option.value === current;
          return (
            <div
              key={option.value}
              id={optionId(index)}
              role="option"
              tabIndex={-1}
              data-index={index}
              aria-selected={selected ? 'true' : 'false'}
              class={`picker-option${index === active ? ' is-active' : ''}${selected ? ' is-current' : ''}`}
            >
              <span class="picker-key" aria-hidden="true">
                {option.keycap}
              </span>
              <span class="picker-text">
                <span class="picker-label">{option.label}</span>
                <span class="picker-description">{option.description}</span>
              </span>
              {selected && <CheckGlyph />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
