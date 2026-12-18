# PlotDigitizer performance

## Baseline: the first manual digitization run

Timing reconstructed from the session log (turn start 15:31:50 to turn end
15:39:35 on 2026-12-17):

| Phase | Wall time | Share | Tool calls |
|---|---:|---:|---:|
| Setup + tick measurement + calibration | 132.7 s | 28.6% | 21 |
| Marker detection, adjudication, classification, refinement | 206.3 s | 44.4% | 26 |
| Read picks + `pick_plot_points` | 16.1 s | 3.5% | 2 |
| CSV checks, figures, report, presentation | 109.4 s | 23.5% | 15 |
| **Total** | **464.7 s** | **100%** | **64** |

Other baseline facts: 60 model steps, 16 `read_image` calls, and 21.4 s of
actual tool execution. About 443 s (95%) was model/tool-loop overhead, so
making the existing arithmetic faster would not have mattered. The expensive
parts were exploratory pixel inspection, repeatedly viewing annotated crops,
and manually assigning candidates to tracks.

The review found the concrete threshold gain: at `dt >= 1.6` the distance
transform produced 76 candidates, of which seven were text/line artifacts at
`dt = 2.0`; every true marker had `dt >= 2.8`. A threshold of `2.2` returns
exactly the final 69 markers and stays stable through `2.6`.

## Implemented steps

| Commit | Change | Manual work removed |
|---|---|---|
| `2e0adbe` | `detect_plot_markers` + pure-JS exact Euclidean distance transform + PNG decoder | manual threshold scans, centroid refinement, crop adjudication |
| `6b9817e` | `group_plot_points` polynomial-mixture tracker with deterministic restarts | manually sorting candidates and following three tracks |
| `b107048` | `detect_plot_ticks` frame/tick-stem detector | manual frame scanning and tick-centroid extraction |
| `852da4e` | `extract_plot_series` composition | copying grouped points into `pick_plot_points` |

The initial optimized workflow used three model calls:

1. `detect_plot_ticks` — frame and tick-centre suggestions.
2. `align_plot_axes` — pairs those centres with the values you read from labels.
3. `extract_plot_series` — detected markers → grouped series → calibrated rows → CSV.

## Initial optimized workflow: microbenchmark

`npm run benchmark` runs the measured path, after three warm-up calls, on the
399 × 286 fixture `test/fixtures/13.2.png`. Initial run (median of 21 calls):

| Operation | Median | p90 |
|---|---:|---:|
| Tick detection (decoded pixels) | 11.93 ms | 12.14 ms |
| Tick detection (includes PNG read/decode) | 14.85 ms | 15.25 ms |
| Marker detection (decoded pixels) | 2.98 ms | 3.54 ms |
| Group 69 candidates | 3.56 ms | 3.73 ms |
| Align 20 ticks | 0.01 ms | 0.02 ms |
| Pick 69 grouped markers | 0.09 ms | 0.15 ms |
| `extract_plot_series` from PNG path (detect + group + map + CSV) | 9.36 ms | 9.75 ms |

The full optimized computation is therefore roughly 25 ms for this fixture
(tick detection including PNG decode + extraction including PNG decode); this
is below 1% of the old tool-execution time (21.4 s), and the workflow's tool
calls fall from 64 to 3. The microbenchmark does not include model-thinking
time, so it should not be presented as a new end-to-end wall-clock time.

## Correctness retained

- Detected marker centres match all 69 validated picks to within 0.001 px.
- Auto-detected tick centres reproduce the same axis calibration: pressure
  RMSE 0.128 px, uptake RMSE 0.053 px, both PASS.
- Grouping recovers exactly 30 / 20 / 19 points for 30 / 50 / 70 °C.
- The end-to-end optimized CSV has the same 69 marker pixels and temperature
  memberships as the original manual extraction; calibrated values differ by
  less than 0.0001 kPa and 0.0000001 kg/kg.
- `npm test` covers the full fixture workflow, threshold stability, tick
  calibration, grouping stability, invalid inputs, CSV output, and tool
  registration.

## Follow-up: targeted latency optimization (2026-12-18)

Frame detection used to calculate median darkness for *every* row and column
even though the frame-position refinement uses only the ±4 pixel windows
around its four peaks. Lazy evaluation of these same medians removes this
unnecessary work without changing the mask, medians, weighting, or ticks.

Paired benchmark on Node 24.24.0, pngjs 7.0.0; alternating before/after calls
after eight warm-ups each (31 samples, 15 for 4×). Larger images are
nearest-neighbor enlargements of the same fixture, not independent plots.

| Operation | Before median | After median | Reduction |
|---|---:|---:|---:|
| Tick detection, decoded 399 × 286 | 13.852 ms | 1.762 ms | 87.3% |
| Tick detection, decoded 798 × 572 | 48.332 ms | 6.254 ms | 87.1% |
| Tick detection, decoded 1596 × 1144 | 168.454 ms | 20.292 ms | 88.0% |
| Tick detection, PNG path | 16.053 ms | 5.251 ms | 67.3% |
| Full computation, two PNG reads | 26.739 ms | 16.544 ms | 38.1% |

The pre/post tick results are exactly equal at all three image sizes.
The full workflow reproduces the same series, warnings and CSV.

The historical manual run suggests model/tool coordination is a much larger
wall-clock bottleneck than JavaScript arithmetic. The optional `axis_ticks` argument to `extract_plot_series`
now fits the verified tick pairs before extraction, so the normal workflow
requires two plugin calls (`detect_plot_ticks` and `extract_plot_series`)
rather than three; the separate `align_plot_axes` path remains available.
The inline mode returns the full calibration for review. No live DeepSeek
Harness model latency was measured, so the call-count reduction is not a
measured end-to-end wall-time reduction.


## Follow-up: single-call fast path

The two-call workflow decodes the same image twice, once for ticks and once
for markers. When every detected tick has a verified value, the new optional
`axis_values` input detects ticks and markers on the same decoded RGBA image,
fits axes, groups markers, and exports CSV in a single plugin call. It does
not guess labels or silently truncate an unmatched candidate list. Tick
detection and calibration must both pass; otherwise it returns review
diagnostics without extracting or writing a CSV. The two-call workflow is
still available for ambiguous cases.

Paired benchmark on the 399 × 286 fixture (31 alternating samples after six
warm-ups for each path; registered tool implementation, Node 24.24.0). JPEG,
WebP, and TIFF are re-encodings of the same fixture, not independent plots.

| Image format | Two-call median | One-call median | Reduction |
|---|---:|---:|---:|
| PNG | 19.245 ms | 13.835 ms | 28.1% |
| JPEG | 17.887 ms | 14.707 ms | 17.8% |
| WebP | 24.014 ms | 19.674 ms | 18.1% |
| TIFF | 16.244 ms | 14.487 ms | 10.8% |

All four formats produce exactly the same extraction rows, fit diagnostics,
warnings and CSV as their respective two-call paths. The model-facing call
count drops from two to one when the fast path succeeds; the agent still
needs to read the numeric tick labels. Live model/tool latency was not measured.
