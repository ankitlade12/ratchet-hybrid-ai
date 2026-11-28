// The lab's text forms of its charts (05-UI-SPEC §10.1, §10.2, §10.3, §11 L6): "Show as table" under
// the curve (two tables, 12 rows, then every ticket 50 at a time), "Show the other 5 as a table" under
// the small multiples, and "Show as tables" under the sheets in the tab: the outcomes, the calls and
// times, and the held-out tickets, one row per policy shown, each cell the sheets' own string. Each is
// a text button with a chevron and aria-expanded revealing real tables with captions; focus stays on
// the toggle. Every word comes from lab-text.ts. No Firebase.
import type { SeriesPoint } from '@ratchet/router';
import { useId, useState } from 'preact/hooks';
import {
  type CallCells,
  CURVE_CAPTIONS,
  callsCaption,
  EVERY_TICKET,
  FIFTY_MORE,
  HELD_OUT_CAPTION,
  NO_DEVICE_ANSWERS,
  OTHERS_TABLE_TOGGLE,
  type OutcomeCells,
  outcomesCaption,
  TABLE_TICKETS,
  TABLE_TOGGLE,
  TABLES_TOGGLE,
  tableCell,
  windowOf,
  windowShare,
} from './lab-text.ts';

function Chevron() {
  return (
    <svg class="chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.75 4.5 6 7.75 9.25 4.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    </svg>
  );
}

function Toggle({
  open,
  controls,
  label,
  onToggle,
}: {
  open: boolean;
  controls: string;
  label: string;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      class="text-button chart-table-toggle"
      aria-expanded={open ? 'true' : 'false'}
      aria-controls={controls}
      onClick={onToggle}
    >
      {label}
      <Chevron />
    </button>
  );
}

// A cell of one or two lines: the figure, then its count or likely range in pencil graphite.
function Cell({ lines }: { lines: readonly string[] }) {
  return (
    <td>
      {lines.map((text, index) => (
        <span key={text} class={index === 0 ? 'table-line' : 'table-line is-secondary'}>
          {text}
        </span>
      ))}
    </td>
  );
}

export type TableArm = {
  key: string;
  name: string;
  series: readonly SeriesPoint[];
  // Always cloud never asks Nano: its agreement cells say so.
  asksNano: boolean;
};

const localLines = (point: SeriesPoint | undefined): string[] => {
  if (point === undefined) return ['—'];
  const window = windowOf(point);
  return tableCell(window.k, window.n);
};

const agreeLines = (arm: TableArm, point: SeriesPoint | undefined): string[] => {
  if (!arm.asksNano) return [NO_DEVICE_ANSWERS];
  if (point === undefined) return ['—'];
  return tableCell(point.triageAgree50.agree, point.triageAgree50.n);
};

