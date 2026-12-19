import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fitAxis, alignAxes } from '../calibration.js';
import { pickPlotPoints } from '../picking.js';
import { apply, inject } from '../index.js';

const X = [[92.598, 0], [127.974, .1], [163.400, .2], [198.787, .3], [234.003, .4], [269.425, .5], [305.083, .6], [340.584, .7], [375.548, .8], [411.353, .9], [446.862, 1]];
const Y = [[358.30519878, 0], [322.18436406, 1], [286.56751055, 2], [249.56144578, 3], [214.17829457, 4], [178.16713881, 5], [142.06311637, 6], [106.80470588, 7], [71.80238971, 8]];

test('reproduces the measured isotherm calibration', () => {
  const r = alignAxes({ x_ticks: X, y_ticks: Y, pixels_to_convert: [[234.003, 286.56751055]] });
  assert.equal(r.quality, 'pass');
  assert.ok(Math.abs(r.x.slope - 0.0028234372165) < 1e-12);
  assert.ok(Math.abs(r.x.rmse_px - 0.1451798) < 1e-6);
  assert.ok(Math.abs(r.y.slope + 0.027873076606) < 1e-12);
  assert.ok(Math.abs(r.y.rmse_px - 0.4955114) < 1e-6);
  assert.ok(Math.abs(r.mapped[0].value[0] - .4) < 1e-3);
  assert.ok(Math.abs(r.mapped[0].value[1] - 2) < 2e-2);
});

test('fits log axes and maps pixels back to values', () => {
  const r = alignAxes({
    x_ticks: [[10, 1], [30, 10], [50, 100]],
    y_ticks: [[90, 1], [50, 10], [10, 100]],
    x_scale: 'log', y_scale: 'log', pixels_to_convert: [[30, 50]],
  });
  assert.equal(r.x.scale, 'log');
  assert.ok(Math.abs(r.x.slope - .05) < 1e-12);
  assert.ok(Math.abs(r.x.intercept + .5) < 1e-12);
  assert.ok(Math.abs(r.mapped[0].value[0] - 10) < 1e-10);
  assert.ok(Math.abs(r.mapped[0].value[1] - 10) < 1e-10);
});

test('flags short calibrations and inconsistent ticks for review', () => {
  assert.equal(fitAxis([[0, 0], [10, 1]], { axis: 'x' }).warnings.length, 1);
  const r = alignAxes({ x_ticks: [[0, 0], [10, 1], [20, 6]], y_ticks: [[0, 0], [10, -1], [20, -2]] });
  assert.equal(r.quality, 'review');
  assert.ok(r.x.max_abs_px > 1);
});

test('rejects unusable tick sets', () => {
  assert.throws(() => fitAxis([[0, 0]], { axis: 'x' }), /at least two/);
  assert.throws(() => fitAxis([[1, 0], [1, 1]], { axis: 'x' }), /must not all be equal/);
  assert.throws(() => fitAxis([[0, 1], [10, 0]], { axis: 'x', scale: 'log' }), /must be positive/);
  assert.throws(() => alignAxes({ x_ticks: X, y_ticks: Y, pixels_to_convert: [[1, 2, 3]] }), /must be \[pixel_x, pixel_y\]/);
});

test('registers a model-callable, self-contained tool definition', async () => {
  const definitions = [];
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {}; } },
    effect(setup) { this.dispose = setup(); },
  };
  apply(ctx);
  assert.deepEqual(inject, ['tools']);
  assert.deepEqual(
    definitions.map(tool => tool.name),
    ['identify_chart_type', 'align_plot_axes', 'pick_plot_points', 'detect_plot_markers', 'group_plot_points', 'detect_plot_ticks', 'extract_plot_series'],
  );
  const definition = definitions.find(tool => tool.name === 'align_plot_axes');
  assert.equal(definition.name, 'align_plot_axes');
  assert.equal(definition.parameters.type, 'object');
  assert.deepEqual(definition.parameters.required, ['x_ticks', 'y_ticks']);
  assert.equal(typeof ctx.dispose, 'function');
  const value = await definition.execute({ x_ticks: X, y_ticks: Y });
  assert.equal(value.quality, 'pass');
  const blocks = definition.output.render({}, value);
  assert.equal(blocks[0].type, 'text');
  assert.match(blocks[0].text, /Plot axes: PASS/);
  assert.match(blocks[0].text, /RMSE 0\.14518 px/);
});

