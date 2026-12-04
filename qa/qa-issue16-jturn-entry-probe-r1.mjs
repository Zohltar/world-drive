import assert from 'node:assert/strict';
import {travelAxisSideslip,bodyRelativeLongitudinalSpeed} from '../src/physics/momentum-direction.js';
import {createDrivingRuntime} from '../src/driving-runtime-base.js';
import {createVehicleSystem} from '../src/vehicles/vehicle-system.js';
import {
  clampDynamics,
  computeGradeAcceleration,
  longitudinalTractionLimit,
  steeringCommand,
  advanceSteeringRack,
  lateralDynamicsEnvelope,
  estimateWheelGripUsage,
  yawResponseRate,
  limitMomentumHeadingDelta,
  laneKeepAssistCommand
} from '../src/physics/vehicle-dynamics.js';
import {angleDelta} from '../src/routing.js';
import {ackermannSteeringAngles,ackermannAngleForSide} from '../src/physics/steering-geometry.js';
import {contactPatchVelocity,resolveTireForces,tireProfileForVehicle} from '../src/physics/tire-model.js';

const DEG=180/Math.PI;

const PROBES={
  id4:{x:.86,z:1.22},
  wrx:{x:.86,z:1.25},
  civic:{x:1.80*.47,z:2.70*.5},
  sonata:{x:1.86*.47,z:2.80*.5},
  i3_2017:{x:1.78*.47,z:2.57*.5},
  f1_2010:{x:.88,z:1.48},
  countach_80:{x:.885,z:1.225}
};

function contactsFor(id){
  const p=PROBES[id];
  return [
    {localX:-p.x,localZ:-p.z,front:false,side:'left',axleIndex:1,contact:true,contactFactor:1},
    {localX:-p.x,localZ: p.z,front:true, side:'left',axleIndex:0,contact:true,contactFactor:1},
    {localX: p.x,localZ:-p.z,front:false,side:'right',axleIndex:1,contact:true,contactFactor:1},
    {localX: p.x,localZ: p.z,front:true, side:'right',axleIndex:0,contact:true,contactFactor:1}
  ];
}

function initialState(speed){
  return {
    absX:0,absZ:0,heading:0,speed,steer:0,longitudinalAccel:0,visualSteer:0,currentSteerAngle:0,
    countachBrakeLightRequested:false,countachReverseLightRequested:false,lateralGripUsage:0,
    velocityHeading:0,dynamicYawRate:0,wheelGripUsage:[0,0,0,0],wheelSlipLevels:[0,0,0,0],
    wheelLateralUsage:[0,0,0,0],wheelLongitudinalUsage:[0,0,0,0],frontSlipAmount:0,rearSlipAmount:0,
    currentOnPavementForInstruments:true,driveHudAccumulator:0,minimapAccumulator:0,gripSolverAccumulator:0,
    worldStreamingAccumulator:0,lastContactModeText:'Route',roadContact:true
  };
}

function flatFrame(state){return {y:0,pitch:0,roll:0,angle:0,px:state.absX,pz:state.absZ,distance:0};}

