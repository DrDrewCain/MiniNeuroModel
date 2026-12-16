export const SENSE_NEIGHBOURS=8,SENSE_RADIUS_M=20,SENSE_RAY_M=10,SENSE_RAYS=8;
const RAY_STEP_M=.5,AHEAD_M=[2,5,10,20],CROSSING_REACH_M=60,NO_CROSSING_M=99,SIGNAL_LOOK_S=90,SIGNAL_STEP_S=.5,TOP_SPEED_M_S=30;
const KIND=Object.freeze({none:0,person:1,car:2,machine:3});

export const SENSE_FIELDS=Object.freeze(["t","speed","accel","heading","turn","charge","load","stage","pace",
  "goal_f","goal_s","goal_left",
  ...AHEAD_M.flatMap(m=>["ahead"+m+"_f","ahead"+m+"_s"]),
  "crossing_m","crossing_signal","crossing_open","crossing_change",
  ...Array.from({length:SENSE_RAYS},(_,k)=>"free_"+k),
  "people_near","cars_near","machines_near",
  ...Array.from({length:SENSE_NEIGHBOURS},(_,k)=>["n"+k+"_kind","n"+k+"_f","n"+k+"_s","n"+k+"_vf","n"+k+"_vs"]).flat()]);

export const SENSE_PRIVILEGED=Object.freeze(["crossing_change"]);

export const WEATHER_FIELDS=Object.freeze(["t","temperature","windSpeed","windGust","rain","snow","visibility","daylight","wet","snowCover"]);

const round=value=>Number.isFinite(value)?Math.round(value*1000)/1000:0;

function wrap(angle){
  return Math.atan2(Math.sin(angle),Math.cos(angle));
}

function frameOf(pose,scale){
  const c=Math.cos(pose.yaw),s=Math.sin(pose.yaw);
  return {
    point:(x,z)=>{const dx=(x-pose.x)/scale,dz=(z-pose.z)/scale;return [dx*c+dz*s,-dx*s+dz*c];},
    vector:(vx,vz)=>[(vx*c+vz*s)/scale,(-vx*s+vz*c)/scale]
  };
}

function cumulative(points){
  const out=[0];
  for(let i=1;i<points.length;i++)out.push(out[i-1]+Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]));
  return out;
}

function pointOn(points,cum,s){
  const end=cum[cum.length-1],at=Math.max(0,Math.min(end,s));
  let i=1;
  while(i<cum.length-1&&cum[i]<at)i++;
  const span=cum[i]-cum[i-1],t=span>0?(at-cum[i-1])/span:1;
  return [points[i-1][0]+(points[i][0]-points[i-1][0])*t,points[i-1][1]+(points[i][1]-points[i-1][1])*t];
}

function goalOf(vehicle,stage,stages){
  const order=vehicle.order;
  if(order)return stage===stages.toPickup&&order.pickup?order.pickup:order.stop;
  return vehicle.state==="back"?vehicle.dock.bay:null;
}

function freeDistance(obstacles,pose,bearing,scale){
  const c=Math.cos(bearing),s=Math.sin(bearing);
  for(let m=RAY_STEP_M;m<=SENSE_RAY_M+1e-9;m+=RAY_STEP_M){
    const x=pose.x+c*m*scale,z=pose.z+s*m*scale;
    if(obstacles.solid(x,z)||obstacles.wet(x,z))return m-RAY_STEP_M;
  }
  return SENSE_RAY_M;
}

function inSight(obstacles,from,to,scale){
  const metres=Math.hypot(to.x-from.x,to.z-from.z)/scale,steps=Math.floor(metres/RAY_STEP_M);
  for(let k=1;k<steps;k++){
    const t=k/steps,x=from.x+(to.x-from.x)*t,z=from.z+(to.z-from.z)*t;
    if(obstacles.solid(x,z))return false;
  }
  return true;
}

function signalChange(life,node,clock,point){
  const now=life.mayCross(node,clock,0,point);
  for(let t=SIGNAL_STEP_S;t<=SIGNAL_LOOK_S;t+=SIGNAL_STEP_S)if(life.mayCross(node,clock+t,0,point)!==now)return t;
  return SIGNAL_LOOK_S;
}

function crossingAhead(life,route,along,clock,scale){
  const hold=route?.holds?.find(h=>h.s>=along-1e-9);
  const metres=hold?(hold.s-along)/scale:Infinity;
  if(!hold||metres>CROSSING_REACH_M)return [NO_CROSSING_M,0,0,0];
  const crossing=life.crossings.get(hold.node),point=crossing?null:{x:route.points[0][0],z:route.points[0][1]};
  const signal=crossing?.signal?1:0;
  return [metres,signal,life.mayCross(hold.node,clock,0,point)?1:0,signal?signalChange(life,hold.node,clock,point):0];
}

