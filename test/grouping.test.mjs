import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { apply } from '../index.js';
import { groupPlotPoints } from '../grouping.js';
import { detectMarkerCentres } from '../markers.js';

const fixturePath = fileURLToPath(new URL('./fixtures/13.2.png', import.meta.url));
const expected = JSON.parse(readFileSync(new URL('./fixtures/13.2.expected-groups.json', import.meta.url), 'utf8'));
const png = PNG.sync.read(readFileSync(fixturePath));
const candidates = detectMarkerCentres(png).map(candidate => candidate.pixel);
const names = expected.series.map(series => series.name);

function pointKey(point) {
  return `${point[0]},${point[1]}`;
}

test('recovers the three validated temperature series exactly from unordered candidates', () => {
  const result = groupPlotPoints({ points: candidates, series_names: names });
  assert.equal(result.quality, 'pass');
  assert.equal(result.n_series, 3);
  assert.equal(result.n_points, 69);
  assert.equal(result.degree, 4);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.series.map(series => series.name), names);
  assert.deepEqual(result.series.map(series => series.n_points), [30, 20, 19]);
  assert.ok(result.series.every(series => series.monotonic_violations === 0));
  // Preserve the original fitted residuals, not just the series assignments.
  const baselineRmse = [0.8205944277871587, 0.3207235341313813, 0.38892239306590026];
  assert.ok(result.series.every((series, i) => Math.abs(series.rmse_px - baselineRmse[i]) < 1e-10));

  for (let i = 0; i < expected.series.length; i++) {
    const got = new Set(result.series[i].points.map(pointKey));
    const want = new Set(expected.series[i].points.map(pointKey));
    assert.deepEqual(got, want);
    for (let j = 1; j < result.series[i].points.length; j++) {
      assert.ok(result.series[i].points[j - 1][0] <= result.series[i].points[j][0]);
    }
  }
});

test('grouping is stable when candidate order is reversed', () => {
  const forward = groupPlotPoints({ points: candidates, series_names: names });
  const reversed = groupPlotPoints({ points: [...candidates].reverse(), series_names: names });
  assert.equal(reversed.quality, 'pass');
  assert.deepEqual(reversed.series.map(series => series.n_points), [30, 20, 19]);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(new Set(reversed.series[i].points.map(pointKey)), new Set(forward.series[i].points.map(pointKey)));
  }
});

test('a single named series is sorted by x without clustering', () => {
  const result = groupPlotPoints({ points: [[30, 20], [10, 40], [20, 30]], series_names: ['single'], degree: 1 });
  assert.equal(result.quality, 'pass');
  assert.deepEqual(result.series[0].points, [[10, 40], [20, 30], [30, 20]]);
});

test('handles a flat single series and reports singular multi-series fits', () => {
  const flat = groupPlotPoints({ points: [[0, 20], [10, 20], [20, 20]], series_names: ['flat'] });
  assert.equal(flat.series[0].rmse_px, 0);
  assert.throws(() => groupPlotPoints({
    points: [[0, 20], [0, 30], [0, 39], [10, 25], [10, 35], [10, 45]],
    series_names: ['a', 'b'],
    degree: 2,
  }), /could not fit a stable polynomial mixture/);
});

test('rejects malformed grouping inputs', () => {
  assert.throws(() => groupPlotPoints({ points: [], series_names: names }), /non-empty array/);
  assert.throws(() => groupPlotPoints({ points: candidates, series_names: [] }), /series_names/);
  assert.throws(() => groupPlotPoints({ points: candidates, series_names: ['a', 'a'] }), /unique/);
  assert.throws(() => groupPlotPoints({ points: candidates, series_names: names, degree: 0 }), /degree must be an integer/);
  assert.throws(() => groupPlotPoints({ points: [[1, 1], [1, 2]], series_names: ['a', 'b'] }), /at least two candidates/);
  assert.throws(() => groupPlotPoints({ points: candidates, series_names: names, restarts: 1.5 }), /restarts must be an integer/);
});

test('the group_plot_points tool is registered and renders reusable grouped points', async () => {
  const definitions = [];
  const ctx = {
    tools: { register(tool) { definitions.push(tool); return () => {}; } },
    effect(setup) { this.dispose = setup(); },
  };
  apply(ctx);
  const tool = definitions.find(item => item.name === 'group_plot_points');
  assert.ok(tool);
  assert.deepEqual(tool.parameters.required, ['points', 'series_names']);
  const result = await tool.execute({ points: candidates, series_names: names });
  assert.equal(result.n_points, 69);
  const text = tool.output.render({}, result)[0].text;
  assert.match(text, /Grouped points: PASS/);
  assert.match(text, /30 °C: 30 points/);
  assert.match(text, /points=\[\[55\.4746,232\.4865\]/);
});
