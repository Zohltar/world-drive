import assert from 'node:assert/strict';
import {aggregateRoadFriction,surfaceFrictionProfile} from '../src/physics/surface-friction.js';
import {lateralDynamicsEnvelope,estimateWheelGripUsage} from '../src/physics/vehicle-dynamics.js';
import {createVehicleSystem} from '../src/vehicles/vehicle-system.js';
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} != ${b}`);
const vehicle=createVehicleSystem({initialId:'wrx'}).physics;
const contacts=vehicle.axles.flatMap((axle,i)=>['left','right'].map(side=>({axleIndex:i,front:i===0,side,contact:true,contactFactor:1})));
const args={vehicle,speed:18,steerAngle:.12,steerInput:.3,onPavement:true,surfaceGrip:1};
const dry=lateralDynamicsEnvelope(args);
for(const roadSurface of ['asphalt-dry','asphalt-poor','asphalt-wet','gravel','dirt','grass']){
  const p=surfaceFrictionProfile(roadSurface);
  const aggregate=aggregateRoadFriction({vehicle,contacts,roadSurface});
  close(aggregate.peak,p.peakScale);close(aggregate.slide,p.slideScale);
  close(aggregate.rolling,p.rollingResistanceScale);
  const result=lateralDynamicsEnvelope({...args,roadSurfaceCapacityScale:aggregate.peak});
  close(result.yawRate,dry.yawRate);
  close(result.requestedLatAccel,dry.requestedLatAccel);
  close(result.latLimit,dry.latLimit*p.peakScale);
  const grip=estimateWheelGripUsage({vehicle,contacts,requestedLatAccel:4,signedLatAccel:4,latLimit:result.latLimit,
    longitudinalAccel:0,handbrake:true,handbrakeSurfaceRatio:aggregate.slide/aggregate.peak,
    speedAbs:18,dt:1/60});
  const base=Math.max(.65,Math.min(.90,vehicle.handbrakeSlidingMuRatio??.72));
  close(grip.handbrakeSlidingMuRatio,Math.min(1,base*p.slideScale/p.peakScale));
}
const split=aggregateRoadFriction({vehicle,contacts,wheelSurfaceIds:['asphalt-dry','dirt','asphalt-dry','dirt']});
close(split.peak,(1+.48)/2);close(split.slide,(1+.54)/2);
const frontOnly=aggregateRoadFriction({vehicle,contacts,wheelSurfaceIds:['gravel','gravel','asphalt-dry','asphalt-dry']});
close(frontOnly.peak,vehicle.axles[0].staticLoadFraction*.58+vehicle.axles[1].staticLoadFraction);
console.log('ISSUE 16 R5s2: shared surface capacity, dry geometry and split material budget PASS');
