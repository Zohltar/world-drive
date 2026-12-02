import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createImageryService} from '../src/imagery.js';

const wrapper=fs.readFileSync(new URL('../src/imagery.js',import.meta.url),'utf8');
const owner=fs.readFileSync(new URL('../src/imagery/imagery-p913.js',import.meta.url),'utf8');
assert.match(owner,/async function waitForCommitWindow\s*\(/);
assert.match(owner,/await waitForCommitWindow\(\);/);
assert.match(owner,/refreshEntryGeometry\(entry\);/);
assert.match(owner,/r8GeometryRefresh:geometryRefreshDiagnostics\(\)/);
assert.doesNotMatch(wrapper,/monitorGeometryRefresh|visibleGeometrySnapshot/);
assert.match(wrapper,/PREFETCH_COOLDOWN_MS=420/);
class Group{constructor(){this.children=[];this.parent=null;this.visible=true;}}
const service=createImageryService({THREE:{Group},groundMaterial:{map:null,vertexColors:true,color:{r:1,g:1,b:1}},toLatLon:()=>({lat:0,lon:0}),toWorld:()=>({x:0,z:0}),getWorldOffset:()=>({x:0,z:0})});
const before=service.diagnostics().r8GeometryRefresh;
assert.equal(before.generation,0);assert.equal(before.active,false);assert.equal(before.lastReason,null);
service.invalidateGeometry('qa-manual');
const after=service.diagnostics().r8GeometryRefresh;
assert.equal(after.generation,1);assert.equal(after.runs,1);
assert.equal(after.active,false);assert.equal(after.activeJobs,0);
assert.equal(after.totalChunks,0);assert.equal(after.completedChunks,0);assert.equal(after.pendingChunks,0);
assert.equal(after.lastReason,'qa-manual');assert.equal(after.outcome,'complete');
assert.ok(Number.isFinite(after.lastStartedAt));assert.ok(after.lastCompletedAt>=after.lastStartedAt);
assert.equal(after.monitorIntervalMs,0);
service.destroy();
console.log('R8 ISSUE #2 IMAGERY DIAGNOSTICS: PASS — legacy path, exact owner telemetry; live lifecycle covered by Block 12 O2 QA');
