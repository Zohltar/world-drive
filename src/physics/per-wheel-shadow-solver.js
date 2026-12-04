import { createFixedStepAccumulator } from './fixed-step.js';
import {
  contactPatchVelocity,
  resolveTireForces,
  tireProfileForVehicle
} from './tire-model.js';
import { contactSurfaceId } from './surface-friction.js';
import { ackermannSteeringAngles } from './steering-geometry.js';
import { regulateAbsWheelOmega, lockedTireGroundForce } from './braking-tire-control.js';

// World Drive V21.27 per-wheel solver, selectively promoted by Grip R7.
//
// It began as a non-authoritative shadow solver. Grip R7 now uses its physical
// force/moment outputs during real drift and tire saturation, while ordinary
// small-slip driving still retains the established bicycle-model response.
//
// Vehicle-local coordinates:
//   +X = right
//   +Z = forward
//   +yaw = +Z rotating toward +X

const G=9.80665;

function finite(value,fallback=0){
  const n=Number(value);
  return Number.isFinite(n)?n:fallback;
}

function clamp(value,min,max){
  return Math.max(min,Math.min(max,value));
}

function bodyVelocityFromWorldMotion({speed=0,heading=0,velocityHeading=0}={}){
  const beta=finite(velocityHeading)-finite(heading);
  const v=finite(speed);
  return {
    vx:Math.sin(beta)*v,
    vz:Math.cos(beta)*v,
    sideslipRad:beta
  };
}

function normalizedAxles(vehicle={}){
  const configured=Array.isArray(vehicle?.axles)?vehicle.axles:[];
  if(configured.length>=2){
    const axles=configured.map((axle,index)=>({
      id:axle.id||`axle-${index}`,
      positionM:finite(axle.positionM,index===0?1:-1),
      staticLoadFraction:Math.max(.01,finite(axle.staticLoadFraction,1/configured.length)),
      steerFactor:finite(axle.steerFactor,index===0?1:0),
      driveShare:Math.max(0,finite(axle.driveShare,0)),
      brakeShare:Math.max(0,finite(axle.brakeShare,0)),
      trackWidth:Math.max(.5,finite(axle.trackWidth,vehicle?.trackWidth||1.55))
    }));
    for(const key of ['staticLoadFraction','driveShare','brakeShare']){
      const total=axles.reduce((sum,axle)=>sum+Math.max(0,axle[key]),0);
      if(total>1e-8){
        for(const axle of axles)axle[key]=Math.max(0,axle[key])/total;
      }
    }
    return axles;
  }

  const wheelbase=Math.max(.5,finite(vehicle?.wheelbase,2.7));
  const frontBias=clamp(finite(vehicle?.frontWeightBias,.55),.30,.75);
  const drivetrain=vehicle?.drivetrain||'AWD';
  const driveFront=drivetrain==='FWD'?1:(drivetrain==='RWD'?0:clamp(finite(vehicle?.driveBiasFront,.5),0,1));
  const brakeFront=clamp(finite(vehicle?.brakeBiasFront,.62),.35,.85);
  return [
    {
      id:'front',
      positionM:(1-frontBias)*wheelbase,
      staticLoadFraction:frontBias,
      steerFactor:1,
      driveShare:driveFront,
      brakeShare:brakeFront,
      trackWidth:Math.max(.5,finite(vehicle?.trackWidth,1.55))
    },
    {
      id:'rear',
      positionM:-frontBias*wheelbase,
      staticLoadFraction:1-frontBias,
      steerFactor:0,
      driveShare:1-driveFront,
      brakeShare:1-brakeFront,
      trackWidth:Math.max(.5,finite(vehicle?.trackWidth,1.55))
    }
  ];
}

function axleLoadFractions(vehicle,axles,longitudinalAccel=0){
  const wheelbase=Math.max(.5,finite(vehicle?.wheelbase,2.7));
  const cgHeight=Math.max(.1,finite(vehicle?.cgHeight,.52));
  const transfer=clamp(finite(longitudinalAccel)*cgHeight/(G*wheelbase),-.32,.32);
  const loads=new Array(axles.length);

  if(axles.length===2){
    const frontIndex=axles[0].positionM>=axles[1].positionM?0:1;
    const rearIndex=frontIndex===0?1:0;
    const frontStatic=axles[frontIndex].staticLoadFraction;
    const front=clamp(frontStatic-transfer,.05,.95);
    loads[frontIndex]=front;
    loads[rearIndex]=1-front;
    return loads;
  }

  let total=0;
  for(let i=0;i<axles.length;i++){
    const axle=axles[i];
    const lever=clamp(axle.positionM/wheelbase,-1,1);
    const value=Math.max(.01,axle.staticLoadFraction-transfer*lever*2);
    loads[i]=value;
    total+=value;
  }
  total=total||1;
  for(let i=0;i<loads.length;i++)loads[i]/=total;
  return loads;
}

