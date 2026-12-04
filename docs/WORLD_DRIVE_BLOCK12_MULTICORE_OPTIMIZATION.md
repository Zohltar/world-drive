# Block 12 — Multicore Runtime Optimization

Status: ACTIVE — O2 first runtime candidate; O1 automation PASS, human baseline pending.
Opened 2026-12-02 by user approval. Base dev: d33df395d4533584d52da1f17ac7b7ee828a37b1; Dev Integration 36927628492 PASS.
Stable main V21.33: ad893a9d078df4a3d24d81b929bb2905a8bc57e1 — never move without explicit approval.

## Sequence
- O1: reproducible frame pacing baseline, workload/streaming/CPU/GPU evidence. No runtime changes.
- O2: audit overlapping satellite geometry invalidation; coalesce only with revision/route/disposal correctness, preserving Issue #9 road clearance. Do not declare Issue #2 solved without reproduction.
- O3: pilot terrain preparation worker; immutable terrain/route/hydro revisions, transfer typed arrays, cancel stale results. Start with pure normals/colors; only move height sampling after exact parity. Main thread commits geometry and remains authoritative for physics.
- O4: forest worker pilot; same seeds, positions, exclusions, R4 coverage-first policy, R24 biome selection/density, bounded memory/queue. Existing biome worker is a precedent, not an already-complete placement worker.
- O5: inspect GLB geometry/textures, deduplication and LOD/compression; preserve model names, materials, wheels, lights and multiplayer orientation.
- O6: profile allocations and GC; optimize only measured hotspots.

Each subsequent runtime candidate requires focused executable regressions, exact-head integration QA, paired measurements and human visual/handling PASS before dev integration. No main movement. No WebGPU/engine rewrite. No quality reduction to claim performance gains.

## O1 browser capture
The standalone `tools/benchmark/browser-frame-capture.js` runs only if explicitly pasted in the game's DevTools console. It does not modify game sources, wrap renderer functions, change settings or send data. It uses one bounded rAF callback and snapshots existing diagnostics only at boundaries. No logging/polling during capture. The game must be running and visible; hiding the tab aborts; changing route-cache key at endpoints invalidates. Manual menu, settings, driving or route changes can invalidate a run even if not detected.

On Windows PowerShell, from the checkout:
```powershell
Get-Content -Raw .\tools\benchmark\browser-frame-capture.js | Set-Clipboard
```
Paste into the game's console (only this trusted repository script). Then:
```js
WorldDriveBenchmark.start({durationSec:60,warmupSec:8,label:'Manic WRX Photo ON warm run 1'})
```
Close DevTools before warmup ends; keep the game visible, drive consistently; after the run reopen console:
```js
copy(JSON.stringify(WorldDriveBenchmark.result(),null,2))
```
Save JSON locally with commit, route, vehicle, camera, resolution, refresh cap, Photo, shadows, settings, cache/network state and hardware. `WorldDriveBenchmark.stop()` aborts without reporting a partial run. The same script works on the certified baseline and future candidates because it uses the existing diagnostic alias.

## Test matrix and interpretation
Use same hardware/display, vehicle (WRX), camera, graphics, weather/time, traffic and cache state on both revisions. Record actual speed and distance; repeat each scenario three times, alternate A/B order where possible. Keep 60 s steady-state runs separate from startup measurements. Use autopilot only where its route/speed is repeatable; otherwise match driving segment and speed manually. Do not compare warm cache to cold cache.
- Manic-2 → Manic-5: sustained high-speed forest/terrain streaming, repeat the same segment.
- Nordschleife: dense scenery, repeated same segment, Photo ON; separately repeat Photo OFF.
- Yungas: steep road imagery and dense biome; inspect asphalt clearance.
- Laguna Seca: lower forest workload control.
- Separate startup case: manually time route request to playable/visually ready; repeat and record existing phase diagnostics. The steady-state tool does not measure startup by itself.

Metrics: rAF interval p50/p95/p99/p99.9/max, threshold counts, average FPS and 1%/0.1% low FPS = reciprocal mean of slowest ceil(N*fraction) intervals. Percentiles use nearest rank. Capture excludes warmup and the interval directly following the initial snapshot; end snapshot occurs after the last sample. Exact capture duration may exceed requested duration by one interval. Before/after counters include boundary overhead; retain raw snapshots, do not blindly subtract counters that reset.