function buildRuntime(id,scenario){
  const system=createVehicleSystem({initialId:id});
  const VEHICLE=system.physics;
  let state={...initialState(scenario.initialSpeed),...scenario.initialState};
  let time=0,lastEnvelopeSpeed=0;
  const contacts=scenario.cgParityContacts?contactsFor(id).map(c=>({...c,
    localX:(c.side==='left'?-1:1)*VEHICLE.axles[c.axleIndex].trackWidth*.5,
    localZ:VEHICLE.axles[c.axleIndex].positionM})):scenario.actualRenderContacts?contactsFor(id).map(c=>id==='countach_80'?{...c,localX:(c.side==='left'?-1:1)*(c.front?.86:.91)}:c):scenario.profileContacts?VEHICLE.axles.flatMap((a,i)=>['left','right'].map(side=>({
    axleIndex:i,front:a.positionM>=0,side,localX:(side==='left'?-1:1)*a.trackWidth/2,
    localZ:a.positionM,contact:true,contactFactor:1
  }))):contactsFor(id);
  const dummyEls=new Map();
  const dollar=key=>{if(!dummyEls.has(key))dummyEls.set(key,{textContent:''});return dummyEls.get(key);};
  const car={position:{x:0,y:0,z:0},rotation:{set(){}}};
  const controls=action=>{
    if(action==='steerLeft')return Number(scenario.steer(time,state))>0;
    if(action==='steerRight')return Number(scenario.steer(time,state))<0;
    if(action==='handbrake')return scenario.handbrake(time,state);
    if(action==='accelerate')return scenario.accelerate(time,state);
    if(action==='brake'||action==='clutch')return false;
    return false;
  };
  const presentation={
    airborne:false,wheelContacts:contacts,
    updateSuspensionVisuals(){},updateWheels(){}
  };
  const truck={
    active:false,
    longitudinalScales(){return {driveAccelScale:1,serviceBrakeScale:1,rollingResistanceAccel:0,aeroDragCoeff:0};},
    driveAccelScaleForSpeed(){return 1;},tractorYawScale(){return 1;},setBrakeLights(){}
  };
  const runtime=createDrivingRuntime({
    getState:()=>state,
    setState:next=>{state={...state,...next};},
    getFlags:()=>({assist:false,autopilot:false,menuOpen:false,maxSpeedKmh:999,maxSpeedMps:999/3.6}),
    getRouteLength:()=>10000,getWorldOffset:()=>({x:0,z:0}),
    nearestRouteForVehicle:()=>({d:0,cum:500,angle:0,px:state.absX,pz:state.absZ}),
    autopilotControl:()=>({throttle:0,turn:0,hand:false}),
    keyboardActionDown:controls,
    gamepadState:{connected:false,throttle:0,brake:0,steer:0,hand:false,clutch:false},
    updateTransmission:(dt,input)=>scenario.drive?.(time,state)??input,
    getServiceBrakeInput:()=>scenario.brake?.(time,state)??0,
    vehiclePresentation:presentation,
    vehicleVisuals:{updateBrakeLights(){},headlightLevel:0},
    truckTrailerSystem:truck,
    roadSurfaceGrip:()=>scenario.grip??1,getRoadSurfaceId:scenario.surface?()=>scenario.surface:undefined,
    getVehicleId:()=>id,VEHICLE,
    vehicleTopSpeedKmh:()=>VEHICLE.topSpeedKmh||250,
    activeTransmissionProfile:()=>system.active.audio,
    effectiveEngineRedlineRpm:()=>7000,transmissionRedlineSpeedKmh:()=>200,
    vehicleReverseLimitMps:()=>Number(VEHICLE.reverseTopSpeedKmh)>0?-Number(VEHICLE.reverseTopSpeedKmh)/3.6:-10,
    physicsClamp:clampDynamics,longitudinalTractionLimit,computeGradeAcceleration,
    physicsRoadFrameScratch:{},dynamicsScratch:{drive:{},brake:{},handbrake:{},grade:{},steering:{},lateral:{},grip:{}},
    roadProfileFrameAtCum:()=>flatFrame(state),ensureRoadProfileNear:()=>flatFrame(state),roadFrameAt:()=>flatFrame(state),
    terrainAbs:()=>0,routePointAtCum:()=>({x:state.absX,z:state.absZ,angle:0}),laneKeepAssistCommand,angleDelta,
    steeringCommand,advanceSteeringRack,lateralDynamicsEnvelope:(args,out)=>{lastEnvelopeSpeed=args.speed;return lateralDynamicsEnvelope(args,out);},estimateWheelGripUsage,yawResponseRate,limitMomentumHeadingDelta,
    recenterIfNeeded(){},updateRunChallenge(){},terrainFrameAt:()=>({y:0,pitch:0,roll:0}),ROAD_SURFACE_OFFSET:0,
    TIRE_VISUAL_CLEARANCE:0,setFastWheelRoadSupport(){},car,
    skidMarks:{updateLocal(){}},xzToLL:()=>({lat:0,lon:0}),elevationService:{elevationAt:()=>0},altitudeEl:{textContent:''},
    updatePassedSignReadout(){},drawMap(){},worldStreaming:{updateVisible(){}},$:dollar,
    DRIVE_HUD_INTERVAL:999,MINIMAP_INTERVAL:999,GRIP_SOLVER_INTERVAL:1/20,WORLD_STREAMING_INTERVAL:999
  });
  return {
    step(dt){time+=dt;runtime.update(dt);return state;},
    get state(){return state;},get time(){return time;},get envelopeSpeed(){return lastEnvelopeSpeed;},diagnostics:runtime.physicsShadowDiagnostics,VEHICLE
  };
}

function wrappedDelta(h){return Math.atan2(Math.sin(h),Math.cos(h));}

