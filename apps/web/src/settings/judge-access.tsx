// S4, Judge access (UI-SPEC §13; APP-02, D-28; T-03-31): a hackathon judge pastes the token they
// were given, and Ratchet applies it when the page reloads. The token is a secret, so the field is a
// password field the page never fills: it is uncontrolled, only whether it holds text enters state,
// and saving clears it before the reload. Once a token is in use the field goes, and the card says
// only that one is in use (presence read from the storage's key names). Nothing here logs.
import { useId, useRef, useState } from 'preact/hooks';
import { hasJudgeToken, removeJudgeToken, saveJudgeToken } from '../platform/judge-token.ts';

const SHAPE_PROBLEM = 'This doesn’t look like a judge token. Check it and paste it again.';
const STORAGE_PROBLEM =
  'Ratchet couldn’t keep the token in this browser. Allow site data for this site, then try again.';

export function JudgeAccess() {
  const titleId = useId();
  const fieldId = useId();
  const reasonId = useId();
  const problemId = useId();
  const field = useRef<HTMLInputElement>(null);
  // Saving or removing a token reloads the page, so presence is read once.
  const [inUse] = useState(() => hasJudgeToken());
  const [hasText, setHasText] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function save() {
    const input = field.current;
    if (input === null || !hasText) return;
    const result = saveJudgeToken(input.value);
    if (result !== 'saved') {
      setProblem(result === 'invalid' ? SHAPE_PROBLEM : STORAGE_PROBLEM);
      return;
    }
    input.value = '';
    location.reload();
  }

  return (
    <section class="card settings-section" aria-labelledby={titleId}>
      <h2 id={titleId} class="card-title">
        Judge access
      </h2>
      {inUse ? (
        <>
          <p class="settings-line">A judge token is in use.</p>
          <p class="settings-actions">
            <button
              type="button"
              class="button button-secondary"
              onClick={() => {
                removeJudgeToken();
                location.reload();
              }}
            >
              Remove token and reload
            </button>
          </p>
        </>
      ) : (
        <>
          <p class="settings-line">
            For hackathon judges: paste the judge token you were given. It stays in this browser,
            and Ratchet applies it when the page reloads.
          </p>
          <div class="judge-field">
            <label for={fieldId} class="judge-label">
              Judge token
            </label>
            <input
              ref={field}
              id={fieldId}
              class="judge-input"
              type="password"
              autocomplete="off"
              spellcheck={false}
              autocapitalize="off"
              aria-invalid={problem === SHAPE_PROBLEM ? 'true' : undefined}
              aria-describedby={problem === null ? undefined : problemId}
              onInput={(event) => {
                setHasText(event.currentTarget.value.trim() !== '');
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                save();
              }}
            />
            {problem !== null && (
              <p id={problemId} class="judge-problem">
                {problem}
              </p>
            )}
          </div>
          <div class="settings-actions">
            <button
              type="button"
              class="button button-secondary"
              aria-disabled={hasText ? undefined : 'true'}
              aria-describedby={hasText ? undefined : reasonId}
              onClick={save}
            >
              Save token and reload
            </button>
            {!hasText && (
              <p id={reasonId} class="disabled-reason">
                Paste a token first.
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
