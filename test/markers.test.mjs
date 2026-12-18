import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { apply } from '../index.js';
import { detectMarkerCentres, detectPlotMarkers, squaredDistanceTransform } from '../markers.js';

const fixturePath = fileURLToPath(new URL('./fixtures/13.2.png', import.meta.url));
const expected = JSON.parse(readFileSync(new URL('./fixtures/13.2.expected.json', import.meta.url), 'utf8'));
const png = PNG.sync.read(readFileSync(fixturePath));

test('exact Euclidean distance transform matches a brute-force reference', () => {
  const width = 7;
  const height = 5;
  const mask = new Uint8Array(width * height).fill(1);
  for (const [x, y] of [[0, 0], [3, 2], [6, 4], [1, 3]]) mask[y * width + x] = 0;
  const got = squaredDistanceTransform(mask, width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = Infinity;
      for (let yy = 0; yy < height; yy++) {
        for (let xx = 0; xx < width; xx++) {
          if (!mask[yy * width + xx]) best = Math.min(best, (xx - x) ** 2 + (yy - y) ** 2);
        }
      }
      assert.equal(got[y * width + x], best);
    }
  }
});

test('distance transform remains exact for varied foreground runs and image boundaries', () => {
  let seed = 321;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  for (const [width, height] of [[1, 1], [1, 13], [17, 1], [7, 11], [14, 9]]) {
    for (const density of [0, 0.05, 0.25, 0.5, 0.9, 1]) {
      const mask = Uint8Array.from({ length: width * height }, () => random() < density ? 1 : 0);
      const actual = squaredDistanceTransform(mask, width, height);
      const expected = new Float64Array(mask.length);
      for (let i = 0; i < mask.length; i++) {
        let nearest = 1e20; // Preserve the existing all-foreground sentinel.
        for (let j = 0; j < mask.length; j++) {
          if (!mask[j]) nearest = Math.min(nearest,
            (i % width - j % width) ** 2 + (Math.floor(i / width) - Math.floor(j / width)) ** 2);
        }
        expected[i] = nearest;
      }
      assert.deepEqual(actual, expected, `${width}x${height}, density ${density}`);
    }
  }
});

test('detects all 69 validated circular markers with subpixel centres', () => {
  const result = detectPlotMarkers({ image_path: fixturePath });
  assert.equal(result.quality, 'pass');
  assert.equal(result.width, 399);
  assert.equal(result.height, 286);
  assert.equal(result.n_candidates, 69);
  assert.equal(result.points.length, 69);
  assert.equal(result.candidates.length, expected.points.length);

  for (let i = 0; i < expected.points.length; i++) {
    const got = result.points[i];
    const want = expected.points[i];
    assert.ok(Math.abs(got[0] - want[0]) < 1e-3, `candidate ${i} x: ${got[0]} vs ${want[0]}`);
    assert.ok(Math.abs(got[1] - want[1]) < 1e-3, `candidate ${i} y: ${got[1]} vs ${want[1]}`);
    assert.ok(result.candidates[i].radius >= 2.2);
  }
});

test('the radius cutoff sits on a stable plateau for the fixture', () => {
  assert.equal(detectMarkerCentres(png, { minRadius: 2.2 }).length, 69);
  assert.equal(detectMarkerCentres(png, { minRadius: 2.6 }).length, 69);
  assert.equal(detectMarkerCentres(png, { minRadius: 2.8 }).length, 69);
  assert.ok(detectMarkerCentres(png, { minRadius: 3 }).length < 69);
  assert.ok(detectMarkerCentres(png, { minRadius: 1.6 }).length > 69);
});

test('a region restricts the search and an empty result asks for review', () => {
  const restricted = detectPlotMarkers({ image_path: fixturePath, region: [50, 210, 80, 245] });
  assert.ok(restricted.n_candidates > 0);
  assert.ok(restricted.points.every(([x, y]) => x >= 50 && x < 80 && y >= 210 && y < 245));

  const empty = detectPlotMarkers({ image_path: fixturePath, region: [0, 0, 50, 50] });
  assert.equal(empty.n_candidates, 0);
  assert.equal(empty.quality, 'review');
  assert.match(empty.warnings[0], /no circular marker/);
});

test('marker centroid refinement stays within the requested region', () => {
  const image = new PNG({ width: 60, height: 50 });
  image.data.fill(255);
  for (let y = 15; y <= 25; y++) {
    for (let x = 20; x <= 45; x++) {
      const offset = (y * image.width + x) * 4;
      image.data.fill(0, offset, offset + 3);
    }
  }
  const result = detectMarkerCentres(image, { region: [20, 15, 26, 26], refineRadius: 20 });
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].pixel, [22.5, 20]);
});

test('rejects invalid marker-detection inputs', () => {
  assert.throws(() => detectPlotMarkers({ image_path: 'relative.png' }), /absolute path/);
  assert.throws(() => detectPlotMarkers({ image_path: fixturePath, darkness_threshold: 999 }), /0\.\.255/);
  assert.throws(() => detectPlotMarkers({ image_path: fixturePath, min_radius: 0 }), /positive finite/);
  assert.throws(() => detectPlotMarkers({ image_path: fixturePath, region: [0, 0, 500, 10] }), /must lie within/);
});

test('the new tool is registered and renders a reusable candidate list', async () => {
  const definitions = [];
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {}; } },
    effect(setup) { this.dispose = setup(); },
  };
  apply(ctx);
  const tool = definitions.find(item => item.name === 'detect_plot_markers');
  assert.ok(tool);
  assert.deepEqual(tool.parameters.required, ['image_path']);
  const result = await tool.execute({ image_path: fixturePath });
  assert.equal(result.n_candidates, 69);
  const text = tool.output.render({}, result)[0].text;
  assert.match(text, /Marker candidates: 69/);
  assert.match(text, /candidate_pixels: \[\[55\.0146,236\.5099\]/);
});
