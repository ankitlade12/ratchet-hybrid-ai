// The replay chart (D-45). Not implemented yet: plan 02-18 Task 2 writes the tests first, against
// these shapes.
export type ChartPoint = { x: number; y: number; label?: string };
export type ChartBand = { x: number; lo: number; hi: number };
export type ChartSeries = { name: string; points: ChartPoint[]; band?: ChartBand[] };
export type LineChartSpec = {
  width: number;
  height: number;
  title: string;
  subtitle?: string;
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
};

export function lineChart(_spec: LineChartSpec): string {
  return '';
}
