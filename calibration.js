// Pure axis-alignment math for the align_plot_axes tool.

const SCALES = new Set(['linear', 'log']);

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function normaliseTicks(raw, axis) {
  if (!Array.isArray(raw) || raw.length < 2) {
    throw new Error(`${axis}_ticks needs at least two [pixel, value] pairs`);
  }
  return raw.map((pair, index) => {
    if (!Array.isArray(pair) || pair.length !== 2 || !finite(pair[0]) || !finite(pair[1])) {
      throw new Error(`${axis}_ticks[${index}] must be [pixel, value] with finite numbers`);
    }
    return { pixel: pair[0], value: pair[1] };
  });
}

/**
 * Fit one screen-space axis.  Linear: value = slope*pixel + intercept.
 * Log: log10(value) = slope*pixel + intercept.  Pixel values may increase in
 * either direction, so a normal downward y axis simply gets a negative slope.
 */
export function fitAxis(rawTicks, options = {}) {
  const axis = options.axis ?? 'axis';
  const scale = options.scale ?? 'linear';
  const tolerancePx = options.tolerancePx ?? 1;
  if (!SCALES.has(scale)) throw new Error('scale must be linear or log');
  if (!finite(tolerancePx) || tolerancePx < 0) throw new Error('tolerance_px must be a non-negative finite number');

  const ticks = normaliseTicks(rawTicks, axis);
  if (scale === 'log' && ticks.some(t => t.value <= 0)) {
    throw new Error(`${axis}_ticks values must be positive for a log axis`);
  }
  const transformed = ticks.map(t => ({
    pixel: t.pixel,
    value: t.value,
    t: scale === 'log' ? Math.log10(t.value) : t.value,
  }));

  const n = transformed.length;
  const meanPixel = transformed.reduce((sum, t) => sum + t.pixel, 0) / n;
  const meanT = transformed.reduce((sum, t) => sum + t.t, 0) / n;
  const variancePx = transformed.reduce((sum, t) => sum + (t.pixel - meanPixel) ** 2, 0);
  if (variancePx === 0) throw new Error(`${axis}_ticks pixel coordinates must not all be equal`);
  if (new Set(ticks.map(t => t.pixel)).size !== n) {
    throw new Error(`${axis}_ticks pixel coordinates must be distinct`);
  }

  let slope = 0;
  let varianceT = 0;
  for (const t of transformed) {
    slope += (t.pixel - meanPixel) * (t.t - meanT);
    varianceT += (t.t - meanT) ** 2;
  }
  slope /= variancePx;
  if (varianceT === 0 || slope === 0) {
    throw new Error(`${axis}_ticks values must vary`);
  }
  const intercept = meanT - slope * meanPixel;

  let sse = 0;
  let sseValue = 0;
  let maxAbsPx = 0;
  const residualsPx = [];
  for (const t of transformed) {
    const predictedT = slope * t.pixel + intercept;
    const residualT = predictedT - t.t;
    const residualPx = residualT / slope;
    residualsPx.push(residualPx);
    sse += residualT ** 2;
    maxAbsPx = Math.max(maxAbsPx, Math.abs(residualPx));
    if (scale === 'log') {
      const predictedValue = 10 ** predictedT;
      sseValue += (predictedValue - t.value) ** 2;
    } else {
      sseValue += residualT ** 2;
    }
  }

  const rmsePx = Math.sqrt(residualsPx.reduce((sum, r) => sum + r * r, 0) / n);
  const rmseValue = Math.sqrt(sseValue / n);
  const r2 = Math.max(0, 1 - sse / varianceT);
  if (![slope, intercept, rmsePx, rmseValue, maxAbsPx, r2].every(finite)) {
    throw new Error(`${axis}: calibration exceeded the numeric range`);
  }
  const warnings = [];
  if (n === 2) warnings.push(`${axis}: only two ticks give no residual redundancy`);
  if (rmsePx > tolerancePx) warnings.push(`${axis}: RMSE ${rmsePx.toFixed(3)} px exceeds tolerance ${tolerancePx} px`);
  if (maxAbsPx > tolerancePx) warnings.push(`${axis}: worst tick residual ${maxAbsPx.toFixed(3)} px exceeds tolerance ${tolerancePx} px`);

  const pixelSymbol = axis === 'y' ? 'py' : 'px';
  const join = intercept < 0 ? `- ${Math.abs(intercept)}` : `+ ${intercept}`;
  const equation = scale === 'log'
    ? `log10(${axis}) = ${slope} * ${pixelSymbol} ${join}`
    : `${axis} = ${slope} * ${pixelSymbol} ${join}`;

  return {
    axis,
    scale,
    n_ticks: n,
    slope,
    intercept,
    equation,
    rmse_px: rmsePx,
    max_abs_px: maxAbsPx,
    rmse_value: rmseValue,
    r2,
    residuals_px: residualsPx,
    warnings,
  };
}

export function valueFromPixel(fit, pixel) {
  const t = fit.slope * pixel + fit.intercept;
  const value = fit.scale === 'log' ? 10 ** t : t;
  if (!finite(value) || (fit.scale === 'log' && value === 0)) {
    throw new Error(`calibration is out of numeric range at pixel ${pixel}`);
  }
  return value;
}

/** Fit both axes and optionally convert [pixel_x, pixel_y] probes. */
export function alignAxes(args) {
  const tolerancePx = args.tolerance_px ?? 1;
  const x = fitAxis(args.x_ticks, { axis: 'x', scale: args.x_scale ?? 'linear', tolerancePx });
  const y = fitAxis(args.y_ticks, { axis: 'y', scale: args.y_scale ?? 'linear', tolerancePx });
  const warnings = [...x.warnings, ...y.warnings];
  const mapped = [];
  for (const [index, pair] of (args.pixels_to_convert ?? []).entries()) {
    if (!Array.isArray(pair) || pair.length !== 2 || !finite(pair[0]) || !finite(pair[1])) {
      throw new Error(`pixels_to_convert[${index}] must be [pixel_x, pixel_y]`);
    }
    mapped.push({ pixel: [pair[0], pair[1]], value: [valueFromPixel(x, pair[0]), valueFromPixel(y, pair[1])] });
  }
  return {
    quality: warnings.length === 0 ? 'pass' : 'review',
    x,
    y,
    warnings,
    mapped,
  };
}