function run(id,scenario,frameRate){
  const sim=buildRuntime(id,scenario);
  const dt=1/frameRate;
  let maxHeading=0,maxSlip=0,maxAxisSlip=0,firstSlip15=null,firstSlip30=null,peakYaw=0,minSteer=Infinity,maxSteer=-Infinity,peakRecovery=0;
  const samples=[];
  const milestones={};
  let reversalCount=0,lastYawSign=0;
  for(let i=0;i<Math.ceil(scenario.duration/dt);i++){
    const s=sim.step(dt);
    minSteer=Math.min(minSteer,s.currentSteerAngle*DEG);maxSteer=Math.max(maxSteer,s.currentSteerAngle*DEG);
    const hd=Math.abs(s.heading)*DEG;
    const slip=Math.abs(wrappedDelta(s.velocityHeading-s.heading))*DEG;
    const axisSlip=travelAxisSideslip(s)*DEG;
    maxHeading=Math.max(maxHeading,hd);maxSlip=Math.max(maxSlip,slip);
    maxAxisSlip=Math.max(maxAxisSlip,axisSlip);peakYaw=Math.max(peakYaw,Math.abs(s.dynamicYawRate)*DEG);
    if(firstSlip15===null&&axisSlip>=15)firstSlip15=sim.time;
    if(firstSlip30===null&&axisSlip>=30)firstSlip30=sim.time;
    assert.ok([s.heading,s.velocityHeading,s.speed,s.dynamicYawRate,s.absX,s.absZ].every(Number.isFinite),'non-finite chassis state');
    if(i%Math.max(1,Math.round(frameRate/4))===0){
      const physical=sim.diagnostics();
      peakRecovery=Math.max(peakRecovery,physical.recoveryAuthority||0);
      samples.push({pitchAccel:+(physical.longitudinalLoadTransferAccel||0).toFixed(3),
        recovery:+(physical.recoveryAuthority||0).toFixed(3),rollAccel:+(physical.lateralLoadTransferAccel||0).toFixed(3),breakaway:+(physical.breakawayAuthority||0).toFixed(3),t:+sim.time.toFixed(3),heading:+(s.heading*DEG).toFixed(2),
        momentum:+(s.velocityHeading*DEG).toFixed(2),axisSlip:+axisSlip.toFixed(2),
        bodySpeed:+(bodyRelativeLongitudinalSpeed(s)*3.6).toFixed(2),
        speed:+(s.speed*3.6).toFixed(2),yaw:+(s.dynamicYawRate*DEG).toFixed(2),
        steer:+(s.currentSteerAngle*DEG).toFixed(2),frontSlip:+s.frontSlipAmount.toFixed(3),rearSlip:+s.rearSlipAmount.toFixed(3)});
    }
    const ys=Math.sign(s.dynamicYawRate);
    if(lastYawSign&&ys&&ys!==lastYawSign)reversalCount++;
    if(ys)lastYawSign=ys;
    for(const deg of [15,30,45,75,85,90,95,120,150,170]){
      if(!milestones[deg]&&hd>=deg)milestones[deg]={t:+sim.time.toFixed(3),speed:+(s.speed*3.6).toFixed(2),yaw:+(s.dynamicYawRate*DEG).toFixed(1),slip:+slip.toFixed(1)};
    }
    if(Math.abs(s.speed)<.08&&sim.time>1)break;
  }
  const s=sim.state;
  return {
    id,frameRate,scenario:scenario.name,maxHeading:+maxHeading.toFixed(1),maxSlip:+maxSlip.toFixed(1),
    finalSpeedKmh:+(s.speed*3.6).toFixed(1),finalYawDegS:+(s.dynamicYawRate*DEG).toFixed(1),
    finalSlip:+Math.abs(wrappedDelta(s.velocityHeading-s.heading)*DEG).toFixed(1),
    peakAxisSlipDeg:+maxAxisSlip.toFixed(2),finalAxisSlipDeg:+(travelAxisSideslip(s)*DEG).toFixed(2),
    firstSlip15,firstSlip30,minSteerDeg:minSteer,maxSteerDeg:maxSteer,sampledPeakRecovery:peakRecovery,peakYawDegS:+peakYaw.toFixed(2),reversalCount,milestones,samples
  };
}


// Diagnostic matrix: no arbitrary acceptance threshold for drift magnitude.
// Full runtime base with real tire models; synthetic flat road and contacts,
// idealized signed drive command, keyboard rack input, no browser/transmission UI.
const ids=['id4','i3_2017','wrx','civic','sonata','countach_80'];
const scenarios=[
  ...[25,30,36].map(kmh=>({name:'JTURN_COAST_'+kmh,initialSpeed:-kmh/3.6,duration:3,
    steer:t=>t>=.25&&t<1.65,handbrake:()=>false,accelerate:()=>false})),
  {name:'JTURN_REVERSE_POWER',initialSpeed:-10,duration:3,steer:t=>t>=.25&&t<1.65,
    handbrake:()=>false,accelerate:()=>false,drive:t=>t<.8?-1:0},
  {name:'JTURN_LOW_GRIP',initialSpeed:-10,duration:3,grip:.65,steer:t=>t>=.25&&t<1.65,
    handbrake:()=>false,accelerate:()=>false},
  {name:'HANDBRAKE_RELEASE',initialSpeed:60/3.6,duration:4,steer:t=>t>=.25&&t<1.3?1:t>=1.3&&t<1.8?-1:0,
    handbrake:t=>t>=.35&&t<.8,accelerate:()=>false},
  {name:'HANDBRAKE_POWER_EXIT',initialSpeed:60/3.6,duration:4,steer:t=>t>=.25&&t<1.3?1:t>=1.3&&t<1.8?-1:0,
    handbrake:t=>t>=.35&&t<.8,accelerate:t=>t>=.8},
  {name:'POWER_OVERSTEER',initialSpeed:40/3.6,duration:4,steer:t=>t>=.25&&t<1.5?1:t>=1.5&&t<2?-1:0,
    handbrake:()=>false,accelerate:t=>t>=.25&&t<1.5},
  {name:'LIFT_OFF',initialSpeed:60/3.6,duration:4,steer:t=>t>=.25&&t<1.5?1:0,
    handbrake:()=>false,accelerate:t=>t<.7},
  {name:'NORMAL_CORNER_CONTROL',initialSpeed:30/3.6,duration:3,steer:t=>t>=.25&&t<1,
    handbrake:()=>false,accelerate:()=>false}
];
for(const id of ids){
  for(const scenario of scenarios){
    for(const frameRate of [60,120,280]){
      const row=run(id,scenario,frameRate);
      console.log('DRIFT_PROBE '+JSON.stringify(row));
    }
  }
}


