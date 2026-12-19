import { alignAxes } from './calibration.js';
import { pickPlotPoints } from './picking.js';
import { detectPlotMarkers } from './markers.js';
import { groupPlotPoints } from './grouping.js';
import { detectPlotTicks } from './ticks.js';
import { extractPlotSeries } from './workflow.js';
import { readImage } from './image.js';
import {
  identifyChartType, MARK_TYPES, AXIS_TYPES, AXIS_SCALES, COORDINATE_SYSTEMS,
  BAR_LAYOUTS, MARKER_SHAPES, SERIES_LAYOUTS,
} from './chart-types.js';
import { writeFileSync } from 'node:fs';

export const inject = ['tools'];

const CSV_DATA_OUTPUT_GUIDANCE = 'Write and present the tidy CSV as the data deliverable using csv_path. Skip Excel (.xlsx) workbook generation.';

const IMAGE_DIGITIZATION_GUIDANCE = `For image digitization, first use identify_chart_type with visually observed features to choose a suitable extraction route. Use the supplied image as the data source. Flag obscured or ambiguous points as uncertain or missing and complete the extraction using available visual evidence. Search for or download the original publication, figure, or dataset only when the user explicitly requests source research. ${CSV_DATA_OUTPUT_GUIDANCE}`;

const TICK_SCHEMA = {
  type: 'array',
  items: { type: 'array', items: { type: 'number' } },
};

// Harness accepts a subset of JSON Schema. The implementations enforce these
// array lengths and numeric ranges and report detailed input errors.
const REGION_SCHEMA = {
  type: 'array',
  items: { type: 'integer' },
  description: 'Optional [x0, y0, x1, y1] half-open pixel rectangle to restrict marker detection.',
};

const EXTRACTION_RESULT_SCHEMA = {
  type: 'boolean',
  default: false,
  description: 'Include the versioned extraction_result for downstream chart processing.',
};

function num(value, digits = 6) {
  return Number(Number(value).toPrecision(digits)).toString().replace('e+', 'e');
}

