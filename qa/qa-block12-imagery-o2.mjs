import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createImageryService} from '../src/imagery.js';

// Exercise the actual public facade, real geometry construction, tile/chunk
// ownership and async lifecycle. Only browser I/O and idle scheduling are fake.
const descriptors=new Map(['Image','document','requestIdleCallback'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
const idle=[];
function install(key,value){Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});}
install('Image',class {set src(value){queueMicrotask(()=>this.onload?.());}});
install('document',{createElement(){return {width:0,height:0,getContext(){return {fillRect(){},drawImage(){}};}};}});
install('requestIdleCallback',fn=>{idle.push(fn);return idle.length;});
const delay=()=>new Promise(r=>setTimeout(r,2));
async function until(condition,label){
  for(let i=0;i<500;i++){if(condition())return;await delay();}
  throw Error('Timeout: '+label);
}
function release(index=0){assert.ok(idle.length);idle.splice(index,1)[0]({didTimeout:false,timeRemaining:()=>50});}
let height=1,center={x:0,z:0};
const scene=new THREE.Scene();
const groundMaterial=new THREE.MeshStandardMaterial({vertexColors:true});
const service=createImageryService({THREE,scene,groundMaterial,
  toLatLon:(x,z)=>({lat:-z/100000,lon:x/100000}),
  toWorld:(lat,lon)=>({x:lon*100000,z:-lat*100000}),
  getWorldOffset:()=>center,getGroundCenter:()=>center,
  sampleTerrainHeight:()=>height,groundSize:100,chunkTiles:1,chunkSegments:6,maxVisibleChunks:12});
const stats=()=>service.diagnostics().r8GeometryRefresh;
const meshes=()=>[...service.group.children];
const y=mesh=>mesh.geometry.attributes.position.getY(0);
const near=(a,b)=>assert.ok(Math.abs(a-b)<.0001,`${a} != ${b}`);
async function drain({keep=0}={}){
  for(let i=0;i<500;i++){
    if(idle.length>keep)release(keep);
    await delay();
    if(!service.loading&&idle.length===keep&&(!stats().active||keep))return;
  }
  throw Error('Timeout draining imagery');
}
try{
  assert.equal(stats().runs,0);
  assert.equal(stats().active,false);
  assert.equal(stats().monitorIntervalMs,0);
  service.invalidateGeometry('empty');
  assert.equal(stats().outcome,'complete');
  assert.equal(stats().lastReason,'empty');

  const initial=service.buildMosaic(0,0);
  await drain();assert.equal(await initial,true);
  const all=meshes(),n=all.length;
  assert.ok(n>1);
  all.forEach(m=>near(y(m),1.018));
  let disposals=0;
  all.forEach(m=>m.geometry.addEventListener('dispose',()=>disposals++));
  const baseline=stats().rebuiltChunks;
  height=2;service.invalidateGeometry('first');
  await until(()=>idle.length===1,'one refresh waiting');
  height=3;service.invalidateGeometry('second');
  height=4;service.invalidateGeometry('latest');
  assert.equal(stats().activeJobs,1);
  assert.equal(stats().pendingChunks,n);
  assert.equal(stats().coalescedChunks,2*n);
  assert.equal(idle.length,1);
  await drain();
  assert.equal(stats().rebuiltChunks-baseline,n);
  assert.equal(stats().completedChunks,n);
  assert.equal(stats().pendingChunks,0);
  assert.equal(stats().outcome,'complete');
  assert.equal(stats().lastReason,'latest');
  assert.equal(disposals,n);
  all.forEach(m=>near(y(m),4.018));

  // A chunk completed for an older revision must be rebuilt for the newer one.
  height=5;service.invalidateGeometry('partial');
  await until(()=>idle.length===1,'partial waiting');
  release();await until(()=>stats().completedChunks===1,'first commit');
  const mid=stats().rebuiltChunks;
  height=6;service.invalidateGeometry('new revision');
  await drain();
  assert.equal(stats().rebuiltChunks-mid,n);
  assert.equal(stats().completedChunks,n);
  all.forEach(m=>near(y(m),6.018));

  // Hold the refresh callback, stream a distant region and prune old entries.
  service.invalidateGeometry('prune');
  await until(()=>idle.length===1,'prune held');
  center={x:10000,z:10000};
  const far=service.buildMosaic(center.x,center.z);
  await drain({keep:1});assert.equal(await far,true);
  const old=all.filter(m=>m.parent!==service.group);
  assert.ok(old.length>0,'must prune old chunks');
  const oldGeometry=old.map(m=>m.geometry);
  const oldRebuilt=stats().rebuiltChunks;
  await drain();
  old.forEach((m,i)=>assert.equal(m.geometry,oldGeometry[i]));
  assert.ok(stats().discardedChunks>=old.length);
  assert.ok(stats().rebuiltChunks-oldRebuilt<=n-old.length);

  // Reset while waiting, create a new generation, release stale idle callback.
  service.invalidateGeometry('reset');
  await until(()=>idle.length===1,'reset held');
  const preReset=meshes(),geometries=preReset.map(m=>m.geometry);
  service.reset();
  assert.equal(stats().active,false);assert.equal(stats().outcome,'cancelled');
  const next=service.buildMosaic(center.x,center.z);
  await drain({keep:1});assert.equal(await next,true);
  const newMeshes=meshes(),newGeometry=newMeshes.map(m=>m.geometry);
  release();await delay();
  preReset.forEach((m,i)=>assert.equal(m.geometry,geometries[i]));
  newMeshes.forEach((m,i)=>assert.equal(m.geometry,newGeometry[i]));
  service.invalidateGeometry('destroy');
  await until(()=>idle.length===1,'destroy held');
  service.destroy();release();await delay();
  assert.equal(stats().active,false);assert.equal(stats().outcome,'cancelled');
  assert.equal(service.group.children.length,0);
  assert.equal(idle.length,0);
}finally{
  service.destroy();groundMaterial.dispose();
  for(const [key,descriptor] of descriptors){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
}
console.log('PASS Block 12 O2 imagery: latest revision, one runner, actual geometry, prune/reset/destroy, diagnostics');