// R5s2: exercise the real runtime with a material callback, not the
// original synthetic grip-only input. Keep old 180 rows comparable.
for(const id of ids){
  for(const frameRate of [60,120,280]){
    const results=[];
    for(const surface of ['asphalt-dry','asphalt-wet','gravel','dirt','grass']){
      const sim=buildRuntime(id,{initialSpeed:60/3.6,surface,
        steer:()=>0,handbrake:()=>false,accelerate:()=>false,brake:()=>1});
      let distance=0;
      for(let i=0;i<frameRate;i++){
        const s=sim.step(1/frameRate);
        distance=Math.hypot(s.absX,s.absZ);
        assert.ok(Number.isFinite(s.speed)&&Number.isFinite(distance));
      }
      const diagnostic=sim.diagnostics();
      assert.equal(diagnostic.roadFriction.roadMaterial,surface);
      assert.ok(diagnostic.wheels.every(w=>w.surfaceId===surface));
      results.push({surface,speedKmh:sim.state.speed*3.6,distance,peak:diagnostic.roadFriction.peak});
    }
    for(let i=1;i<results.length;i++){
      assert.ok(results[i].speedKmh>=results[i-1].speedKmh-1e-6,
        `lower friction stopped faster: ${id} ${frameRate} ${JSON.stringify(results)}`);
    }
    console.log('SURFACE_RUNTIME_PROBE '+JSON.stringify({id,frameRate,results}));
  }
}


// Controlled initial 20-degree slide on dry asphalt, actual rack and tire
// forces. Mirror and sustain countersteer; assert the rack really responds.
// These diagnostic cases compare recovery, not absolute real-world targets.
for(const id of ids)for(const frameRate of [60,120,280]){
  for(const sign of [1,-1]){
    const scenario={name:'COUNTERSTEER_RECOVERY_'+sign,initialSpeed:50/3.6,duration:3,
      initialState:{heading:sign*20/DEG,velocityHeading:0,dynamicYawRate:sign*.62},
      surface:'asphalt-dry',steer:t=>t<.65?-sign:0,
      handbrake:()=>false,accelerate:()=>false};
    const row=run(id,scenario,frameRate);
    assert.ok(sign>0?row.minSteerDeg<-5:row.maxSteerDeg>5,'countersteer never reached opposite lock');
    assert.ok(row.finalAxisSlipDeg>=0&&row.finalAxisSlipDeg<=90.000001);
    console.log('RECOVERY_RUNTIME_PROBE '+JSON.stringify(row));
  }
}


// R7a: reverse-only diagnostic. Sample tightly across the legacy 8.5 m/s
// J-turn entry gate, with actual road material and mirrored steering.
// Record the final lateral-envelope input (including any latch override)
// separately from signed chassis-axis velocity and signed speed storage.
// No handling threshold is changed, and no claim of a completed J-turn
// is based on heading alone.
for(const id of ids)for(const frameRate of [60,120,280]){
  for(const kmh of [30.4,31.0,31.6])for(const sign of [1,-1]){
    const sim=buildRuntime(id,{initialSpeed:-kmh/3.6,surface:'asphalt-dry',
      steer:t=>t<1.45?sign:0,handbrake:()=>false,accelerate:()=>false});
    const dt=1/frameRate;
    let firstOverride=null,firstForward=null,peakYawAccel=0,peakSlip=0;
    let prior=sim.state.dynamicYawRate,priorMomentum=sim.state.velocityHeading;
    const samples=[];
    for(let i=0;i<frameRate*3;i++){
      const s=sim.step(dt);
      const body=bodyRelativeLongitudinalSpeed(s);
      const override=Math.abs(sim.envelopeSpeed-body);
      const slip=travelAxisSideslip(s)*DEG;
      if(firstOverride===null&&override>.1)firstOverride=sim.time;
      if(firstForward===null&&body>.1)firstForward=sim.time;
      peakYawAccel=Math.max(peakYawAccel,Math.abs(s.dynamicYawRate-prior)/dt);
      peakSlip=Math.max(peakSlip,slip);
      assert.ok([body,sim.envelopeSpeed,s.heading,s.velocityHeading,s.speed,s.dynamicYawRate].every(Number.isFinite));
      if(i%Math.max(1,Math.round(frameRate*.10))===0){
        const p=sim.diagnostics();
        samples.push({t:+sim.time.toFixed(3),bodyKmh:+(body*3.6).toFixed(2),signedKmh:+(s.speed*3.6).toFixed(2),
          envelopeKmh:+(sim.envelopeSpeed*3.6).toFixed(2),slip:+slip.toFixed(2),heading:+(s.heading*DEG).toFixed(2),
          momentum:+(s.velocityHeading*DEG).toFixed(2),yaw:+(s.dynamicYawRate*DEG).toFixed(2),
          momentumRate:+(wrappedDelta(s.velocityHeading-priorMomentum)/dt*DEG).toFixed(2),
          physicalYawAccel:+((p.predictedYawAccel||0)*DEG).toFixed(2),steer:+(s.currentSteerAngle*DEG).toFixed(2),
          breakaway:p.breakawayAuthority,recovery:p.recoveryAuthority});
      }
      prior=s.dynamicYawRate;priorMomentum=s.velocityHeading;
    }
    console.log('REVERSE_TRANSITION_PROBE '+JSON.stringify({id,frameRate,kmh,sign,firstOverride,firstForward,peakSlip,peakYawAccel,samples}));
  }
}


