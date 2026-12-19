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
  assert.match(tool.description, /Skip Excel \(\.xlsx\) workbook generation/);
  assert.match(text, /Skip Excel \(\.xlsx\) workbook generation/);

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

test('manual and automatic results expose an opt-in common extraction record format', async () => {
  const definitions = new Map();
  apply({
    tools: { register(tool) { definitions.set(tool.name, tool); } },
    effect(setup) { setup(); },
  });
  const tool = definitions.get('extract_plot_series');
  const args = {
    image_path: fixturePath,
    axis_ticks: fixtureTicks(),
    series_names: names,
  };
  const original = await tool.execute(args);
  const { extraction_result: common, ...extended } = await tool.execute({ ...args, include_extraction_result: true });
  assert.deepEqual(extended, original);
  assert.equal(common.schema_version, 1);
  assert.equal(common.coordinate_system, 'cartesian');
  assert.equal(common.method, 'circular_markers');
  assert.equal(common.quality, original.quality);
  assert.deepEqual(common.warnings, original.warnings);
  assert.equal(common.records.length, original.n_points);

  const picker = definitions.get('pick_plot_points');
  const manual = await picker.execute({
    calibration: fixtureCalibration(),
    series: original.series.map(item => ({ name: item.name, points: item.points.map(point => point.pixel) })),
    include_extraction_result: true,
  });
  assert.equal(manual.extraction_result.method, 'manual_points');
  assert.deepEqual(manual.extraction_result.records, common.records);
  assert.deepEqual(common.records[0], {
    series: original.series[0].name,
    values: { x: original.series[0].points[0].x, y: original.series[0].points[0].y },
    source_geometry: { type: 'point', coordinates: original.series[0].points[0].pixel },
    quality: 'unassessed',
  });
  assert.deepEqual(manual.extraction_result.calibration, common.calibration);

  const empty = await tool.execute({ ...args, min_radius: 100, include_extraction_result: true });
  assert.equal(empty.extraction_result.quality, 'review');
  assert.deepEqual(empty.extraction_result.records, []);
  assert.deepEqual(empty.extraction_result.warnings, empty.warnings);
});
