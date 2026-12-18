import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { apply } from '../index.js';
import { readImage } from '../image.js';

const fixture = fileURLToPath(new URL('./fixtures/13.2.png', import.meta.url));
const names = ['30 °C', '50 °C', '70 °C'];
const definitions = new Map();
apply({
  tools: { register(tool) { definitions.set(tool.name, tool); } },
  effect(setup) { setup(); },
});
const execute = (name, args) => definitions.get(name).execute(args);

async function digitize(image_path) {
  const ticks = await execute('detect_plot_ticks', { image_path });
  const markers = await execute('detect_plot_markers', { image_path });
  const series = await execute('extract_plot_series', {
    image_path,
    axis_ticks: {
      x_ticks: ticks.x_ticks_px.map((p, i) => [p, i * 150]),
      y_ticks: ticks.y_ticks_px.map((p, i) => [p, 0.8 - i * 0.1]),
    },
    series_names: names,
    monotonic_check: 'increasing',
  });
  return { ticks, markers, series };
}

test('all three image-reading tools support JPEG, lossless WebP, and TIFF', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plot-digitizer-images-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reference = await digitize(fixture);
  for (const [ext, encode] of [
    ['jpg', image => image.jpeg({ quality: 100, chromaSubsampling: '4:4:4' })],
    ['webp', image => image.webp({ lossless: true })],
    ['tiff', image => image.tiff({ compression: 'none' })],
  ]) {
    await t.test(ext, async () => {
      const image_path = join(dir, `plot.${ext}`);
      await encode(sharp(fixture)).toFile(image_path);
      const decoded = await readImage(image_path);
      assert.equal(decoded.width, 399);
      assert.equal(decoded.height, 286);
      assert.equal(decoded.data.length, 399 * 286 * 4);
      const result = await digitize(image_path);
      const { tick_detection, ...automatic } = await execute('extract_plot_series', {
        image_path,
        axis_values: {
          x_values: Array.from({ length: 11 }, (_, i) => i * 150),
          y_values: Array.from({ length: 9 }, (_, i) => 0.8 - i * 0.1),
        },
        series_names: names, monotonic_check: 'increasing',
      });
      assert.deepEqual(tick_detection, result.ticks);
      assert.deepEqual(automatic, result.series);
      assert.equal(result.ticks.n_x_ticks, 11);
      assert.equal(result.ticks.n_y_ticks, 9);
      assert.equal(result.markers.n_candidates, 69);
      assert.equal(result.series.n_points, 69);
      assert.deepEqual(result.series.series.map(s => s.n_points), [30, 20, 19]);
      if (ext !== 'jpg') {
        assert.deepEqual(result, reference);
      } else {
        // JPEG is lossy, so subpixel centres may change slightly.
        for (let i = 0; i < result.markers.points.length; i++) {
          const [x, y] = result.markers.points[i];
          const [expectedX, expectedY] = reference.markers.points[i];
          assert.ok(Math.hypot(x - expectedX, y - expectedY) < 0.2);
        }
      }
    });
  }
});

test('rejects unsupported raster formats and preserves absolute-path validation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plot-digitizer-unsupported-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'plot.gif');
  await sharp(fixture).gif().toFile(path);
  await assert.rejects(readImage(path), /unsupported image format/);
  await assert.rejects(readImage('relative.webp'), /absolute path/);
});
