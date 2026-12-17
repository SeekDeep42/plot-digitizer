import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { apply } from '../index.js';
import { alignAxes } from '../calibration.js';
import { detectPlotTicks, detectTicks } from '../ticks.js';

const fixturePath = fileURLToPath(new URL('./fixtures/13.2.png', import.meta.url));
const png = PNG.sync.read(readFileSync(fixturePath));

test('locates the frame and all tick centres in the fixture', () => {
  const result = detectTicks(png);
  assert.equal(result.quality, 'pass');
  assert.deepEqual(result.warnings, []);
  assert.equal(result.n_x_ticks, 11);
  assert.equal(result.n_y_ticks, 9);
  assert.ok(Math.abs(result.frame_px.left - 46.8974) < 0.01);
  assert.ok(Math.abs(result.frame_px.top - 6.9062) < 0.01);
  assert.ok(Math.abs(result.frame_px.right - 375.1173) < 0.01);
  assert.ok(Math.abs(result.frame_px.bottom - 248.7196) < 0.01);
  assert.ok(Math.abs(result.x_ticks_px[1] - 79.5024) < 0.01);
  assert.ok(Math.abs(result.x_ticks_px[2] - 112.4668) < 0.01);
  assert.ok(Math.abs(result.x_ticks_px[9] - 341.9340) < 0.01);
  assert.ok(Math.abs(result.y_ticks_px[0] - 33.8287) < 0.01);
  assert.ok(Math.abs(result.y_ticks_px[3] - 114.4489) < 0.01);
  assert.ok(Math.abs(result.y_ticks_px[8] - 248.7196) < 0.01);
});

test('auto-detected tick centres reproduce the validated axis calibration', () => {
  const ticks = detectTicks(png);
  const xValues = Array.from({ length: 11 }, (_, index) => index * 150);
  const yValues = [0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0];
  const fit = alignAxes({
    x_ticks: ticks.x_ticks_px.map((pixel, index) => [pixel, xValues[index]]),
    y_ticks: ticks.y_ticks_px.map((pixel, index) => [pixel, yValues[index]]),
  });
  assert.equal(fit.quality, 'pass');
  assert.ok(Math.abs(fit.x.slope - 4.57116912) < 1e-6);
  assert.ok(Math.abs(fit.x.intercept + 214.04473166) < 1e-4);
  assert.ok(Math.abs(fit.x.rmse_px - 0.12767) < 1e-4);
  assert.ok(Math.abs(fit.y.slope + 0.00372321577) < 1e-9);
  assert.ok(Math.abs(fit.y.intercept - 0.926067222) < 1e-7);
  assert.ok(Math.abs(fit.y.rmse_px - 0.05319) < 1e-4);
});

function framedPlot(drawTicks) {
  const plot = new PNG({ width: 120, height: 100 });
  plot.data.fill(255);
  function ink(x0, y0, x1, y1) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const offset = (y * plot.width + x) * 4;
        plot.data.fill(0, offset, offset + 3);
      }
    }
  }
  ink(10, 10, 109, 10);
  ink(10, 89, 109, 89);
  ink(10, 10, 10, 89);
  ink(109, 10, 109, 89);
  drawTicks(ink);
  return plot;
}

test('recognizes outward ticks without treating frame edges as detected stems', () => {
  const plot = framedPlot(ink => {
    for (const x of [28, 50, 72, 94]) ink(x, 90, x, 94);
    for (const y of [25, 40, 55, 70]) ink(5, y, 9, y);
  });
  const result = detectTicks(plot);
  assert.equal(result.quality, 'pass');
  assert.deepEqual(result.x_stems_px, [28, 50, 72, 94]);
  assert.deepEqual(result.y_stems_px, [25, 40, 55, 70]);
  assert.deepEqual(result.x_ticks_px, [10, 28, 50, 72, 94, 109]);
});

test('keeps closely spaced inward stems distinct on both axes', () => {
  const plot = framedPlot(ink => {
    for (const x of [30, 34, 70]) ink(x, 84, x, 88);
    for (const y of [30, 34, 60]) ink(11, y, 15, y);
  });
  const result = detectTicks(plot);
  assert.equal(result.quality, 'pass');
  assert.deepEqual(result.x_stems_px, [30, 34, 70]);
  assert.deepEqual(result.y_stems_px, [30, 34, 60]);
});

test('requests review for sparse stems even when a frame is found', () => {
  const plot = framedPlot(ink => {
    ink(30, 85, 30, 88);
    ink(11, 32, 15, 32);
  });
  const result = detectTicks(plot);
  assert.equal(result.quality, 'review');
  assert.match(result.warnings.join(' '), /x: found only 1.*y: found only 1/);
});

test('rejects a blank image and a relative path', () => {
  const blank = new PNG({ width: 40, height: 30 });
  assert.throws(() => detectTicks(blank), /could not locate/);
  assert.throws(() => detectPlotTicks({ image_path: 'relative.png' }), /absolute path/);
  assert.throws(() => detectPlotTicks({ image_path: fixturePath, darkness_threshold: -1 }), /0\.\.255/);
});

test('the tick detector is registered and renders reusable pixel arrays', async () => {
  const definitions = [];
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {}; } },
    effect(setup) { this.dispose = setup(); },
  };
  apply(ctx);
  const tool = definitions.find(item => item.name === 'detect_plot_ticks');
  assert.ok(tool);
  assert.deepEqual(tool.parameters.required, ['image_path']);
  const result = await tool.execute({ image_path: fixturePath });
  assert.equal(result.n_x_ticks, 11);
  const text = tool.output.render({}, result)[0].text;
  assert.match(text, /Tick candidates: PASS/);
  assert.match(text, /x_ticks_px: \[46\.8974359/);
  assert.match(text, /align_plot_axes/);
});
