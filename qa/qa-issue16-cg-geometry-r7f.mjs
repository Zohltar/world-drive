import assert from 'node:assert/strict';
import {createPerWheelShadowSolver,physicalContactCoordinates} from '../src/physics/per-wheel-shadow-solver.js';
import {createVehicleSystem} from '../src/vehicles/vehicle-system.js';

for(const id of ['id4','i3_2017','wrx','civic','sonata','countach_80']){
  const vehicle=createVehicleSystem({initialId:id}).physics;
  const contacts=vehicle.axles.flatMap((a,i)=>['left','right'].map(side=>({
    front:i===0,side,axleIndex:i,localX:(side==='left'?-1:1)*.9,
    localZ:i===0?1.2:-1.2,contact:true,contactFactor:1
  })));
  const authored=contacts.map(c=>({...c,...physicalContactCoordinates({
    contact:c,axle:vehicle.axles[c.axleIndex],side:c.side,profileGeometry:true
  })}));
  for(const speed of [-10,10])for(const centerSteerAngle of [-.4,.4]){
    const input={vehicleId:id,vehicle,speed,heading:0,velocityHeading:.2,
      yawRate:speed*.04,centerSteerAngle,surfaceId:'asphalt-dry',
      wheelSurfaceIds:['asphalt-wet','asphalt-dry','gravel','dirt'],
      longitudinalLoadTransferFromTireForces:true,lateralLoadTransferFromTireForces:true,
      requestedDriveAccel:0,requestedBrakeAccel:0};
    const live=createPerWheelShadowSolver(),reference=createPerWheelShadowSolver();
    for(let i=0;i<20;i++){
      const a=live.advance(1/120,{...input,contacts,contactGeometryFromProfile:true});
      const b=reference.advance(1/120,{...input,contacts:authored});
      assert.equal(a.contactGeometry,'profile-cg');
      for(const k of ['totalForceX','totalForceZ','totalYawMomentNm','predictedYawAccel'])
        assert.ok(Math.abs(a[k]-b[k])<1e-9,id+' '+k);
      assert.deepEqual(a.wheels,b.wheels);
      assert.deepEqual(a.wheels.map(w=>w.surfaceId),input.wheelSurfaceIds);
    }
    assert.equal(contacts[0].localX,-.9);
    assert.equal(contacts[0].localZ,1.2);
    const missing=live.advance(1/120,{...input,contacts:contacts.map((c,i)=>i===0?{...c,contact:false}:c),contactGeometryFromProfile:true});
    assert.equal(missing.wheels[0].normalLoadN,0);
  }
}
for(const id of ['f1_2010','semi_6x4']){
  const vehicle=createVehicleSystem({initialId:id}).physics;
  const contacts=vehicle.axles.flatMap((a,i)=>['left','right'].map(side=>({
    front:i===0,side,axleIndex:i,localX:(side==='left'?-1:1)*.91,
    localZ:a.positionM+.1,contact:true,contactFactor:1
  })));
  const r=createPerWheelShadowSolver().advance(1/120,{vehicleId:id,vehicle,contacts,contactGeometryFromProfile:true,speed:10});
  assert.equal(r.contactGeometry,'provided-contact');
  assert.equal(r.wheels[0].localX,contacts[0].localX);
  assert.equal(r.wheels[0].localZ,contacts[0].localZ);
}
console.log('ISSUE 16 R7f CG GEOMETRY QA: PASS');
