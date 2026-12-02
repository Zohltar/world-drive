import assert from 'node:assert/strict';
import {advanceMomentumDirection,travelAxisSideslip} from '../src/physics/momentum-direction.js';

const deg=Math.PI/180;
// R2 observed WRX J-turn momentum at -67.77 deg while chassis at -143.63
// deg; once aggregate slip released, the old low-speed branch could realign
// momentum much faster than its available force permits.
for(const hz of [60,120,280]){
  for(const speed of [-6.5,6.5,-3,3,-2,2]){
    for(const beta of [15,45,76,89,105,165]){
      for(const sign of [-1,1]){
        const args={heading:sign*beta*deg,velocityHeading:0,speed,speedAbs:Math.abs(speed),
          dt:1/hz,frontSlipAmount:.03,rearSlipAmount:.04,forceCoupledSlide:.05,
          driftPhysicalAuthority:.95,driftKinematicScale:.15,
          physicalTrajectoryYawRate:sign*.5,netLateralAccel:0,trajectoryLateralCapacityAccel:6};
        const next=advanceMomentumDirection(args);
        const change=Math.abs(next-args.velocityHeading);
        const max=6/Math.max(1.25,Math.abs(speed))*args.dt;
        assert.ok(change<=max+1e-12,JSON.stringify({hz,speed,beta,change,max}));
        assert.ok(travelAxisSideslip({heading:args.heading,velocityHeading:next})>
          travelAxisSideslip(args)-max-1e-12,'large residual lateral velocity was erased');
        assert.ok(Math.abs(next-sign*.475/hz)<1e-12,'measured force must remain authoritative at low sliding speed');
      }
    }
  }
  // No lateral tire capacity: a moving sideways car must keep its momentum.
  for(const speed of [-6,6,-2,2]){
    const args={speed,heading:Math.PI/2,velocityHeading:0,dt:1/hz,trajectoryLateralCapacityAccel:0};
    assert.equal(advanceMomentumDirection(args),0);
  }
  // The existing near-stop and ordinary low-slip path are preserved.
  assert.equal(advanceMomentumDirection({speed:.05,heading:1,velocityHeading:0,dt:1/hz}),1);
  assert.equal(advanceMomentumDirection({speed:1,heading:.03,velocityHeading:0,dt:1/hz}),.03);
  // Aligned reverse (PI representation offset) is NOT a sideways slide.
  const reverse=advanceMomentumDirection({speed:2,heading:Math.PI,velocityHeading:0,dt:1/hz});
  assert.ok(Math.abs(Math.atan2(Math.sin(reverse),Math.cos(reverse)))<1e-12);
}
console.log('ISSUE 16 R3: residual momentum protected within tire-force limits at 60/120/280 Hz');
