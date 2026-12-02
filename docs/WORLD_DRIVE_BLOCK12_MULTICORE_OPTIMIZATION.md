# Block 12 — Multicore Runtime Optimization

Status: ACTIVE — O1 diagnostic baseline candidate, not certified.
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