// R7c: Ackermann wheel axes do not flip when rolling in reverse.
// A common instantaneous center must give zero lateral contact velocity
// in either travel direction, and lateral slip force must oppose slip.
for(const id of ids){
  const vehicle=createVehicleSystem({initialId:id}).physics;
  const tire=tireProfileForVehicle(id,vehicle);
  const front=vehicle.axles.find(a=>a.positionM>=0),rear=vehicle.axles.find(a=>a.positionM<0);
  const L=front.positionM-rear.positionM;
  for(const vz of [-10,10])for(const delta of [-.35,.35]){
    const geometry=ackermannSteeringAngles({wheelbase:L,trackWidth:front.trackWidth,centerAngle:delta});
    const yawRate=vz*Math.tan(delta)/L,bodyVx=-yawRate*rear.positionM;
    for(const side of ['left','right']){
      const localX=(side==='left'?-1:1)*front.trackWidth/2;
      const steerAngle=ackermannAngleForSide(geometry,side);
      const patch=contactPatchVelocity({bodyVx,bodyVz:vz,yawRate,localX,localZ:front.positionM,steerAngle});
      assert.ok(Math.abs(patch.lateral)<1e-8,'Ackermann rolling geometry fails '+id);
      const force=resolveTireForces({tire,normalLoadN:3500,longitudinalSpeed:patch.longitudinal,
        lateralSpeed:patch.lateral,wheelOmega:patch.longitudinal/tire.rollingRadiusM,steerAngle,localX,localZ:front.positionM});
      assert.ok(Math.hypot(force.forceX,force.forceZ)<1e-6,'free rolling produced tire force '+id);
    }
  }
}

// Full-maneuver diagnostic: measure heading AND actual forward travel.
// Profile CG-relative contact coordinates, real road material and signed
// drive request (selector output only; no actual transmission UI).
for(const id of ids)for(const frameRate of [60,120,280]){
  for(const mode of ['coast','drive-at-heading90','drive-at-body-zero']){
    let exitStarted=false,steerReleased=false,driveStartedAt=null;
    const scenario={initialSpeed:-36/3.6,surface:'asphalt-dry',profileContacts:true,
      steer:(t,s)=>{
        if(bodyRelativeLongitudinalSpeed(s)>1&&travelAxisSideslip(s)<.20)steerReleased=true;
        return t>=.25&&t<3.0&&!steerReleased?1:0;
      },handbrake:()=>false,accelerate:()=>false,
      drive:(t,s)=>{
        if(!exitStarted&&((mode==='drive-at-heading90'&&Math.abs(s.heading)>=Math.PI/2)||
          (mode==='drive-at-body-zero'&&bodyRelativeLongitudinalSpeed(s)>=0))){
          exitStarted=true;driveStartedAt=t;
        }
        return exitStarted?.8:0;
      }};
    const sim=buildRuntime(id,scenario);
    let first90=null,first150=null,firstBodyForward=null,firstAlignedForward=null,peakHeading=0,peakSlip=0;
    const samples=[];
    for(let i=0;i<frameRate*5;i++){
      const s=sim.step(1/frameRate);
      const heading=Math.abs(s.heading)*DEG;
      const body=bodyRelativeLongitudinalSpeed(s);
      const slip=travelAxisSideslip(s)*DEG;
      if(first90===null&&heading>=90)first90=sim.time;
      if(first150===null&&heading>=150)first150=sim.time;
      if(firstBodyForward===null&&body>.1)firstBodyForward=sim.time;
      if(firstAlignedForward===null&&body>1&&slip<12)firstAlignedForward=sim.time;
      peakHeading=Math.max(peakHeading,heading);peakSlip=Math.max(peakSlip,slip);
      assert.ok([body,s.heading,s.velocityHeading,s.speed,s.dynamicYawRate].every(Number.isFinite));
      if(i%Math.max(1,Math.round(frameRate*.125))===0){
        const p=sim.diagnostics();
        const wheels=(p.wheels||[]).map(w=>({front:w.front,side:w.side,steerDeg:+(w.steerAngle*DEG).toFixed(2),
          patchLong:+w.longitudinalSpeed.toFixed(3),patchLat:+w.lateralSpeed.toFixed(3),
          slipDeg:+(w.slipAngle*DEG).toFixed(2),slipRatio:+w.slipRatio.toFixed(3),
          fx:+w.forceX.toFixed(1),fz:+w.forceZ.toFixed(1),moment:+w.yawMomentNm.toFixed(1),load:+w.normalLoadN.toFixed(1)}));
        samples.push({t:+sim.time.toFixed(3),heading:+heading.toFixed(2),slip:+slip.toFixed(2),bodyKmh:+(body*3.6).toFixed(2),
          speedKmh:+(s.speed*3.6).toFixed(2),rackDeg:+(s.currentSteerAngle*DEG).toFixed(2),
          yawDegS:+(s.dynamicYawRate*DEG).toFixed(2),forceX:p.totalForceX,forceZ:p.totalForceZ,
          yawMoment:p.totalYawMomentNm,breakaway:p.breakawayAuthority,recovery:p.recoveryAuthority,wheels});
      }
    }
    console.log('JTURN_EXIT_PROBE '+JSON.stringify({id,frameRate,mode,driveStartedAt,first90,first150,firstBodyForward,firstAlignedForward,peakHeading,peakSlip,samples}));
  }
}


