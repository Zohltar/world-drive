import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  driftForceSideslipGate,
  driftTireForceAuthority,measuredBreakawayAuthority
} from '../src/physics/drift-force-coupling.js';
import {driftKinematicCoupling} from '../src/driving-runtime-base.js';
import {advanceMomentumDirection} from '../src/physics/momentum-direction.js';

const DEG=Math.PI/180;

function regime(sideslipDeg,forceCoupledSlide){
  const sideslipRad=sideslipDeg*DEG;
  const gate=driftForceSideslipGate(sideslipRad);
  const authority=driftTireForceAuthority({sideslipRad,forceCoupledSlide});
  const kinematicScale=driftKinematicCoupling({sideslipRad,forceCoupledSlide});
  const forceDominated=authority>.12||kinematicScale<.88;
  return {sideslipDeg,forceCoupledSlide,gate,authority,kinematicScale,forceDominated};
}

// A small high-speed trajectory correction can briefly report high tire
// utilization even though chassis sideslip remains tiny. That must NOT promote
// the drift solver or freeze momentum on the previous trajectory.
const gentle=regime(2.5,.82);
assert.ok(gentle.gate<.01,'2.5 degree chassis sideslip must stay outside drift-force authority');
assert.ok(gentle.authority<.03,'high tire utilization alone must not promote the drift solver');
assert.ok(gentle.kinematicScale>.98,'normal high-speed correction must retain near-linear trajectory coupling');
assert.equal(gentle.forceDominated,false,'small correction must not enter force-dominated drift mode');

// Around five degrees we are at the edge of the normal road-car regime. Keep
// the transition progressive and below the runtime drift-switch threshold.
const edge=regime(5,.82);
assert.ok(edge.authority<.12,'five degree sideslip must not abruptly switch to drift authority');
assert.ok(edge.kinematicScale>.88,'five degree sideslip must not abruptly suppress normal kinematics');
assert.equal(edge.forceDominated,false,'five degree correction must remain in the normal trajectory regime');

// A real drift still needs the physical per-wheel solver. R7 countersteer
// behavior must remain substantially authoritative at large chassis sideslip.
const drift=regime(20,.35);
assert.ok(drift.gate>.99,'20 degree drift must fully open the sideslip gate');
assert.ok(drift.authority>.45,'20 degree drift must retain substantial R7 tire-force authority');
assert.ok(drift.kinematicScale<.88,'real drift must suppress bicycle-model trajectory locking');
assert.equal(drift.forceDominated,true,'real drift must remain force dominated');

// Cleanup B4 moved trajectory/momentum switching into its single physical owner.
const momentum=fs.readFileSync('src/physics/momentum-direction.js','utf8');
assert.ok(
  momentum.includes('(baseAuthority>.12||finite(driftKinematicScale,1)<.88)'),
  'momentum owner drift switch must depend on gated drift authority, not tire saturation alone'
);
assert.ok(
  !momentum.includes('driftPhysicalAuthority>.12||forceCoupledSlide>.10||driftKinematicScale<.88'),
  'legacy saturation-only drift switch must be removed'
);

// R5a uses separate evidence-gated additional authority. High utilization
// without rear-first breakaway, actual rear lock or reverse front saturation
// must still be rejected at any road speed. Keep the original numerical gates.
for(const speedAbs of [15,25,40,60]){
  for(const steerAngle of [.04,.12,.28]){
    const front=[{front:true,normalLoadN:4500,slipAngle:.14,utilization:1.5},
      {front:true,normalLoadN:2200,slipAngle:.15,utilization:1.7}];
    const rear=[{front:false,normalLoadN:3500,slipAngle:.03,utilization:.65},
      {front:false,normalLoadN:2000,slipAngle:.04,utilization:1.2}];
    const authority=measuredBreakawayAuthority({wheels:[...front,...rear],speedAbs,
      bodyLongitudinalSpeed:speedAbs,steerAngle});
    assert.equal(authority,0,'forward front-dominated saturation is not breakaway evidence');
    const a={speed:speedAbs,heading:2.5*DEG,velocityHeading:0,dt:1/120,
      forceCoupledSlide:.82,driftPhysicalAuthority:gentle.authority,
      driftKinematicScale:gentle.kinematicScale,trajectoryLateralCapacityAccel:8,
      physicalTrajectoryYawRate:-.4};
    assert.equal(advanceMomentumDirection(a),advanceMomentumDirection({...a,
      baseDriftPhysicalAuthority:gentle.authority,breakawayAuthority:authority}));
    assert.ok(advanceMomentumDirection(a)>0,'normal correction must follow steering, not opposing drift curvature');
  }
}
console.log('GRIP R11 HIGH-SPEED TRAJECTORY QA: PASS', {gentle,edge,drift});