// Trail Braking R4 — EBD is a constraint, not a replacement brake bias.
// Preserve the configured mechanical front/rear split while both axles can
// carry it. Move only the share that would exceed an axle's remaining combined
// tire capacity. The previous deceleration-based blend began moving pressure
// forward even when the rear request was feasible; during trail braking that
// removed the intended rear contribution and produced the human-reported ABS
// understeer. Explicit no-ABS vehicles retain their fixed hydraulic split.
export function effectiveServiceBrakeShares(
  vehicle,
  axles,
  axleLoads,
  requestedBrakeAccel=0,
  measuredAxleBrakeCapacityAccel=null
){
  const base=axles.map(axle=>Math.max(0,finite(axle?.brakeShare,0)));
  const baseTotal=base.reduce((sum,value)=>sum+value,0)||1;
  for(let i=0;i<base.length;i++)base[i]/=baseTotal;

  if(vehicle?.absEnabled===false)return base;

  const load=axles.map((_,index)=>Math.max(.001,finite(axleLoads?.[index],0)));
  const loadTotal=load.reduce((sum,value)=>sum+value,0)||1;
  for(let i=0;i<load.length;i++)load[i]/=loadTotal;

  const longitudinalCapacity=Math.max(
    .1,
    Math.abs(finite(vehicle?.longitudinalAccelLimit,vehicle?.brake||G))
  );
  const brakeDemand=Math.abs(finite(requestedBrakeAccel,0));
  if(brakeDemand<=1e-8)return base;

  // Prefer the tire solver's measured, lateral-force-aware reserve. The
  // dynamic-load fallback keeps this exported helper deterministic in direct
  // unit probes that do not provide contact-patch measurements.
  const measured=Array.isArray(measuredAxleBrakeCapacityAccel)&&
    measuredAxleBrakeCapacityAccel.length===axles.length
      ?measuredAxleBrakeCapacityAccel.map(value=>Math.max(0,finite(value,0)))
      :null;
  const axleCapacity=measured||load.map(normalShare=>normalShare*longitudinalCapacity);

  const maxShares=axleCapacity.map(capacity=>
    clamp(capacity/brakeDemand,0,1)
  );
  if(base.every((share,index)=>share<=maxShares[index]+1e-8))return base;

  const capacityTotal=axleCapacity.reduce((sum,value)=>sum+value,0);
  if(capacityTotal<brakeDemand-1e-8){
    return capacityTotal>1e-8
      ?axleCapacity.map(value=>value/capacityTotal)
      :load;
  }

  const result=base.map((share,index)=>Math.min(share,maxShares[index]));
  let unassigned=Math.max(0,1-result.reduce((sum,value)=>sum+value,0));
  for(let pass=0;pass<axles.length&&unassigned>1e-10;pass++){
    const headroom=result.map((share,index)=>Math.max(0,maxShares[index]-share));
    const totalHeadroom=headroom.reduce((sum,value)=>sum+value,0);
    if(totalHeadroom<=1e-10)break;
    const amount=Math.min(unassigned,totalHeadroom);
    for(let i=0;i<result.length;i++){
      result[i]+=amount*headroom[i]/totalHeadroom;
    }
    unassigned-=amount;
  }

  const total=result.reduce((sum,value)=>sum+value,0)||1;
  for(let i=0;i<result.length;i++)result[i]/=total;
  return result;
}

// R7f: render probes carry support and surface identity, but their mesh-local
// offsets are not the chassis centre-of-gravity frame. In the explicitly
// enabled two-axle passenger model, use the same physical axle coordinates
// and track widths as the load-transfer and Ackermann models.
export function physicalContactCoordinates({contact,axle,side,profileGeometry=false}={}){
  const renderX=finite(contact?.localX);
  const renderZ=finite(contact?.localZ,axle?.positionM||0);
  if(!profileGeometry)return {localX:renderX,localZ:renderZ};
  return {
    localX:(side==='left'?-1:1)*Math.max(.5,finite(axle?.trackWidth,1.55))*.5,
    localZ:finite(axle?.positionM,renderZ)
  };
}

function contactSteerAngle({contact,axle,geometry}={}){
  const steerFactor=finite(axle?.steerFactor,0);
  if(Math.abs(steerFactor)<1e-8)return 0;

  // Positive World Drive steering rotates +Z toward +X: a right turn. Therefore
  // the right wheel is inside for positive steering and the left wheel is inside
  // for negative steering. Multi-steer axles can scale the same geometry.
  const positiveTurn=geometry.turnSign>0;
  const side=contact?.side||(finite(contact?.localX)<0?'left':'right');
  const inside=positiveTurn?side==='right':side==='left';
  const base=inside?geometry.innerAngle:geometry.outerAngle;
  return base*steerFactor;
}

