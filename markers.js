// Pure marker-candidate detection for raster plots.
//
// The detector treats a circular symbol as a compact, fully dark disk.  Its
// centre is therefore a strong local maximum of the Euclidean distance to the
// nearest background pixel.  Thin curves, ticks and anti-aliased text peak at
// only ~1–2 px and disappear at the default 2.2 px radius cutoff.
import { readPng } from './image.js';

const INF = 1e20;

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function positiveNumber(value, name, fallback) {
  const resolved = value ?? fallback;
  if (!finite(resolved) || resolved <= 0) throw new Error(`${name} must be a positive finite number`);
  return resolved;
}

function checkRegion(raw, width, height) {
  if (raw === undefined) return { x0: 0, y0: 0, x1: width, y1: height };
  if (!Array.isArray(raw) || raw.length !== 4 || raw.some(value => !Number.isInteger(value))) {
    throw new Error('region must be [x0, y0, x1, y1] with integer pixel coordinates');
  }
  const [x0, y0, x1, y1] = raw;
  if (x0 < 0 || y0 < 0 || x1 > width || y1 > height || x0 >= x1 || y0 >= y1) {
    throw new Error(`region must lie within 0..${width} × 0..${height} and have positive area`);
  }
  return { x0, y0, x1, y1 };
}

/**
 * Squared Euclidean distance transform (Felzenszwalb & Huttenlocher).
 * `mask[i]` is 1 for foreground/dark pixels and 0 for background.
 */
export function squaredDistanceTransform(mask, width, height) {
  const n = width * height;
  const f = new Float64Array(n);

  // First transform each row in O(width).
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -1;
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) last = x;
      f[row + x] = last < 0 ? INF : (x - last) ** 2;
    }
    last = -1;
    for (let x = width - 1; x >= 0; x--) {
      if (!mask[row + x]) last = x;
      if (last >= 0) f[row + x] = Math.min(f[row + x], (last - x) ** 2);
    }
  }

  // Background pixels already have zero distance. In a foreground run,
  // rows beyond its adjacent zero-distance pixels cannot be closer than
  // those boundary pixels. Restrict the same 1-D envelope to each run.
  const d = new Float64Array(n);
  const fCol = new Float64Array(height);
  const v = new Int32Array(height);
  const z = new Float64Array(height + 1);

  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height) {
      if (!mask[y * width + x]) {
        y++;
        continue;
      }
      const start = y;
      while (y < height && mask[y * width + x]) y++;
      const end = y;
      const lo = Math.max(0, start - 1);
      const hi = Math.min(height - 1, end);
      for (let q = lo; q <= hi; q++) fCol[q] = f[q * width + x];

      let k = 0;
      v[0] = lo;
      z[0] = -Infinity;
      z[1] = Infinity;
      for (let q = lo + 1; q <= hi; q++) {
        let s = 0;
        for (;;) {
          const r = v[k];
          s = ((fCol[q] + q * q) - (fCol[r] + r * r)) / (2 * q - 2 * r);
          if (s > z[k]) break;
          k--;
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = Infinity;
      }
      k = 0;
      for (let q = start; q < end; q++) {
        while (z[k + 1] < q) k++;
        const r = v[k];
        d[q * width + x] = (q - r) * (q - r) + fCol[r];
      }
    }
  }
  return d;
}

function pixelDarkness(png, index) {
  const R = png.data[index];
  const G = png.data[index + 1];
  const B = png.data[index + 2];
  const A = png.data[index + 3];
  // Composite transparent pixels over white so hidden RGB does not look dark.
  return (255 - (R + G + B) / 3) * (A / 255);
}

/** Per-pixel darkness (0..255) after compositing transparency over white. */
export function darknessMap(png) {
  const darkness = new Float32Array(png.width * png.height);
  for (let i = 0; i < darkness.length; i++) darkness[i] = pixelDarkness(png, i * 4);
  return darkness;
}

/**
 * Detect circular marker candidates from decoded RGBA pixels.
 * Returns uncalibrated source-pixel centres plus their estimated dark radius.
 */