// R7d isolates the recovered forward exit from differences in initiation.
// Starting at an exactly equivalent negative-speed/forward-motion state,
// the actual runtime must propel forward past its reverse speed cap.
for(const id of ids)for(const frameRate of [60,120,280]){
  const sim=buildRuntime(id,{initialSpeed:-9,initialState:{heading:Math.PI,velocityHeading:0},
    surface:'asphalt-dry',profileContacts:true,steer:()=>0,handbrake:()=>false,accelerate:()=>true,drive:()=>.8});
  let maxAccel=0;
  for(let i=0;i<frameRate*2;i++){
    const s=sim.step(1/frameRate);
    assert.ok(s.speed>0,'recovered forward travel retained reverse representation '+id);
    assert.ok(bodyRelativeLongitudinalSpeed(s)>0,'rebase reversed physical travel '+id);
    assert.ok(s.absZ<0,'rebase reversed world displacement '+id);
    maxAccel=Math.max(maxAccel,Math.abs(s.longitudinalAccel));
    assert.ok(Math.abs(s.longitudinalAccel)<30,'representation rebase created acceleration impulse '+id);
  }
  const reverseCap=Number(sim.VEHICLE.reverseTopSpeedKmh)||36;
  assert.ok(sim.state.speed*3.6>reverseCap+1,'forward exit remained reverse-capped '+id);
  console.log('FORWARD_EXIT_REBASE_PROBE '+JSON.stringify({id,frameRate,speedKmh:sim.state.speed*3.6,maxAccel,reverseCap}));
}