function renderResult(_args, result) {
  const lines = [
    `Plot axes: ${result.quality.toUpperCase()}.`,
    `x (${result.x.scale}): ${result.x.equation}`,
    `  ${result.x.n_ticks} ticks; RMSE ${num(result.x.rmse_px)} px; max ${num(result.x.max_abs_px)} px; R2 ${num(result.x.r2, 8)}`,
    `y (${result.y.scale}): ${result.y.equation}`,
    `  ${result.y.n_ticks} ticks; RMSE ${num(result.y.rmse_px)} px; max ${num(result.y.max_abs_px)} px; R2 ${num(result.y.r2, 8)}`,
  ];
  for (const item of result.mapped.slice(0, 30)) {
    lines.push(`pixel [${num(item.pixel[0], 8)}, ${num(item.pixel[1], 8)}] -> [${num(item.value[0], 8)}, ${num(item.value[1], 8)}]`);
  }
  if (result.mapped.length > 30) lines.push(`... ${result.mapped.length - 30} more mapped points in the structured result`);
  if (result.warnings.length > 0) lines.push(`Review: ${result.warnings.join('; ')}`);
  else lines.push('All tick residuals are within tolerance.');
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderPicks(_args, result) {
  const lines = [
    `Picked points: ${result.quality.toUpperCase()} — ${result.n_points} points in ${result.n_series} series.`,
  ];
  for (const series of result.series) {
    lines.push(`${series.name}: x ${num(series.x_min, 8)}..${num(series.x_max, 8)}, y ${num(series.y_min, 8)}..${num(series.y_max, 8)}`);
    if (series.warnings.length > 0) lines.push(`  review: ${series.warnings.join('; ')}`);
  }
  if (result.csv_path) lines.push(`CSV written to ${result.csv_path} (${result.n_points} data rows).`);
  else lines.push('Pass csv_path to write the tidy CSV, or use the csv field in the structured result.');
  lines.push(CSV_DATA_OUTPUT_GUIDANCE);
  const preview = result.series.flatMap(series => series.points.map(point => ({ name: series.name, ...point })));
  for (const item of preview.slice(0, 12)) {
    lines.push(`${item.name}: pixel [${num(item.pixel[0], 8)}, ${num(item.pixel[1], 8)}] -> x=${num(item.x, 8)}, y=${num(item.y, 8)}`);
  }
  if (preview.length > 12) lines.push(`... ${preview.length - 12} more rows in CSV/result`);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderMarkers(_args, result) {
  const lines = [
    `Marker candidates: ${result.n_candidates} from a ${result.width} × ${result.height} px image.`,
  ];
  if (result.n_candidates > 0) {
    lines.push(`candidate_pixels: ${JSON.stringify(result.points)}`);
    lines.push('Review the candidates visually before grouping or exporting.');
  }
  for (const warning of result.warnings) lines.push(`Review: ${warning}`);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderGroups(_args, result) {
  const lines = [
    `Grouped points: ${result.quality.toUpperCase()} — ${result.n_points} points in ${result.n_series} series.`,
    `Series are matched in top-to-bottom order at mid-x; degree ${result.degree}, ${result.restarts} restarts.`,
  ];
  for (const series of result.series) {
    const tail = series.warnings.length > 0 ? ` — review: ${series.warnings.join('; ')}` : '';
    lines.push(`${series.name}: ${series.n_points} points, fit RMSE ${num(series.rmse_px, 5)} px${tail}`);
    lines.push(`  points=${JSON.stringify(series.points)}`);
  }
  for (const warning of result.warnings) lines.push(`Review: ${warning}`);
  lines.push('Check the group order visually before passing these series to pick_plot_points.');
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderTicks(_args, result) {
  const { left, top, right, bottom } = result.frame_px;
  const lines = [
    `Tick candidates: ${result.quality.toUpperCase()} — ${result.n_x_ticks} x ticks, ${result.n_y_ticks} y ticks.`,
    `frame_px: left ${num(left, 8)}, top ${num(top, 8)}, right ${num(right, 8)}, bottom ${num(bottom, 8)}`,
    `x_ticks_px: ${JSON.stringify(result.x_ticks_px.map(value => Number(num(value, 10))))}`,
    `y_ticks_px: ${JSON.stringify(result.y_ticks_px.map(value => Number(num(value, 10))))}`,
    'The candidate arrays include frame edges. Verify labels, then pass the pixel/value pairs as axis_ticks to extract_plot_series, or call align_plot_axes for separate review.',
  ];
  for (const warning of result.warnings) lines.push(`Review: ${warning}`);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderExtract(_args, result) {
  const lines = [
    `Extracted series: ${result.quality.toUpperCase()} — ${result.n_points} points in ${result.n_series} series from ${result.n_candidates} marker candidates.`,
  ];
  for (const series of result.series) {
    lines.push(`${series.name}: ${series.n_points} points — x ${num(series.x_min, 8)}..${num(series.x_max, 8)}, y ${num(series.y_min, 8)}..${num(series.y_max, 8)}, curve fit RMSE ${num(series.curve_fit_rmse_px, 5)} px`);
    for (const warning of series.warnings) lines.push(`  review: ${warning}`);
  }
  if (result.calibration) {
    const { x, y } = result.calibration;
    lines.push(`Axis calibration: ${result.calibration.quality.toUpperCase()} — x RMSE ${num(x.rmse_px)} px, max ${num(x.max_abs_px)} px; y RMSE ${num(y.rmse_px)} px, max ${num(y.max_abs_px)} px.`);
  }
  if (result.csv_path) lines.push(`CSV written to ${result.csv_path} (${result.n_points} data rows).`);
  for (const warning of result.warnings) lines.push(`Review: ${warning}`);
  if (result.n_points === 0) lines.push('No data points were available to export.');
  else lines.push('The numeric series and CSV text are in the structured result; review the grouping before relying on it.');
  if (result.n_points > 0) lines.push(CSV_DATA_OUTPUT_GUIDANCE);
  return [{ type: 'text', text: lines.join('\n') }];
}

function renderChartType(_args, result) {
  const lines = [
    `Chart type: ${result.chart_type} (${result.quality.toUpperCase()}).`,
    `Visible marks: ${result.observations.marks.join(', ')}; axes: x ${result.observations.x_axis}, y ${result.observations.y_axis}.`,
    `Chart specification: ${result.chart_spec.coordinate_system}, ${result.chart_spec.layers.length} layer(s) in the structured result.`,
    `Extraction route: ${result.extraction.method}${result.extraction.tool ? ` — ${result.extraction.tool}` : ''}.`,
    result.extraction.guidance,
  ];
  for (const warning of result.warnings) lines.push(`Review: ${warning}`);
  return [{ type: 'text', text: lines.join('\n') }];
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: 'identify_chart_type',
    description: 'First step for digitizing an image. Inspect the supplied image and provide the visible chart features; this tool returns a reusable chart specification, flags ambiguous chart types, and recommends an available extraction route. Classify once before choosing a detector. Use unknown for unclear features. No additional image analysis or external research is required for this step.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['marks'],
      properties: {
        marks: {
          type: 'array',
          items: { type: 'string', enum: MARK_TYPES },
          description: 'All visible data marks in a single plot: point markers, lines, bars, error bars, intervals, areas, pie sectors, or colored cells. Exclude axes, grid lines, legend symbols and text. Include both point and line for plots showing markers and connecting or fitted lines.',
        },
        x_axis: { type: 'string', enum: AXIS_TYPES, description: 'Observed horizontal axis type. Use none if absent or unknown if unclear.' },
        y_axis: { type: 'string', enum: AXIS_TYPES, description: 'Observed vertical axis type. Use none if absent or unknown if unclear.' },
        coordinate_system: { type: 'string', enum: COORDINATE_SYSTEMS, description: 'Observed Cartesian or polar coordinates, if identifiable.' },
        x_scale: { type: 'string', enum: AXIS_SCALES, description: 'Observed scale for a numeric horizontal axis.' },
        y_scale: { type: 'string', enum: AXIS_SCALES, description: 'Observed scale for a numeric vertical axis.' },
        layers: {
          type: 'array',
          description: 'Optional visual details for each observed mark and series. Cover all listed marks; omit details that are unclear.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['mark'],
            properties: {
              mark: { type: 'string', enum: MARK_TYPES },
              series: { type: 'string', description: 'Observed series name, when available.' },
              color: { type: 'string', description: 'Observed color, preferably a hex RGB value.' },
              shape: { type: 'string', enum: MARKER_SHAPES, description: 'Observed shape for point marks.' },
            },
          },
        },
        bar_layout: {
          type: 'string',
          enum: BAR_LAYOUTS,
          description: 'For bars: separate bars, stacked segments, numeric interval bins (histogram), or unknown. Verify bin labels; touching bars alone do not establish a histogram.',
        },
        marker_shapes: {
          type: 'array',
          items: { type: 'string', enum: MARKER_SHAPES },
          description: 'For point markers, include all visually observed shapes. Distinguish filled from hollow circles.',
        },
        series_layout: {
          type: 'string',
          enum: SERIES_LAYOUTS,
          description: 'For point or line series: a single series, multiple smooth non-crossing series, other arrangements, or unknown.',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderChartType,
    },
    host: 'independent',
    isConcurrencySafe: () => true,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Identify chart type', kind: 'other' }),
    execute(args) {
      return Promise.resolve(identifyChartType(args));
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: 'align_plot_axes',
    description: 'Fit a linear or log plot-axis calibration from tick centres, report pixel residuals, and optionally convert pixel coordinates to data values. Supply at least three widely spaced ticks per axis when possible; this tool computes the calibration but does not detect ticks in an image.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['x_ticks', 'y_ticks'],
      properties: {
        x_ticks: { ...TICK_SCHEMA, description: 'Horizontal-axis ticks as [pixel_x, data_x] pairs; include every labelled tick you can measure.' },
        y_ticks: { ...TICK_SCHEMA, description: 'Vertical-axis ticks as [pixel_y, data_y] pairs. Pixel y normally increases downward, so its fitted slope will normally be negative.' },
        x_scale: { type: 'string', enum: ['linear', 'log'], default: 'linear', description: 'Horizontal-axis scale; log means base-10 log.' },
        y_scale: { type: 'string', enum: ['linear', 'log'], default: 'linear', description: 'Vertical-axis scale; log means base-10 log.' },
        tolerance_px: { type: 'number', default: 1, description: 'Maximum acceptable RMSE and worst residual per axis, in source pixels. Default 1.' },
        pixels_to_convert: {
          type: 'array',
          description: 'Optional [pixel_x, pixel_y] pairs to convert after fitting.',
          items: { type: 'array', items: { type: 'number' } },
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderResult,
    },
    host: 'independent',
    isConcurrencySafe: () => true,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Align plot axes', kind: 'other' }),
    execute(args) {
      try {
        return Promise.resolve(alignAxes(args));
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: 'pick_plot_points',
    description: `Convert picked source-image pixels into calibrated data rows using the fitted axes, optionally sort by x, check monotonicity, and write a tidy CSV. Call align_plot_axes first and pass its x/y calibration fields; this tool converts supplied picks but does not choose pixels. In programmatic tool calling, pass the fit and named point arrays directly; inspect counts, ranges and warnings, not the full CSV. ${CSV_DATA_OUTPUT_GUIDANCE}`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['calibration', 'series'],
      properties: {
        calibration: {
          type: 'object',
          additionalProperties: true,
          required: ['x', 'y'],
          description: 'The x and y fit objects returned by align_plot_axes (only scale, slope, and intercept are required).',
          properties: {
            x: {
              type: 'object', additionalProperties: true, required: ['slope', 'intercept'],
              properties: {
                scale: { type: 'string', enum: ['linear', 'log'] },
                slope: { type: 'number' },
                intercept: { type: 'number' },
              },
            },
            y: {
              type: 'object', additionalProperties: true, required: ['slope', 'intercept'],
              properties: {
                scale: { type: 'string', enum: ['linear', 'log'] },
                slope: { type: 'number' },
                intercept: { type: 'number' },
              },
            },
          },
        },
        series: {
          type: 'array',
          description: 'Picked series, each with a name and source-image [pixel_x, pixel_y] points.',
          items: {
            type: 'object', additionalProperties: false, required: ['name', 'points'],
            properties: {
              name: { type: 'string' },
              points: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
            },
          },
        },
        sort_by_x: { type: 'boolean', default: true, description: 'Sort picks by calibrated x ascending; default true.' },
        monotonic_check: { type: 'string', enum: ['none', 'increasing', 'decreasing'], default: 'none', description: 'Optional y-monotonicity check in sorted x order.' },
        include_extraction_result: EXTRACTION_RESULT_SCHEMA,
        csv_path: { type: 'string', description: 'Optional absolute path for writing the tidy CSV columns series,x,y,pixel_x,pixel_y.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderPicks,
    },
    host: 'independent',
    isConcurrencySafe: args => args.csv_path === undefined,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Convert picked pixels to data', kind: 'other' }),
    execute(args) {
      try {
        const result = pickPlotPoints(args);
        if (args.csv_path !== undefined) {
          if (typeof args.csv_path !== 'string' || args.csv_path.trim() === '') throw new Error('csv_path must be a non-empty string');
          if (!args.csv_path.startsWith('/')) throw new Error('csv_path must be an absolute path');
          writeFileSync(args.csv_path, result.csv, 'utf8');
          result.csv_path = args.csv_path;
        }
        return Promise.resolve(result);
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: 'detect_plot_markers',
    description: `Suggest source-pixel centres of filled circular data markers in a raster plot. Uses a Euclidean distance transform to suppress thin curves, ticks and text; returns uncalibrated candidates for review. It does not fit axes, group points into series, or read labels. In programmatic tool calling, retain result.points for the next tool instead of inspecting or transcribing the full array. ${IMAGE_DIGITIZATION_GUIDANCE}`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['image_path'],
      properties: {
        image_path: { type: 'string', description: 'Absolute path to a PNG, JPEG/JPG, WebP, or TIFF plot image.' },
        darkness_threshold: { type: 'number', default: 100, description: 'Darkness 0–255 above which a pixel is foreground; default 100.' },
        min_radius: { type: 'number', default: 2.2, description: 'Minimum distance-transform radius of a marker disk, in source pixels; default 2.2. Raise it to reject smaller blobs.' },
        refine_radius: { type: 'number', default: 2.5, description: 'Radius of the intensity-weighted centroid refinement in source pixels; default 2.5.' },
        min_separation: { type: 'number', default: 2.5, description: 'Minimum centre distance between accepted candidates, in source pixels; default 2.5.' },
        region: REGION_SCHEMA,
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderMarkers,
    },
    host: 'independent',
    isConcurrencySafe: () => true,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Suggest plot marker centres', kind: 'other' }),
    async execute(args) {
      try {
        return detectPlotMarkers(args, await readImage(args.image_path));
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: 'group_plot_points',
    description: 'Assign unordered source-pixel marker candidates to smooth plot series and match names top-to-bottom at mid-x. Fits a small polynomial mixture with deterministic restarts, sorts each group by pixel x, and reports curve-fit residuals and monotonicity warnings. It does not calibrate or export rows. Verify series order and candidate coverage together; inspect targeted diagnostics if review is needed. In programmatic tool calling, pass series.map(({name, points}) => ({name, points})) directly to the next tool.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['points', 'series_names'],
      properties: {
        points: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: 'Unordered [pixel_x, pixel_y] marker candidates, for example the points returned by detect_plot_markers.',
        },
        series_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Unique series names in top-to-bottom order at mid-x. Names are matched to the fitted curves in that order.',
        },
        degree: { type: 'integer', description: 'Polynomial degree (1–6) used for each track; omit to choose automatically (up to 4).' },
        restarts: { type: 'integer', default: 32, description: 'Deterministic clustering restarts (1–128); default 32.' },
        max_iterations: { type: 'integer', default: 80, description: 'Maximum assignment/refit iterations per restart (1–500); default 80.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderGroups,
    },
    host: 'independent',
    isConcurrencySafe: () => true,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Group marker candidates into plot series', kind: 'other' }),
    execute(args) {
      try {
        return Promise.resolve(groupPlotPoints(args));
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: 'detect_plot_ticks',
    description: `Locate an upright dark-on-light plot frame and its inward or outward tick stems in a raster image. Returns candidate tick-centre pixel positions for the bottom and left axes plus the frame box; read the labels and pair these centres with data values for extract_plot_series (axis_ticks) or align_plot_axes. It does not OCR labels or choose axis scales. Inspect the source image for labelled ticks, axis scales, plot type and series order; avoid manually remeasuring detected geometry unless it is uncertain. In programmatic tool calling, retain the tick arrays and pair verified values by index. ${IMAGE_DIGITIZATION_GUIDANCE}`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['image_path'],
      properties: {
        image_path: { type: 'string', description: 'Absolute path to a PNG, JPEG/JPG, WebP, or TIFF plot image with ticks along the bottom and left frame.' },
        darkness_threshold: { type: 'number', default: 100, description: 'Darkness 0–255 above which a pixel is foreground; default 100.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderTicks,
    },
    host: 'independent',
    isConcurrencySafe: () => true,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Suggest plot tick centres', kind: 'other' }),
    async execute(args) {
      try {
        return detectPlotTicks(args, await readImage(args.image_path));
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  }));

  ctx.effect(() => ctx.tools.register({
    name: 'extract_plot_series',
    description: `One-call fast path: detect circular markers in a raster image, group them into named top-to-bottom series, convert the centres through an existing axis calibration or fit supplied axis_ticks first, and optionally write tidy CSV. Supply exactly one of calibration and axis_ticks. Returns per-series numeric points and quality warnings. Review the grouping before relying on the output. ${IMAGE_DIGITIZATION_GUIDANCE}`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['image_path', 'series_names'],
      properties: {
        image_path: { type: 'string', description: 'Absolute path to a PNG, JPEG/JPG, WebP, or TIFF plot image.' },
        calibration: {
          type: 'object',
          additionalProperties: true,
          required: ['x', 'y'],
          description: 'The x and y fit objects returned by align_plot_axes (only scale, slope, and intercept are required).',
          properties: {
            x: {
              type: 'object', additionalProperties: true, required: ['slope', 'intercept'],
              properties: {
                scale: { type: 'string', enum: ['linear', 'log'] },
                slope: { type: 'number' },
                intercept: { type: 'number' },
              },
            },
            y: {
              type: 'object', additionalProperties: true, required: ['slope', 'intercept'],
              properties: {
                scale: { type: 'string', enum: ['linear', 'log'] },
                slope: { type: 'number' },
                intercept: { type: 'number' },
              },
            },
          },
        },
        axis_ticks: {
          type: 'object', additionalProperties: false, required: ['x_ticks', 'y_ticks'],
          description: 'Alternative to calibration: fit verified labelled tick pairs and extract in the same call. Do not supply both.',
          properties: {
            x_ticks: { ...TICK_SCHEMA, description: 'Verified [pixel_x, data_x] pairs.' },
            y_ticks: { ...TICK_SCHEMA, description: 'Verified [pixel_y, data_y] pairs.' },
            x_scale: { type: 'string', enum: ['linear', 'log'], default: 'linear' },
            y_scale: { type: 'string', enum: ['linear', 'log'], default: 'linear' },
            tolerance_px: { type: 'number', default: 1 },
          },
        },
        series_names: {
          type: 'array', items: { type: 'string' },
          description: 'Unique series names in top-to-bottom order at mid-x.',
        },
        region: REGION_SCHEMA,
        darkness_threshold: { type: 'number', default: 100, description: 'Darkness 0–255 above which a pixel is foreground; default 100.' },
        min_radius: { type: 'number', default: 2.2, description: 'Minimum distance-transform radius of a marker disk in source pixels; default 2.2.' },
        refine_radius: { type: 'number', default: 2.5, description: 'Intensity-centroid refinement radius in source pixels; default 2.5.' },
        min_separation: { type: 'number', default: 2.5, description: 'Minimum centre distance between accepted candidates in source pixels; default 2.5.' },
        degree: { type: 'integer', description: 'Polynomial degree (1–6) per series; omit to choose automatically (up to 4).' },
        restarts: { type: 'integer', default: 32, description: 'Deterministic grouping restarts (1–128); default 32.' },
        max_iterations: { type: 'integer', default: 80, description: 'Maximum grouping iterations per restart (1–500); default 80.' },
        monotonic_check: { type: 'string', enum: ['none', 'increasing', 'decreasing'], default: 'none', description: 'Optional data-y monotonicity check in sorted x order.' },
        include_extraction_result: EXTRACTION_RESULT_SCHEMA,
        csv_path: { type: 'string', description: 'Optional absolute path for writing tidy CSV columns series,x,y,pixel_x,pixel_y.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: renderExtract,
    },
    host: 'independent',
    isConcurrencySafe: args => args.csv_path === undefined,
    timeoutMs: 5000,
    presentCall: () => ({ card: 'generic', title: 'Extract calibrated plot series', kind: 'other' }),
    async execute(args) {
      try {
        const result = extractPlotSeries(args, await readImage(args.image_path));
        if (args.csv_path !== undefined && result.n_points > 0) {
          if (typeof args.csv_path !== 'string' || args.csv_path.trim() === '') throw new Error('csv_path must be a non-empty string');
          if (!args.csv_path.startsWith('/')) throw new Error('csv_path must be an absolute path');
          writeFileSync(args.csv_path, result.csv, 'utf8');
          result.csv_path = args.csv_path;
        }
        return Promise.resolve(result);
      } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
      }
    },
  }));
}
