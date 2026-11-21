// The replay chart (D-45): a hand-rolled SVG line chart with interval bands and no dependency (the
// lowest-effort rule). One y axis from 0 to 1, since every series is a share; x runs from 0 to the
// last index. The colors are the dataviz reference palette's categorical slots in their fixed
// order, never cycled, with dark steps chosen by prefers-color-scheme; validate_palette.js passes
// the first two slots in both modes (worst adjacent CVD delta E 24.7 light, 26.8 dark). Two or more
// series get a legend and a direct label at each line's end. A transparent column at every x
// carries a native tooltip with each series' value there, so the readout needs no script.
export type ChartPoint = { x: number; y: number; label?: string };
export type ChartBand = { x: number; lo: number; hi: number };
export type ChartSeries = { name: string; points: ChartPoint[]; band?: ChartBand[] };
export type LineChartSpec = {
  width: number;
  height: number;
  title: string;
  subtitle?: string[];
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
};

const LIGHT = {
  surface: '#fcfcfb',
  primary: '#0b0b0b',
  secondary: '#52514e',
  muted: '#898781',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  ghost: 'rgba(11,11,11,0.08)',
  series: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
};
const DARK = {
  surface: '#1a1a19',
  primary: '#f0efec',
  secondary: '#c3c2b7',
  muted: '#898781',
  grid: '#2c2c2a',
  axis: '#383835',
  ghost: 'rgba(255,255,255,0.10)',
  series: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
};
const MARGIN = { right: 176, bottom: 56, left: 64 };
const Y_TICKS = [0, 0.25, 0.5, 0.75, 1];
const LABEL_GAP = 16;

type Theme = typeof LIGHT;

function xml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const num = (value: number) => value.toFixed(1);

function variables(theme: Theme): string {
  const slots = theme.series.map((color, index) => `--s${index + 1}:${color};`).join('');
  return (
    `--surface:${theme.surface};--primary:${theme.primary};--secondary:${theme.secondary};` +
    `--muted:${theme.muted};--grid:${theme.grid};--axis:${theme.axis};--ghost:${theme.ghost};${slots}`
  );
}

function style(): string {
  return (
    `<style>svg{${variables(LIGHT)}font-family:system-ui,-apple-system,"Segoe UI",sans-serif}` +
    `@media (prefers-color-scheme:dark){svg{${variables(DARK)}}}` +
    '.surface{fill:var(--surface)}.grid{stroke:var(--grid);stroke-width:1}' +
    '.axis{stroke:var(--axis);stroke-width:1}.leader{stroke:var(--muted);stroke-width:1}' +
    'text{fill:var(--secondary);font-size:12px}.title{fill:var(--primary);font-size:16px;' +
    'font-weight:600}.tick{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}' +
    '.line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}' +
    '.band{fill-opacity:0.12}.dot{stroke:var(--surface);stroke-width:2}' +
    '.hit{fill:transparent}.hit:hover{fill:var(--ghost)}</style>'
  );
}

// Consecutive points more than one x unit apart leave a gap, never a line through missing data.
function segments<T extends { x: number }>(items: readonly T[]): T[][] {
  const runs: T[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    const last = run?.at(-1);
    if (run !== undefined && last !== undefined && item.x - last.x <= 1) run.push(item);
    else runs.push([item]);
  }
  return runs;
}

function xTicks(xMax: number): number[] {
  const raw = xMax / 6;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, ([1, 2, 5, 10].find((m) => m * magnitude >= raw) ?? 10) * magnitude);
  const ticks: number[] = [];
  for (let tick = 0; tick <= xMax; tick += step) ticks.push(tick);
  return ticks;
}

function checkSpec(spec: LineChartSpec): void {
  if (spec.series.length > LIGHT.series.length)
    throw new RangeError(`lineChart: at most ${LIGHT.series.length} series, never cycled hues`);
  for (const series of spec.series) {
    const values = [
      ...series.points.flatMap((point) => [point.x, point.y]),
      ...(series.band ?? []).flatMap((band) => [band.x, band.lo, band.hi]),
    ];
    if (!values.every(Number.isFinite))
      throw new RangeError(`lineChart: ${series.name} has a value that is not a finite number`);
  }
}