function contactCounts(contacts,axleCount){
  const counts=Array.from({length:axleCount},()=>({left:0,right:0,total:0}));
  for(const contact of contacts){
    const axleIndex=clamp(Math.trunc(finite(contact?.axleIndex,0)),0,axleCount-1);
    const side=contact?.side||(finite(contact?.localX)<0?'left':'right');
    counts[axleIndex].total++;
    if(side==='left')counts[axleIndex].left++;
    else counts[axleIndex].right++;
  }
  return counts;
}

// Issue 16 R4: distribute the total lateral roll moment across the two
// passenger-car axles. Transfer is an amount moved FROM the inside TO the
// outside wheel, not the difference between the two wheel loads.
// At full support: (Fleft-Fright)*track/2 = axle roll moment.
// The static mass split is a neutral estimate when actual roll stiffness data
// are unavailable. An explicit frontRollStiffnessFraction can refine it later.
export function passengerAxleSideLoads({
  vehicle={},axles=[],axleLoads=[],massKg=1500,lateralAccel=0,cgHeight=.52
}={}){
  const frontIndex=axles[0]?.positionM>=axles[1]?.positionM?0:1;
  const frontShare=clamp(finite(vehicle.frontRollStiffnessFraction,
    finite(axles[frontIndex]?.staticLoadFraction,.5)),0,1);
  const rollMoment=massKg*finite(lateralAccel)*Math.max(0,finite(cgHeight,.52));
  return axles.map((axle,i)=>{
    const total=massKg*G*Math.max(0,finite(axleLoads[i],0));
    const share=i===frontIndex?frontShare:1-frontShare;
    const track=Math.max(.5,finite(axle.trackWidth,1.55));
    const transfer=clamp(rollMoment*share/track,-total*.5,total*.5);
    return {left:total*.5+transfer,right:total*.5-transfer};
  });
}

function wheelNormalLoad({
  contact,
  axle,
  axleIndex,
  axleLoads,
  counts,
  massKg,
  lateralAccel,
  cgHeight,
  passengerSideLoads=null
}){
  if(contact?.contact===false)return 0;
  const axleFraction=Math.max(0,axleLoads[axleIndex]||0);
  const axleNormal=massKg*G*axleFraction;
  const track=Math.max(.5,finite(axle?.trackWidth,1.55));
  const lateralTransfer=clamp(finite(lateralAccel)*cgHeight/(G*track),-.45,.45);
  const side=contact?.side||(finite(contact?.localX)<0?'left':'right');
  // Positive lateral acceleration points right; load transfers to the left.
  const sideFraction=side==='left'?(1+lateralTransfer)*.5:(1-lateralTransfer)*.5;
  const sideCount=Math.max(1,counts[axleIndex]?.[side]||0);
  const support=clamp(finite(contact?.contactFactor,1),0,1);
  const sideNormal=passengerSideLoads?.[axleIndex]?.[side]??axleNormal*sideFraction;
  return Math.max(0,sideNormal/sideCount*support);
}

function wheelShare(axle,key,count){
  return Math.max(0,finite(axle?.[key],0))/Math.max(1,count||1);
}

function tireForceAtOmega({
  tire,
  surfaceId,
  normalLoadN,
  patch,
  omega,
  steerAngle,
  localX,
  localZ
}){
  return resolveTireForces({
    tire,
    surface:surfaceId,
    normalLoadN,
    longitudinalSpeed:patch.longitudinal,
    lateralSpeed:patch.lateral,
    wheelOmega:omega,
    steerAngle,
    localX,
    localZ
  });
}

