import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../tools/benchmark/browser-frame-capture.js',import.meta.url),'utf8');
function harness() {
  let next=0, calls=0, key='manic', hidden=false;
  const callbacks=new Map(), listeners=new Map();
  const document={
    get hidden(){return hidden;}, get visibilityState(){return hidden?'hidden':'visible';},
    addEventListener(name,fn){listeners.set(name,fn);},
    removeEventListener(name,fn){if(listeners.get(name)===fn)listeners.delete(name);}
  };
  const ctx=vm.createContext({document,navigator:{userAgent:'test',hardwareConcurrency:8},
    innerWidth:1920,innerHeight:1080,devicePixelRatio:1,
    WorldDriveFramePacing(){calls++;return {fps:100,forest:{routeCache:{key}}};},
    requestAnimationFrame(fn){callbacks.set(++next,fn);return next;},
    cancelAnimationFrame(id){callbacks.delete(id);}
  });
  vm.runInContext(source,ctx);
  return {api:ctx.WorldDriveBenchmark, step(ts){const work=[...callbacks];callbacks.clear();for(const [,fn] of work)fn(ts);},
    hide(){hidden=true;listeners.get('visibilitychange')?.();}, setKey(v){key=v;},
    calls:()=>calls, pending:()=>callbacks.size, listeners:()=>listeners.size};
}
const h=harness();
assert.throws(()=>h.api.start({durationSec:1}),/Invalid/);
assert.equal(h.pending(),0);
const promise=h.api.start({durationSec:10,warmupSec:0,label:'constant'});
assert.throws(()=>h.api.start(),/already active/);
h.step(0);h.step(10);
for(let i=2;i<=1001;i++)h.step(i*10);
const r=await promise;
assert.equal(r.status,'complete');
assert.equal(r.metrics.frames,1000);
assert.equal(r.metrics.meanFps,100);
assert.equal(r.metrics.low1Fps,100);
assert.equal(r.metrics.low0_1Fps,100);
assert.equal(r.metrics.p99_9Ms,10);
assert.equal(r.metrics.bins.over12Ms,0);
assert.equal(h.calls(),2);
assert.equal(h.pending(),0);
assert.equal(h.listeners(),0);
assert.equal(h.api.active(),false);
assert.equal(h.api.result(),r);

const j=harness();
const varied=j.api.start({durationSec:10,warmupSec:1});
j.step(0);j.step(999);assert.equal(j.calls(),0);
j.step(1000);j.step(1010);assert.equal(j.calls(),1);
let t=1010;
for(let i=0;i<990;i++){t+=10;j.step(t);}
t+=100;j.step(t);
const v=await varied;
assert.equal(v.metrics.frames,991);
assert.equal(v.metrics.elapsedMs,10000);
assert.equal(v.metrics.meanFps,99.1);
assert.equal(v.metrics.low1Fps,52.632);
assert.equal(v.metrics.low0_1Fps,10);
assert.equal(v.metrics.maxMs,100);
assert.equal(v.metrics.bins.over50Ms,1);
assert.equal(v.metrics.bins.over100Ms,0);
assert.equal(j.calls(),2);

const k=harness();
const aborted=k.api.start();k.hide();
assert.equal((await aborted).reason,'document-hidden');
assert.equal(k.pending(),0);assert.equal(k.listeners(),0);assert.equal(k.calls(),0);
assert.throws(()=>k.api.start(),/visible/);
const m=harness();const stopped=m.api.start();m.api.stop();
assert.equal((await stopped).reason,'manual-stop');assert.equal(m.pending(),0);
const n=harness();const changed=n.api.start({durationSec:10,warmupSec:0});
n.step(0);n.step(10);n.setKey('other');n.step(10010);
assert.equal((await changed).reason,'route-cache-changed');
console.log('PASS Block 12 O1: bounded frame capture, tail means, percentiles, warmup, cleanup, snapshot cadence and invalidation');