export function lineChart(spec: LineChartSpec): string {
  checkSpec(spec);
  const { width, height } = spec;
  const left = MARGIN.left;
  const right = width - MARGIN.right;
  const subtitle = spec.subtitle ?? [];
  const legendY = 52 + 16 * subtitle.length;
  const top = legendY + (spec.series.length >= 2 ? 24 : 0);
  const bottom = height - MARGIN.bottom;
  const xs = spec.series.flatMap((series) => series.points.map((point) => point.x));
  const xMax = Math.max(1, ...xs);
  const sx = (x: number) => left + (x / xMax) * (right - left);
  const sy = (y: number) => bottom - Math.min(1, Math.max(0, y)) * (bottom - top);
  const color = (index: number) => `var(--s${index + 1})`;
  const parts: string[] = [];

  parts.push(`<rect class="surface" width="${width}" height="${height}"/>`);
  parts.push(`<text class="title" x="${left}" y="28">${xml(spec.title)}</text>`);
  parts.push(
    ...subtitle.map(
      (line, index) => `<text x="${left}" y="${48 + 16 * index}">${xml(line)}</text>`,
    ),
  );

  for (const tick of Y_TICKS) {
    const y = num(sy(tick));
    parts.push(
      `<line class="${tick === 0 ? 'axis' : 'grid'}" x1="${left}" x2="${right}" y1="${y}" y2="${y}"/>`,
      `<text class="tick" x="${left - 8}" y="${num(sy(tick) + 4)}" text-anchor="end">${tick}</text>`,
    );
  }
  for (const tick of xTicks(xMax))
    parts.push(
      `<text class="tick" x="${num(sx(tick))}" y="${bottom + 18}" text-anchor="middle">${tick}</text>`,
    );
  parts.push(
    `<text x="${num((left + right) / 2)}" y="${height - 14}" text-anchor="middle">${xml(spec.xLabel)}</text>`,
    `<text x="18" y="${num((top + bottom) / 2)}" text-anchor="middle" transform="rotate(-90 18 ${num((top + bottom) / 2)})">${xml(spec.yLabel)}</text>`,
  );

  spec.series.forEach((series, index) => {
    for (const run of segments(series.band ?? [])) {
      const upper = run.map((band) => `${num(sx(band.x))},${num(sy(band.hi))}`);
      const lower = [...run].reverse().map((band) => `${num(sx(band.x))},${num(sy(band.lo))}`);
      parts.push(
        `<polygon class="band" fill="${color(index)}" points="${[...upper, ...lower].join(' ')}"/>`,
      );
    }
  });
  spec.series.forEach((series, index) => {
    const d = segments(series.points)
      .map((run) =>
        run
          .map((point, at) => `${at === 0 ? 'M' : 'L'}${num(sx(point.x))} ${num(sy(point.y))}`)
          .join(' '),
      )
      .join(' ');
    parts.push(`<path class="line" stroke="${color(index)}" d="${d}"/>`);
  });

  // End dots and direct labels; labels that would collide spread apart on leader lines.
  const ends = spec.series.flatMap((series, index) => {
    const last = series.points.at(-1);
    return last === undefined ? [] : [{ index, name: series.name, x: sx(last.x), y: sy(last.y) }];
  });
  const labels = [...ends].sort((a, b) => a.y - b.y).map((end) => ({ ...end, at: end.y }));
  for (let i = 1; i < labels.length; i += 1) {
    const above = labels[i - 1];
    const label = labels[i];
    if (above !== undefined && label !== undefined && label.at - above.at < LABEL_GAP)
      label.at = above.at + LABEL_GAP;
  }
  for (const end of labels) {
    parts.push(
      `<circle class="dot" fill="${color(end.index)}" cx="${num(end.x)}" cy="${num(end.y)}" r="4"/>`,
    );
    if (Math.abs(end.at - end.y) > 0.5)
      parts.push(
        `<line class="leader" x1="${num(end.x + 6)}" y1="${num(end.y)}" x2="${right + 8}" y2="${num(end.at)}"/>`,
      );
    parts.push(`<text x="${right + 12}" y="${num(end.at + 4)}">${xml(end.name)}</text>`);
  }

  if (spec.series.length >= 2) {
    const entries: string[] = [];
    let x = 0;
    spec.series.forEach((series, index) => {
      entries.push(
        `<line x1="${x}" x2="${x + 16}" y1="0" y2="0" stroke="${color(index)}" stroke-width="2"/>`,
        `<text x="${x + 22}" y="4">${xml(series.name)}</text>`,
      );
      x += 40 + series.name.length * 7;
      if (series.band !== undefined) {
        const name = `${series.name}, 95% interval`;
        entries.push(
          `<rect class="band" fill="${color(index)}" x="${x}" y="-5" width="16" height="10"/>`,
          `<text x="${x + 22}" y="4">${xml(name)}</text>`,
        );
        x += 40 + name.length * 7;
      }
    });
    parts.push(
      `<g class="legend" transform="translate(${left} ${legendY})">${entries.join('')}</g>`,
    );
  }

  // One hover column per x, carrying every series' value there.
  const columns = [...new Set(xs)].sort((a, b) => a - b);
  const columnWidth = Math.max(2, (right - left) / Math.max(1, columns.length));
  for (const x of columns) {
    const readout = spec.series
      .map((series) => {
        const point = series.points.find((item) => item.x === x);
        return `${series.name}: ${point === undefined ? 'no data' : (point.label ?? point.y.toFixed(2))}`;
      })
      .join('; ');
    parts.push(
      `<rect class="hit" x="${num(sx(x) - columnWidth / 2)}" y="${top}" width="${num(columnWidth)}" height="${bottom - top}"><title>${xml(`${spec.xLabel} ${x}. ${readout}`)}</title></rect>`,
    );
  }

  const names = spec.series.map((series) => series.name).join(', ');
  const desc = `${subtitle.length > 0 ? subtitle.join(' ') : spec.title} Series: ${names}.`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="chart-title chart-desc">` +
    `<title id="chart-title">${xml(spec.title)}</title><desc id="chart-desc">${xml(desc)}</desc>` +
    `${style()}${parts.join('')}</svg>\n`
  );
}