// R7f: replay the R7e comparison using the production CG geometry path.
// Both physical inputs now resolve to the same axle coordinates; render
// anchors still own support and road-surface sampling.
// The actual render-probe anchors are from vehicle-visuals.js, NOT CG-relative
// axle coordinates. Compare to the existing authored chassis profile, not an
// invented J-turn torque or reduced tire grip.
for(const id of ids)for(const frameRate of [60,120,280])for(const sign of [-1,1]){
  for(const mode of ['reverse-coast','forward-control']){
    const results=[];
    for(const geometry of ['render','profile']){
      const reverse=mode==='reverse-coast';
      const scenario={
        initialSpeed:(reverse?-1:1)*36/3.6,surface:'asphalt-dry',
        profileContacts:false,actualRenderContacts:geometry==='render',cgParityContacts:geometry==='profile',
        steer:t=>t>=.25&&t<1.65?sign:0,
        handbrake:()=>false,accelerate:()=>false
      };
      const sim=buildRuntime(id,scenario);
      const initial=sim.state;
      const startHeading=initial.heading;
      let peakRotation=0,peakYaw=0,peakSlip=0,first90=null,first150=null,
        firstForwardAligned=null,peakFrontMoment=0,peakRearMoment=0;
      const samples=[];
      let verifiedGeometryFrames=0;
      for(let i=0;i<frameRate*3;i++){
        const s=sim.step(1/frameRate);
        const heading=Math.abs(s.heading-startHeading)*DEG;
        const slip=travelAxisSideslip(s)*DEG;
        const body=bodyRelativeLongitudinalSpeed(s);
        const diag=sim.diagnostics();
        // At 280 Hz the first rendered frames can precede the first 120 Hz
        // tire substep. Only an initial empty result is valid; once initialized
        // require four physical wheels and CG geometry on every frame.
        if(!verifiedGeometryFrames&&!(diag.wheels||[]).length){
          assert.equal(diag.steps,0);
          assert.ok(sim.time<1/120+1e-9,'solver did not initialize on time');
        }else{
          assert.equal(diag.contactGeometry,'profile-cg');
          assert.equal(diag.wheels.length,4);
          for(const w of diag.wheels){
            const a=sim.VEHICLE.axles[w.axleIndex];
            assert.ok(Math.abs(w.localZ-a.positionM)<1e-12);
            assert.ok(Math.abs(w.localX-(w.side==='left'?-1:1)*a.trackWidth*.5)<1e-12);
          }
          verifiedGeometryFrames++;
        }
        const front=(diag.wheels||[]).filter(w=>w.front);
        const rear=(diag.wheels||[]).filter(w=>!w.front);
        const mf=front.reduce((sum,w)=>sum+w.yawMomentNm,0);
        const mr=rear.reduce((sum,w)=>sum+w.yawMomentNm,0);
        assert.ok([heading,slip,body,mf,mr,s.dynamicYawRate].every(Number.isFinite));
        peakRotation=Math.max(peakRotation,heading);peakYaw=Math.max(peakYaw,Math.abs(s.dynamicYawRate)*DEG);
        peakSlip=Math.max(peakSlip,slip);peakFrontMoment=Math.max(peakFrontMoment,Math.abs(mf));
        peakRearMoment=Math.max(peakRearMoment,Math.abs(mr));
        if(first90===null&&heading>=90)first90=sim.time;
        if(first150===null&&heading>=150)first150=sim.time;
        if(firstForwardAligned===null&&body>1&&slip<12)firstForwardAligned=sim.time;
        if(i%Math.max(1,Math.round(frameRate*.125))===0){
          samples.push({t:+sim.time.toFixed(3),heading:+heading.toFixed(2),
            slip:+slip.toFixed(2),bodyKmh:+(body*3.6).toFixed(2),
            yaw:+(s.dynamicYawRate*DEG).toFixed(2),
            rack:+(s.currentSteerAngle*DEG).toFixed(2),
            frontMoment:+mf.toFixed(1),rearMoment:+mr.toFixed(1),
            frontAngles:front.map(w=>+(w.steerAngle*DEG).toFixed(2)),
            frontZ:front.map(w=>w.localZ),rearZ:rear.map(w=>w.localZ)});
        }
      }
      assert.ok(verifiedGeometryFrames>=frameRate*3-3,'missing geometry verification frames');
      results.push({geometry,peakRotation,peakYaw,peakSlip,first90,first150,firstForwardAligned,
        peakFrontMoment,peakRearMoment,verifiedGeometryFrames,finalBodyKmh:bodyRelativeLongitudinalSpeed(sim.state)*3.6,samples});
    }
    const [render,profile]=results;
    for(const field of ['peakRotation','peakYaw','peakSlip','finalBodyKmh']){
      assert.ok(Math.abs(render[field]-profile[field])<1e-6,
        `CG geometry parity ${id} ${frameRate} ${sign} ${mode} ${field}: ${render[field]} vs ${profile[field]}`);
    }
    if(mode==='reverse-coast'){
      assert.ok(render.first150!==null&&render.firstForwardAligned!==null,
        'R7e demonstrated reverse-to-forward recovery must remain reproducible '+id);
    }else{
      assert.ok(render.peakSlip<6,'ordinary forward control developed excessive sideslip '+id);
    }
    console.log('CG_GEOMETRY_RUNTIME_PROBE '+JSON.stringify({id,frameRate,sign,mode,results}));
  }
}