// "Show as table" under the curve: local share and agreement at tickets 25 to 300, then every ticket.
export function CurveTables({ arms, total }: { arms: readonly TableArm[]; total: number }) {
  const id = `lab-curve-table-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [open, setOpen] = useState(false);
  const [every, setEvery] = useState(0);
  const tickets =
    every === 0 ? TABLE_TICKETS : Array.from({ length: Math.min(every, total) }, (_, i) => i + 1);
  const table = (kind: 'local' | 'agree') => (
    <table class="chart-table lab-table" data-table={kind}>
      <caption>{CURVE_CAPTIONS[kind]}</caption>
      <thead>
        <tr>
          <th scope="col">Ticket</th>
          {arms.map((arm) => (
            <th key={arm.key} scope="col">
              {arm.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {tickets.map((ticket) => (
          <tr key={ticket}>
            <th scope="row">{ticket}</th>
            {arms.map((arm) => (
              <Cell
                key={arm.key}
                lines={
                  kind === 'local'
                    ? localLines(arm.series[ticket - 1])
                    : agreeLines(arm, arm.series[ticket - 1])
                }
              />
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      <Toggle open={open} controls={id} label={TABLE_TOGGLE} onToggle={() => setOpen(!open)} />
      {open && (
        <div id={id} class="chart-table-wrap lab-table-wrap">
          {table('local')}
          {table('agree')}
          {every === 0 ? (
            <button type="button" class="text-button" onClick={() => setEvery(50)}>
              {EVERY_TICKET}
            </button>
          ) : every < total ? (
            <button type="button" class="text-button" onClick={() => setEvery(every + 50)}>
              {FIFTY_MORE}
            </button>
          ) : null}
        </div>
      )}
    </>
  );
}

// "Show the other 5 as a table": each small multiple's local share at tickets 25 to 300.
export function OthersTable({ arms }: { arms: readonly TableArm[] }) {
  const id = `lab-others-table-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Toggle
        open={open}
        controls={id}
        label={OTHERS_TABLE_TOGGLE}
        onToggle={() => setOpen(!open)}
      />
      {open && (
        <div id={id} class="chart-table-wrap lab-table-wrap">
          <table class="chart-table lab-table" data-table="others">
            <caption>{CURVE_CAPTIONS.local}</caption>
            <thead>
              <tr>
                <th scope="col">Ticket</th>
                {arms.map((arm) => (
                  <th key={arm.key} scope="col">
                    {arm.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {TABLE_TICKETS.map((ticket) => (
                <tr key={ticket}>
                  <th scope="row">{ticket}</th>
                  {arms.map((arm) => {
                    const point = arm.series[ticket - 1];
                    const window = point === undefined ? null : windowOf(point);
                    return (
                      <td key={arm.key}>
                        {window === null ? '—' : windowShare(window.k, window.n)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export type OutcomeTableRow = {
  key: string;
  name: string;
  outcomes: OutcomeCells;
  calls: CallCells;
  // The held-out cells (triage, urgency, local share), or null where the policy has none.
  heldOut: string[][] | null;
};

const OUTCOME_COLUMNS: readonly [keyof OutcomeCells, string][] = [
  ['local', 'Local share'],
  ['triage', 'Triage matched'],
  ['urgency', 'Urgency matched'],
  ['wrong', 'Wrong on the device'],
  ['unchecked', 'Shown below high, unchecked'],
  ['missing', 'Categories kept missing'],
];

const CALL_COLUMNS: readonly [keyof CallCells, string][] = [
  ['calls', 'Cloud calls'],
  ['compared', 'Compared with Always cloud'],
  ['savings', 'Estimated savings'],
  ['deviceCategory', 'Time to category on the device'],
  ['cloudCategory', 'Time to category in the cloud'],
  ['routedDevice', 'First answer, routed to the device'],
  ['routedCloud', 'First answer, routed to the cloud'],
];

// "Show as tables" (tab only): D-10's measures as tables, in the README's order, split in three so
// no table wraps every cell.
export function OutcomeTables({
  rows,
  runLabel,
  heldOut,
}: {
  rows: readonly OutcomeTableRow[];
  runLabel: string;
  // Whether the view has a held-out table (arrival order).
  heldOut: boolean;
}) {
  const id = `lab-outcome-tables-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const [open, setOpen] = useState(false);
  const held = rows.filter((row) => row.heldOut !== null);
  return (
    <div class="lab-outcome-tables">
      <Toggle open={open} controls={id} label={TABLES_TOGGLE} onToggle={() => setOpen(!open)} />
      {open && (
        <div id={id} class="chart-table-wrap lab-table-wrap">
          <table class="chart-table lab-table" data-table="outcomes">
            <caption>{outcomesCaption(runLabel)}</caption>
            <thead>
              <tr>
                <th scope="col">Policy</th>
                {OUTCOME_COLUMNS.map(([key, label]) => (
                  <th key={key} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.name}</th>
                  {OUTCOME_COLUMNS.map(([key]) => (
                    <Cell key={key} lines={row.outcomes[key]} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <table class="chart-table lab-table" data-table="calls">
            <caption>{callsCaption(runLabel)}</caption>
            <thead>
              <tr>
                <th scope="col">Policy</th>
                {CALL_COLUMNS.map(([key, label]) => (
                  <th key={key} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.name}</th>
                  {CALL_COLUMNS.map(([key]) => (
                    <Cell key={key} lines={row.calls[key]} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {heldOut && held.length > 0 && (
            <table class="chart-table lab-table" data-table="held-out">
              <caption>{HELD_OUT_CAPTION}</caption>
              <thead>
                <tr>
                  <th scope="col">Policy</th>
                  <th scope="col">Triage right</th>
                  <th scope="col">Urgency right</th>
                  <th scope="col">Local share</th>
                </tr>
              </thead>
              <tbody>
                {held.map((row) => (
                  <tr key={row.key}>
                    <th scope="row">{row.name}</th>
                    {(row.heldOut ?? []).map((lines, index) => (
                      <Cell key={index} lines={lines} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
