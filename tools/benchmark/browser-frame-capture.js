/* World Drive: opt-in browser benchmark. Paste this entire file in DevTools.
 * No game imports, timers, network, engine mutation or per-frame diagnostics.
 */
(() => {
  'use strict';
  const MAX_FRAMES = 120000;
  const round = n => Math.round(n * 1000) / 1000;
  let current = null;
  let lastResult = null;
  function summarize(buffer, count) {
    const sorted = buffer.slice(0, count).sort();
    let total = 0;
    const bins = {over12Ms:0, over16_7Ms:0, over25Ms:0, over50Ms:0, over100Ms:0};
    for (const ms of sorted) {
      total += ms;
      if (ms > 12) bins.over12Ms++;
      if (ms > 16.7) bins.over16_7Ms++;
      if (ms > 25) bins.over25Ms++;
      if (ms > 50) bins.over50Ms++;
      if (ms > 100) bins.over100Ms++;
    }
    const percentile = p => round(sorted[Math.ceil(p * count) - 1]);
    const tailFps = fraction => {
      const size = Math.max(1, Math.ceil(count * fraction));
      let sum = 0;
      for (let i = count - size; i < count; i++) sum += sorted[i];
      return round(1000 * size / sum);
    };
    return {frames:count, elapsedMs:round(total), meanFps:round(1000 * count / total),
      low1Fps:tailFps(.01), low0_1Fps:tailFps(.001),
      p50Ms:percentile(.5), p95Ms:percentile(.95), p99Ms:percentile(.99),
      p99_9Ms:percentile(.999), maxMs:round(sorted[count-1]), bins};
  }
  function snapshot() {
    // Copy once at each boundary, never in the measured interval.
    return JSON.parse(JSON.stringify(globalThis.WorldDriveFramePacing()));
  }
  function environment() {
    return {userAgent:navigator.userAgent, logicalProcessors:navigator.hardwareConcurrency ?? null,
      viewport:{width:innerWidth,height:innerHeight,devicePixelRatio},
      visibility:document.visibilityState};
  }
  function finish(run, reason = null) {
    if (current !== run) return;
    current = null;
    if (run.raf !== null) cancelAnimationFrame(run.raf);
    document.removeEventListener('visibilitychange', run.visibility);
    let result = {schema:'world-drive-frame-benchmark/1', status:'invalid', reason,
      label:run.label, durationSec:run.durationSec, warmupSec:run.warmupSec};
    if (!reason && run.count) {
      try {
        const after = snapshot();
        const beforeKey = run.before?.forest?.routeCache?.key;
        const afterKey = after?.forest?.routeCache?.key;
        if (beforeKey != null && afterKey != null && beforeKey !== afterKey) {
          result.reason = 'route-cache-changed';
        } else {
          result = {...result, status:'complete', reason:null, environment:run.environment,
            metrics:summarize(run.frames, run.count), before:run.before, after};
        }
      } catch (error) { result.reason = 'end-snapshot: ' + String(error); }
    }
    lastResult = result;
    run.resolve(result);
  }
  function start({durationSec=60,warmupSec=8,label='unlabelled'} = {}) {
    if (current) throw new Error('Benchmark already active');
    if (!Number.isFinite(durationSec) || durationSec < 10 || durationSec > 180 ||
        !Number.isFinite(warmupSec) || warmupSec < 0 || warmupSec > 60 ||
        typeof label !== 'string' || label.length > 240) throw new RangeError('Invalid benchmark options');
    if (document.hidden || typeof globalThis.WorldDriveFramePacing !== 'function')
      throw new Error('World Drive must be visible and diagnostics ready');
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    const run = {durationSec,warmupSec,label,resolve,frames:new Float64Array(MAX_FRAMES),
      count:0, warmupStart:null, first:null, previous:null, before:null, raf:null};
    current = run;
    lastResult = null;
    run.visibility = () => { if (document.hidden) finish(run, 'document-hidden'); };
    document.addEventListener('visibilitychange', run.visibility);
    function benchmarkFrame(ts) {
      if (current !== run) return;
      run.raf = null;
      if (document.hidden) { finish(run,'document-hidden'); return; }
      if (!Number.isFinite(ts)) { finish(run,'invalid-timestamp'); return; }
      if (run.warmupStart === null) run.warmupStart = ts;
      if (ts - run.warmupStart >= warmupSec * 1000) {
        if (run.before === null) {
          try {
            run.before = snapshot();
            run.environment = environment();
          } catch (error) { finish(run,'start-snapshot: ' + String(error)); return; }
          // Exclude this snapshot's frame and the interval immediately following it.
        } else if (run.first === null) {
          run.first = run.previous = ts;
        } else {
          const ms = ts - run.previous;
          if (!(ms > 0) || run.count >= MAX_FRAMES) { finish(run,'invalid-or-full-buffer'); return; }
          run.frames[run.count++] = ms;
          run.previous = ts;
          if (ts - run.first >= durationSec * 1000) { finish(run); return; }
        }
      }
      run.raf = requestAnimationFrame(benchmarkFrame);
    }
    run.raf = requestAnimationFrame(benchmarkFrame);
    return promise;
  }
  if (globalThis.WorldDriveBenchmark?.active?.()) throw new Error('Stop current benchmark before reinstalling');
  globalThis.WorldDriveBenchmark = Object.freeze({
    start, active:() => current !== null, result:() => lastResult,
    stop:() => { if (current) finish(current,'manual-stop'); return lastResult; }
  });
})();
