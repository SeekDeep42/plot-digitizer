// One-call composition of marker detection, grouping, calibration and export.
import { alignAxes } from './calibration.js';
import { CSV_HEADER, normaliseCalibration, pickPlotPoints } from './picking.js';
import { detectPlotMarkers } from './markers.js';
import { groupPlotPoints } from './grouping.js';
import { pointExtractionResult } from './extraction-result.js';

/**
 * Detect circular markers, group them into named top-to-bottom series, convert
 * them through a supplied or inline-fitted calibration, and return tidy CSV plus series data.
 */
export function extractPlotSeries(args, image) {
  const inline = args.axis_ticks !== undefined;
  if (inline && args.calibration !== undefined) throw new Error('supply calibration or axis_ticks, not both');
  if (inline && (!args.axis_ticks || typeof args.axis_ticks !== 'object' || Array.isArray(args.axis_ticks))) {
    throw new Error('axis_ticks must be an object with x_ticks and y_ticks');
  }
  const calibration = inline ? alignAxes(args.axis_ticks) : args.calibration;
  const detection = detectPlotMarkers(args, image);
  if (detection.n_candidates === 0) {
    const fit = normaliseCalibration(calibration);
    const result = {
      quality: 'review',
      n_candidates: 0,
      n_series: 0,
      n_points: 0,
      degree: null,
      series: [],
      warnings: [...detection.warnings, ...fit.warnings],
      ...(inline ? { calibration } : {}),
      csv: `${CSV_HEADER}\n`,
    };
    if (args.include_extraction_result) {
      result.extraction_result = pointExtractionResult(result, 'circular_markers', { x: fit.x, y: fit.y });
    }
    return result;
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
  const result = {
    quality: warnings.length === 0 ? 'pass' : 'review',
    n_candidates: detection.n_candidates,
    n_series: picking.n_series,
    n_points: picking.n_points,
    degree: grouping.degree,
    series,
    warnings,
    ...(inline ? { calibration } : {}),
    csv: picking.csv,
  };
  if (args.include_extraction_result) {
    result.extraction_result = pointExtractionResult(result, 'circular_markers', picking.calibration);
  }
  return result;
}
