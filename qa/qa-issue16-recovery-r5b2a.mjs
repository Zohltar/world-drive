import assert from 'node:assert/strict';
import {advanceDriftRecoveryAuthority} from '../src/physics/drift-force-coupling.js';
import {advanceYawAuthority} from '../src/physics/yaw-authority.js';
import {advanceMomentumDirection} from '../src/physics/momentum-direction.js';
const wheels=[{front:true,normalLoadN:4000},{front:false,normalLoadN:3500}];
const base={wheels,speedAbs:15,dt:1/120,heading:.35,velocityHeading:0,yawRate:-.25,
  physicalYawAccel:.8,physicalTrajectoryYawRate:.35};
const armed=advanceDriftRecoveryAuthority(base);
assert.equal(armed.memory,1);assert.ok(armed.authority>.9);
const gentle={...base,heading:.10};
assert.equal(advanceDriftRecoveryAuthority(gentle).authority,0,'ordinary corner must not arm recovery');
const closing=advanceDriftRecoveryAuthority({...gentle,previous:1});
assert.ok(closing.authority>.5,'residual slide must retain measured authority');
const mirror=advanceDriftRecoveryAuthority({...gentle,previous:1,heading:-.10,yawRate:.25,
  physicalYawAccel:-.8,physicalTrajectoryYawRate:-.35});
assert.ok(Math.abs(mirror.authority-closing.authority)<1e-12);
const reverse=advanceDriftRecoveryAuthority({...gentle,previous:1,velocityHeading:Math.PI});
assert.ok(Math.abs(reverse.authority-closing.authority)<1e-12);
assert.equal(advanceDriftRecoveryAuthority({...gentle,previous:1,physicalYawAccel:-.8}).authority,0);
assert.equal(advanceDriftRecoveryAuthority({...gentle,previous:1,physicalTrajectoryYawRate:-.8}).authority,0);
for(const extra of [{airborne:true},{onPavement:false},{serviceBrake:true},{enabled:false},{speedAbs:.9},{wheels:[]}]){
  assert.deepEqual(advanceDriftRecoveryAuthority({...base,previous:1,...extra}),{memory:0,authority:0});
}
assert.equal(advanceDriftRecoveryAuthority({...base,handbrake:true}).authority,0);
assert.equal(advanceDriftRecoveryAuthority({...base,heading:Math.PI/2}).authority,0);
assert.deepEqual(advanceDriftRecoveryAuthority({...base,heading:.01,previous:1}),{memory:0,authority:0});
for(const hz of [60,120,280]){
  let memory=1;for(let i=0;i<hz*.5;i++)memory=advanceDriftRecoveryAuthority({...gentle,previous:memory,dt:1/hz}).memory;
  assert.ok(Math.abs(memory-Math.exp(-.5/.30))<1e-12);
  const dt=1/hz;
  const y=advanceYawAuthority({yawRate:.25,dynamicYawRate:-.25,dt,yawResponse:8,
    currentSideslip:.10,physicalTireYawAccel:.8,breakawayAuthority:closing.authority});
  assert.ok(y.driftPhysicalAuthority>=closing.authority);
  assert.ok(y.authoritativeYawAccel>0);
  const m={speed:15,heading:.1,velocityHeading:0,dt,breakawayAuthority:closing.authority,
    driftPhysicalAuthority:closing.authority,baseDriftPhysicalAuthority:0,physicalTrajectoryYawRate:.35};
  assert.equal(advanceMomentumDirection({...m,trajectoryLateralCapacityAccel:0}),0);
  assert.ok(Math.abs(advanceMomentumDirection({...m,trajectoryLateralCapacityAccel:2}))<=2/15*dt+1e-12);
}
console.log('ISSUE 16 R5b2a: measured recovery, mirror/reverse, lifecycle and force budget PASS');
