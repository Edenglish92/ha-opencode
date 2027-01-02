# ADR-0106 — Atelier admin: the usage curve never dips below the zero axis

- Status: accepted
- Date: 2027-01-01
- Release: 0.36.0
- Supersedes: — · Superseded by: —
- Amends: ADR-0098

## Context

ADR-0098 added the interactive 30-day token chart on `/admin`: a client-side SVG
rebuilt by `initAdminUsageChart` (`opencode_vscode/family-portal/app.js`), with
two modes, stacked **bars** (default) and **curves** (monotone cubic Hermite,
"no overshoot"). The server-side fallback of ADR-0091,
`renderAdminUsageChart` (`opencode_vscode/family-portal.mjs:2378-2571`), draws
**bars only** — it has no curve and no path generator; its stacks sit on
`baseY` by construction (`y = baseY - cumulativePx - h`, `family-portal.mjs:2459-2474`,
already covered by the "bas <= 216" test). There was therefore nothing to align
on the server side: the defect is in the client curve.

The data points are bounded at zero: `countFor` goes through `usageCount`
(`app.js:2824-2827`, negatives clamped to 0) and the ordinate is
`ly = baseY - count * ratio` (`app.js:3640`), so a day at zero sits exactly on
the axis. The **path** was not bounded, for two reasons:

1. `limitSlope(slope, run)` clamped with `var bound = 3 * run`
   (`app.js:3349-3355` before this change). The Fritsch–Carlson box condition is
   `|m| <= 3|delta|`. Here `run` is `delta[i] = (y[i+1] - y[i]) / h[i]`, and the
   ordinate `y` **decreases** when the token count rises: a **rising** token
   segment therefore has a **negative** delta. With `run < 0` the bound
   `3 * run` was negative, so any slope above it — the flat `0` left by a zero
   plateau as well as the harmonic-mean slope of the ascending segment — was
   clamped to that negative value, and the control point
   `c2y = p1.y - m * step` landed **below** the axis. The branch
   `if (slope < -bound) return -bound` is unreachable when `run < 0` (there
   `bound < 0` and `if (slope > bound) return bound` already captures every
   slope but `slope <= bound`), so the only way out is the negative bound
   itself — no sign flip. The trigger is an **ascending** token segment
   following a zero plateau; a segment that starts from a positive value
   (`delta > 0`) gets a positive bound and was not clamped down, but it shares
   the clamped vertex with its ascending neighbour (see Consequences). Measured on the generator alone: `[0, 0, 5, 2, 0, 0, …]`
   produced a control point **128,75 px** below `baseY` (40000 random series:
   worst overshoot 17,8 px on a 100 px plot).
2. Even a perfectly bounded path paints half its stroke below the axis: the
   curve is stroked at `stroke-width: 1.8` with `stroke-linecap: round` and
   `stroke-linejoin: round` (`opencode_vscode/family-portal/app.css:2101-2106`),
   i.e. 0,9 px on each side of the geometry, plus the round caps at both ends.

## Decision

**Bound the curve geometrically (correct slope box) and clip its stroke to the
plot band, so nothing paints below `baseY`.**

- **Slope bound on the absolute value** (`app.js:3351`):
  `var bound = 3 * Math.abs(run);` — the sign-blind bound is gone. With the box
  condition applied to `|delta|`, the Fritsch–Carlson construction is monotone
  on every interval, so the cubic stays between its two endpoints: no control
  point and no point of the curve can fall below the larger ordinate of the
  segment, hence none below the zero axis. Control points are **not** clamped
  separately: the slope fix makes them redundant, and the generator is the one
  place where the bound lives (a future change to the tangents cannot reopen the
  dip without failing the test).
- **Clip on the stroke, the markers and the focus point** (`app.js:3490-3497`,
  `:3653`, `:3667`, `:3679`): in curves mode a
  `<clipPath id="usage-chart-clip">` with a full-width rect `y="0"` to
  `height="baseY"` (216) is added to the chart's `<defs>`, and **three** kinds
  of element carry `clip-path="url(#usage-chart-clip)"`: the `usage-chart-line`
  path (`:3653`), every `usage-chart-point` marker (`r = 1.7`, `:3667`) and the
  `usage-chart-point-focus` circle (`r = 3.4`, `:3679`). The clip removes the
  0,9 px half-stroke (and the round caps) of the line, and the bottom of a
  marker whose value is small against the scale (e.g. `axisMax = 1000`, value 1
  → `cy = 215.79`, bottom 217.49; focus 219.19) would otherwise paint under the
  axis. The data geometry is not moved: points, gridlines and axis stay aligned.
  Bars and gridlines are **not** clipped: the clip targets the curve, its
  markers and the focus point only. Those elements keep their own rendering
  under the axis, as before: the bar segment outline (`stroke: var(--card);
  stroke-width: 0.5`, `app.css:1757-1760`) and the 0-stroke gridline and axis
  (`stroke-width: 1`, `app.css:1746-1755`) each paint half their stroke below
  `baseY` — that predates this ADR and is not what was reported.
