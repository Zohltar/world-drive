import assert from 'node:assert/strict';
import {measuredBreakawayAuthority} from '../src/physics/drift-force-coupling.js';
import {advanceYawAuthority} from '../src/physics/yaw-authority.js';
import {advanceMomentumDirection} from '../src/physics/momentum-direction.js';

const wheel=(front,slipAngle,utilization,locked=false,normalLoadN=3500)=>({front,slipAngle,utilization,locked,normalLoadN});
const wheels=(f,r)=>[...f,...r];
const low=[wheel(true,.025,.3),wheel(true,.025,.3)];
const rearLow=[wheel(false,.025,.3),wheel(false,.025,.3)];
const frontHigh=[wheel(true,.2,1.8),wheel(true,.2,1.8)];
const rearHigh=[wheel(false,.2,1.8),wheel(false,.2,1.8)];
const rearLocked=[wheel(false,.02,1.8,true),wheel(false,.02,1.8,true)];
const args={speedAbs:10,bodyLongitudinalSpeed:10,steerAngle:.35,peakSlipAngleRad:.12};
const get=(w,extra={})=>measuredBreakawayAuthority({...args,wheels:w,...extra});
assert.equal(get(wheels(low,rearLow)),0,'ordinary corner must remain kinematic');
assert.equal(get(wheels(frontHigh,rearLow)),0,'ordinary forward understeer cannot request a spin');
assert.equal(get(wheels(frontHigh,rearHigh)),0,'equal saturation is not rear-first breakaway');
assert.ok(get(wheels(low,rearHigh))>.9,'rear-first saturation must reach force authority');
assert.ok(get(wheels(frontHigh,rearLow),{bodyLongitudinalSpeed:-10})>.9,'reverse front saturation must permit force onset');
assert.ok(get(wheels(frontHigh,rearLocked),{handbrake:true})>.9,'measured rear lock must hand off with front lateral demand');
assert.equal(get(wheels(low,rearLocked),{handbrake:true,steerAngle:0}),0);
assert.equal(get(wheels(frontHigh,rearLow),{bodyLongitudinalSpeed:-10,steerAngle:0}),0);
for(const extra of [{airborne:true},{onPavement:false},{serviceBrake:true},{enabled:false},{speedAbs:1}]){
  assert.equal(get(wheels(frontHigh,rearLocked),{handbrake:true,...extra}),0);
}
assert.equal(get(wheels(frontHigh,rearLocked.map(w=>({...w,normalLoadN:0}))),{handbrake:true}),0);
for(const hz of [60,120,280]){
  const dt=1/hz;
  const a={yawRate:2,dynamicYawRate:.5,dt,yawResponse:8,speedAbs:10,speed:10,
    requestedLatAccel:20,latLimit:9,physicalTireYawAccel:-2};
  const legacy=advanceYawAuthority(a);
  const full=advanceYawAuthority({...a,breakawayAuthority:1});
  assert.equal(full.driftPhysicalAuthority,1);
  assert.equal(full.yawGripResponseScale,0);
  assert.ok(Math.abs(full.dynamicYawRate-(.5-2*dt))<1e-12,'full force authority must integrate measured moment only');
  assert.equal(legacy.driftPhysicalAuthority,0);
  const m={speed:10,heading:.08,velocityHeading:0,dt,trajectoryLateralCapacityAccel:10,
    physicalTrajectoryYawRate:-.5,driftPhysicalAuthority:1,baseDriftPhysicalAuthority:0,breakawayAuthority:1};
  assert.ok(Math.abs(advanceMomentumDirection(m)+.5*dt)<1e-12,'full early handoff must bend momentum by measured force');
  assert.ok(Math.abs(advanceMomentumDirection({...m,trajectoryLateralCapacityAccel:0}))<1e-12,'no force budget means no bend');
}
console.log('ISSUE 16 R5a: measured breakaway gates, force-only authority and momentum budget PASS');
