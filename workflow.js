// One-call composition of marker detection, grouping, calibration and export.
import { CSV_HEADER, normaliseCalibration, pickPlotPoints } from './picking.js';
import { detectPlotMarkers } from './markers.js';
import { groupPlotPoints } from './grouping.js';

/**
 * Detect circular markers, group them into named top-to-bottom series, convert
 * them through the supplied calibration, and return tidy CSV plus series data.
 */
export function extractPlotSeries(args) {
  const detection = detectPlotMarkers(args);
  if (detection.n_candidates === 0) {
    const calibration = normaliseCalibration(args.calibration);
    return {
      quality: 'review',
      n_candidates: 0,
      n_series: 0,
      n_points: 0,
      degree: null,
      series: [],
      warnings: [...detection.warnings, ...calibration.warnings],
      csv: `${CSV_HEADER}\n`,
    };
  }
  const grouping = groupPlotPoints({
    points: detection.points,
    series_names: args.series_names,
    degree: args.degree,
    restarts: args.restarts,
    max_iterations: args.max_iterations,
  });
  const picking = pickPlotPoints({
    calibration: args.calibration,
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
    csv: picking.csv,
  };
}