- **No server-side change**: `renderAdminUsageChart` renders bars only and is
  already bounded (test "bas <= 216"); the SVG fallback carries no curve, so
  "aligning the server fallback" has no object.
- **Test** (`scripts/test-family-portal.mjs`, section 43): a trap series
  `0, 0, 5, 2, 0, 0, …` (a zero plateau, a spike, the descent back to zero; the
  **ascending** segment that follows the plateau has a negative delta and is
  what triggers `limitSlope`) is rendered in curves mode in the VM harness
  (`scripts/test-family-portal.mjs:22286`); every ordinate of the `d` attribute
  — endpoints **and** Bézier control points — must be `<= baseY` (216); the path
  must carry `clip-path="url(#usage-chart-clip)"`, the clip rect must end at
  `baseY`, and every marker and the focus point must carry the same `clip-path`
  with a **painted bottom** (`min(cy + r, baseY)` when clipped) `<= baseY`. A
  second test (`scripts/test-family-portal.mjs:22367`) uses a large scale and a
  small positive value (`1000` and `1`): the marker's geometric bottom is
  **below** `baseY` (`cy + r = 217.49 > 216`) and the clip is what brings the
  painted bottom back to the axis. A third test (`scripts/test-family-portal.mjs:22425`)
  pins the server fallback: no `usage-chart-line` in the server HTML and every
  bar bottom `<= baseY`.
- **Counter-proofs**: with `var bound = 3 * run` restored, the curve test fails
  (`pire y = 344.75` for `baseY = 216`); with the `clip-path` attribute removed
  from the markers and the focus circle, the two marker tests fail.

## Consequences

- No stroke, marker, focus point or control point is drawn below the zero axis
  in curves mode, with any dataset (zeros, plateaus, spikes, ascents,
  descents), including the 1,8 px round stroke; the chart's `Courbes` mode now
  really is "no overshoot" as ADR-0098 claimed.
- The curve **shape changes on every ascending token segment** (`delta < 0`)
  **and, through the shared vertex, on its neighbours**: the tangent clamped on
  the ascending segment is also the end tangent of the previous segment and the
  start tangent of the next one. On the trap series `0, 0, 5, 2, 0, 0, …` the
  flat segment `0 → 0` carried a control point at **344.75** and the segment
  `5 → 2` next to the peak saw its `c1y` move from **10.0** to **87.25** when
  the bound was fixed. The Y scale (`axisMax`, ticks) does not change;
  screenshots of 0.30.0–0.35.x in curves mode therefore no longer match.
- `app.js` gains 11 lines inside `initAdminUsageChart`: 8 for the clip
  declaration (`app.js:3490-3497`), 1 for the `clip-path` of the line (`:3653`),
  1 for the markers (`:3667`) and 1 for the focus circle (`:3679`). The shift of a line
  reference into `app.js` therefore depends on where it sits (+8 after `:3490`,
  +9 after `:3653`, +10 after `:3667`, +11 after `:3679`, plus the item-19
  insertions further down); every reference of ADR-0104, ADR-0105 and the « Stop
  during a turn » bullet of `opencode_vscode_famille/DOCS.md` was re-pointed to
  the real line rather than shifted by a single delta.
- The server fallback keeps its bars; a client without JavaScript sees no
  curve at all (ADR-0098 behaviour, unchanged).

## Rejected alternatives

- **Clamp only the Bézier control points** (`min/max` on `c1y`/`c2y`): hides the
  symptom while leaving the wrong tangents in the spline; the Fritsch–Carlson
  box is the cause and is one character away from correct.
- **Shift the curve up by half a stroke** (draw at `baseY - 0.9`): simpler, but
  it moves the data geometry off the gridlines and the markers.
- **Raise the Y axis maximum / add headroom**: changes the scale for every
  series to fix a stroke artefact.
- **Draw the curve on the server too**: out of scope; the fallback is bars by
  design (ADR-0091, ADR-0098).

## Rollback

Restore `var bound = 3 * run;` (`app.js:3351`), delete the `clipPath` block
(`app.js:3490-3497`) and the `'clip-path'` attribute (`app.js:3653`); the curve
then dips below the axis again for series whose descent follows a zero plateau.
No data, route, cache or scale is touched by this decision; nothing else in
`/admin` changes. Reverting the branch restores the tests and the documentation
at once; the ADR itself is not deleted.
