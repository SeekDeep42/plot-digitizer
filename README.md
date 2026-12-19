# PlotDigitizer

PlotDigitizer extracts calibrated data from raster plots and exports CSV in
DeepSeek Harness. It locates axis tick marks, detects filled circular data
markers, and groups the detected points into named series.

The package is `@local/dsh-plot-digitizer` and its Harness entry ID is
`plot-digitizer`.

## Digitize a plot

Use the supplied image as the data source. Flag obscured or ambiguous points
as uncertain or missing and complete the extraction using available visual
evidence. Search for or download the original publication, figure, or dataset
only when the user explicitly requests source research.

Use the tidy CSV as the data deliverable. Write it with `csv_path` and
present that file. Skip Excel (`.xlsx`) workbook generation.

1. Inspect the image and call `identify_chart_type` with the visible data
   marks, axis types, marker shapes, and series layout. Use its extraction
   route to choose the next tool.
2. For `circular_markers`, run `detect_plot_ticks` to locate the frame and tick
   centres. Read the numeric tick labels and pass the verified pixel/value
   pairs as `axis_ticks`, together with the series names, to
   `extract_plot_series`. It fits the axes, detects markers, groups them, and
   exports calibrated CSV.
3. For `manual_points`, follow the manual data-picking workflow below.
   Other chart types may be identified even when a dedicated extractor
   is unavailable.

For uncertain tick assignments, call `align_plot_axes` separately to review
the fit before extraction, then pass its result as `calibration` instead.

## Identify the chart type

`identify_chart_type` classifies features observed by the model in the
supplied image. It is a pure function and requires no additional image
decode, pixel measurement, or network access. It returns a versioned `chart_spec`, chart type, classification warnings,
and the extraction route currently supported.

For example, on a line plot with magenta circular, black square, and blue
triangular markers and numeric axes:

```json
{
  "marks": ["point", "line"],
  "x_axis": "numeric",
  "y_axis": "numeric",
  "marker_shapes": ["filled_circle", "square", "triangle"],
  "series_layout": "smooth_non_crossing"
}
```

The result is `line_with_markers` with the `manual_points` route
(`pick_plot_points`). A single series or multiple smooth non-crossing series
using only filled circular markers can use `circular_markers`
(`extract_plot_series`).

| Observed chart | Identified type |
| --- | --- |
| Point markers | `scatter` |
| Points and lines | `line_with_markers` |
| Lines without markers | `line` |
| Separate bars | `bar` |
| Stacked segments | `stacked_bar` |
| Bars representing numeric bins | `histogram` |
| Points, lines or bars with error bars | `error_bar` |
| Interval marks | `interval` |
| Filled areas | `area` |
| Pie sectors | `pie` |
| Colored cells | `heatmap` |
| Multiple incompatible mark families | `mixed` |
| Unclear or unrecognized data marks | `unknown` |

The existing automatic extraction engine supports filled circular markers
with a single or smooth non-crossing series layout and numeric axes.
Continuous curves and other marker shapes can use numeric manual point
picking. Additional chart-specific extraction methods can be added separately.

### Chart specification and extraction result

Optional `coordinate_system`, `x_scale`, `y_scale`, and `layers` make the
classification reusable for later extraction stages. For example, a single
chart can contain multiple mark layers:

```json
{
  "marks": ["point", "line"],
  "coordinate_system": "cartesian",
  "x_axis": "numeric", "x_scale": "log",
  "y_axis": "numeric", "y_scale": "linear",
  "layers": [
    {"mark": "point", "series": "A", "color": "#FF00FF", "shape": "filled_circle"},
    {"mark": "line", "series": "B", "color": "#0000FF"}
  ]
}
```

The returned `chart_spec` includes `schema_version`, `chart_type`,
`coordinate_system`, `axes`, `layers`, `bar_layout`, and `series_layout`.
Existing identification arguments also produce this specification.

Set `include_extraction_result: true` on `extract_plot_series` or
`pick_plot_points` to receive the common, versioned `extraction_result` in
addition to the current CSV and series output. It includes the extraction
method, overall quality and warnings, calibration, and generic data records.
A point record looks like this:

```json
{
  "series": "A",
  "values": {"x": 10, "y": 2.5},
  "source_geometry": {"type": "point", "coordinates": [37, 82]},
  "quality": "unassessed"
}
```

Record values and source geometry can vary by mark type as new extractors
are added. Individual point quality is unassessed until a detector provides
point-level evidence. The default CSV and series outputs retain their current
format, and the additional record data is opt-in to avoid duplicating it
during routine extraction.

