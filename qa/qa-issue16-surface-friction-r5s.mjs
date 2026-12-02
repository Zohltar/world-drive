import assert from 'node:assert/strict';
import {roadSurfaceIdForTag,wheelSurfaceIdsForRoad,contactSurfaceId} from '../src/physics/surface-friction.js';
import {createPerWheelShadowSolver} from '../src/physics/per-wheel-shadow-solver.js';
import {createVehicleSystem} from '../src/vehicles/vehicle-system.js';
for(const [tag,id] of [['asphalt','asphalt-dry'],['asphalt-wet','asphalt-wet'],['gravel','gravel'],['fine_gravel','gravel'],['ground','dirt'],['grass','grass'],['unknown','asphalt-dry']]){
  assert.equal(roadSurfaceIdForTag(tag),id);
}
const vehicle=createVehicleSystem({initialId:'wrx'}).physics;
const contacts=vehicle.axles.flatMap((a,i)=>['left','right'].map(side=>({
  axleIndex:i,front:i===0,side,localX:(side==='left'?-1:1)*a.trackWidth/2,
  localZ:a.positionM,contact:true,contactFactor:1
})));
const idsFor=(absX,absZ=0,heading=0,angle=0)=>wheelSurfaceIdsForRoad({
  contacts,roadFrame:{px:0,pz:0,angle},roadHalfWidth:3.5,
  roadSurface:'asphalt-dry',absX,absZ,heading});
assert.ok(idsFor(0).every(x=>x==='asphalt-dry'));
assert.ok(idsFor(8).every(x=>x==='dirt'));
assert.deepEqual(idsFor(3.5),['asphalt-dry','dirt','asphalt-dry','dirt']);
assert.deepEqual(idsFor(-3.5),['dirt','asphalt-dry','dirt','asphalt-dry']);
assert.deepEqual(idsFor(0,-3.5,Math.PI/2,Math.PI/2),idsFor(3.5));
assert.equal(wheelSurfaceIdsForRoad({contacts,roadHalfWidth:3.5}),null);
assert.equal(contactSurfaceId({surfaceId:'grass'},'asphalt-dry'),'grass');
const fresh=(surfaceId,override)=>createPerWheelShadowSolver({hz:120}).advance(1/120,{
  vehicleId:'wrx',vehicle,contacts,speed:20,heading:0,velocityHeading:.35,yawRate:0,
  centerSteerAngle:0,lateralAccel:0,longitudinalLoadTransferAccel:0,
  requestedDriveAccel:0,requestedBrakeAccel:0,surfaceId,wheelSurfaceIds:override
});
const dry=fresh('asphalt-dry'),wet=fresh('asphalt-wet'),gravel=fresh('gravel'),dirt=fresh('dirt'),grass=fresh('grass');
for(let i=0;i<4;i++){
  const f=[dry,wet,gravel,dirt,grass].map(r=>Math.abs(r.wheels[i].fyWheel));
  for(let j=1;j<f.length;j++)assert.ok(f[j]<f[j-1],`material force order: ${f}`);
}
const mixed=fresh('asphalt-dry',idsFor(3.5));
for(let i=0;i<4;i++){
  const expected=i%2===0?dry:dirt;
  assert.equal(mixed.wheels[i].surfaceId,idsFor(3.5)[i]);
  assert.ok(Math.abs(mixed.wheels[i].fyWheel-expected.wheels[i].fyWheel)<1e-7);
}
const stop=(ids)=>{
  const solver=createPerWheelShadowSolver({hz:120});let r;
  for(let i=0;i<90;i++)r=solver.advance(1/120,{
    vehicleId:'wrx',vehicle:{...vehicle,absEnabled:false},contacts,
    speed:18,heading:0,velocityHeading:0,yawRate:0,centerSteerAngle:0,
    longitudinalLoadTransferAccel:0,lateralAccel:0,requestedDriveAccel:0,
    requestedBrakeAccel:-12,surfaceId:'asphalt-dry',wheelSurfaceIds:ids
  });
  return r;
};
const a=stop(idsFor(3.5)),b=stop(idsFor(-3.5));
assert.ok(Math.abs(a.totalYawMomentNm)>100,'split surface braking must generate yaw moment');
assert.ok(Math.abs(a.totalYawMomentNm+b.totalYawMomentNm)<1e-6,'split surface yaw must mirror');
assert.ok(a.wheels.every(w=>w.forceZ<=1e-6),'braking invented forward tire force');
console.log('ISSUE 16 R5s: road materials, individual contact friction and split-mu mirror PASS');