function integrateWheelOmegaStable({
  state,
  step,
  tire,
  surfaceId,
  normalLoadN,
  patch,
  steerAngle,
  localX,
  localZ,
  driveTorqueNm,
  serviceBrakeTorqueNm,
  handbrakeTorqueNm,
  absEnabled=false
}){
  const radius=Math.max(.05,finite(tire?.rollingRadiusM,.32));
  const inertia=Math.max(.05,finite(tire?.wheelInertiaKgM2,1.2));
  const previousOmega=finite(state?.omega,0);
  const brakeTorqueNm=finite(serviceBrakeTorqueNm)+finite(handbrakeTorqueNm);
  const hasDrive=Math.abs(finite(driveTorqueNm))>.01;
  const brakingOnly=!hasDrive&&Math.abs(brakeTorqueNm)>.01;
  const absEligible=!!absEnabled&&
    Math.abs(finite(serviceBrakeTorqueNm))>.01&&
    Math.abs(finite(handbrakeTorqueNm))<=.01&&
    Math.abs(finite(patch?.longitudinal))>=2;
  const dt=Math.max(0,finite(step,0));
  const externalTorque=finite(driveTorqueNm)+brakeTorqueNm;

  const forceAtOmega=omega=>tireForceAtOmega({
    tire,
    surfaceId,
    normalLoadN,
    patch,
    omega,
    steerAngle,
    localX,
    localZ
  });

  if(normalLoadN<=1){
    let nextOmega=previousOmega+dt*externalTorque/inertia;
    if(brakingOnly){
      if(Math.abs(previousOmega)<.35||(Math.abs(previousOmega)>.001&&Math.sign(previousOmega)!==Math.sign(nextOmega))){
        nextOmega=0;
      }
    }
    state.omega=Number.isFinite(nextOmega)?nextOmega:0;
    return {force:forceAtOmega(state.omega),locked:false,absActive:false};
  }

  const lockedForce=()=>forceAtOmega(0);
  if(brakingOnly&&!absEligible&&Math.abs(previousOmega)<.35){
    const forceAtLock=lockedForce();
    const reactionAtLock=-forceAtLock.fxWheel*radius;
    const opposing=brakeTorqueNm*reactionAtLock<=0;
    if(opposing&&Math.abs(brakeTorqueNm)+1>=Math.abs(reactionAtLock)){
      state.omega=0;
      return {force:forceAtLock,locked:true,absActive:false};
    }
  }

  const forceAtPrevious=forceAtOmega(previousOmega);
  const treadSpeed=previousOmega*radius;
  const referenceSpeed=Math.max(1,Math.abs(patch.longitudinal),Math.abs(treadSpeed));
  const slipRatio=(treadSpeed-patch.longitudinal)/referenceSpeed;
  const linearFx=finite(tire?.longitudinalStiffnessN,80000)*slipRatio;
  const forceScale=Math.abs(linearFx)>1e-6?clamp(Math.abs(forceAtPrevious.fxWheel/linearFx),.015,1):1;
  const effectiveStiffness=Math.max(1,finite(tire?.longitudinalStiffnessN,80000)*forceScale);
  const dampingTorquePerOmega=effectiveStiffness*radius*radius/referenceSpeed;
  const roadDriveTorque=effectiveStiffness*radius*patch.longitudinal/referenceSpeed;
  const denominator=1+dt*dampingTorquePerOmega/inertia;
  let nextOmega=(previousOmega+dt*(externalTorque+roadDriveTorque)/inertia)/Math.max(1e-9,denominator);

  // Grip R8 — ABS service braking regulates wheel angular speed around the
  // tire's declared peak slip ratio. The old code only implemented EBD despite
  // the absEnabled flag, so an ABS-equipped road car could still lock its front
  // wheels during trail braking and feed a reversed force vector into Grip R7.
  const absRegulation=regulateAbsWheelOmega({
    nextOmega,
    longitudinalSpeed:patch.longitudinal,
    radiusM:radius,
    peakSlipRatio:tire?.peakSlipRatio,
    serviceBrakeTorqueNm,
    handbrakeTorqueNm,
    absEnabled:absEligible
  });
  nextOmega=absRegulation.omega;

  if(brakingOnly&&!absRegulation.active&&Math.abs(previousOmega)>.001&&Math.sign(previousOmega)!==Math.sign(nextOmega)){
    nextOmega=0;
  }

  state.omega=Number.isFinite(nextOmega)?nextOmega:0;
  if(brakingOnly&&!absEligible&&Math.abs(state.omega)<.35){
    const forceAtLock=lockedForce();
    const reactionAtLock=-forceAtLock.fxWheel*radius;
    const opposing=brakeTorqueNm*reactionAtLock<=0;
    if(opposing&&Math.abs(brakeTorqueNm)+1>=Math.abs(reactionAtLock)){
      state.omega=0;
      return {force:forceAtLock,locked:true,absActive:false};
    }
  }

  return {force:forceAtOmega(state.omega),locked:false,absActive:absRegulation.active};
}

function serializableWheel(wheel){
  return {
    index:wheel.index,
    axleIndex:wheel.axleIndex,
    side:wheel.side,
    front:wheel.front,
    localX:wheel.localX,
    localZ:wheel.localZ,
    steerAngle:wheel.steerAngle,
    normalLoadN:wheel.normalLoadN,
    surfaceId:wheel.surfaceId,
    longitudinalSpeed:wheel.longitudinalSpeed,
    lateralSpeed:wheel.lateralSpeed,
    wheelOmega:wheel.wheelOmega,
    wheelRpm:wheel.wheelOmega*60/(2*Math.PI),
    locked:!!wheel.locked,
    absActive:!!wheel.absActive,
    handbrakeTorqueNm:wheel.handbrakeTorqueNm,
    slipRatio:wheel.slipRatio,
    slipAngle:wheel.slipAngle,
    fxWheel:wheel.fxWheel,
    fyWheel:wheel.fyWheel,
    forceX:wheel.forceX,
    forceZ:wheel.forceZ,
    yawMomentNm:wheel.yawMomentNm,
    utilization:wheel.utilization,
    saturated:wheel.saturated,
    mu:wheel.mu
  };
}

