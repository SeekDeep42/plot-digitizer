// Reproducible microbenchmark for PlotDigitizer.
// Usage: npm run benchmark
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { alignAxes } from '../calibration.js';
import { detectMarkerCentres } from '../markers.js';
import { groupPlotPoints } from '../grouping.js';
import { pickPlotPoints } from '../picking.js';
import { detectPlotTicks, detectTicks } from '../ticks.js';
import { extractPlotSeries } from '../workflow.js';

const fixturePath = fileURLToPath(new URL('../test/fixtures/13.2.png', import.meta.url));
const png = PNG.sync.read(readFileSync(fixturePath));
const names = ['30 °C', '50 °C', '70 °C'];

function measure(fn, samples = 21) {
  for (let i = 0; i < 3; i++) fn();
  const times = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    median_ms: Number(times[Math.floor(times.length / 2)].toFixed(2)),
    p90_ms: Number(times[Math.floor(times.length * 0.9)].toFixed(2)),
  };
}

const ticks = detectTicks(png);
const xValues = Array.from({ length: ticks.n_x_ticks }, (_, index) => index * 150);
const yValues = [0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0];
function labelledTicks(ticks) {
  return {
    x_ticks: ticks.x_ticks_px.map((pixel, index) => [pixel, xValues[index]]),
    y_ticks: ticks.y_ticks_px.map((pixel, index) => [pixel, yValues[index]]),
  };
}
const calibration = alignAxes(labelledTicks(ticks));
const markers = detectMarkerCentres(png).map(candidate => candidate.pixel);
const grouped = groupPlotPoints({ points: markers, series_names: names });

const result = {
  fixture: 'test/fixtures/13.2.png',
  image_px: [png.width, png.height],
  measurement: 'median of 21 timed calls after 3 warm-up calls; milliseconds',
  ticks_decoded: measure(() => detectTicks(png)),
  ticks_from_path_png_decode_included: measure(() => detectPlotTicks({ image_path: fixturePath })),
  markers_decoded: measure(() => detectMarkerCentres(png)),
  group_69_markers: measure(() => groupPlotPoints({ points: markers, series_names: names })),
  align_20_ticks: measure(() => alignAxes({
    x_ticks: ticks.x_ticks_px.map((pixel, index) => [pixel, xValues[index]]),
    y_ticks: ticks.y_ticks_px.map((pixel, index) => [pixel, yValues[index]]),
  })),
  pick_69_grouped_markers: measure(() => pickPlotPoints({
    calibration,
    sort_by_x: true,
    series: grouped.series.map(series => ({ name: series.name, points: series.points })),
  })),
  extract_from_path_detect_group_calibrate_csv: measure(() => extractPlotSeries({
    image_path: fixturePath,
    calibration,
    series_names: names,
    monotonic_check: 'increasing',
  })),
  full_one_call_computation: measure(() => extractPlotSeries({
    image_path: fixturePath,
    axis_values: { x_values: xValues, y_values: yValues },
    series_names: names,
    monotonic_check: 'increasing',
  })),
  full_two_call_computation: measure(() => {
    const detected = detectPlotTicks({ image_path: fixturePath });
    return extractPlotSeries({
      image_path: fixturePath,
      axis_ticks: labelledTicks(detected),
      series_names: names,
      monotonic_check: 'increasing',
    });
  }),
};
console.log(JSON.stringify(result, null, 2));
