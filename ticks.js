// Suggest axis-tick centres from the plot frame of a dark-on-light PNG.
//
// The detector finds the longest dark horizontal/vertical runs as the frame,
// then looks for short tick stems on either side of the bottom and left frame
// lines. It returns pixel centres only; axis labels still supply
// the data values passed to align_plot_axes.
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { PNG } from 'pngjs';
import { darknessMap } from './markers.js';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function median(values) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function longestRun(flags, start, end, stride) {
  let best = 0;
  let current = 0;
  for (let i = start; i < end; i += stride) {
    if (flags[i]) best = Math.max(best, ++current);
    else current = 0;
  }
  return best;
}

function runGroups(runs, minimumRun, minimumGap) {
  const groups = [];
  let start = -1;
  for (let i = 0; i <= runs.length; i++) {
    const active = i < runs.length && runs[i] >= minimumRun;
    if (active && start < 0) start = i;
    if (!active && start >= 0) {
      let peak = start;
      for (let j = start + 1; j < i; j++) if (runs[j] > runs[peak]) peak = j;
      const previous = groups[groups.length - 1];
      if (previous && start - previous.end <= minimumGap) {
        if (runs[peak] > runs[previous.peak]) previous.peak = peak;
        previous.end = i;
      } else {
        groups.push({ start, end: i, peak });
      }
      start = -1;
    }
  }
  return groups;
}

function weightedPosition(profileAt, start, end, offset) {
  let weight = 0;
  let sum = 0;
  for (let i = start; i <= end; i++) {
    const value = profileAt(i);
    if (!(value > 0)) continue;
    weight += value;
    sum += value * (i + offset);
  }
  return weight > 0 ? sum / weight : null;
}

function locateFrame(darkness, width, height, threshold) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) if (darkness[i] > threshold) mask[i] = 1;

  const rowRuns = new Int32Array(height);
  for (let y = 0; y < height; y++) rowRuns[y] = longestRun(mask, y * width, (y + 1) * width, 1);
  const maxRowRun = Math.max(...rowRuns);
  const rowGroups = runGroups(rowRuns, Math.max(width * 0.5, maxRowRun * 0.8), 1);
  if (rowGroups.length < 2) throw new Error('could not locate the top and bottom plot-frame lines');
  const topPeak = rowGroups[0].peak;
  const bottomPeak = rowGroups[rowGroups.length - 1].peak;

  const interiorX0 = Math.max(0, Math.floor(width * 0.05));
  const interiorX1 = Math.min(width, Math.ceil(width * 0.95));
  // Only the nine-pixel windows around the frame peaks contribute to the
  // weighted positions; computing and sorting every row is unnecessary.
  const rowProfile = y => {
    const values = [];
    for (let x = interiorX0; x < interiorX1; x++) values.push(darkness[y * width + x]);
    return median(values);
  };
  const top = weightedPosition(rowProfile, Math.max(0, topPeak - 4), Math.min(height - 1, topPeak + 4), 0);
  const bottom = weightedPosition(rowProfile, Math.max(0, bottomPeak - 4), Math.min(height - 1, bottomPeak + 4), 0);
  if (top === null || bottom === null || bottom - top < 10) throw new Error('could not measure the horizontal frame lines');

  const yStart = Math.floor(top) + 2;
  const yEnd = Math.floor(bottom) - 1;
  const colRuns = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    let best = 0;
    let current = 0;
    for (let y = yStart; y <= yEnd; y++) {
      if (mask[y * width + x]) best = Math.max(best, ++current);
      else current = 0;
    }
    colRuns[x] = best;
  }
  const maxColRun = Math.max(...colRuns);
  const colGroups = runGroups(colRuns, Math.max((yEnd - yStart + 1) * 0.5, maxColRun * 0.8), 1);
  if (colGroups.length < 2) throw new Error('could not locate the left and right plot-frame lines');
  const leftPeak = colGroups[0].peak;
  const rightPeak = colGroups[colGroups.length - 1].peak;

  const profileY0 = Math.floor(top) + 3;
  const profileY1 = Math.floor(bottom) - 3;
  const colProfile = x => {
    const values = [];
    for (let y = profileY0; y <= profileY1; y++) values.push(darkness[y * width + x]);
    return median(values);
  };
  const left = weightedPosition(colProfile, Math.max(0, leftPeak - 4), Math.min(width - 1, leftPeak + 4), 0);
  const right = weightedPosition(colProfile, Math.max(0, rightPeak - 4), Math.min(width - 1, rightPeak + 4), 0);
  if (left === null || right === null || right - left < 10) throw new Error('could not measure the vertical frame lines');
  return { left, top, right, bottom, mask };
}

function refineCentroid(darkness, width, x0, x1, y0, y1) {
  let weight = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const w = darkness[y * width + x];
      if (!(w > 0)) continue;
      weight += w;
      sumX += w * x;
      sumY += w * y;
    }
  }
  return weight > 0 ? [sumX / weight, sumY / weight] : null;
}

// Project along an axis in one source-pixel strip perpendicular to it.
function runsAt(mask, width, horizontal, normal, start, end) {
  const runs = [];
  let runStart = null;
  for (let along = start; along <= end + 1; along++) {
    const index = horizontal ? normal * width + along : along * width + normal;
    if (along <= end && mask[index]) {
      runStart ??= along;
    } else if (runStart !== null) {
      runs.push([runStart, along - 1]);
      runStart = null;
    }
  }
  return runs;
}

