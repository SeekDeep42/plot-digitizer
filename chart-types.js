// Classify visually observed chart features and choose an available extraction route.
// The model reads the supplied image; this function applies a deterministic taxonomy.

export const MARK_TYPES = ['point', 'line', 'bar', 'error_bar', 'sector', 'cell', 'other', 'unknown'];
export const AXIS_TYPES = ['numeric', 'categorical', 'none', 'unknown'];
export const BAR_LAYOUTS = ['separate', 'stacked', 'numeric_bins', 'unknown'];
export const MARKER_SHAPES = ['filled_circle', 'hollow_circle', 'square', 'triangle', 'diamond', 'cross', 'other', 'unknown'];
export const SERIES_LAYOUTS = ['single', 'smooth_non_crossing', 'other', 'unknown'];

function option(value, choices, name) {
  const resolved = value ?? 'unknown';
  if (!choices.includes(resolved)) throw new Error(`${name} must be one of ${choices.join(', ')}`);
  return resolved;
}

function options(value, choices, name) {
  if (!Array.isArray(value) || value.length === 0 || value.some(item => !choices.includes(item))) {
    throw new Error(`${name} must be a non-empty array of ${choices.join(', ')}`);
  }
  return [...new Set(value)];
}

function classifyMarks(marks, barLayout, warnings) {
  const hasPoint = marks.includes('point');
  const hasLine = marks.includes('line');
  const hasBar = marks.includes('bar');
  const hasErrorBar = marks.includes('error_bar');
  const hasSector = marks.includes('sector');
  const hasCell = marks.includes('cell');
  const families = [hasPoint || hasLine, hasBar, hasSector, hasCell].filter(Boolean).length;

  if (marks.includes('unknown') || marks.includes('other') || families === 0) {
    warnings.push('Chart marks are uncertain or outside the known types; verify the visible marks.');
    return 'unknown';
  }
  if (families > 1 || (hasErrorBar && (hasSector || hasCell))) {
    warnings.push('Multiple chart mark families were observed; identify each plot or panel separately.');
    return 'mixed';
  }
  if (hasErrorBar) return 'error_bar';
  if (hasSector) return 'pie';
  if (hasCell) return 'heatmap';
  if (hasBar) {
    if (barLayout === 'stacked') return 'stacked_bar';
    if (barLayout === 'numeric_bins') return 'histogram';
    if (barLayout === 'unknown') {
      warnings.push('Bar layout is uncertain; distinguish separate bars, stacked segments and numeric bins.');
    }
    return 'bar';
  }
  if (hasPoint && hasLine) return 'line_with_markers';
  return hasPoint ? 'scatter' : 'line';
}

function extractionRoute(chartType, xAxis, yAxis, markerShapes, seriesLayout) {
  const isPointChart = chartType === 'scatter' || chartType === 'line_with_markers';
  const numericAxesPossible = [xAxis, yAxis].every(axis => axis === 'numeric' || axis === 'unknown');
  if ((isPointChart || chartType === 'line') && numericAxesPossible) {
    const filledCircles = markerShapes.length === 1 && markerShapes[0] === 'filled_circle';
    const groupingSupported = seriesLayout === 'single' || seriesLayout === 'smooth_non_crossing';
    if (isPointChart && filledCircles && groupingSupported) {
      return {
        method: 'circular_markers',
        tool: 'extract_plot_series',
        guidance: 'Verify numeric axis labels with detect_plot_ticks, then use the existing circular-marker extractor.',
      };
    }
    return {
      method: 'manual_points',
      tool: 'pick_plot_points',
      guidance: chartType === 'line'
        ? 'Use numeric axis calibration and visually pick line positions at the requested sampling interval.'
        : 'Use numeric axis calibration and visually pick marker centres. The circular-marker fast path requires filled circles and a single or smooth non-crossing set of series.',
    };
  }
  return {
    method: 'no_dedicated_extractor',
    tool: null,
    guidance: 'This chart has no dedicated extraction route in the current plugin. Report the limitation and use image-derived manual picks only when they can represent the requested data.',
  };
}

/**
 * Identify a chart from observations of its marks, axes and layout. All
 * classifications describe the image; they do not establish extraction quality.
 */
export function identifyChartType(args) {
  const marks = options(args.marks, MARK_TYPES, 'marks');
  const xAxis = option(args.x_axis, AXIS_TYPES, 'x_axis');
  const yAxis = option(args.y_axis, AXIS_TYPES, 'y_axis');
  const barLayout = option(args.bar_layout, BAR_LAYOUTS, 'bar_layout');
  const markerShapes = args.marker_shapes === undefined
    ? ['unknown']
    : options(args.marker_shapes, MARKER_SHAPES, 'marker_shapes');
  const seriesLayout = option(args.series_layout, SERIES_LAYOUTS, 'series_layout');
  const warnings = [];

  if (barLayout !== 'unknown' && !marks.includes('bar')) throw new Error('bar_layout requires a bar mark');
  if (markerShapes.some(shape => shape !== 'unknown') && !marks.includes('point')) {
    throw new Error('marker_shapes requires a point mark');
  }

  const chartType = classifyMarks(marks, barLayout, warnings);
  if (chartType === 'histogram' && xAxis !== 'numeric' && yAxis !== 'numeric') {
    warnings.push('Verify the numeric bin axis before treating the chart as a histogram.');
  }
  if ((chartType === 'scatter' || chartType === 'line_with_markers' || chartType === 'line')
      && (xAxis === 'none' || yAxis === 'none')) {
    warnings.push('Cartesian chart marks were reported without both axes; verify the axis observations.');
  }
  if (chartType === 'pie' && (xAxis === 'numeric' || yAxis === 'numeric')) {
    warnings.push('Pie chart sectors were reported with a numeric axis; verify the chart type.');
  }

  return {
    chart_type: chartType,
    quality: warnings.length === 0 ? 'pass' : 'review',
    observations: {
      marks,
      x_axis: xAxis,
      y_axis: yAxis,
      bar_layout: barLayout,
      marker_shapes: markerShapes,
      series_layout: seriesLayout,
    },
    extraction: extractionRoute(chartType, xAxis, yAxis, markerShapes, seriesLayout),
    warnings,
  };
}