// R8a: handbrake initiation, not a requested spin angle. Compare identical
// steering inputs with and without a finite rear brake pulse, including straight
// braking. Capture the lock delay, actual contact-patch moment and actual yaw
// response; do not assume a held button means the tires have locked.
for(const id of ids)for(const frameRate of [60,120,280]){
  for(const kmh of [36,60])for(const sign of [-1,1]){
    const rows=[];
    for(const pulse of [0,.20,.45,.80]){
      const engage=.35,release=engage+pulse;
      const sim=buildRuntime(id,{initialSpeed:kmh/3.6,surface:'asphalt-dry',
        actualRenderContacts:true,steer:t=>t>=.25&&t<1.3?sign:0,
        handbrake:t=>pulse>0&&t>=engage&&t<release,accelerate:()=>false});
      let firstRearLock=null,firstBothRearLocked=null,firstSlip10=null,firstSlip20=null;
      let previousYaw=0,peakSlip=0,peakYaw=0,peakAuthority=0,lockedDuration=0;
      let atRelease=null;const samples=[];
      for(let i=0;i<frameRate*2.5;i++){
        const dt=1/frameRate,s=sim.step(dt),t=sim.time;
        const p=sim.diagnostics(),w=p.wheels||[],rear=w.filter(x=>!x.front&&x.normalLoadN>1);
        const locked=rear.filter(x=>x.locked).length;
        const slip=travelAxisSideslip(s)*DEG;
        const yawAccel=(s.dynamicYawRate-previousYaw)/dt;
        previousYaw=s.dynamicYawRate;
        assert.ok([slip,yawAccel,s.speed,s.heading].every(Number.isFinite));
        // R8b: observed nonzero rear commands must have equal magnitude
        // even under asymmetric instantaneous wheel loading. Front never
        // receives parking-brake torque. Diagnostic time can lag input by
        // one fixed step, so inspect the actual reported command.
        assert.ok(w.filter(x=>x.front).every(x=>Math.abs(x.handbrakeTorqueNm||0)<1e-8));
        const commanded=rear.filter(x=>Math.abs(x.handbrakeTorqueNm||0)>1e-8);
        if(commanded.length===2){
          assert.ok(Math.abs(Math.abs(commanded[0].handbrakeTorqueNm)-Math.abs(commanded[1].handbrakeTorqueNm))<1e-8,
            'mechanical rear brake torque tracks instantaneous load '+id);
        }
        if(pulse===0)assert.ok(w.every(x=>Math.abs(x.handbrakeTorqueNm||0)<1e-8));
        if(t>=engage&&t<release){
          if(firstRearLock===null&&locked>0)firstRearLock=t-engage;
          if(firstBothRearLocked===null&&rear.length===2&&locked===2)firstBothRearLocked=t-engage;
          if(locked>0)lockedDuration+=dt;
          peakAuthority=Math.max(peakAuthority,p.breakawayAuthority||0);
        }
        if(t>=engage&&firstSlip10===null&&slip>=10)firstSlip10=t-engage;
        if(t>=engage&&firstSlip20===null&&slip>=20)firstSlip20=t-engage;
        peakSlip=Math.max(peakSlip,slip);peakYaw=Math.max(peakYaw,Math.abs(s.dynamicYawRate)*DEG);
        if(atRelease===null&&t>=release)atRelease={slip,yaw:s.dynamicYawRate*DEG,speedKmh:s.speed*3.6};
        if(t>=.25&&t<=1.5&&i%Math.max(1,Math.round(frameRate*.05))===0){
          samples.push({t:+t.toFixed(3),bodyKmh:+(bodyRelativeLongitudinalSpeed(s)*3.6).toFixed(2),
            slip:+slip.toFixed(2),rack:+(s.currentSteerAngle*DEG).toFixed(2),
            yaw:+(s.dynamicYawRate*DEG).toFixed(2),actualYawAccel:+(yawAccel*DEG).toFixed(2),
            physicalYawAccel:+((p.predictedYawAccel||0)*DEG).toFixed(2),
            authority:p.breakawayAuthority||0,recovery:p.recoveryAuthority||0,
            frontMoment:w.filter(x=>x.front).reduce((v,x)=>v+x.yawMomentNm,0),
            rearMoment:rear.reduce((v,x)=>v+x.yawMomentNm,0),
            wheels:w.map(x=>({front:x.front,side:x.side,locked:x.locked,omega:x.wheelOmega,
              load:x.normalLoadN,handbrakeTorque:x.handbrakeTorqueNm,patchLong:x.longitudinalSpeed,patchLat:x.lateralSpeed,
              slipAngle:x.slipAngle,slipRatio:x.slipRatio,util:x.utilization,
              fx:x.fxWheel,fy:x.fyWheel,moment:x.yawMomentNm}))});
        }
      }
      if(pulse===.45&&kmh===60&&frameRate===120){
        assert.ok(firstRearLock!==null&&firstRearLock<=.30,
          'R8b first rear lock exceeds .30 s at 60 km/h '+id+' '+sign+' '+firstRearLock);
      }
      rows.push({pulse,firstRearLock,firstBothRearLocked,firstSlip10,firstSlip20,lockedDuration,
        peakSlip,peakYaw,peakAuthority,atRelease,samples});
    }
    console.log('HANDBRAKE_INIT_PROBE '+JSON.stringify({id,frameRate,kmh,sign,rows}));
  }
}
// Straight handbrake must not create an intentional rotation.
for(const id of ids)for(const frameRate of [60,120,280]){
  const sim=buildRuntime(id,{initialSpeed:60/3.6,surface:'asphalt-dry',actualRenderContacts:true,
    steer:()=>0,handbrake:t=>t>=.35&&t<1.15,accelerate:()=>false});
  let peakYaw=0,peakSlip=0,locked=false;
  for(let i=0;i<frameRate*2;i++){
    const s=sim.step(1/frameRate);
    peakYaw=Math.max(peakYaw,Math.abs(s.dynamicYawRate)*DEG);
    peakSlip=Math.max(peakSlip,travelAxisSideslip(s)*DEG);
    locked||=(sim.diagnostics().wheels||[]).some(w=>!w.front&&w.locked);
  }
  assert.ok(peakYaw<.1&&peakSlip<.1,'straight handbrake produced yaw '+id);
  console.log('HANDBRAKE_STRAIGHT_PROBE '+JSON.stringify({id,frameRate,peakYaw,peakSlip,locked}));
}