rAF intervals are display-scheduled frame pacing, NOT direct GPU execution time or a guarantee of presentation. Existing frameRuntime main/renderSubmit/LoAF counters give attribution, not GPU time; use external GPU/CPU telemetry (e.g. Windows Task Manager or PresentMon if available) and record per-core utilization and GPU load separately. O1 does not implement GPU timestamp queries or automatic driving. Compare median across three repetitions and variation, and reject visual/physics regressions regardless of speed. At 144 Hz the budget is 6.944 ms. No numerical gain promised before paired measurements.

## Acceptance / next action
1. Focused deterministic Node QA and exact-head Dev Integration on candidate.
2. Diagnostic human baseline capture on existing certified runtime; record environment and representative repeatable data (at least Manic and Nordschleife before O2).
3. Preserve baseline JSON locally or sanitized in docs; review evidence and prioritize O2. Do not call O1 complete solely because unit tests are green.

## O2 first optimization candidate
O1 reference commit `99ed4dcc2c5b2ebf6026a2098a5228ebcec9d97c`, Dev Integration run `46929732445` PASS. User explicitly requested coding O2 before the human baseline, so retain O1 for paired tests and do not declare it human-certified. The existing candidate/PR #15 is retained for continuity.

O2 replaces overlapping P9.13 geometry refresh chains with one sequential runner and a Set of live chunk entries. Pending entries coalesce across invalidations; completed entries become dirty again on the next revision. Selection occurs after the existing commit-window wait, with a guard recheck, route generation and exact chunk identity checks. Pruning removes pending entries; reset/destroy cancels the runner and stale continuations. No tile, terrain, road-aware tessellation, physics, texture, or quality policy is changed. The historical r8GeometryRefresh diagnostic path now comes from real queue state, not geometry-identity polling; monitorIntervalMs=0 and new counters distinguish coalesced/rebuilt/discarded/failed work. A completion with failures is not a successful refresh. Issue #2 remains watch-only.

Permanent QA uses real Three geometry with mocked tile I/O and controlled idle scheduling. Required: exact-head Dev Integration and the R8/Issue #9 gates; then paired O1/O2 human runs with Photo ON on Manic and Nordschleife, and a Yungas road clearance check. No merge until human PASS. O3 is not implemented.


## O2 and Issue #16 acceptance status (2026-12-03)
O2 reference `eb1058a94c15d48c65b607187b998860df355bfe`; Dev Integration 46930223617 PASS. User observed approximately 280 FPS on O2 but identified a handling regression that became Issue #16; no quantitative paired comparison was supplied. R6 human handling PASS on the descendant `bb2c39e39bd3cc0975bf3d378f46065fda253086`, exact-head QA 47030454425 and 47030454366 PASS. Human report does not supply current FPS, paired O1/O2 p95/p99 data or the specific Yungas imagery clearance evidence. Do not conflate handling PASS with completion of the O2 acceptance gate. Keep O2 reference unchanged. Before combined dev integration, finish the separate O2 gate or obtain explicit user approval to revise it. O3 remains pending.

Follow-up: the user's later reverse-drift concern narrows R6 acceptance to forward handling. Reverse-only R7a diagnosis is active; O2 remains isolated and pending its independent gate.

Follow-up 2026-12-04: R7f.1 `36ab4eb4bbca03e647105da0bccf8d7cb1e44ae5` both exact-head QA PASS (47344383366, 47344383300); user confirms natural reverse J-turn snap-back/exit. Freeze the reverse-accepted runtime. Forward handling regression confirmation after shared CG geometry correction remains pending. O2 benchmark and Yungas clearance gate remains separate and is not satisfied by this handling acceptance. No dev/main movement; O3 remains pending.

Forward regression follow-up 2026-12-04: user explicitly confirms forward handling remains good on R7f.1. Both driving directions HUMAN PASS; freeze the accepted physics. Independent O2 performance/imagery gate is now the remaining human acceptance before combined dev integration. Do not infer quantitative benchmark results or Yungas clearance from handling feedback.