function routeFacts(vehicle,cache,frame,scale){
  const route=vehicle.route;
  if(!route||vehicle.state==="docked"||route.points.length<2)return {left:0,ahead:AHEAD_M.flatMap(()=>[0,0])};
  if(!cache.has(route))cache.set(route,cumulative(route.points));
  const cum=cache.get(route),along=vehicle.along;
  return {left:(cum[cum.length-1]-along)/scale,ahead:AHEAD_M.flatMap(m=>frame.point(...pointOn(route.points,cum,along+m*scale)))};
}

export function createSensor({fleet,life,obstacles,scale,stages}){
  const last=new Map(),speeds=new Map(),cumulatives=new WeakMap();
  let visible=new Set(),seenBefore=new Set();
  let lastClock=null;
  const velocityOf=(body,pose,dt)=>{
    const before=last.get(body);
    if(!before||!(dt>0)||!seenBefore.has(body))return [0,0];
    const vx=(pose.x-before.x)/dt,vz=(pose.z-before.z)/dt;
    return Math.hypot(vx,vz)/scale>TOP_SPEED_M_S?[0,0]:[vx,vz];
  };
  const bodies=()=>[
    ...life.walkers.filter(w=>w.way).map(w=>({body:w,kind:KIND.person,pose:w.pose})),
    ...life.cars.filter(c=>c.way).map(c=>({body:c,kind:KIND.car,pose:c.pose})),
    ...fleet.vehicles.map(v=>({body:v,kind:KIND.machine,pose:v.pose()}))];
  return {
    sense(vehicle,stage,clock){
      const dt=lastClock===null?0:clock-lastClock,pose=vehicle.pose(),frame=frameOf(pose,scale);
      const before=last.get(vehicle);
      const speed=before&&dt>0?Math.hypot(pose.x-before.x,pose.z-before.z)/scale/dt:0;
      const turn=before&&dt>0?wrap(pose.yaw-before.yaw)/dt:0;
      const accel=dt>0?(speed-(speeds.get(vehicle)??0))/dt:0;
      speeds.set(vehicle,speed);
      const goal=goalOf(vehicle,stage,stages),goalAt=goal?frame.point(goal.x,goal.z):[0,0];
      const facts=routeFacts(vehicle,cumulatives,frame,scale);
      const crossing=vehicle.state==="docked"?[NO_CROSSING_M,0,0,0]:crossingAhead(life,vehicle.route,vehicle.along,clock,scale);
      const rays=Array.from({length:SENSE_RAYS},(_,k)=>freeDistance(obstacles,pose,pose.yaw+k*2*Math.PI/SENSE_RAYS,scale));
      const near=bodies().filter(b=>b.body!==vehicle).map(b=>{
        const [f,s]=frame.point(b.pose.x,b.pose.z);
        return {...b,f,s,d:Math.hypot(f,s)};
      }).filter(b=>b.d<=SENSE_RADIUS_M&&(b.kind===KIND.machine||inSight(obstacles,pose,b.pose,scale))).sort((a,b)=>a.d-b.d||a.kind-b.kind||a.f-b.f);
      for(const b of near)visible.add(b.body);
      const count=kind=>near.filter(b=>b.kind===kind).length;
      const slots=Array.from({length:SENSE_NEIGHBOURS},(_,k)=>{
        const b=near[k];
        if(!b)return [KIND.none,0,0,0,0];
        return [b.kind,b.f,b.s,...frame.vector(...velocityOf(b.body,b.pose,dt))];
      }).flat();
      const load=stage===stages.toDrop||stage===stages.atDrop?vehicle.order?.payload??0:0;
      return [clock,speed,accel,pose.yaw,turn,vehicle.charge,load,stage,vehicle.pace??1,...goalAt,facts.left,...facts.ahead,...crossing,...rays,
        count(KIND.person),count(KIND.car),count(KIND.machine),...slots].map(round);
    },
    remember(clock){
      for(const {body,pose} of bodies())last.set(body,{x:pose.x,z:pose.z,yaw:pose.yaw});
      seenBefore=visible;visible=new Set(fleet.vehicles);
      lastClock=clock;
    }
  };
}

export function weatherRow(clock,air){
  return [clock,air.temperature,air.windSpeed,air.windGust,air.rain,air.snow,air.visibility,air.daylight,air.wet,air.snowCover].map(round);
}
