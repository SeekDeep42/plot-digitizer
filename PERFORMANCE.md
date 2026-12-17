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

The shortest workflow is now three model calls:

1. `detect_plot_ticks` — frame and tick-centre suggestions.
2. `align_plot_axes` — pairs those centres with the values you read from labels.
3. `extract_plot_series` — detected markers → grouped series → calibrated rows → CSV.

## After: microbenchmark

`npm run benchmark` runs the measured path, after three warm-up calls, on the
399 × 286 fixture `test/fixtures/13.2.png`. Latest run (median of 21 calls):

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