export function createPerWheelShadowSolver({hz=120,maxSubSteps=8}={}){
  const clock=createFixedStepAccumulator({hz,maxSubSteps,maxFrameTime:.10});
  const wheelState=new Map();
  let vehicleKey=null;
  let lastInput=null;
  let lastObservedSpeed=null;
  let stateDiscontinuityResets=0;
  let measuredLateralAccel=0;
  let measuredLongitudinalAccel=0;
  let lastResult={
    authoritative:false,
    shadow:true,
    steps:0,
    wheelCount:0,
    totalForceX:0,
    totalForceZ:0,
    totalYawMomentNm:0,
    predictedAccelX:0,
    predictedAccelZ:0,
    predictedYawAccel:0,
    stateDiscontinuityResets:0,
    wheels:[]
  };

  function reset(){
    wheelState.clear();
    vehicleKey=null;
    lastInput=null;
    lastObservedSpeed=null;
    stateDiscontinuityResets=0;
    measuredLateralAccel=0;
    measuredLongitudinalAccel=0;
    clock.reset();
    lastResult={
      authoritative:false,
      shadow:true,
      steps:0,
      wheelCount:0,
      totalForceX:0,
      totalForceZ:0,
      totalYawMomentNm:0,
      predictedAccelX:0,
      predictedAccelZ:0,
      predictedYawAccel:0,
      stateDiscontinuityResets:0,
      wheels:[]
    };
  }

  function simulateStep(step,input){
    const vehicle=input?.vehicle||{};
    const key=String(input?.vehicleId||vehicle?.id||'unknown');
    if(vehicleKey!==key){
      wheelState.clear();
      measuredLateralAccel=0;
      measuredLongitudinalAccel=0;
      vehicleKey=key;
    }

    const contacts=Array.isArray(input?.contacts)?input.contacts:[];
    const axles=normalizedAxles(vehicle);
    const massKg=Math.max(250,finite(vehicle?.massKg,1500));
    const cgHeight=Math.max(.1,finite(vehicle?.cgHeight,.52));
    const yawInertia=Math.max(
      1,
      finite(
        vehicle?.yawInertiaKgM2,
        massKg*(Math.max(.5,finite(vehicle?.wheelbase,2.7))**2+Math.max(.5,finite(vehicle?.trackWidth,1.55))**2)/12*Math.max(.45,finite(vehicle?.yawInertiaScale,1))
      )
    );
    const body=bodyVelocityFromWorldMotion(input);
    // Grip R10 — slope gravity must not masquerade as tire-force load transfer.
    // The chassis net acceleration includes grade, rolling resistance and aero.
    // Feeding that net value into axle loading unloaded the rear on climbs, so a
    // small steering correction at speed could provoke artificial oversteer.
    // Use only longitudinal force requested through the contact patches here.
    const requestedTireForceAccel=
      finite(input?.requestedDriveAccel,0)+
      finite(input?.requestedBrakeAccel,0);
    const explicitLoadTransferAccel=Number(input?.longitudinalLoadTransferAccel);
    const transferLimit=Math.max(3,Math.abs(finite(vehicle?.longitudinalAccelLimit,9.80665)));
    const prescribedLongitudinalAccel=
      Number.isFinite(explicitLoadTransferAccel)?explicitLoadTransferAccel:requestedTireForceAccel;
    // Limit R4 to ordinary two-axle road cars. Retain existing truck and
    // high-downforce race-car behavior until their separate load models are
    // validated. The same side loads feed both EBD reserve and tire forces.
    const passengerLoadModel=axles.length===2&&
      (vehicle.vehicleClass??'passenger')==='passenger'&&
      !(finite(vehicle.aeroDownforceClA,0)>0);
    // R5b1: use signed body-Z contact forces, including rear handbrake
    // and the longitudinal projection of lateral tire forces. A demand
    // exceeding available friction must not create fictitious pitch.
    const profileContactGeometry=passengerLoadModel&&input?.contactGeometryFromProfile===true;
    const useMeasuredLongitudinal=passengerLoadModel&&input?.longitudinalLoadTransferFromTireForces===true;
    const longitudinalLoadTransferAccel=clamp(
      useMeasuredLongitudinal?measuredLongitudinalAccel:prescribedLongitudinalAccel,
      -transferLimit,transferLimit);
    const axleLoads=axleLoadFractions(vehicle,axles,longitudinalLoadTransferAccel);
    // R4b: at high sideslip the bicycle curvature request is not the
    // acceleration actually transmitted by the contact patches. Loading
    // the outside wheels from that request feeds fictitious roll moment
    // into the tire solver. Use the previous fixed-step measured lateral
    // force, filtered for an approximate sprung-mass response. The delay
    // also avoids an algebraic force/load loop. Explicit prescribed loads
    // remain available to direct standalone force/geometry probes.
    const useMeasuredLateral=passengerLoadModel&&input?.lateralLoadTransferFromTireForces===true;
    const lateralLoadTransferAccel=useMeasuredLateral?measuredLateralAccel:finite(input?.lateralAccel);
    const passengerSideLoads=passengerLoadModel
      ?passengerAxleSideLoads({vehicle,axles,axleLoads,massKg,
        lateralAccel:lateralLoadTransferAccel,cgHeight})
      :null;
    const counts=contactCounts(contacts,axles.length);
    const tire=tireProfileForVehicle(key,vehicle);
    const geometry=ackermannSteeringAngles({
      wheelbase:vehicle?.wheelbase,
      trackWidth:axles[0]?.trackWidth||vehicle?.trackWidth,
      centerAngle:input?.centerSteerAngle
    });

    const driveForceN=finite(input?.requestedDriveAccel)*massKg;
    const brakeForceN=finite(input?.requestedBrakeAccel)*massKg;
    const surfaceId=input?.surfaceId||'asphalt-dry';
    const handbrake=!!input?.handbrake;
    const combinedServiceBrakeControl=
      input?.combinedServiceBrakeControl===undefined
        ?(!handbrake&&surfaceId.startsWith('asphalt'))
        :!!input.combinedServiceBrakeControl;
    let measuredAxleBrakeCapacityAccel=null;
    if(
      vehicle?.absEnabled!==false&&
      combinedServiceBrakeControl&&
      Math.abs(brakeForceN)>.01
    ){
      const axleReserveN=Array.from({length:axles.length},()=>0);
      for(let contactIndex=0;contactIndex<contacts.length;contactIndex++){
        const contact=contacts[contactIndex];
        const axleIndex=clamp(
          Math.trunc(finite(contact?.axleIndex,contact?.front?0:Math.min(1,axles.length-1))),
          0,
          axles.length-1
        );
        const axle=axles[axleIndex];
        const side=contact?.side||(finite(contact?.localX)<0?'left':'right');
        const {localX,localZ}=physicalContactCoordinates({contact,axle,side,profileGeometry:profileContactGeometry});
        const steerAngle=contactSteerAngle({contact:{...contact,side},axle,geometry});
        const patch=contactPatchVelocity({
          bodyVx:body.vx,
          bodyVz:body.vz,
          yawRate:input?.yawRate,
          localX,
          localZ,
          steerAngle
        });
        const normalLoadN=wheelNormalLoad({
          contact:{...contact,side},
          axle,
          axleIndex,
          axleLoads,
          counts,
          massKg,
          lateralAccel:input?.lateralAccel,
          cgHeight,passengerSideLoads
        });
        if(normalLoadN<=1)continue;

        // Evaluate this contact at free-rolling speed. Its lateral-only force
        // demand gives the longitudinal portion of the same friction ellipse
        // that is genuinely still available to service braking this step.
        const rollingForce=tireForceAtOmega({
          tire,
          surfaceId:contactSurfaceId(contact,surfaceId,input?.wheelSurfaceIds?.[contactIndex]),
          normalLoadN,
          patch,
          omega:patch.longitudinal/Math.max(.05,tire.rollingRadiusM),
          steerAngle,
          localX,
          localZ
        });
        const capacityN=Math.max(0,finite(rollingForce?.capacityN,0));
        const lateralDemandN=Math.abs(finite(rollingForce?.fyWheel,0));
        const longitudinalReserveN=
          finite(rollingForce?.utilization,0)>=1
            ?0
            :Math.sqrt(Math.max(0,capacityN*capacityN-lateralDemandN*lateralDemandN));
        axleReserveN[axleIndex]+=longitudinalReserveN;
      }
      measuredAxleBrakeCapacityAccel=axleReserveN.map(forceN=>forceN/massKg);
    }
    const effectiveBrakeShares=effectiveServiceBrakeShares(
      vehicle,
      axles,
      axleLoads,
      input?.requestedBrakeAccel,
      measuredAxleBrakeCapacityAccel
    );
    const wheels=[];
    let totalForceX=0,totalForceZ=0,totalYawMomentNm=0;

    for(let index=0;index<contacts.length;index++){
      const contact=contacts[index]||{};
      const axleIndex=clamp(Math.trunc(finite(contact.axleIndex,contact.front?0:Math.min(1,axles.length-1))),0,axles.length-1);
      const axle=axles[axleIndex];
      const side=contact.side||(finite(contact.localX)<0?'left':'right');
      const {localX,localZ}=physicalContactCoordinates({contact,axle,side,profileGeometry:profileContactGeometry});
      const steerAngle=contactSteerAngle({contact:{...contact,side},axle,geometry});
      const patch=contactPatchVelocity({
        bodyVx:body.vx,
        bodyVz:body.vz,
        yawRate:input?.yawRate,
        localX,
        localZ,
        steerAngle
      });
      const normalLoadN=wheelNormalLoad({
        contact:{...contact,side},
        axle,
        axleIndex,
        axleLoads,
        counts,
        massKg,
        lateralAccel:input?.lateralAccel,
        cgHeight,passengerSideLoads
      });

      let state=wheelState.get(index);
      if(!state){
        state={omega:patch.longitudinal/Math.max(.05,tire.rollingRadiusM)};
        wheelState.set(index,state);
      }
      if(!Number.isFinite(state.omega))state.omega=0;

      const axleContactCount=Math.max(1,counts[axleIndex]?.total||1);
      const rear=axle.positionM<0||contact.front===false;
      const rawDriveTorqueNm=driveForceN*wheelShare(axle,'driveShare',axleContactCount)*tire.rollingRadiusM;
      // Grip R18 — a mechanical handbrake owns the rear wheel while applied.
      // Motor/engine torque cannot simultaneously keep that same wheel driven
      // and prevent it from entering the locked/sliding state. FWD front drive
      // remains available; AWD keeps only its front-axle share.
      const driveTorqueNm=handbrake&&rear?0:rawDriveTorqueNm;

      // P2 refinement — with ABS active, left/right service-brake torque follows
      // instantaneous vertical load inside each axle. This keeps a light inside
      // wheel from locking first during trail braking. No-ABS vehicles preserve
      // equal hydraulic split across the wheels of the configured axle bias.
      const axleNormalLoad=Math.max(1,massKg*G*Math.max(0,axleLoads[axleIndex]||0));
      const wheelBrakeFractionWithinAxle=
        vehicle?.absEnabled===false
          ?1/axleContactCount
          :clamp(normalLoadN/axleNormalLoad,0,1);
      const serviceBrakeTorqueNm=
        brakeForceN*
        Math.max(0,finite(effectiveBrakeShares[axleIndex],0))*
        wheelBrakeFractionWithinAxle*
        tire.rollingRadiusM;

      let handbrakeTorqueNm=0;
      if(handbrake&&rear&&normalLoadN>0){
        const rollingSign=Math.sign(state.omega||patch.longitudinal||1);
        // R8b: a mechanical parking brake has a hardware torque capacity,
        // not a torque that falls as the contact unloads. Use equal nominal
        // rear-wheel torque referenced to static axle weight; current load
        // still determines the tire reaction and lock through the integrator.
        // The default 1.55 is a fleet pilot calibration, not OEM brake data.
        const hardwareScale=Math.max(.7,finite(vehicle?.handbrakeTorqueScale,passengerLoadModel?1.55:1.18));
        const referenceLoadN=passengerLoadModel
          ?massKg*G*axle.staticLoadFraction/2
          :normalLoadN;
        handbrakeTorqueNm=-rollingSign*referenceLoadN*Math.max(.75,tire.peakMu)*tire.rollingRadiusM*hardwareScale;
      }

      const wheelSurfaceId=contactSurfaceId(contact,surfaceId,input?.wheelSurfaceIds?.[index]);
      const integrated=integrateWheelOmegaStable({
        state,
        step,
        tire,
        surfaceId:wheelSurfaceId,
        normalLoadN,
        patch,
        steerAngle,
        localX,
        localZ,
        driveTorqueNm,
        serviceBrakeTorqueNm,
        handbrakeTorqueNm,
        absEnabled:vehicle?.absEnabled!==false
      });
      let force=integrated.force;
      if(integrated.locked){
        // Grip R8 — a locked tire is sliding, so kinetic friction opposes the
        // actual contact-patch velocity in the chassis frame. The old wheel-
        // axis brush calculation could rotate a large braking force sideways
        // with steering lock and yaw the car opposite the driver's command.
        const handbrakeLockedLateralScale=
          handbrake&&rear
            ?clamp(finite(vehicle?.handbrakeLockedLateralScale,.46),.25,1)
            :1;
        const groundSlide=lockedTireGroundForce({
          bodyX:patch.bodyX,
          bodyZ:patch.bodyZ,
          normalLoadN,
          slideMu:force?.slideMu,
          lateralScale:handbrakeLockedLateralScale,
          steerAngle,
          localX,
          localZ
        });
        force={
          ...force,
          ...groundSlide,
          slideBlend:1,
          saturated:true,
          utilization:Math.max(1,finite(force?.utilization,1))
        };
      }

      totalForceX+=force.forceX;
      totalForceZ+=force.forceZ;
      totalYawMomentNm+=force.yawMomentNm;
      wheels.push(serializableWheel({
        index,
        axleIndex,
        side,
        front:contact.front!==undefined?!!contact.front:axle.positionM>=0,
        localX,
        localZ,
        steerAngle,
        normalLoadN,
        surfaceId:wheelSurfaceId,
        longitudinalSpeed:patch.longitudinal,
        lateralSpeed:patch.lateral,
        wheelOmega:state.omega,
        locked:integrated.locked,
        absActive:integrated.absActive,
        handbrakeTorqueNm,
        ...force
      }));
    }

    // The next step observes the actual signed net contact-patch force.
    // Do not retain a roll-force estimate across loss of all contacts.
    const supported=wheels.some(w=>w.normalLoadN>0);
    const response=1-Math.exp(-step/.055);
    if(supported&&useMeasuredLateral){
      measuredLateralAccel+=(totalForceX/massKg-measuredLateralAccel)*response;
    }else measuredLateralAccel=0;
    if(supported&&useMeasuredLongitudinal){
      measuredLongitudinalAccel+=(totalForceZ/massKg-measuredLongitudinalAccel)*response;
    }else measuredLongitudinalAccel=0;
    lastResult={
      authoritative:false,
      shadow:true,
      vehicleId:key,
      tireProfile:tire.id,
      surfaceId,
      wheelCount:wheels.length,
      bodyVx:body.vx,
      bodyVz:body.vz,
      bodySideslipRad:body.sideslipRad,
      requestedBrakeAccel:finite(input?.requestedBrakeAccel),
      requestedDriveAccel:finite(input?.requestedDriveAccel),
      nextLongitudinalLoadTransferAccel:useMeasuredLongitudinal?clamp(measuredLongitudinalAccel,-transferLimit,transferLimit):longitudinalLoadTransferAccel,
      longitudinalLoadTransferAccel,
      longitudinalLoadTransferSource:useMeasuredLongitudinal?'measured-tire-force':'prescribed',
      lateralLoadTransferAccel,
      lateralLoadTransferSource:useMeasuredLateral?'measured-tire-force':'prescribed',
      axleLoads:[...axleLoads],
      contactGeometry:profileContactGeometry?'profile-cg':'provided-contact',
      centerSteerAngle:finite(input?.centerSteerAngle),
      ackermann:{...geometry},
      serviceBrakeShares:[...effectiveBrakeShares],
      totalForceX,
      totalForceZ,
      totalYawMomentNm,
      predictedAccelX:totalForceX/massKg,
      predictedAccelZ:totalForceZ/massKg,
      predictedYawAccel:totalYawMomentNm/yawInertia,
      stateDiscontinuityResets,
      wheels
    };
  }

  function advance(frameDt,input={}){
    const observedSpeed=finite(input?.speed,0);
    const dt=Math.max(0,finite(frameDt,0));
    const discontinuityThreshold=Math.max(4,80*Math.min(.10,dt));

    // A declared equivalent sign/heading rebase is not a velocity jump.
    // Still reset if the magnitude changed beyond the normal threshold.
    const referenceSpeed=input?.momentumRepresentationRebased===true&&
      lastObservedSpeed!==null&&lastObservedSpeed<0&&observedSpeed>=0
      ?-lastObservedSpeed:lastObservedSpeed;
    if(referenceSpeed!==null&&Math.abs(observedSpeed-referenceSpeed)>discontinuityThreshold){
      wheelState.clear();
      measuredLateralAccel=0;
      measuredLongitudinalAccel=0;
      stateDiscontinuityResets++;
    }

    lastObservedSpeed=observedSpeed;
    lastInput=input;
    const timing=clock.advance(frameDt,step=>simulateStep(step,lastInput));
    lastResult={...lastResult,steps:timing.steps,timing,stateDiscontinuityResets};
    return lastResult;
  }

  function diagnostics(){
    return {
      ...lastResult,
      timing:clock.diagnostics(),
      wheels:(lastResult.wheels||[]).map(wheel=>({...wheel})),
      ackermann:lastResult.ackermann?{...lastResult.ackermann}:null
    };
  }

  return {advance,reset,diagnostics};
}

export { bodyVelocityFromWorldMotion };