function ticksOnSide(darkness, mask, width, axis, direction) {
  const { horizontal, line, start, end, limit } = axis;
  const peak = Math.round(line);
  let normal = peak + direction;
  // Skip all strips still dominated by the frame stroke, including thick spines.
  while (normal >= 0 && normal < limit) {
    const runs = runsAt(mask, width, horizontal, normal, start, end);
    const ink = runs.reduce((sum, [first, last]) => sum + last - first + 1, 0);
    if (ink < (end - start + 1) * 0.65) break;
    normal += direction;
  }
  if (normal < 0 || normal >= limit) return [];

  const maxWidth = Math.max(4, 2 * Math.abs(normal - peak));
  const runs = runsAt(mask, width, horizontal, normal, start, end)
    .filter(([first, last]) => last - first + 1 <= maxWidth);
  const centres = runs.map(([first, last]) => horizontal
    ? refineCentroid(darkness, width, first, last, normal, normal)[0]
    : refineCentroid(darkness, width, normal, normal, first, last)[1]);

  // Refine within each stem's neighbourhood, clipping at adjacent centres.
  // The inward windows preserve the source-pixel calibration of thin frames.
  let refineStart = normal;
  if (horizontal && direction < 0) refineStart = Math.min(normal, Math.floor(line) - 1);
  if (!horizontal && direction > 0) refineStart = Math.max(normal, Math.ceil(line) + 2);
  const depth = horizontal ? 4 : 3;
  const refineEnd = refineStart + direction * (depth - 1);
  const low = Math.max(0, Math.min(refineStart, refineEnd));
  const high = Math.min(limit - 1, Math.max(refineStart, refineEnd));
  return centres.map((centre, i) => {
    const before = i === 0 ? start : Math.floor((centres[i - 1] + centre) / 2) + 1;
    const after = i === centres.length - 1 ? end : Math.floor((centre + centres[i + 1]) / 2);
    const a = Math.max(before, Math.round(centre) - 4);
    const b = Math.min(after, Math.round(centre) + 4);
    const refined = horizontal
      ? refineCentroid(darkness, width, a, b, low, high)?.[0]
      : refineCentroid(darkness, width, low, high, a, b)?.[1];
    // Nearby annotations or curves can dominate a refinement window.
    return refined !== undefined && Math.abs(refined - centre) <= 1 ? refined : centre;
  });
}

function chooseStems(darkness, mask, width, axis, warnings) {
  const { horizontal } = axis;
  const name = horizontal ? 'x' : 'y';
  const inside = horizontal ? -1 : 1;
  const inward = ticksOnSide(darkness, mask, width, axis, inside);
  const outward = ticksOnSide(darkness, mask, width, axis, -inside);
  const stems = outward.length > inward.length ? outward : inward;
  if (stems.length < 3) warnings.push(`${name}: found only ${stems.length} tick stems; verify centres against the image`);
  if (inward.length >= 3 && outward.length >= 3) {
    const [smaller, larger] = inward.length <= outward.length ? [inward, outward] : [outward, inward];
    const supported = smaller.filter(centre => larger.some(other => Math.abs(centre - other) <= 1.5));
    if (supported.length < smaller.length * 0.5) {
      warnings.push(`${name}: inward and outward tick candidates disagree`);
    }
  }
  return stems;
}

function detectTicks(png, options = {}) {
  const { width, height } = png;
  const threshold = options.darknessThreshold ?? 100;
  if (!finite(threshold) || threshold < 0 || threshold > 255) throw new Error('darkness_threshold must be in 0..255');
  const darkness = darknessMap(png);
  const { left, top, right, bottom, mask } = locateFrame(darkness, width, height, threshold);
  const warnings = [];
  const xStems = chooseStems(darkness, mask, width, {
    horizontal: true, line: bottom, start: Math.ceil(left) + 2, end: Math.floor(right) - 2, limit: height,
  }, warnings);
  const yStems = chooseStems(darkness, mask, width, {
    horizontal: false, line: left, start: Math.ceil(top) + 2, end: Math.floor(bottom) - 2, limit: width,
  }, warnings);

  // Keep the previous candidate arrays for existing callers. Frame edges are
  // possible anchors and are reported separately from detected tick stems.
  const xTicks = [left, ...xStems, right];
  const yTicks = [...yStems, bottom];
  return {
    quality: warnings.length === 0 ? 'pass' : 'review',
    width,
    height,
    frame_px: { left, top, right, bottom },
    x_stems_px: xStems,
    y_stems_px: yStems,
    x_ticks_px: xTicks,
    y_ticks_px: yTicks,
    n_x_ticks: xTicks.length,
    n_y_ticks: yTicks.length,
    warnings,
  };
}

/** Model-facing implementation: read an absolute PNG path and suggest tick pixels. */
export function detectPlotTicks(args) {
  if (typeof args.image_path !== 'string' || args.image_path.trim() === '') throw new Error('image_path must be a non-empty string');
  if (!isAbsolute(args.image_path)) throw new Error('image_path must be an absolute path');
  const png = PNG.sync.read(readFileSync(args.image_path));
  return detectTicks(png, { darknessThreshold: args.darkness_threshold ?? 100 });
}

export { detectTicks };
