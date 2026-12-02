import assert from 'node:assert/strict';
import {createVehicleSystem} from '../src/vehicles/vehicle-system.js';
import {createPerWheelShadowSolver,passengerAxleSideLoads} from '../src/physics/per-wheel-shadow-solver.js';

const G=9.80665;
const ids=['wrx','id4','i3_2017','civic','sonata','countach_80'];
const close=(a,b,tol=1e-7)=>assert.ok(Math.abs(a-b)<=tol,`${a} != ${b}`);
const sum=a=>a.reduce((s,v)=>s+v,0);
for(const id of ids){
  const vehicle=createVehicleSystem({initialId:id}).physics;
  const massKg=vehicle.massKg,h=vehicle.cgHeight,L=vehicle.wheelbase;
  const axles=vehicle.axles;
  assert.equal(axles.length,2,id);
  const frontIndex=axles[0].positionM>=axles[1].positionM?0:1;
  const rearIndex=1-frontIndex;
  const contacts=axles.flatMap((a,i)=>['left','right'].map(side=>({
    axleIndex:i,front:i===frontIndex,side,localX:(side==='left'?-1:1)*a.trackWidth/2,
    localZ:a.positionM,contact:true,contactFactor:1
  })));
  const fresh=(ax,az,cs=contacts,extra={})=>createPerWheelShadowSolver({hz:120}).advance(1/120,{
    vehicleId:id,vehicle,contacts:cs,speed:16,heading:0,velocityHeading:0,yawRate:0,
    centerSteerAngle:0,lateralAccel:ax,longitudinalLoadTransferAccel:az,
    requestedDriveAccel:0,requestedBrakeAccel:0,surfaceId:'asphalt-dry',...extra
  });
  const loads=(r,i,side)=>r.wheels.find(w=>w.axleIndex===i&&w.side===side).normalLoadN;
  const base=fresh(0,0);
  close(sum(base.wheels.map(w=>w.normalLoadN)),massKg*G);
  for(let i=0;i<2;i++){
    close(loads(base,i,'left'),loads(base,i,'right'));
    close(loads(base,i,'left')+loads(base,i,'right'),massKg*G*axles[i].staticLoadFraction);
  }
  // Independent pitch and roll effects, including reverse body-axis force.
  for(const az of [-4,0,4])for(const ax of [-4,0,4]){
    const r=fresh(ax,az);
    close(sum(r.wheels.map(w=>w.normalLoadN)),massKg*G);
    const frontTotal=loads(r,frontIndex,'left')+loads(r,frontIndex,'right');
    close(frontTotal,massKg*G*axles[frontIndex].staticLoadFraction-massKg*az*h/L);
    const roll=sum(axles.map((a,i)=>(loads(r,i,'left')-loads(r,i,'right'))*a.trackWidth*.5));
    close(roll,massKg*ax*h);
    const mirror=fresh(-ax,az);
    for(let i=0;i<2;i++){
      close(loads(r,i,'left'),loads(mirror,i,'right'));
      close(loads(r,i,'right'),loads(mirror,i,'left'));
    }
    assert.ok(r.wheels.every(w=>Number.isFinite(w.normalLoadN)&&w.normalLoadN>=0));
  }
  const combined=fresh(4,-4);
  assert.ok(loads(combined,frontIndex,'left')>loads(combined,frontIndex,'right'));
  assert.ok(loads(combined,rearIndex,'left')>loads(combined,rearIndex,'right'));
  const missing=contacts.map((c,i)=>i===0?{...c,contact:false,contactFactor:0}:c);
  const unsupported=fresh(4,-4,missing);
  assert.equal(unsupported.wheels[0].normalLoadN,0);
  assert.equal(unsupported.wheels[0].forceX,0);
  assert.equal(unsupported.wheels[0].forceZ,0);
  const unloaded=fresh(0,0,contacts.map(c=>({...c,contact:false,contactFactor:0})));
  assert.ok(unloaded.wheels.every(w=>w.normalLoadN===0&&w.forceX===0&&w.forceZ===0));
  const limit=fresh(100,0);
  close(sum(limit.wheels.map(w=>w.normalLoadN)),massKg*G);
  assert.ok(limit.wheels.every(w=>w.normalLoadN>=0));
  assert.ok(limit.wheels.some(w=>w.normalLoadN===0),'inside wheel should be unloaded at extreme roll');
  const side=passengerAxleSideLoads({vehicle:{...vehicle,frontRollStiffnessFraction:.7},axles,
    axleLoads:axles.map(a=>a.staticLoadFraction),massKg,lateralAccel:3,cgHeight:h});
  close((side[frontIndex].left-side[frontIndex].right)*axles[frontIndex].trackWidth*.5,.7*massKg*3*h);
}
console.log('ISSUE 16 R4: four-wheel load conservation, roll/pitch moment, mirroring and no-contact PASS');

// R4b: a requested lateral acceleration with straight, free-rolling tires
// cannot produce actual weight transfer. A steered tire force can; the next
// fixed step observes it, irrespective of the requested curvature sign.
{
  const vehicle=createVehicleSystem({initialId:'wrx'}).physics;
  const massKg=vehicle.massKg;
  const contacts=vehicle.axles.flatMap((a,i)=>['left','right'].map(side=>({
    axleIndex:i,front:i===0,side,localX:(side==='left'?-1:1)*a.trackWidth/2,
    localZ:a.positionM,contact:true,contactFactor:1
  })));
  const solver=createPerWheelShadowSolver({hz:120});
  const dt=1/120;
  const args={vehicleId:'wrx',vehicle,contacts,speed:16,heading:0,velocityHeading:0,
    yawRate:0,centerSteerAngle:0,lateralAccel:8,longitudinalLoadTransferAccel:0,
    requestedDriveAccel:0,requestedBrakeAccel:0,surfaceId:'asphalt-dry',
    lateralLoadTransferFromTireForces:true};
  let r=solver.advance(dt,args);
  assert.equal(r.lateralLoadTransferSource,'measured-tire-force');
  close(r.lateralLoadTransferAccel,0);
  close(r.predictedAccelX,0);
  const steered={...args,centerSteerAngle:.2,lateralAccel:-8};
  r=solver.advance(dt,steered);
  close(r.lateralLoadTransferAccel,0);
  assert.ok(r.predictedAccelX>0);
  const expected=r.predictedAccelX*(1-Math.exp(-dt/.055));
  r=solver.advance(dt,steered);
  close(r.lateralLoadTransferAccel,expected);
  const roll=sum(vehicle.axles.map((a,i)=>{
    const l=r.wheels.find(w=>w.axleIndex===i&&w.side==='left').normalLoadN;
    const right=r.wheels.find(w=>w.axleIndex===i&&w.side==='right').normalLoadN;
    return (l-right)*a.trackWidth*.5;
  }));
  close(roll,massKg*expected*vehicle.cgHeight);
  solver.reset();
  r=solver.advance(dt,args);
  close(r.lateralLoadTransferAccel,0);
  // Hard speed discontinuity also clears the delayed force state.
  solver.advance(dt,steered);
  r=solver.advance(dt,{...args,speed:30});
  close(r.lateralLoadTransferAccel,0);
  solver.advance(dt,{...steered,speed:30});
  const airborne={...args,speed:30,contacts:contacts.map(c=>({...c,contact:false,contactFactor:0}))};
  r=solver.advance(dt,airborne);
  assert.ok(r.wheels.every(w=>w.normalLoadN===0));
  r=solver.advance(dt,{...args,speed:30});
  close(r.lateralLoadTransferAccel,0);
}
console.log('ISSUE 16 R4b: measured lateral load feedback, response and reset PASS');
