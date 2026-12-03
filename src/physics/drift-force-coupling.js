// Grip R7 — promote the V21.27 per-wheel tire forces during real drift.
// The bicycle model remains useful in the small-slip linear region, but once
// chassis sideslip grows the actual tire force vector must decide how momentum
// and yaw evolve. This is especially important under countersteer.

function finite(value,fallback=0){
  const n=Number(value);
  return Number.isFinite(n)?n:fallback;
}

function clamp01(value){
  return Math.max(0,Math.min(1,finite(value,0)));
}

function smoothstep01(value){
  const t=clamp01(value);
  return t*t*(3-2*t);
}

export function driftForceSideslipGate(sideslipRad=0){
  const beta=Math.abs(finite(sideslipRad,0));
  // Grip R12 — ordinary high-speed cornering may legitimately reach the tire's
  // peak slip angle (roughly 5.5-9.5 degrees across the fleet) without becoming
  // a chassis drift. R11 started this gate near 4 degrees, so lower-grip cars
  // could switch to the force-dominated trajectory path while still in normal
  // cornering and then travel visibly "crabbed" relative to the body. Keep the
  // drift gate closed through the normal tire-peak region; open it progressively
  // from ~8 degrees and make it fully authoritative around ~16 degrees.
  return smoothstep01((beta-.14)/.14);
}

export function driftTireForceAuthority({sideslipRad=0,forceCoupledSlide=0}={}){
  const beta=Math.abs(finite(sideslipRad,0));

  // A bicycle model is a small-slip approximation. Grip R12 deliberately waits
  // until chassis sideslip is beyond the fleet's ordinary peak-slip region before
  // handing authority to the drift solver. By ~25 degrees the per-wheel tire
  // force path is fully authoritative, preserving R7 countersteer and J-turns.
  const sideslipAuthority=smoothstep01((beta-.14)/.30);
  const saturationAuthority=
    smoothstep01((finite(forceCoupledSlide,0)-.08)/.58)*
    .82*
    driftForceSideslipGate(beta);
  return Math.max(sideslipAuthority,saturationAuthority);
}

export function tireForceTrajectoryYawRate({bodyVx=0,bodyVz=0,accelX=0,accelZ=0}={}){
  const vx=finite(bodyVx,0);
  const vz=finite(bodyVz,0);
  const ax=finite(accelX,0);
  const az=finite(accelZ,0);
  const speed2=vx*vx+vz*vz;
  if(speed2<2.25)return 0;

  // d(atan2(vx,vz))/dt. Because a rigid rotation of coordinates preserves this
  // cross product, body-frame tire forces can bend the world momentum heading
  // directly without a synthetic steering-direction assumption.
  return (vz*ax-vx*az)/speed2;
}

export function blendDriftForce(legacyValue=0,physicalValue=0,authority=0){
  const t=clamp01(authority);
  return finite(legacyValue,0)+(finite(physicalValue,0)-finite(legacyValue,0))*t;
}


// Issue 16 R5a — early handoff requires measured contact-patch breakaway,
// rather than waiting for the chassis to already be sideways. This is a
// blend weight, never a synthetic yaw impulse. The road-car pilot excludes
// service braking (existing ABS/no-ABS contract), unsupported axles and
// ordinary forward front-dominated understeer.
export function measuredBreakawayAuthority({
  wheels=[],peakSlipAngleRad=.12,speedAbs=0,bodyLongitudinalSpeed=0,
  steerAngle=0,handbrake=false,airborne=false,onPavement=true,
  serviceBrake=false,enabled=true
}={}){
  if(!enabled||airborne||!onPavement||serviceBrake)return 0;
  const speedGate=smoothstep01((Math.abs(finite(speedAbs))-3.5)/3);
  const steerGate=smoothstep01((Math.abs(finite(steerAngle))-.08)/.20);
  if(speedGate<=0||steerGate<=0)return 0;
  const peak=Math.max(.025,finite(peakSlipAngleRad,.12));
  let frontLoad=0,rearLoad=0,frontBreak=0,rearBreak=0,rearLock=0,frontLateral=0;
  for(const wheel of wheels){
    const load=Math.max(0,finite(wheel?.normalLoadN));
    if(load<=1)continue;
    const angle=Math.abs(finite(wheel.slipAngle))/peak;
    const lateral=smoothstep01((angle-.55)/.65);
    const saturation=smoothstep01((finite(wheel.utilization)-.85)/.65);
    const slip=lateral*saturation;
    if(wheel.front){
      frontLoad+=load;frontBreak+=load*slip;frontLateral+=load*lateral;
    }else{
      rearLoad+=load;rearBreak+=load*slip;
      rearLock+=load*(wheel.locked?1:0);
    }
  }
  if(frontLoad<=1||rearLoad<=1)return 0;
  frontBreak/=frontLoad;rearBreak/=rearLoad;
  rearLock/=rearLoad;frontLateral/=frontLoad;
  // Rear-first lateral saturation can create oversteer; forward front-only
  // saturation must not be reinterpreted as a request to spin.
  const rearFirst=smoothstep01((rearBreak-frontBreak-.08)/.55);
  // Reverse front axle saturation is a different stability geometry. Permit
  // physical force authority at the onset, not only above a preset J-turn
  // velocity or a pre-existing large body sideslip.
  const reverse=smoothstep01((-finite(bodyLongitudinalSpeed)-3.5)/2.5)*frontBreak;
  // Measured rear lock with lateral front demand, not a button-edge shortcut.
  const locked=handbrake?rearLock*frontLateral:0;
  return clamp01(speedGate*steerGate*Math.max(rearFirst,reverse,locked));
}


// R5b2a: retain physical authority during genuine recovery, not another
// initiation mechanism. A recent large slide is required, as are a measured
// stabilizing yaw moment and a measured closing velocity-axis angle.
// No extra corrective torque or steering assistance.
export function advanceDriftRecoveryAuthority({
  previous=0,dt=0,heading=0,velocityHeading=0,speedAbs=0,yawRate=0,
  physicalYawAccel=0,physicalTrajectoryYawRate=0,wheels=[],
  airborne=false,onPavement=true,handbrake=false,serviceBrake=false,enabled=true
}={}){
  if(!enabled||airborne||!onPavement||serviceBrake||Math.abs(finite(speedAbs))<1.25)
    return {memory:0,authority:0};
  let front=false,rear=false;
  for(const w of wheels){
    if(finite(w?.normalLoadN)<=1)continue;
    if(w.front)front=true;else rear=true;
  }
  if(!front||!rear)return {memory:0,authority:0};
  const delta=finite(velocityHeading)-finite(heading);
  const beta=.5*Math.atan2(Math.sin(2*delta),Math.cos(2*delta));
  const slip=Math.abs(beta);
  const step=Math.max(0,finite(dt));
  const memory=slip>=.30?1:clamp01(previous)*Math.exp(-step/.30);
  // The travel-axis representation changes branch at 90 degrees. Do not
  // interpret that branch crossing as grip recovery.
  if(handbrake||slip<.035||slip>=1.35)return {memory:slip<.035?0:memory,authority:0};
  const yaw=finite(yawRate),moment=finite(physicalYawAccel);
  const curvature=finite(physicalTrajectoryYawRate);
  const closing=-Math.sign(beta)*(curvature-yaw);
  const restoring=smoothstep01((-Math.sign(yaw)*moment-.05)/.55);
  const converging=smoothstep01((closing-.02)/.25);
  const residual=smoothstep01((slip-.035)/.105);
  return {memory,authority:clamp01(memory*restoring*converging*residual)};
}
