// World Drive V21.27 — surface friction foundation.
//
// Surface grip is intentionally separated from tire grip. Values here are
// calibration multipliers relative to clean dry asphalt; tire-model.js owns the
// tire's own peak/sliding friction and load sensitivity.

const PROFILES={
  'asphalt-dry':{
    id:'asphalt-dry',
    label:'Asphalte sec',
    peakScale:1.00,
    slideScale:1.00,
    rollingResistanceScale:1.00
  },
  'asphalt-poor':{
    id:'asphalt-poor',
    label:'Asphalte usé / contaminé',
    peakScale:.86,
    slideScale:.84,
    rollingResistanceScale:1.08
  },
  'asphalt-wet':{
    id:'asphalt-wet',
    label:'Asphalte mouillé',
    peakScale:.72,
    slideScale:.70,
    rollingResistanceScale:1.03
  },
  gravel:{
    id:'gravel',
    label:'Gravier',
    peakScale:.58,
    slideScale:.62,
    rollingResistanceScale:1.55
  },
  dirt:{
    id:'dirt',
    label:'Terre',
    peakScale:.48,
    slideScale:.54,
    rollingResistanceScale:1.75
  },
  grass:{
    id:'grass',
    label:'Herbe',
    peakScale:.38,
    slideScale:.44,
    rollingResistanceScale:1.95
  }
};

export const SURFACE_FRICTION_PROFILES=Object.freeze(
  Object.fromEntries(
    Object.entries(PROFILES).map(([id,profile])=>[
      id,
      Object.freeze({...profile})
    ])
  )
);

export function surfaceFrictionProfile(id='asphalt-dry'){
  return SURFACE_FRICTION_PROFILES[id]||SURFACE_FRICTION_PROFILES['asphalt-dry'];
}

export function surfaceFrictionScales(id='asphalt-dry'){
  const profile=surfaceFrictionProfile(id);
  return {
    peak:profile.peakScale,
    slide:profile.slideScale,
    rollingResistance:profile.rollingResistanceScale
  };
}


// R5s: road metadata describes material, not weather. Unknown tags retain
// the legacy dry-asphalt fallback; do not infer wetness from imagery.
export function roadSurfaceIdForTag(tag){
  const key=String(tag??'').trim().toLowerCase();
  if(Object.hasOwn(SURFACE_FRICTION_PROFILES,key))return key;
  if(key==='compacted'||key==='fine_gravel'||key.includes('gravel')||key==='pebblestone')return 'gravel';
  if(['unpaved','ground','earth','mud','sand'].includes(key))return 'dirt';
  if(['cobblestone','sett','paving_stones','unhewn_cobblestone'].includes(key))return 'asphalt-poor';
  return 'asphalt-dry';
}

export function contactSurfaceId(contact,roadSurface='asphalt-dry',override){
  return roadSurfaceIdForTag(override??contact?.surfaceId??roadSurface);
}

// Local road tangent approximation; no additional terrain/route queries.
// An unclassified shoulder uses dirt provisionally, not inferred gravel.
export function wheelSurfaceIdsForRoad({
  contacts=[],roadFrame,roadHalfWidth,roadSurface='asphalt-dry',
  absX=0,absZ=0,heading=0
}={}){
  const w=Number(roadHalfWidth);
  const px=Number(roadFrame?.px),pz=Number(roadFrame?.pz),angle=Number(roadFrame?.angle);
  if(!Number.isFinite(w)||w<=0||!Number.isFinite(px)||!Number.isFinite(pz)||!Number.isFinite(angle))return null;
  const lateral=(absX-px)*Math.cos(angle)-(absZ-pz)*Math.sin(angle);
  const relative=heading-angle,c=Math.cos(relative),s=Math.sin(relative);
  return contacts.map(contact=>{
    if(contact?.surfaceId)return contactSurfaceId(contact,roadSurface);
    const wheelLateral=lateral+(Number(contact?.localX)||0)*c+(Number(contact?.localZ)||0)*s;
    return Math.abs(wheelLateral)<=w?roadSurface:'dirt';
  });
}


// R5s2: aggregate kinematic budgets use the same material catalog as the
// physical tires. This is a static-load-weighted estimate, not a second
// tire solver. No multiplication by a separate OSM surface coefficient.
export function aggregateRoadFriction({vehicle={},contacts=[],wheelSurfaceIds=null,roadSurface='asphalt-dry'}={}){
  const fallback=surfaceFrictionProfile(roadSurfaceIdForTag(roadSurface));
  const axles=Array.isArray(vehicle.axles)?vehicle.axles:[];
  const counts=[];
  for(const contact of contacts){
    const index=Number.isInteger(contact?.axleIndex)?contact.axleIndex:(contact?.front?0:1);
    counts[index]=(counts[index]||0)+1;
  }
  let peak=0,slide=0,rolling=0,total=0;
  for(let i=0;i<contacts.length;i++){
    const contact=contacts[i];
    if(contact?.contact===false)continue;
    const index=Number.isInteger(contact?.axleIndex)?contact.axleIndex:(contact?.front?0:1);
    const raw=Number(axles[index]?.staticLoadFraction);
    const share=Number.isFinite(raw)&&raw>=0?raw:1/Math.max(1,counts.filter(Boolean).length);
    const support=Number(contact?.contactFactor??1);
    const weight=share/Math.max(1,counts[index]||1)*Math.max(0,Math.min(1,Number.isFinite(support)?support:1));
    if(weight<=0)continue;
    const p=surfaceFrictionProfile(contactSurfaceId(contact,roadSurface,wheelSurfaceIds?.[i]));
    total+=weight;peak+=weight*p.peakScale;slide+=weight*p.slideScale;rolling+=weight*p.rollingResistanceScale;
  }
  if(total<=1e-8)return {peak:fallback.peakScale,slide:fallback.slideScale,rolling:fallback.rollingResistanceScale};
  return {peak:peak/total,slide:slide/total,rolling:rolling/total};
}