See [PERFORMANCE.md](PERFORMANCE.md) for benchmark results.

## Reduce model reasoning with independent tools

In a DeepSeek Harness session exposing the general-purpose `run_code` tool
([programmatic tool calling](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-catalog.md#deepseek-aidsh-tool-registry-ptc)),
compose the existing tools in the agent's program, not in the plugin. Retain
structured results between programs and use `inspect` for small summaries.
No plugin-specific orchestration or new tool is required. If this mode is
unavailable, use the same independent tools directly.

Inspect the original image for chart type, labels, scales, legend, and series
ordering. Call `identify_chart_type` with the visual observations to choose the
applicable detectors; do not repeat manual pixel measurement or tune
parameters unless the detected geometry or quality is uncertain.

For example, for the filled-circle fixture `test/fixtures/13.2.png`, run the
following in successive `run_code` calls (replace absolute paths as needed):

```ts
const image_path = "/absolute/path/to/13.2.png";
const chart = await tools.identify_chart_type({
  marks: ["point", "line"],
  x_axis: "numeric", y_axis: "numeric",
  marker_shapes: ["filled_circle"],
  series_layout: "smooth_non_crossing"
});
inspect({chartType: chart.chart_type, extraction: chart.extraction, warnings: chart.warnings});
if (chart.extraction.method !== "circular_markers")
  throw new Error("Choose the extraction route indicated by chart identification");
const [ticks, markers] = await Promise.all([
  tools.detect_plot_ticks({image_path}),
  tools.detect_plot_markers({image_path})
]);
inspect({
  quality: ticks.quality, frame: ticks.frame_px,
  x: ticks.x_ticks_px, y: ticks.y_ticks_px, warnings: ticks.warnings,
  markers: markers.n_candidates, markerWarnings: markers.warnings
});
```

Pair only visually verified labelled ticks with their values. Frame edges
and minor ticks are not necessarily labelled. The following values and order
are specific to this fixture; for other plots select the appropriate indexes
and scales. If detection is uncertain, resolve it before continuing.

```ts
const xValues = [0,150,300,450,600,750,900,1050,1200,1350,1500];
const yValues = [0.8,0.7,0.6,0.5,0.4,0.3,0.2,0.1,0];
if (ticks.x_ticks_px.length !== xValues.length ||
    ticks.y_ticks_px.length !== yValues.length)
  throw new Error("Verify the tick-to-label correspondence");
const [fit, groups] = await Promise.all([
  tools.align_plot_axes({
    x_ticks: xValues.map((value, i) => [ticks.x_ticks_px[i], value]),
    y_ticks: yValues.map((value, i) => [ticks.y_ticks_px[i], value])
  }),
  tools.group_plot_points({
    points: markers.points, series_names: ["30 °C", "50 °C", "70 °C"]
  })
]);
inspect({
  calibration: fit.quality, xRmse: fit.x.rmse_px, yRmse: fit.y.rmse_px,
  fitWarnings: fit.warnings, grouping: groups.quality,
  series: groups.series.map(s => ({
    name: s.name, count: s.n_points, rmse: s.rmse_px, warnings: s.warnings
  })), groupWarnings: groups.warnings
});
```

Check candidate coverage and group identities against the source (use the
retained arrays to generate an overlay rather than retyping them). PASS
indicates internal consistency, not visual correctness. Inspect only the
affected details if REVIEW is returned or the overlay disagrees. After
verification, export with the retained data:

```ts
const rows = await tools.pick_plot_points({
  calibration: fit,
  series: groups.series.map(({name, points}) => ({name, points})),
  monotonic_check: "increasing",
  csv_path: "/absolute/path/to/13.2.csv"
});
inspect({
  quality: rows.quality, count: rows.n_points,
  csv_path: rows.csv_path, warnings: rows.warnings,
  series: rows.series.map(s => ({
    name: s.name, count: s.n_points,
    x: [s.x_min, s.x_max], y: [s.y_min, s.y_max]
  }))
});
```

For other plot types, replace only the detector or grouping step as needed.
All tools remain independently callable, and data is passed at full precision.
Program variables are retained within the same agent environment; if Harness
resets that environment, re-create them before continuing.

## Manual data-picking workflow

1. **Inspect the source image at its native pixel coordinates.** Use computer
   use, `read_image`, or an image-analysis helper to view tick marks and data
   symbols. Record coordinates in the original image, not in a resized preview.
   Use `identify_chart_type` to confirm manual point picking is appropriate.
2. **Measure axis ticks.** For each x tick record `[pixel_x, data_x]`; for each
   y tick record `[pixel_y, data_y]`. Prefer three or more widely spaced ticks
   per axis.
3. **Align the axes.** Call `align_plot_axes` with the tick arrays. Check its
   `quality`, `rmse_px`, `max_abs_px`, and per-tick residuals. A normal upright
   plot has a positive x-pixel slope and a negative y-pixel slope.
4. **Pick the data points.** For each series, collect `[pixel_x, pixel_y]` at
   the chosen symbol centres, line-centre positions, or sampled x positions.
   Keep the legend and axis text out of the picks. Picking itself is the
   computer-use/visual or image-analysis step; the plugin converts the supplied
   pixels but does not choose them.
5. **Convert and export.** Pass the `x`/`y` fit objects from step 3 as
   `calibration`, plus the named pixel series, to `pick_plot_points`. Request
   `monotonic_check` when the curve should rise or fall, and give an absolute
   `csv_path` to write the tidy file.
6. **Review.** Fix any duplicate-x or monotonicity warnings, then retain the CSV
   and calibration result with the figure.

## Tool 1: `align_plot_axes`

```json
{
  "x_ticks": [[92.598, 0], [163.400, 0.2], [234.003, 0.4], [305.083, 0.6], [375.548, 0.8], [446.862, 1.0]],
  "y_ticks": [[358.305, 0], [286.568, 2], [214.178, 4], [142.063, 6], [71.802, 8]],
  "pixels_to_convert": [[105, 300]]
}
```

Returns separate `x` and `y` fits with `slope`, `intercept`, `scale`, equation,
tick counts, RMSE and worst residual in pixels, R², residual arrays, and any
mapped pixels.

Optional parameters: `x_scale` and `y_scale` (`"linear"` default, or `"log"`
for base-10), `tolerance_px` (default `1`).

## Tool 2: `pick_plot_points`

Pass the calibration result and picked pixels:

```json
{
  "calibration": {
    "x": {"scale": "linear", "slope": 0.0028234372, "intercept": -0.2612030371},
    "y": {"scale": "linear", "slope": -0.0278730766, "intercept": 9.9760934321}
  },
  "series": [
    {"name": "Ph8M2Cs9", "points": [[105, 300], [120, 295], [150, 281]]},
    {"name": "Ph6M4Cs9", "points": [[108, 322], [126, 304]]}
  ],
  "sort_by_x": true,
  "monotonic_check": "increasing",
  "csv_path": "/absolute/path/to/picked_isotherms.csv"
}
```

Inputs:

- `calibration` — required; the `x` and `y` fit objects returned by
  `align_plot_axes`. Only `scale`, `slope`, and `intercept` are used.
- `series` — required; named lists of `[pixel_x, pixel_y]` picks. Names must be unique and non-empty.
- `sort_by_x` — default `true`; sorts converted points by x and preserves source order for ties.
- `monotonic_check` — `"none"` default, `"increasing"`, or `"decreasing"` in sorted x order.
- `csv_path` — optional absolute path. Parent directory must exist.

The result includes each series' converted points, x/y ranges, duplicate-x and
monotonicity diagnostics, overall `pass`/`review` status, and the tidy CSV text
with columns `series,x,y,pixel_x,pixel_y`. If `csv_path` is given, the file is
written and its path is echoed in `csv_path`.

## Tool 3: `detect_plot_markers`

For a plot whose data symbols are filled circular markers, this tool reads an
absolute image path and returns suggested source-pixel centres. It applies an
exact Euclidean distance transform to the dark-pixel mask, keeps compact local
maxima, averages plateau centres, then refines each with a darkness-weighted
centroid. Thin curves, ticks and ordinary text do not survive the default
2.2-pixel radius cutoff.

```json
{
  "image_path": "/absolute/path/to/plot.png",
  "darkness_threshold": 100,
  "min_radius": 2.2,
  "refine_radius": 2.5,
  "min_separation": 2.5,
  "region": [49, 9, 374, 247]
}
```

Only `image_path` is required. Use `region` to restrict the search to the plot
interior or exclude a legend. `min_radius` is the main shape filter: raise it
to reject smaller dark blobs and lower it for small source-resolution markers.
The result includes `points` (just the `[pixel_x, pixel_y]` pairs), `candidates`
(each with an estimated `radius`), and a short text preview. Candidates are not
calibrated and are not assigned to series; review the overlay before export.
Supported formats: PNG, JPEG/JPG, WebP, and TIFF/TIF (single frame/page only).
Images are decoded at their stored resolution without rotation or resizing.
PNG uses the original pngjs decoder; other formats use Sharp (requires
Node.js 20.9+ and its platform-specific optional native dependencies). Lossy
JPEG or WebP compression can affect subpixel accuracy.

## Tool 4: `group_plot_points`

After marker detection, pass the returned `points` and the series names in
top-to-bottom order at mid-x:

```json
{
  "points": [[55.0146, 236.5099], [55.4746, 232.4865]],
  "series_names": ["30 °C", "50 °C", "70 °C"],
  "degree": 4,
  "restarts": 32
}
```

The pure-JS grouping routine fits a small polynomial mixture by deterministic
restarting, assigns each point to its nearest curve, sorts every group by pixel
x, and returns the groups as `series[].points`. It reports pixel-units fit RMSE
and flags pixel-y monotonicity or curve-crossing problems. `degree` is optional
(default up to 4); lower it for simpler or noisier curves. `restarts` and
`max_iterations` are optional tuning knobs.

Confirm the series ordering visually before exporting.

## Tool 5: `detect_plot_ticks`

This helper locates the rectangular frame of an upright, dark-on-light plot
using long horizontal and vertical pixel runs. It checks for narrow stems on
both sides of the bottom and left frame lines, skips the frame stroke, and
refines each candidate without averaging it with adjacent stems. Sparse or
conflicting detections return `review`.

```json
{
  "image_path": "/absolute/path/to/plot.png",
  "darkness_threshold": 100
}
```

The result includes the frame coordinates (`frame_px`) and the detected stems
(`x_stems_px` and `y_stems_px`). The compatibility arrays `x_ticks_px` and
`y_ticks_px` also include the left/right and bottom frame edges, respectively,
as possible calibration anchors. Use only candidates with verified labels.
Major and minor tick stems can both be detected. Rotated plots and plots
without a rectangular frame may need a different measurement method.

## Tool 6: `extract_plot_series`

This is the one-call fast path for an image with verified tick labels or an existing calibration:

```json
{
  "image_path": "/absolute/path/to/plot.png",
  "calibration": {
    "x": {"scale": "linear", "slope": 4.571169484888649, "intercept": -214.0448188843393},
    "y": {"scale": "linear", "slope": -0.0037232160886852455, "intercept": 0.9260672465024673}
  },
  "series_names": ["30 °C", "50 °C", "70 °C"],
  "monotonic_check": "increasing",
  "csv_path": "/absolute/path/to/extracted-series.csv"
}
```

Alternatively, replace `calibration` with an `axis_ticks` object containing
`x_ticks` and `y_ticks` (each an array of verified [pixel, value] pairs), with
optional `x_scale`, `y_scale`, and `tolerance_px` as in `align_plot_axes`.
Do not supply both inputs. The inline mode returns the complete axis fit as
`calibration` in the structured result, including residuals and warnings.
As with the separate mode, review results flagged `review` before use.

It detects circular candidates, groups them into the named top-to-bottom
series, maps every centre through the supplied calibration, sorts each group
by x, validates monotonicity when requested, and writes the same
`series,x,y,pixel_x,pixel_y` CSV as `pick_plot_points`. Marker-detection
settings (`region`, `darkness_threshold`, `min_radius`, `refine_radius`,
`min_separation`) and grouping settings (`degree`, `restarts`,
`max_iterations`) are accepted when tuning is needed. The result keeps the
numeric `series[].points`, per-series ranges and fit diagnostics, plus the CSV
text and any warnings; a non-pass result asks you to inspect the grouping
before using the data. Axis calibration warnings carry forward into the result.
If no markers are found, the result has zero rows and no CSV file is written.

## Scope and limitations

- Tick detection measures geometry on upright plots with rectangular frames.
  Supply the numeric tick labels and series names when calibrating and
  extracting data.
- Marker detection is designed for filled circular symbols. Review detected
  centres and group assignments visually. Grouping assumes that series are
  ordered top-to-bottom at mid-x and have decreasing pixel-y.
- More than two ticks per axis are recommended for a real residual check; two
  ticks are accepted but flagged `review`.
- Axes are fitted independently for upright plots with normal pixel-y
  orientation. Arbitrary rotation, skew, and curved/distorted axes are not modelled.
- Residuals test consistency of supplied coordinates. They cannot detect a
  point placed on the wrong curve or a misread tick label.
