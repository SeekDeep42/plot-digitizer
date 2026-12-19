import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';
import { identifyChartType } from '../chart-types.js';

const numericAxes = { x_axis: 'numeric', y_axis: 'numeric' };

test('identifies scatter and marker-line plots and routes supported circular markers', () => {
  const scatter = identifyChartType({
    ...numericAxes,
    marks: ['point'],
    marker_shapes: ['filled_circle'],
    series_layout: 'single',
  });
  assert.equal(scatter.chart_type, 'scatter');
  assert.equal(scatter.quality, 'pass');
  assert.equal(scatter.extraction.tool, 'extract_plot_series');

  const markerLine = identifyChartType({
    ...numericAxes,
    marks: ['point', 'line'],
    marker_shapes: ['filled_circle'],
    series_layout: 'smooth_non_crossing',
  });
  assert.equal(markerLine.chart_type, 'line_with_markers');
  assert.equal(markerLine.extraction.method, 'circular_markers');
});

test('mixed marker shapes, unordered groups, unknown shapes and continuous lines use manual picks', () => {
  const mixedShapes = identifyChartType({
    ...numericAxes,
    marks: ['point', 'line'],
    marker_shapes: ['filled_circle', 'square', 'triangle'],
    series_layout: 'smooth_non_crossing',
  });
  assert.equal(mixedShapes.chart_type, 'line_with_markers');
  assert.equal(mixedShapes.extraction.tool, 'pick_plot_points');

  for (const result of [
    identifyChartType({ ...numericAxes, marks: ['point'], marker_shapes: ['filled_circle'], series_layout: 'other' }),
    identifyChartType({ ...numericAxes, marks: ['point'] }),
    identifyChartType({ ...numericAxes, marks: ['line'] }),
  ]) {
    assert.equal(result.extraction.method, 'manual_points');
  }
  const categorical = identifyChartType({ marks: ['point'], x_axis: 'categorical', y_axis: 'numeric' });
  assert.equal(categorical.extraction.tool, null);
});

test('identifies chart types with no dedicated extraction route yet', () => {
  const cases = [
    [{ marks: ['bar'], bar_layout: 'separate' }, 'bar'],
    [{ marks: ['bar'], bar_layout: 'stacked' }, 'stacked_bar'],
    [{ ...numericAxes, marks: ['bar'], bar_layout: 'numeric_bins' }, 'histogram'],
    [{ ...numericAxes, marks: ['point', 'error_bar'] }, 'error_bar'],
    [{ marks: ['sector'], x_axis: 'none', y_axis: 'none' }, 'pie'],
    [{ marks: ['cell'], x_axis: 'categorical', y_axis: 'categorical' }, 'heatmap'],
  ];
  for (const [observations, expectedType] of cases) {
    const result = identifyChartType(observations);
    assert.equal(result.chart_type, expectedType);
    assert.equal(result.quality, 'pass');
    assert.equal(result.extraction.method, 'no_dedicated_extractor');
    assert.equal(result.extraction.tool, null);
  }
});

test('uncertain and incompatible observations require review', () => {
  for (const [observations, expectedType] of [
    [{ marks: ['unknown'] }, 'unknown'],
    [{ marks: ['bar', 'line'] }, 'mixed'],
    [{ marks: ['bar'], bar_layout: 'unknown' }, 'bar'],
    [{ marks: ['bar'], bar_layout: 'numeric_bins' }, 'histogram'],
    [{ marks: ['point'], x_axis: 'none', y_axis: 'numeric' }, 'scatter'],
  ]) {
    const result = identifyChartType(observations);
    assert.equal(result.chart_type, expectedType);
    assert.equal(result.quality, 'review');
    assert.ok(result.warnings.length > 0);
  }
});

test('rejects invalid feature values and inapplicable bar and marker details', () => {
  assert.throws(() => identifyChartType({ marks: [] }), /marks must/);
  assert.throws(() => identifyChartType({ marks: ['blob'] }), /marks must/);
  assert.throws(() => identifyChartType({ marks: ['point'], x_axis: 'date' }), /x_axis must/);
  assert.throws(() => identifyChartType({ marks: ['point'], bar_layout: 'stacked' }), /requires a bar mark/);
  assert.throws(() => identifyChartType({ marks: ['bar'], marker_shapes: ['triangle'] }), /requires a point mark/);
});

test('registers an independent model-callable identification step and renders its route', async () => {
  const definitions = new Map();
  apply({
    tools: { register(tool) { definitions.set(tool.name, tool); } },
    effect(setup) { setup(); },
  });
  const tool = definitions.get('identify_chart_type');
  assert.ok(tool);
  assert.deepEqual(tool.parameters.required, ['marks']);
  assert.equal(tool.host, 'independent');
  assert.equal(tool.isConcurrencySafe(), true);
  const result = await tool.execute({
    ...numericAxes,
    marks: ['point', 'line'],
    marker_shapes: ['triangle'],
  });
  const rendered = tool.output.render({}, result)[0].text;
  assert.match(rendered, /Chart type: line_with_markers \(PASS\)/);
  assert.match(rendered, /pick_plot_points/);
  assert.match(definitions.get('detect_plot_ticks').description, /first use identify_chart_type/);
  assert.match(definitions.get('extract_plot_series').description, /first use identify_chart_type/);
});
