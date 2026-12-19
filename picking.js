// Convert picked source-image pixels into calibrated data rows.
import { valueFromPixel } from './calibration.js';
import { pointExtractionResult } from './extraction-result.js';

const SCALES = new Set(['linear', 'log']);
const MONOTONIC_CHECKS = new Set(['none', 'increasing', 'decreasing']);
const EPSILON = 1e-12;
export const CSV_HEADER = 'series,x,y,pixel_x,pixel_y';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function normaliseFit(raw, axis) {
  if (raw == null || typeof raw !== 'object') throw new Error(`calibration.${axis} is required`);
  const { slope, intercept } = raw;
  const scale = raw.scale ?? 'linear';
  if (!finite(slope) || !finite(intercept) || slope === 0) {
    throw new Error(`calibration.${axis} needs finite slope/intercept with nonzero slope`);
  }
  if (!SCALES.has(scale)) throw new Error(`calibration.${axis}.scale must be linear or log`);
  return { scale, slope, intercept };
}

export function normaliseCalibration(calibration) {
  const x = normaliseFit(calibration?.x, 'x');
  const y = normaliseFit(calibration?.y, 'y');
  const warnings = [...new Set(
    [calibration, calibration.x, calibration.y].flatMap(item =>
      Array.isArray(item.warnings) ? item.warnings.filter(warning => typeof warning === 'string' && warning.trim()) : []),
  )];
  if (warnings.length === 0 && calibration.quality === 'review') {
    warnings.push('axis calibration requires review');
  }
  return { x, y, warnings };
}

function csvNumber(value) {
  const rounded = Number(Number(value).toPrecision(12));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function csvCell(text) {
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function mappedPoint(fitX, fitY, pixel, sourceIndex) {
  return {
    pixel: [pixel[0], pixel[1]],
    x: valueFromPixel(fitX, pixel[0]),
    y: valueFromPixel(fitY, pixel[1]),
    source_index: sourceIndex,
  };
}

/**
 * Convert series point picks through a fitted calibration.  This function is
 * pure: it returns the tidied rows and a CSV string without touching disk.
 */
export function pickPlotPoints(args) {
  const { x: fitX, y: fitY, warnings: allWarnings } = normaliseCalibration(args.calibration);
  const sortByX = args.sort_by_x !== false;
  const check = args.monotonic_check ?? 'none';
  if (!MONOTONIC_CHECKS.has(check)) throw new Error('monotonic_check must be none, increasing, or decreasing');
  if (!Array.isArray(args.series) || args.series.length === 0) {
    throw new Error('series must be a non-empty array');
  }

  const names = new Set();
  const series = [];
  const csvLines = [CSV_HEADER];
  let totalPoints = 0;

  for (const [seriesIndex, item] of args.series.entries()) {
    if (item == null || typeof item !== 'object') throw new Error(`series[${seriesIndex}] must be an object`);
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name === '') throw new Error(`series[${seriesIndex}].name must be a non-empty string`);
    if (names.has(name)) throw new Error(`series name repeated: ${name}`);
    names.add(name);
    if (!Array.isArray(item.points) || item.points.length === 0) {
      throw new Error(`series[${seriesIndex}].points must be a non-empty array`);
    }

    const mapped = item.points.map((pixel, index) => {
      if (!Array.isArray(pixel) || pixel.length !== 2 || !finite(pixel[0]) || !finite(pixel[1])) {
        throw new Error(`series[${seriesIndex}].points[${index}] must be [pixel_x, pixel_y] with finite numbers`);
      }
      return mappedPoint(fitX, fitY, pixel, index);
    });
    const wasSorted = mapped.every((point, index) => index === 0 || point.x >= mapped[index - 1].x - EPSILON);
    const sorted = sortByX ? mapped : [...mapped];
    sorted.sort((a, b) => a.x - b.x || a.source_index - b.source_index);

    const warnings = [];
    if (mapped.length === 1) warnings.push(`${name}: only one pick supplied`);
    let duplicateX = 0;
    for (let i = 1; i < sorted.length; i++) {
      if (Math.abs(sorted[i].x - sorted[i - 1].x) <= EPSILON) duplicateX++;
    }
    if (duplicateX > 0) warnings.push(`${name}: ${duplicateX} repeated x value(s)`);

    let monotonic = null;
    if (check !== 'none') {
      let violations = 0;
      for (let i = 1; i < sorted.length; i++) {
        const dy = sorted[i].y - sorted[i - 1].y;
        if ((check === 'increasing' && dy < -EPSILON) || (check === 'decreasing' && dy > EPSILON)) violations++;
      }
      monotonic = { requested: check, ok: violations === 0, violations };
      if (violations > 0) warnings.push(`${name}: ${violations} ${check} monotonicity violation(s) in x order`);
    }

    for (const point of mapped) {
      totalPoints++;
      csvLines.push([
        csvCell(name),
        csvNumber(point.x),
        csvNumber(point.y),
        csvNumber(point.pixel[0]),
        csvNumber(point.pixel[1]),
      ].join(','));
    }
    for (const warning of warnings) allWarnings.push(warning);

    const xs = mapped.map(point => point.x);
    const ys = mapped.map(point => point.y);
    series.push({
      name,
      n_points: mapped.length,
      x_min: Math.min(...xs),
      x_max: Math.max(...xs),
      y_min: Math.min(...ys),
      y_max: Math.max(...ys),
      sorted_by_x: sortByX,
      was_sorted_by_x: wasSorted,
      duplicate_x: duplicateX,
      monotonic,
      warnings,
      points: mapped.map(({ pixel, x, y }) => ({ pixel, x, y })),
    });
  }

  const result = {
    quality: allWarnings.length === 0 ? 'pass' : 'review',
    n_series: series.length,
    n_points: totalPoints,
    calibration: { x: fitX, y: fitY },
    series,
    warnings: allWarnings,
    csv: `${csvLines.join('\n')}\n`,
  };
  if (args.include_extraction_result) {
    result.extraction_result = pointExtractionResult(result, 'manual_points', result.calibration);
  }
  return result;
}
