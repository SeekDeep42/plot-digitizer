import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { apply } from '../index.js';
import { alignAxes } from '../calibration.js';
import { detectTicks } from '../ticks.js';
import { extractPlotSeries } from '../workflow.js';

const fixturePath = fileURLToPath(new URL('./fixtures/13.2.png', import.meta.url));
const png = PNG.sync.read(readFileSync(fixturePath));
const expected = JSON.parse(readFileSync(new URL('./fixtures/13.2.expected-groups.json', import.meta.url), 'utf8'));
const names = expected.series.map(series => series.name);

function pointKey(point) {
  return `${point[0]},${point[1]}`;
}

function fixtureTicks() {
  const ticks = detectTicks(png);
  return {
    x_ticks: ticks.x_ticks_px.map((pixel, index) => [pixel, index * 150]),
    y_ticks: ticks.y_ticks_px.map((pixel, index) => [pixel, 0.8 - index * 0.1]),
  };
}

function fixtureCalibration() {
  return alignAxes(fixtureTicks());
}

test('one call detects, groups, converts, and validates all 69 fixture markers', () => {
  const result = extractPlotSeries({
    image_path: fixturePath,
    calibration: fixtureCalibration(),
    series_names: names,
    monotonic_check: 'increasing',
  });
  assert.equal(result.quality, 'pass');
  assert.equal(result.n_candidates, 69);
  assert.equal(result.n_series, 3);
  assert.equal(result.n_points, 69);
  assert.equal(result.degree, 4);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.series.map(series => series.n_points), [30, 20, 19]);
  assert.deepEqual(result.series.map(series => series.name), names);
  assert.ok(result.series.every(series => series.monotonic.ok));
  assert.ok(result.series.every(series => series.curve_fit_monotonic_violations === 0));
  assert.ok(Math.abs(result.series[0].x_min - 39.539) < 0.01);
  assert.ok(Math.abs(result.series[0].y_max - 0.76969) < 0.0001);
  assert.match(result.csv, /^series,x,y,pixel_x,pixel_y\n/);
  assert.equal(result.csv.trim().split('\n').length, 70);

  for (let i = 0; i < 3; i++) {
    assert.deepEqual(
      new Set(result.series[i].points.map(point => pointKey(point.pixel))),
      new Set(expected.series[i].points.map(pointKey)),
    );
  }
});

test('the combined tool writes CSV and reports a review when the monotonic check fails', async () => {
  const definitions = [];
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {}; } },
    effect(setup) { this.dispose = setup(); },
  };
  apply(ctx);
  const tool = definitions.find(item => item.name === 'extract_plot_series');
  assert.ok(tool);
  assert.deepEqual(tool.parameters.required, ['image_path', 'series_names']);
  assert.deepEqual(tool.parameters.properties.axis_ticks.required, ['x_ticks', 'y_ticks']);
  const target = join(tmpdir(), 'plot-digitizer-workflow-test.csv');
  const result = await tool.execute({
    image_path: fixturePath,
    calibration: fixtureCalibration(),
    series_names: names,
    monotonic_check: 'increasing',
    csv_path: target,
  });
  assert.equal(result.quality, 'pass');
  assert.equal(result.csv_path, target);
  assert.equal(readFileSync(target, 'utf8'), result.csv);
  const text = tool.output.render({}, result)[0].text;
  assert.match(text, /Extracted series: PASS/);
  assert.match(text, /30 °C: 30 points/);
  assert.match(text, /CSV written to/);

  const wrongDirection = await tool.execute({
    image_path: fixturePath,
    calibration: fixtureCalibration(),
    series_names: names,
    monotonic_check: 'decreasing',
  });
  assert.equal(wrongDirection.quality, 'review');
  assert.match(wrongDirection.warnings.join(' '), /decreasing monotonicity violation/);
});

test('combined workflow rejects missing calibration and invalid detection options', () => {
  assert.throws(
    () => extractPlotSeries({ image_path: fixturePath, series_names: names }),
    /calibration\.x is required/,
  );
  assert.throws(
    () => extractPlotSeries({ image_path: fixturePath, calibration: fixtureCalibration(), series_names: names, min_radius: 0 }),
    /positive finite/,
  );
});

test('extract_plot_series retains an existing axis fit review', () => {
  const fit = alignAxes({
    x_ticks: [[46.9, 0], [79.5, 150], [112.5, 330], [375.1, 1500]],
    y_ticks: [[248.7, 0], [221.9, 0.1], [33.8, 0.8]],
  });
  const result = extractPlotSeries({
    image_path: fixturePath,
    calibration: { x: fit.x, y: fit.y },
    series_names: names,
    monotonic_check: 'increasing',
  });
  assert.equal(result.quality, 'review');
  assert.equal(result.n_points, 69);
  assert.deepEqual(result.warnings, fit.warnings);
});

test('no marker candidates produce review without replacing an existing CSV', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plot-digitizer-no-markers-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const target = join(dir, 'series.csv');
  writeFileSync(target, 'previous extraction');
  let extractor;
  apply({
    tools: { register(tool) { if (tool.name === 'extract_plot_series') extractor = tool; } },
    effect(setup) { setup(); },
  });
  const result = await extractor.execute({
    image_path: fixturePath,
    calibration: fixtureCalibration(),
    series_names: names,
    min_radius: 100,
    csv_path: target,
  });
  assert.equal(result.quality, 'review');
  assert.equal(result.n_points, 0);
  assert.match(result.warnings[0], /no circular marker/);
  assert.equal(readFileSync(target, 'utf8'), 'previous extraction');
});

