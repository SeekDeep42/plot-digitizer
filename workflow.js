// One-call composition of marker detection, grouping, calibration and export.
import { alignAxes } from './calibration.js';
import { CSV_HEADER, normaliseCalibration, pickPlotPoints } from './picking.js';
import { detectPlotMarkers } from './markers.js';
import { groupPlotPoints } from './grouping.js';
import { detectPlotTicks } from './ticks.js';
import { readPng } from './image.js';

function reviewResult(warnings, details = {}) {
  return {
    quality: 'review', n_candidates: 0, n_series: 0, n_points: 0,
    degree: null, series: [], warnings, ...details, csv: `${CSV_HEADER}\n`,
  };
}

/**
 * Detect circular markers, group them into named top-to-bottom series, convert
 * them through a supplied or inline-fitted calibration, and return tidy CSV plus series data.
 */
export function extractPlotSeries(args, image) {
  const auto = args.axis_values !== undefined;
  const inline = args.axis_ticks !== undefined;
  if (Number(auto) + Number(inline) + Number(args.calibration !== undefined) > 1) {
    throw new Error('supply only one of calibration, axis_ticks or axis_values, not both or all three');
  }
  if (inline && (!args.axis_ticks || typeof args.axis_ticks !== 'object' || Array.isArray(args.axis_ticks))) {
    throw new Error('axis_ticks must be an object with x_ticks and y_ticks');
  }
  let calibration = inline ? alignAxes(args.axis_ticks) : args.calibration;
  let details = inline ? { calibration } : {};

  if (auto) {
    const values = args.axis_values;
    if (!values || !['x_values', 'y_values'].every(key =>
      Array.isArray(values[key]) && values[key].length >= 2 && values[key].every(Number.isFinite))) {
      throw new Error('axis_values requires x_values and y_values arrays with at least two finite numbers each');
    }
    // Share the decoded pixels between tick detection and marker extraction.
    image ??= readPng(args.image_path);
    const ticks = detectPlotTicks(args, image);
    details = { tick_detection: ticks };
    const warnings = [...ticks.warnings];
    for (const axis of ['x', 'y']) {
      const n = ticks[`n_${axis}_ticks`];
      const labels = values[`${axis}_values`].length;
      if (n !== labels) warnings.push(`${axis}: detected ${n} tick candidates but received ${labels} values; use verified axis_ticks instead`);
    }
    if (ticks.quality !== 'pass' || warnings.length) return reviewResult(warnings, details);
    calibration = alignAxes({
      x_ticks: ticks.x_ticks_px.map((pixel, i) => [pixel, values.x_values[i]]),
      y_ticks: ticks.y_ticks_px.map((pixel, i) => [pixel, values.y_values[i]]),
      x_scale: values.x_scale, y_scale: values.y_scale, tolerance_px: values.tolerance_px,
    });
    details.calibration = calibration;
    if (calibration.quality !== 'pass') return reviewResult(calibration.warnings, details);
  }
  const detection = detectPlotMarkers(args, image);
  if (detection.n_candidates === 0) {
    const fit = normaliseCalibration(calibration);
    return reviewResult([...detection.warnings, ...fit.warnings], details);
  }
  const grouping = groupPlotPoints({
    points: detection.points,
    series_names: args.series_names,
    degree: args.degree,
    restarts: args.restarts,
    max_iterations: args.max_iterations,
  });
  const picking = pickPlotPoints({
    calibration,
    series: grouping.series.map(series => ({ name: series.name, points: series.points })),
    sort_by_x: true,
    monotonic_check: args.monotonic_check ?? 'none',
  });
  const warnings = [...detection.warnings, ...grouping.warnings, ...picking.warnings];
  const series = picking.series.map((picked, index) => ({
    ...picked,
    curve_fit_rmse_px: grouping.series[index].rmse_px,
    curve_fit_monotonic_violations: grouping.series[index].monotonic_violations,
  }));
  return {
    quality: warnings.length === 0 ? 'pass' : 'review',
    n_candidates: detection.n_candidates,
    n_series: picking.n_series,
    n_points: picking.n_points,
    degree: grouping.degree,
    series,
    warnings,
    ...details,
    csv: picking.csv,
  };
}
