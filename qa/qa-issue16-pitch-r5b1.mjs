import assert from 'node:assert/strict';
import {createVehicleSystem} from '../src/vehicles/vehicle-system.js';
import {createPerWheelShadowSolver} from '../src/physics/per-wheel-shadow-solver.js';
const G=9.80665,dt=1/120,response=1-Math.exp(-dt/.055);
const close=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
const vehicle=createVehicleSystem({initialId:'wrx'}).physics;
const mass=vehicle.massKg,h=vehicle.cgHeight,L=vehicle.wheelbase;
const contacts=vehicle.axles.flatMap((a,i)=>['left','right'].map(side=>({
  axleIndex:i,front:i===0,side,localX:(side==='left'?-1:1)*a.trackWidth/2,
  localZ:a.positionM,contact:true,contactFactor:1
})));
const args={vehicleId:'wrx',vehicle,contacts,speed:18,heading:0,velocityHeading:0,
  yawRate:0,centerSteerAngle:0,lateralAccel:0,longitudinalLoadTransferAccel:8,
  longitudinalAccel:8,requestedDriveAccel:0,requestedBrakeAccel:0,
  surfaceId:'asphalt-dry',longitudinalLoadTransferFromTireForces:true};
const front=r=>r.wheels.filter(w=>w.front).reduce((n,w)=>n+w.normalLoadN,0);
const staticFront=mass*G*vehicle.axles[0].staticLoadFraction;
const solver=createPerWheelShadowSolver({hz:120});
let r=solver.advance(dt,args);
assert.equal(r.longitudinalLoadTransferSource,'measured-tire-force');
close(r.longitudinalLoadTransferAccel,0);close(r.predictedAccelZ,0);close(front(r),staticFront);
for(const direction of [1,-1]){
  for(const command of ['drive','brake','handbrake']){
    solver.reset();
    const input={...args,speed:18*direction,
      requestedDriveAccel:command==='drive'?4*direction:0,
      requestedBrakeAccel:command==='brake'?-6*direction:0,
      handbrake:command==='handbrake'};
    r=solver.advance(dt,input);
    const expectedSign=command==='drive'?direction:-direction;
    assert.ok(expectedSign*r.predictedAccelZ>0,`wrong force sign ${command} ${direction}: ${r.predictedAccelZ}`);
    const expected=r.predictedAccelZ*response;
    r=solver.advance(dt,input);
    close(r.longitudinalLoadTransferAccel,expected);
    close(front(r),staticFront-mass*expected*h/L);
    close(r.wheels.reduce((s,w)=>s+w.normalLoadN,0),mass*G);
    assert.ok(r.wheels.every(w=>w.normalLoadN>=0));
  }
}
// Identical brake demand on dry/grass yields different measured pitch;
// unlike the prescribed acceleration channel, it cannot ignore friction.
const settle=surfaceId=>{
  const s=createPerWheelShadowSolver({hz:120});let q;
  for(let i=0;i<60;i++)q=s.advance(dt,{...args,vehicle:{...vehicle,absEnabled:false},
    requestedBrakeAccel:-12,surfaceId});
  return q;
};
const dry=settle('asphalt-dry'),grass=settle('grass');
assert.ok(dry.longitudinalLoadTransferAccel<grass.longitudinalLoadTransferAccel);
assert.ok(front(dry)>front(grass));
// Lifecycle reset, complete contact loss, and compatibility path.
solver.reset();
solver.advance(dt,{...args,requestedBrakeAccel:-6});
r=solver.advance(dt,{...args,speed:32});close(r.longitudinalLoadTransferAccel,0);
solver.advance(dt,{...args,speed:32,requestedBrakeAccel:-6});
solver.advance(dt,{...args,speed:32,contacts:contacts.map(c=>({...c,contact:false,contactFactor:0}))});
r=solver.advance(dt,{...args,speed:32});close(r.longitudinalLoadTransferAccel,0);
solver.advance(dt,{...args,speed:32,requestedBrakeAccel:-6});
r=solver.advance(dt,{...args,speed:32,vehicleId:'wrx-replacement'});
close(r.longitudinalLoadTransferAccel,0);
r=createPerWheelShadowSolver({hz:120}).advance(dt,{...args,longitudinalLoadTransferFromTireForces:false,longitudinalLoadTransferAccel:4});
assert.equal(r.longitudinalLoadTransferSource,'prescribed');close(r.longitudinalLoadTransferAccel,4);
console.log('ISSUE 16 R5b1: signed measured pitch, surface sensitivity, rear lock and reset PASS');