test('inline tick calibration produces the same rows, diagnostics and CSV as the separate fit', async () => {
  const axis_ticks = fixtureTicks();
  const args = { image_path: fixturePath, series_names: names, monotonic_check: 'increasing' };
  const fit = alignAxes(axis_ticks);
  const separate = extractPlotSeries({ ...args, calibration: fit });
  let tool;
  apply({
    tools: { register(definition) { if (definition.name === 'extract_plot_series') tool = definition; } },
    effect(setup) { setup(); },
  });
  const { calibration, ...inline } = await tool.execute({ ...args, axis_ticks });
  assert.deepEqual(calibration, fit);
  assert.deepEqual(inline, separate);
  assert.match(tool.output.render({}, { ...inline, calibration })[0].text, /Axis calibration: PASS/);
});

test('inline tick calibration still exposes review warnings and rejects ambiguous inputs', () => {
  const axis_ticks = fixtureTicks();
  const args = { image_path: fixturePath, series_names: names };
  const result = extractPlotSeries({
    ...args, axis_ticks: { ...axis_ticks, x_ticks: axis_ticks.x_ticks.slice(0, 2) },
  });
  assert.equal(result.quality, 'review');
  assert.equal(result.calibration.quality, 'review');
  assert.match(result.warnings.join(' '), /only two ticks/);
  assert.throws(() => extractPlotSeries({ ...args, axis_ticks, calibration: alignAxes(axis_ticks) }), /not both/);
  assert.throws(() => extractPlotSeries({ ...args, axis_ticks: {} }), /x_ticks needs at least two/);
});

function fixtureValues() {
  const ticks = fixtureTicks();
  return {
    x_values: ticks.x_ticks.map(pair => pair[1]),
    y_values: ticks.y_ticks.map(pair => pair[1]),
  };
}

test('automatic tick matching gives the same CSV and diagnostics as the two-call path', async () => {
  const args = { image_path: fixturePath, series_names: names, monotonic_check: 'increasing' };
  const separate = extractPlotSeries({ ...args, axis_ticks: fixtureTicks() });
  let tool;
  apply({
    tools: { register(definition) { if (definition.name === 'extract_plot_series') tool = definition; } },
    effect(setup) { setup(); },
  });
  assert.deepEqual(tool.parameters.properties.axis_values.required, ['x_values', 'y_values']);
  const { tick_detection, ...automatic } = await tool.execute({ ...args, axis_values: fixtureValues() });
  assert.deepEqual(tick_detection, detectTicks(png));
  assert.deepEqual(automatic, separate);
});

test('automatic tick matching fails closed on count mismatch or bad calibration', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'plot-digitizer-auto-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'series.csv');
  writeFileSync(target, 'previous extraction');
  let tool;
  apply({
    tools: { register(definition) { if (definition.name === 'extract_plot_series') tool = definition; } },
    effect(setup) { setup(); },
  });
  const args = { image_path: fixturePath, series_names: names, csv_path: target };
  const values = fixtureValues();
  const mismatched = await tool.execute({ ...args, axis_values: { ...values, x_values: values.x_values.slice(1) } });
  assert.equal(mismatched.quality, 'review');
  assert.equal(mismatched.n_points, 0);
  assert.match(mismatched.warnings.join(' '), /11 tick candidates but received 10 values/);
  assert.deepEqual(mismatched.tick_detection, detectTicks(png));
  assert.match(tool.output.render({}, mismatched)[0].text, /x_ticks_px:/);
  const wrongValues = [...values.x_values];
  wrongValues[3] += 50;
  const invalidFit = await tool.execute({ ...args, axis_values: { ...values, x_values: wrongValues } });
  assert.equal(invalidFit.quality, 'review');
  assert.equal(invalidFit.calibration.quality, 'review');
  assert.equal(invalidFit.n_points, 0);
  assert.equal(readFileSync(target, 'utf8'), 'previous extraction');
  await assert.rejects(tool.execute({ ...args, axis_values: values, axis_ticks: fixtureTicks() }), /supply only one/);
});

test('automatic tick matching stops when tick detection itself requires review', () => {
  const plot = new PNG({ width: 120, height: 100 });
  plot.data.fill(255);
  const ink = (x0, y0, x1, y1) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const offset = (y * plot.width + x) * 4;
      plot.data.fill(0, offset, offset + 3);
    }
  };
  ink(10, 10, 109, 10);
  ink(10, 89, 109, 89);
  ink(10, 10, 10, 89);
  ink(109, 10, 109, 89);
  ink(30, 85, 30, 88);
  ink(11, 32, 15, 32);
  const result = extractPlotSeries({
    image_path: fixturePath, series_names: names,
    axis_values: { x_values: [0, 20, 100], y_values: [60, 0] },
  }, plot);
  assert.equal(result.tick_detection.quality, 'review');
  assert.equal(result.n_points, 0);
  assert.match(result.warnings.join(' '), /found only 1 tick stems/);
  assert.equal(result.calibration, undefined);
});