export function detectMarkerCentres(png, options = {}) {
  const width = png.width;
  const height = png.height;
  const threshold = options.darknessThreshold ?? 100;
  const minRadius = positiveNumber(options.minRadius, 'min_radius', 2.2);
  const refineRadius = positiveNumber(options.refineRadius, 'refine_radius', 2.5);
  const minSeparation = options.minSeparation ?? 2.5;
  if (!finite(threshold) || threshold < 0 || threshold > 255) throw new Error('darkness_threshold must be in 0..255');
  if (!finite(minSeparation) || minSeparation < 0) throw new Error('min_separation must be a non-negative finite number');
  const region = checkRegion(options.region, width, height);

  const mask = new Uint8Array(width * height);
  const darkness = darknessMap(png);
  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      const index = y * width + x;
      if (darkness[index] > threshold) mask[index] = 1;
    }
  }

  const squared = squaredDistanceTransform(mask, width, height);
  const distance = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) if (mask[i]) distance[i] = Math.sqrt(squared[i]);

  // Local maxima over a 5 × 5 window.  Equal-distance neighbours are kept so
  // that a centre lying between pixel centres is represented by its plateau.
  const peak = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const value = distance[index];
      if (!mask[index] || value < minRadius || squared[index] >= INF) continue;
      let isMaximum = true;
      for (let dy = -2; dy <= 2 && isMaximum; dy++) {
        const yy = Math.max(0, Math.min(height - 1, y + dy));
        for (let dx = -2; dx <= 2; dx++) {
          const xx = Math.max(0, Math.min(width - 1, x + dx));
          if (distance[yy * width + xx] > value + 1e-12) {
            isMaximum = false;
            break;
          }
        }
      }
      if (isMaximum) peak[index] = 1;
    }
  }

  // Average every 8-connected plateau.  This is what turns a half-pixel
  // centre into a fractional coordinate before intensity-centroid refinement.
  const visited = new Uint8Array(mask.length);
  const raw = [];
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!peak[start] || visited[start]) continue;
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    let radius = 0;
    stack.push(start);
    visited[start] = 1;
    while (stack.length > 0) {
      const index = stack.pop();
      const x = index % width;
      const y = Math.floor(index / width);
      sumX += x;
      sumY += y;
      count++;
      radius = Math.max(radius, distance[index]);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
          const next = yy * width + xx;
          if (peak[next] && !visited[next]) {
            visited[next] = 1;
            stack.push(next);
          }
        }
      }
    }
    raw.push({ x: sumX / count, y: sumY / count, radius });
  }

  // Greedy non-maximum suppression guards against nearby plateaus belonging
  // to the same symbol, while keeping real markers separated by a few pixels.
  raw.sort((a, b) => b.radius - a.radius || b.x - a.x || b.y - a.y);
  const accepted = [];
  for (const candidate of raw) {
    if (accepted.every(other => Math.hypot(other.x - candidate.x, other.y - candidate.y) >= minSeparation)) {
      accepted.push(candidate);
    }
  }

  // Refine each centre with the darkness-weighted centroid in a small disk.
  // Unlike the binary mask, this intensity weighting recovers subpixel centres.
  const candidates = accepted.map(({ x, y, radius }) => {
    const x0 = Math.max(region.x0, Math.floor(x - refineRadius));
    const x1 = Math.min(region.x1 - 1, Math.ceil(x + refineRadius));
    const y0 = Math.max(region.y0, Math.floor(y - refineRadius));
    const y1 = Math.min(region.y1 - 1, Math.ceil(y + refineRadius));
    let sumWeight = 0;
    let sumX = 0;
    let sumY = 0;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        if ((xx - x) ** 2 + (yy - y) ** 2 > refineRadius ** 2) continue;
        const weight = darkness[yy * width + xx];
        if (weight <= 0) continue;
        sumWeight += weight;
        sumX += weight * xx;
        sumY += weight * yy;
      }
    }
    const refinedX = sumWeight > 0 ? sumX / sumWeight : x;
    const refinedY = sumWeight > 0 ? sumY / sumWeight : y;
    return { pixel: [Number(refinedX.toFixed(4)), Number(refinedY.toFixed(4))], radius: Number(radius.toFixed(3)) };
  });
  candidates.sort((a, b) => a.pixel[0] - b.pixel[0] || a.pixel[1] - b.pixel[1]);
  return candidates;
}

/** Return candidates from a decoded image, or synchronously read a PNG path. */
export function detectPlotMarkers(args, png = readPng(args.image_path)) {
  const region = args.region;
  const candidates = detectMarkerCentres(png, {
    darknessThreshold: args.darkness_threshold ?? 100,
    minRadius: args.min_radius ?? 2.2,
    refineRadius: args.refine_radius ?? 2.5,
    minSeparation: args.min_separation ?? 2.5,
    region,
  });
  const warnings = [];
  if (candidates.length === 0) warnings.push('no circular marker candidates found at these thresholds');
  return {
    quality: warnings.length === 0 ? 'pass' : 'review',
    width: png.width,
    height: png.height,
    n_candidates: candidates.length,
    candidates,
    points: candidates.map(candidate => candidate.pixel),
    warnings,
  };
}
