// Group unordered source-pixel picks into ordered, smooth plot series.
//
// A small mixture-of-polynomials model is enough to follow the smooth bands
// in a typical plot.  Multiple deterministic restarts avoid a local optimum;
// candidates are then checked for non-crossing order and monotonic pixel-y.

const EPSILON = 1e-12;

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampInteger(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer in ${min}..${max}`);
  }
  return value;
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function solveLinearSystem(matrix, vector) {
  const n = vector.length;
  // fitPolynomial creates these arrays for this solve only; no copies needed.
  const a = matrix;
  const b = vector;
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) {
      if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row;
    }
    if (Math.abs(a[pivot][column]) < 1e-11) return null;
    [a[pivot], a[column]] = [a[column], a[pivot]];
    [b[pivot], b[column]] = [b[column], b[pivot]];
    for (let row = column + 1; row < n; row++) {
      const factor = a[row][column] / a[column][column];
      if (factor === 0) continue;
      for (let k = column; k < n; k++) a[row][k] -= factor * a[column][k];
      b[row] -= factor * b[column];
    }
  }
  const solution = new Float64Array(n);
  for (let row = n - 1; row >= 0; row--) {
    let sum = b[row];
    for (let column = row + 1; column < n; column++) sum -= a[row][column] * solution[column];
    solution[row] = sum / a[row][row];
  }
  return solution;
}

function basisAt(u, degree) {
  // Centring on zero keeps the normal equations well conditioned.
  const z = 2 * u - 1;
  const values = new Float64Array(degree + 1);
  values[0] = 1;
  for (let k = 1; k <= degree; k++) values[k] = values[k - 1] * z;
  return values;
}

function predict(coefficients, u) {
  const z = 2 * u - 1;
  let value = 0;
  for (let k = coefficients.length - 1; k >= 0; k--) value = value * z + coefficients[k];
  return value;
}

function fitPolynomial(indices, bases, v, degree) {
  if (indices.length < degree + 1) return null;
  const size = degree + 1;
  const matrix = Array.from({ length: size }, () => new Float64Array(size));
  const vector = new Float64Array(size);
  for (const index of indices) {
    const basis = bases[index];
    for (let a = 0; a < size; a++) {
      vector[a] += basis[a] * v[index];
      for (let b = 0; b < size; b++) matrix[a][b] += basis[a] * basis[b];
    }
  }
  return solveLinearSystem(matrix, vector);
}

function kmeans1D(values, k, rng) {
  const n = values.length;
  const centers = [values[Math.floor(rng() * n)]];
  while (centers.length < k) {
    const distances = values.map(value => {
      let nearest = Infinity;
      for (const center of centers) nearest = Math.min(nearest, (value - center) ** 2);
      return nearest;
    });
    const total = distances.reduce((sum, value) => sum + value, 0);
    if (total <= EPSILON) break;
    let pick = rng() * total;
    let chosen = n - 1;
    for (let i = 0; i < n; i++) {
      pick -= distances[i];
      if (pick <= 0) {
        chosen = i;
        break;
      }
    }
    centers.push(values[chosen]);
  }
  if (centers.length < k) return null;

  const labels = new Int32Array(n);
  for (let iteration = 0; iteration < 60; iteration++) {
    const sums = new Float64Array(k);
    const counts = new Int32Array(k);
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestDistance = Infinity;
      for (let c = 0; c < k; c++) {
        const distance = Math.abs(values[i] - centers[c]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = c;
        }
      }
      labels[i] = best;
      sums[best] += values[i];
      counts[best]++;
    }
    if (counts.some(count => count === 0)) return null;
    let moved = 0;
    for (let c = 0; c < k; c++) {
      const next = sums[c] / counts[c];
      moved = Math.max(moved, Math.abs(next - centers[c]));
      centers[c] = next;
    }
    if (moved < 1e-12) break;
  }
  return labels;
}

function runExpectationMaximisation(initialLabels, u, v, k, degree, maxIterations, bases) {
  const n = u.length;
  let labels = Int32Array.from(initialLabels);
  let coefficients = [];
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    coefficients = [];
    for (let group = 0; group < k; group++) {
      const indices = [];
      for (let i = 0; i < n; i++) if (labels[i] === group) indices.push(i);
      const fit = fitPolynomial(indices, bases, v, degree);
      if (fit === null) return null;
      coefficients.push(fit);
    }

    const next = new Int32Array(n);
    let changed = false;
    let sse = 0;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestResidual = Infinity;
      for (let group = 0; group < k; group++) {
        const residual = v[i] - predict(coefficients[group], u[i]);
        const squared = residual * residual;
        if (squared < bestResidual) {
          bestResidual = squared;
          best = group;
        }
      }
      next[i] = best;
      sse += bestResidual;
      if (best !== labels[i]) changed = true;
    }
    const sizes = new Int32Array(k);
    for (const label of next) sizes[label]++;
    if (sizes.some(size => size < degree + 1)) return null;
    labels = next;
    if (!changed) return { labels, coefficients, sse, iterations: iteration + 1 };
  }
  return null;
}

function sortByHeight(labels, coefficientSets, median) {
  const order = coefficientSets
    .map((coefficients, index) => ({ index, height: predict(coefficients, median) }))
    .sort((a, b) => a.height - b.height || a.index - b.index);
  const lookup = new Int32Array(order.length);
  order.forEach((entry, index) => { lookup[entry.index] = index; });
  return {
    labels: Int32Array.from(labels, label => lookup[label]),
    coefficients: order.map(entry => coefficientSets[entry.index]),
  };
}

function evaluateGrouping(labels, coefficients, u, v) {
  let sse = 0;
  for (let i = 0; i < labels.length; i++) {
    const residual = v[i] - predict(coefficients[labels[i]], u[i]);
    sse += residual * residual;
  }
  let crossingCount = 0;
  for (let step = 0; step <= 50; step++) {
    const sample = step / 50;
    for (let group = 0; group + 1 < coefficients.length; group++) {
      if (predict(coefficients[group], sample) > predict(coefficients[group + 1], sample) + 1e-10) {
        crossingCount++;
      }
    }
  }
  return { sse, crossingCount };
}

/**
 * Convert unordered pixel candidates into series ordered from top to bottom.
 * Series names are matched to fitted curves in top-to-bottom order at mid-x.
 */
export function groupPlotPoints(args) {
  if (!Array.isArray(args.points) || args.points.length === 0) {
    throw new Error('points must be a non-empty array');
  }
  if (!Array.isArray(args.series_names) || args.series_names.length === 0) {
    throw new Error('series_names must be a non-empty array');
  }
  const names = args.series_names.map((name, index) => {
    if (typeof name !== 'string' || name.trim() === '') throw new Error(`series_names[${index}] must be a non-empty string`);
    return name.trim();
  });
  if (new Set(names).size !== names.length) throw new Error('series_names must be unique');

  const points = args.points.map((point, index) => {
    if (!Array.isArray(point) || point.length !== 2 || !finite(point[0]) || !finite(point[1])) {
      throw new Error(`points[${index}] must be [pixel_x, pixel_y] with finite numbers`);
    }
    return [point[0], point[1]];
  });
  const k = names.length;
  if (points.length < k * 2) throw new Error('points must contain at least two candidates per series');
  const degree = clampInteger(
    args.degree ?? Math.max(1, Math.min(4, Math.floor(points.length / (k * 4)))),
    'degree', 1, 6,
  );
  const restarts = clampInteger(args.restarts ?? 32, 'restarts', 1, 128);
  const maxIterations = clampInteger(args.max_iterations ?? 80, 'max_iterations', 1, 500);

  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  if (xMax - xMin <= EPSILON) throw new Error('points must span more than one pixel_x value');
  const ySpan = yMax - yMin;
  if (k > 1 && ySpan <= EPSILON) throw new Error('points must span more than one pixel_y value when grouping several series');
  const u = xs.map(x => (x - xMin) / (xMax - xMin));
  const v = ys.map(y => (y - yMin) / (ySpan || 1));
  // These polynomial basis values are invariant across all EM iterations/restarts.
  const bases = u.map(value => basisAt(value, degree));

  if (k === 1) {
    const indices = points.map((_, index) => index).sort((a, b) => xs[a] - xs[b]);
    const fit = fitPolynomial(indices, bases, v, degree);
    if (fit === null) throw new Error('not enough distinct points to fit this degree');
    const residual = indices.map(i => (v[i] - predict(fit, u[i])) * (yMax - yMin));
    const rmse = Math.sqrt(residual.reduce((sum, r) => sum + r * r, 0) / residual.length);
    return {
      quality: 'pass', n_series: 1, n_points: points.length, degree, restarts,
      series: [{ name: names[0], n_points: points.length, points: indices.map(i => points[i]), rmse_px: rmse, monotonic_violations: 0, warnings: [] }],
      warnings: [],
    };
  }

  // Seed from the vertical structure left after a rough global curve, plus a
  // few plain-y restarts so the same tool also handles nearly parallel lines.
  const globalFit = fitPolynomial(points.map((_, index) => index), bases, v, degree);
  const residualSeed = globalFit === null ? v : v.map((value, index) => value - predict(globalFit, u[index]));
  const median = Array.from(u).sort((a, b) => a - b)[Math.floor(u.length / 2)];
  const runs = [];
  for (let restart = 0; restart < restarts; restart++) {
    const rng = makeRng(0x9E3779B9 + restart * 0x85EBCA6B);
    const seedValues = restart % 3 === 2 ? v : residualSeed;
    const initial = kmeans1D(seedValues, k, rng);
    if (initial === null) continue;
    const fit = runExpectationMaximisation(initial, u, v, k, degree, maxIterations, bases);
    if (fit === null) continue;
    const ordered = sortByHeight(fit.labels, fit.coefficients, median);
    const metrics = evaluateGrouping(ordered.labels, ordered.coefficients, u, v);
    runs.push({
      labels: ordered.labels,
      coefficients: ordered.coefficients,
      ...metrics,
      iterations: fit.iterations,
    });
  }
  if (runs.length === 0) throw new Error('could not fit a stable polynomial mixture; lower degree or supply better-separated picks');

  for (const run of runs) {
    const sortedIndices = [];
    for (let group = 0; group < k; group++) {
      const indices = [];
      for (let i = 0; i < points.length; i++) if (run.labels[i] === group) indices.push(i);
      indices.sort((a, b) => points[a][0] - points[b][0] || points[a][1] - points[b][1]);
      let violations = 0;
      for (let i = 1; i < indices.length; i++) {
        if (points[indices[i]][1] > points[indices[i - 1]][1] + 1e-9) violations++;
      }
      run.monotonicViolations = (run.monotonicViolations ?? 0) + violations;
      sortedIndices.push(indices);
    }
    run.sortedIndices = sortedIndices;
  }
  const orderedRuns = runs.sort((a, b) =>
    (a.monotonicViolations + a.crossingCount) - (b.monotonicViolations + b.crossingCount)
    || a.sse - b.sse);
  const best = orderedRuns[0];

  const warnings = [];
  if (best.monotonicViolations > 0) warnings.push(`${best.monotonicViolations} pixel-y monotonicity violation(s) within the fitted series`);
  if (best.crossingCount > 0) warnings.push('fitted series cross or change order in part of the x range');
  const series = best.sortedIndices.map((indices, group) => {
    let seriesSse = 0;
    for (const index of indices) {
      const residual = v[index] - predict(best.coefficients[group], u[index]);
      seriesSse += residual * residual;
    }
    const warningsForSeries = [];
    let violations = 0;
    for (let i = 1; i < indices.length; i++) {
      if (points[indices[i]][1] > points[indices[i - 1]][1] + 1e-9) violations++;
    }
    if (violations > 0) warningsForSeries.push(`${violations} pixel-y monotonicity violation(s)`);
    return {
      name: names[group],
      n_points: indices.length,
      points: indices.map(index => points[index]),
      rmse_px: Math.sqrt(seriesSse / indices.length) * (yMax - yMin),
      monotonic_violations: violations,
      warnings: warningsForSeries,
    };
  });

  return {
    quality: warnings.length === 0 ? 'pass' : 'review',
    n_series: k,
    n_points: points.length,
    degree,
    restarts,
    series,
    warnings,
  };
}