test('converts unsorted picks, sorts by x, checks monotonicity, and escapes CSV', async () => {
  const calibration = alignAxes({ x_ticks: X, y_ticks: Y });
  const result = pickPlotPoints({
    calibration,
    series: [
      { name: 'curve, one', points: [[446.862, 71.80238971], [105, 300], [234.003, 286.56751055]] },
      { name: 'curve two', points: [[180, 320], [200, 310]] },
    ],
    monotonic_check: 'increasing',
  });
  assert.equal(result.quality, 'pass');
  assert.equal(result.n_points, 5);
  assert.equal(result.series[0].was_sorted_by_x, false);
  assert.equal(result.series[0].points[0].pixel[0], 105);
  assert.ok(Math.abs(result.series[0].points[1].x - .4) < 1e-3);
  assert.equal(result.series[0].monotonic.ok, true);
  assert.match(result.csv, /^series,x,y,pixel_x,pixel_y\n/);
  assert.match(result.csv, /"curve, one",/);
});

test('reports duplicate x and non-monotonic picks for review', () => {
  const calibration = alignAxes({ x_ticks: X, y_ticks: Y });
  const result = pickPlotPoints({
    calibration,
    series: [{ name: 'curve', points: [[120, 300], [120, 302], [180, 280]] }],
    monotonic_check: 'increasing',
  });
  assert.equal(result.quality, 'review');
  assert.equal(result.series[0].duplicate_x, 1);
  assert.equal(result.series[0].monotonic.ok, false);
  assert.equal(result.series[0].monotonic.violations, 1);
});

test('checks monotonicity and repeated x in x order when preserving input order', () => {
  const result = pickPlotPoints({
    calibration: { x: { slope: 1, intercept: 0 }, y: { slope: -1, intercept: 0 } },
    series: [{ name: 'curve', points: [[2, 0], [1, 1], [2, 0], [3, -1]] }],
    sort_by_x: false,
    monotonic_check: 'increasing',
  });
  assert.deepEqual(result.series[0].points.map(point => point.x), [2, 1, 2, 3]);
  assert.equal(result.series[0].monotonic.ok, true);
  assert.equal(result.series[0].duplicate_x, 1);
});

test('rejects duplicate tick centres and non-finite calibrated values', () => {
  assert.throws(() => fitAxis([[0, 0], [10, 1], [10, 1]]), /must be distinct/);
  assert.throws(() => pickPlotPoints({
    calibration: { x: { scale: 'log', slope: 1, intercept: 0 }, y: { slope: 1, intercept: 0 } },
    series: [{ name: 'curve', points: [[310, 1], [311, 2]] }],
  }), /out of numeric range/);
});

test('pick_plot_points writes the tidy CSV through the registered tool', async () => {
  const definitions = [];
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {}; } },
    effect(setup) { this.dispose = setup(); },
  };
  apply(ctx);
  const calibration = alignAxes({ x_ticks: X, y_ticks: Y });
  const target = join(tmpdir(), 'plot-digitizer-test.csv');
  const picker = definitions.find(tool => tool.name === 'pick_plot_points');
  const value = await picker.execute({
    calibration,
    series: [{ name: 'demo', points: [[105, 300], [120, 295]] }],
    csv_path: target,
  });
  assert.equal(value.n_points, 2);
  assert.equal(value.csv_path, target);
  assert.equal(readFileSync(target, 'utf8'), value.csv);
  assert.match(picker.output.render({}, value)[0].text, /CSV written to/);
  assert.match(picker.description, /Skip Excel \(\.xlsx\) workbook generation/);
  assert.match(picker.output.render({}, value)[0].text, /Skip Excel \(\.xlsx\) workbook generation/);
});
