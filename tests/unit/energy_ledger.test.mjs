import test from "node:test";
import assert from "node:assert/strict";
import {createEnergy,flightPower,airDensity,quad,batteryFactor,BATTERY_COLD,CHARGING,FLIGHT_LIMITS,ASSUMPTIONS,chargeRate,policy} from "../../scripts/energy.js";

const close=(actual,expected,tolerance,label)=>assert.ok(Math.abs(actual-expected)<=tolerance,label+": "+actual+" is not within "+tolerance+" of "+expected);
const pack=quad.batteryWh*3600;
const calm={temperature:15,windSpeed:0,windGust:0,windToward:[1,0]};
const breezy={temperature:5,windSpeed:6,windGust:10,windToward:[.8,.6]};

function world(scale,{chargers=[{supply:"mains",x:-200,z:0}],buildings=[[400,100,60,60,60]]}={}){
  const u=m=>m*scale;
  const site={kind:"test",seed:"ledger",city:{scale},chargers:chargers.map((c,k)=>({id:"C"+(k+1),supply:c.supply,x:u(c.x),z:u(c.z),turn:0,bays:[{x:u(c.x),y:u(1),z:u(c.z)}]}))};
  const height=(x,z)=>buildings.reduce((top,[bx,bz,w,d,h])=>Math.abs(x/scale-bx)<=w/2&&Math.abs(z/scale-bz)<=d/2?Math.max(top,u(h)):top,0);
  return {site,height,safe:()=>true};
}
const point=(scale,x,y,z)=>({x:x*scale,y:y*scale,z:z*scale});

function hold(energy,poses,seconds,options={},dt=.5){
  for(let k=0;k<Math.round(seconds/dt);k++)energy.step(poses,dt,options);
}

function dock(energy,i,start,options={}){
  const pose={...start};
  energy.step([pose],.5,options);
  const leave=energy.request(i,pose);
  Object.assign(pose,leave.bay);
  energy.step([pose],.5,options);
  return pose;
}

test("every public answer is the same at one metre per unit and at four, for the same real situation, apart from the queue allowance, which follows charger models drawn in scene units",()=>{
  const answers=scale=>{
    const energy=createEnergy(world(scale),1,{levels:[80],air:breezy});
    const from=point(scale,0,40,0),path=[point(scale,1000,40,500),point(scale,1500,20,-300)];
    const pose={...from};
    energy.step([pose],.1,{payload:[1.5]});
    for(let k=0;k<100;k++){pose.x+=15*.1*scale;energy.step([pose],.1,{payload:[1.5]});}
    const wind=energy.windAt(0,pose);
    const end=path.at(-1),bay=energy.chargers[0].bays[0];
    return [energy.legCost(from,path[0],{payload:1.2}),energy.pathCost(from,path,{payload:0}),energy.margin(0,from,path,{payload:2})+energy.returnCost(end,{payload:2}),energy.legCost(end,bay,{payload:2}),
      energy.range/scale,energy.whPerKm,energy.charge(0),wind.x,wind.z];
  };
  const one=answers(1),four=answers(.25);
  one.forEach((value,k)=>close(four[k],value,1e-9*Math.max(1,Math.abs(value)),"answer "+k));
});

test("holding still in calm air spends hover power from a 526 Wh pack",()=>{
  const energy=createEnergy(world(.25),1,{levels:[90],air:calm}),pose=point(.25,0,30,0);
  energy.step([pose],.5);
  hold(energy,[pose],60);
  const expected=100*flightPower(quad,{density:airDensity(15,30)})*60/(pack*batteryFactor(15));
  close(90-energy.charge(0),expected,1e-6,"hover for a minute");
  close(100/expected,46.3,.5,"about 46 minutes of hover at 15 C");
});

test("holding still in a steady wind costs level flight at the wind speed, and a descent costs no less than hovering",()=>{
  const energy=createEnergy(world(1),2,{levels:[90,90],air:calm}),poses=[point(1,0,30,0),point(1,50,300,0)];
  energy.step(poses,.5,{wind:[{x:10,z:0},{x:0,z:0}]});
  for(let t=0;t<60;t+=.5){poses[1].y-=4*.5;energy.step(poses,.5,{wind:[{x:10,z:0},{x:0,z:0}]});}
  close(90-energy.charge(0),100*flightPower(quad,{density:airDensity(15,30),airspeed:{x:-10}})*60/(pack*batteryFactor(15)),1e-6,"wind");
  assert.ok(90-energy.charge(1)>=100*flightPower(quad,{density:airDensity(15,60)})*60/(pack*batteryFactor(15))*.999,"a descent earns no credit");
});

test("cold air shrinks the usable pack by the estimated battery factor, marked as an estimate",()=>{
  assert.equal(BATTERY_COLD.estimate,true);
  assert.match(BATTERY_COLD.source,/^ESTIMATE/);
  assert.equal(batteryFactor(25),1);
  close(batteryFactor(-20),.7,1e-12,"datasheet anchor");
  close(batteryFactor(-5),.84,1e-12,"interpolated");
  const spent=temperature=>{
    const energy=createEnergy(world(1),1,{levels:[90],air:{...calm,temperature}}),pose=point(1,0,30,0);
    energy.step([pose],.5);
    hold(energy,[pose],30);
    return 90-energy.charge(0);
  };
  const ratio=spent(-10)/spent(20),power=flightPower(quad,{density:airDensity(-10,30)})/flightPower(quad,{density:airDensity(20,30)});
  close(ratio,power/batteryFactor(-10),1e-9,"cold costs more");
});

test("charging takes the published times: 30 minutes from 20 to 90 percent at 220 V, 40 at 110 V",()=>{
  for(const [supply,minutes] of [["mains",30],["lowMains",40]]){
    const energy=createEnergy(world(1,{chargers:[{supply,x:0,z:0}]}),1,{levels:[20],air:calm});
    const pose=dock(energy,0,point(1,0,1,0));
    let seconds=0;
    while(energy.charge(0)<90){energy.step([pose],1);seconds++;}
    close(seconds/60,minutes,.05,supply+" 20 to 90");
  }
  const curve=CHARGING.mains,full=70/curve.fast+20/curve.fast+10/curve.slow;
  close(full/60,60,1e-9,"0 to 100 at 220 V");
  assert.equal(policy.fullAt,90);
});

test("a swap cabinet hands over a charged set in 45 seconds and recharges the old one",()=>{
  const energy=createEnergy(world(1,{chargers:[{supply:"swap",x:0,z:0}]}),1,{levels:[25],air:calm});
  const pose=dock(energy,0,point(1,0,1,0));
  hold(energy,[pose],44,{},1);
  close(energy.charge(0),25,1e-9,"still swapping at 44 s");
  hold(energy,[pose],2,{},1);
  assert.equal(energy.charge(0),100);
  const after=energy.snapshot([pose]);
  assert.equal(after.swaps[0],1);
  assert.ok(after.chargers[0].sets.some(level=>level>25&&level<26),"the old set charges in the cabinet");
});

test("a drone short of charge goes to the charger that returns it to work soonest, if it can reach it",()=>{
  const chargers=[{supply:"mains",x:100,z:0},{supply:"swap",x:-1500,z:0}];
  const sooner=createEnergy(world(1,{chargers,buildings:[]}),1,{levels:[30],air:calm});
  assert.equal(sooner.request(0,point(1,0,40,0)).charger,"C2");
  const short=createEnergy(world(1,{chargers,buildings:[]}),1,{levels:[2],air:calm});
  assert.equal(short.request(0,point(1,0,40,0)).charger,"C1");
});

test("a headwind gust the drone cannot beat makes a route unaffordable",()=>{
  const energy=createEnergy(world(1),1,{levels:[100],air:{...calm,windSpeed:20,windGust:30}});
  assert.equal(energy.margin(0,point(1,0,40,0),[point(1,1000,40,0)],{payload:0}),-Infinity);
  assert.equal(energy.returnCost(point(1,1000,40,0),{payload:0}),Infinity);
  assert.equal(energy.legCost(point(1,0,40,0),point(1,0,40,1000),{payload:0}),Infinity,"a cross wind gusting above the top speed cannot be flown");
});

function seeded(seed){
  let s=seed>>>0;
  return ()=>{s=Math.imul(s^s>>>15,1|s)+0x6D2B79F5>>>0;return s/4294967296;};
}

function flyLeg(energy,pose,to,payload,top,dt,scale){
  const level=Math.max(pose.y,to.y,top);
  const step=()=>energy.step([pose],dt,{payload:[payload]});
  while(pose.y<level-1e-9){pose.y=Math.min(level,pose.y+FLIGHT_LIMITS.climb*dt*scale);step();}
  let speed=0;
  for(let guard=0;guard<100000;guard++){
    const dx=to.x-pose.x,dz=to.z-pose.z,left=Math.hypot(dx,dz)/scale;
    if(left<1e-6)break;
    const wind=energy.windAt(0,pose),tx=dx/scale/left,tz=dz/scale/left,along=wind.x*tx+wind.z*tz;
    const reachable=Math.max(0,along+Math.sqrt(Math.max(0,along*along-wind.x*wind.x-wind.z*wind.z+quad.topSpeed**2)));
    const stopping=Math.sqrt(2*FLIGHT_LIMITS.braking*left);
    speed=Math.min(speed+FLIGHT_LIMITS.speedUp*dt,FLIGHT_LIMITS.cruise,reachable,stopping);
    const move=Math.min(left,Math.max(speed,.05)*dt);
    pose.x+=tx*move*scale;pose.z+=tz*move*scale;
    step();
  }
  while(pose.y>to.y+1e-9){pose.y=Math.max(to.y,pose.y-FLIGHT_LIMITS.descent*dt*scale);step();}
}

test("over seeded winds up to the limit, loads up to 2.7 kg and -20 to 40 C, a drone that passes the margin never runs out and never outspends the estimate",()=>{
  const random=seeded(20261215);
  let flown=0,refused=0;
  for(let n=0;n<60;n++){
    const scale=random()<.5?1:.25,speed=12*random(),angle=2*Math.PI*random();
    const air={temperature:-20+60*random(),windSpeed:speed,windGust:speed*(1+.8*random()),windToward:[Math.cos(angle),Math.sin(angle)]};
    const payload=2.7*random(),level=5+95*random();
    const space=world(scale,{chargers:[{supply:"mains",x:0,z:0}],buildings:[[600,0,60,60,80],[-300,500,80,60,50]]});
    const energy=createEnergy(space,1,{levels:[level],air,seed:"property"+n});
    const from=point(scale,-1000+2000*random(),40,-1000+2000*random());
    const path=[point(scale,-1000+2000*random(),30+40*random(),-1000+2000*random())];
    if(random()<.5)path.push(point(scale,-1000+2000*random(),30,-1000+2000*random()));
    if(energy.margin(0,from,path,{payload})<0){refused++;continue;}
    const bay=energy.chargers[0].bays[0],estimate=energy.pathCost(from,path,{payload})+energy.legCost(path.at(-1),bay,{payload});
    const pose={...from};
    energy.step([pose],.1,{payload:[payload]});
    let at=from;
    for(const to of [...path,bay]){
      const top=Math.max(...Array.from({length:401},(_,k)=>space.height(at.x+(to.x-at.x)*k/400,at.z+(to.z-at.z)*k/400)))+FLIGHT_LIMITS.clearance*scale;
      flyLeg(energy,pose,to,payload,top,.1,scale);
      at=to;
    }
    const spent=level-energy.charge(0);
    assert.ok(energy.charge(0)>0,"scenario "+n+" ran out");
    assert.ok(spent<=estimate,"scenario "+n+" spent "+spent.toFixed(2)+" against an estimate of "+estimate.toFixed(2));
    flown++;
  }
  assert.ok(flown>=20&&refused>=5,"flown "+flown+", refused "+refused);
});

test("route prices need the payload: pathCost, legCost and margin fail loudly without it",()=>{
  const energy=createEnergy(world(1),1,{levels:[80],air:calm}),from=point(1,0,40,0),path=[point(1,300,40,0)];
  assert.throws(()=>energy.pathCost(from,path),/payload/);
  assert.throws(()=>energy.margin(0,from,path),/payload/);
  assert.throws(()=>energy.legCost(from,path[0],{}),/payload/);
  assert.ok(Number.isFinite(energy.margin(0,from,path,{payload:0})));
});

test("a drone sent to charge at its reserve is held off work until it has charged past the rotate level, and its margin stays the true margin",()=>{
  const energy=createEnergy(world(1,{chargers:[{supply:"mains",x:0,z:0}],buildings:[]}),1,{levels:[12.1],air:calm});
  const pose=point(1,30,20,0),near=[point(1,60,20,0)];
  energy.step([pose],.5);
  assert.equal(energy.held(0),false);
  const {leave}=energy.due([pose],.25);
  assert.equal(leave[0]?.critical,true);
  assert.equal(energy.held(0),true);
  const margin=energy.margin(0,pose,near,{payload:0});
  close(margin,energy.charge(0)-energy.pathCost(pose,near,{payload:0})-energy.returnCost(near[0],{payload:0})-policy.reserve,1e-12,"true margin while held");
  Object.assign(pose,leave[0].bay);
  energy.step([pose],.5);
  let seconds=0;
  while(energy.charge(0)<policy.rotateAt){assert.equal(energy.held(0),true);energy.step([pose],1);seconds++;}
  assert.equal(energy.held(0),false,"released past "+policy.rotateAt+"% after "+seconds+" s");
  assert.ok(energy.margin(0,pose,near,{payload:0})>0);
});

test("the policy numbers without a published source are marked as assumptions in the data",()=>{
  for(const name of ["swapSets","fullAt","reserve","rotateAt","heldUntil"])assert.match(ASSUMPTIONS[name],/^ASSUMPTION/,name);
});

test("the margin is the charge less the route, the return to the nearest charger and the reserve",()=>{
  const energy=createEnergy(world(1,{chargers:[{supply:"mains",x:-200,z:0},{supply:"mains",x:900,z:0}]}),1,{levels:[70],air:breezy});
  const from=point(1,0,40,0),path=[point(1,500,40,300),point(1,800,30,100)],options={payload:1.1};
  const nearest=energy.chargers[1].bays[0],reach=2.6;
  const spots=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:nearest.x+dx*reach,y:.02,z:nearest.z+dz*reach}));
  const home={...options,headwind:true},hop=Math.max(...spots.map(spot=>energy.legCost(spot,nearest,home)));
  close(energy.returnCost(path.at(-1),options),energy.legCost(path.at(-1),nearest,home)+2*hop,1e-12,"the return counts a wait at a spot and the hop onto the bay, each against the wind");
  close(energy.margin(0,from,path,options),70-energy.pathCost(from,path,options)-energy.returnCost(path.at(-1),options)-policy.reserve,1e-12,"margin");
});

function deckWorld(scale){
  const u=m=>m*scale;
  const site={kind:"test",seed:"deck",city:{scale},chargers:[{id:"C1",supply:"mains",x:0,z:0,turn:0,bays:[-1.3,-.2,.9,2].map(offset=>({x:u(offset),y:u(.61),z:0}))}]};
  return {site,height:()=>0,safe:()=>true};
}

function mover(pose,scale){
  let target=null,speed=0,heading=null,phase="still";
  const go=place=>{target={...place};phase="up";};
  function advance(dt){
    if(!target)return;
    const level=Math.max(target.y,FLIGHT_LIMITS.clearance*scale);
    if(phase==="up"){
      if(speed>0){const brake=Math.min(speed,FLIGHT_LIMITS.braking*dt);pose.x+=heading[0]*(speed-brake/2)*dt*scale;pose.z+=heading[1]*(speed-brake/2)*dt*scale;speed-=brake;return;}
      if(pose.y<level-1e-9){pose.y=Math.min(level,pose.y+FLIGHT_LIMITS.climb*dt*scale);return;}
      phase="across";
    }
    if(phase==="across"){
      const dx=target.x-pose.x,dz=target.z-pose.z,left=Math.hypot(dx,dz)/scale;
      if(left>1e-6){
        heading=[dx/scale/left,dz/scale/left];
        speed=Math.min(speed+FLIGHT_LIMITS.speedUp*dt,FLIGHT_LIMITS.cruise,Math.sqrt(2*FLIGHT_LIMITS.braking*left));
        const move=Math.min(left,Math.max(speed,.05)*dt);
        pose.x+=heading[0]*move*scale;pose.z+=heading[1]*move*scale;
        if(move>=left-1e-9)speed=0;
        return;
      }
      phase="down";
    }
    if(phase==="down"){
      if(pose.y>target.y+1e-9){pose.y=Math.max(target.y,pose.y-FLIGHT_LIMITS.descent*dt*scale);return;}
      phase="still";target=null;speed=0;
    }
  }
  return {go,advance,get idle(){return !target;}};
}

function deckSpots(energy,scale){
  const bays=energy.chargers[0].bays;
  return bays.flatMap(bay=>[1,-1].map(side=>({x:bay.x,y:.02,z:bay.z+side*2.6})));
}

test("a drone sent to charge while the deck is full keeps its reserve through the leg to a waiting spot and the hop onto a bay, as priced",()=>{
  const random=seeded(4242);
  for(let n=0;n<24;n++){
    const scale=n%2?1:.25,speed=11*random(),angle=2*Math.PI*random();
    const air={temperature:-15+40*random(),windSpeed:speed,windGust:speed*(1+.7*random()),windToward:[Math.cos(angle),Math.sin(angle)]};
    const reach=4+120*random(),bearing=2*Math.PI*random(),start=point(scale,reach*Math.cos(bearing),1+30*random(),reach*Math.sin(bearing));
    const threshold=level=>{
      const energy=createEnergy(deckWorld(scale),5,{levels:[95,95,95,95,level],air,seed:"full"+n});
      const poses=[...energy.chargers[0].bays.map(bay=>({x:bay.x,y:bay.y,z:bay.z})),{...start}];
      energy.step(poses,.5);
      energy.chargers[0].bays.forEach((_,i)=>energy.request(i,poses[i]));
      energy.step(poses,.5);
      const leave=energy.due(poses,.5).leave.find(order=>order.index===4);
      return {energy,leave};
    };
    let low=0,high=40;
    for(let k=0;k<40;k++){const mid=(low+high)/2;if(threshold(mid).leave?.critical)low=mid;else high=mid;}
    const {energy,leave}=threshold(low);
    assert.equal(leave.queued,true,"scenario "+n+" found the deck full");
    const options={payload:0,headwind:true},spots=deckSpots(energy,scale);
    const hop=Math.max(...spots.flatMap(spot=>energy.chargers[0].bays.map(bay=>energy.legCost(spot,bay,options))));
    for(const spot of spots){
      const left=low-energy.legCost(start,spot,options)-hop;
      assert.ok(left>=policy.reserve-1e-9,"scenario "+n+": sent at "+low.toFixed(3)+"%, it would dock at "+left.toFixed(3)+"% through the spot at "+spot.x.toFixed(1)+","+spot.z.toFixed(1));
    }
  }
});

test("the return a margin keeps covers the leg to any waiting spot of the nearest charger and the hop onto a bay",()=>{
  const random=seeded(777);
  for(let n=0;n<40;n++){
    const scale=n%2?1:.25,speed=11*random(),angle=2*Math.PI*random();
    const air={temperature:-15+40*random(),windSpeed:speed,windGust:speed*(1+.7*random()),windToward:[Math.cos(angle),Math.sin(angle)]};
    const energy=createEnergy(deckWorld(scale),1,{levels:[90],air,seed:"return"+n}),options={payload:2.7*random(),headwind:true};
    const reach=3+300*random(),bearing=2*Math.PI*random(),end=point(scale,reach*Math.cos(bearing),.02+40*random(),reach*Math.sin(bearing));
    const spots=deckSpots(energy,scale);
    const hop=Math.max(...spots.flatMap(spot=>energy.chargers[0].bays.map(bay=>energy.legCost(spot,bay,options))));
    for(const spot of spots)assert.ok(energy.legCost(end,spot,options)+hop<=energy.returnCost(end,options)+1e-12,"scenario "+n+" spot "+spot.x.toFixed(1)+","+spot.z.toFixed(1));
  }
});

test("over seeded hours at one four-bay deck, calm and in cold wind, no drone goes below the reserve and none is sent to a place another drone holds",()=>{
  const cold={temperature:-5,windSpeed:9,windGust:15,windToward:[.6,.8]};
  let queued=0,critical=0,delivered=0;
  for(const [n,air] of [calm,cold,breezy,cold].entries()){
    const scale=n%2?1:.25,random=seeded(9000+n),count=6;
    const energy=createEnergy(deckWorld(scale),count,{levels:Array.from({length:count},()=>13+30*random()),air,seed:"deck"+n});
    const poses=Array.from({length:count},(_,i)=>point(scale,-60+24*i,.02,-40));
    const movers=poses.map(pose=>mover(pose,scale)),lowest=Array(count).fill(100),places=new Map(),jobs=Array(count).fill(null);
    const claim=(i,place)=>{
      for(const [key,holder] of places)if(holder===i)places.delete(key);
      const key=place.x.toFixed(4)+","+place.z.toFixed(4);
      assert.ok(!places.has(key),"scenario "+n+": D"+(i+1)+" sent to a place D"+((places.get(key)??0)+1)+" holds");
      places.set(key,i);
    };
    energy.step(poses,.5);
    for(let t=0;t<2400;t+=.5){
      const {leave,moves,back}=energy.due(poses,.5,i=>Boolean(jobs[i]));
      for(const order of leave){jobs[order.index]=null;claim(order.index,order.bay);movers[order.index].go(order.bay);queued+=order.queued?1:0;critical+=order.critical?1:0;}
      for(const move of moves){claim(move.index,move.bay);movers[move.index].go(move.bay);}
      for(const i of back)for(const [key,holder] of places)if(holder===i)places.delete(key);
      poses.forEach((pose,i)=>{
        if(jobs[i]&&movers[i].idle){jobs[i]=null;delivered++;}
        if(jobs[i]||!movers[i].idle||energy.recharging(i))return;
        const angle=2*Math.PI*random(),reach=80+320*random(),drop=point(scale,reach*Math.cos(angle),.02,reach*Math.sin(angle)),payload=2.7*random();
        if(energy.margin(i,pose,[drop],{payload})<0)return;
        for(const [key,holder] of places)if(holder===i)places.delete(key);
        jobs[i]={payload};movers[i].go(drop);
      });
      movers.forEach(m=>m.advance(.5));
      energy.step(poses,.5,{payload:jobs.map(job=>job?.payload??0)});
      poses.forEach((_,i)=>{lowest[i]=Math.min(lowest[i],energy.charge(i));});
    }
    lowest.forEach((low,i)=>assert.ok(low>=policy.reserve,"scenario "+n+": D"+(i+1)+" fell to "+low.toFixed(3)+"% against a reserve of "+policy.reserve+"%"));
  }
  assert.ok(queued>=4&&critical>=8&&delivered>=40,"queued "+queued+", critical "+critical+", delivered "+delivered);
});

test("the charge curve spends the rest of the published hour above 90 percent, though the fleet stops at 90",()=>{
  for(const [supply,full,fast] of [["mains",60,30],["lowMains",70,40]]){
    let level=0,seconds=0;
    while(level<100){level+=chargeRate(supply,level)*.5;seconds+=.5;}
    close(seconds/60,full,.02,supply+" 0 to 100");
    level=20;seconds=0;
    while(level<90){level+=chargeRate(supply,level)*.5;seconds+=.5;}
    close(seconds/60,fast,.02,supply+" 20 to 90");
  }
});

test("a stop on a straight level route costs the speed-up, the braking and one more detour allowance",()=>{
  const energy=createEnergy(world(1,{buildings:[]}),1,{levels:[90],air:calm}),options={payload:0};
  const a=point(1,0,40,0),m=point(1,500,40,0),b=point(1,1000,40,0);
  const extra=(energy.legCost(a,m,options)+energy.legCost(m,b,options)-energy.legCost(a,b,options))/100*pack*batteryFactor(15);
  const density=airDensity(15,40),cruise=flightPower(quad,{airspeed:{x:15},density}),hover=flightPower(quad,{density});
  const v=FLIGHT_LIMITS.cruise,ramp=v*(1/(2*FLIGHT_LIMITS.speedUp)+1/(2*FLIGHT_LIMITS.braking));
  close(extra,cruise*FLIGHT_LIMITS.detourMetres/v+Math.max(cruise,hover)*ramp+quad.mass*v*v/2/quad.motorEfficiency,1e-6,"joules for one stop");
});

test("a drone rotating out to charge before its reserve is also held off work until it has charged past the rotate level",()=>{
  const energy=createEnergy(world(1,{chargers:[{supply:"mains",x:0,z:0}],buildings:[]}),1,{levels:[30],air:calm});
  const pose=point(1,30,20,0),near=[point(1,60,20,0)];
  energy.step([pose],.5);
  assert.ok(energy.margin(0,pose,near,{payload:0})>0,"working at 30%");
  assert.equal(energy.held(0),false);
  const {leave}=energy.due([pose],.25);
  assert.equal(leave[0]?.critical,false);
  assert.equal(energy.held(0),true,"on its way to rotate out");
  assert.ok(energy.margin(0,pose,near,{payload:0})>0,"the margin is still the true one");
  Object.assign(pose,leave[0].bay);
  energy.step([pose],.5);
  while(energy.charge(0)<policy.rotateAt)energy.step([pose],1);
  assert.equal(energy.held(0),false,"charged past "+policy.rotateAt+"%");
});

test("a level route is priced over 1.25 times its planned length plus 8 m, the measured allowance for the path the fleet really flies",()=>{
  const energy=createEnergy(world(1,{buildings:[]}),1,{levels:[90],air:calm}),options={payload:0};
  const a=point(1,0,40,0),near=point(1,300,40,0),far=point(1,900,40,0);
  const extra=(energy.legCost(a,far,options)-energy.legCost(a,near,options))/100*pack*batteryFactor(15);
  const cruise=flightPower(quad,{airspeed:{x:FLIGHT_LIMITS.cruise},density:airDensity(15,40)});
  close(extra,cruise*FLIGHT_LIMITS.detour*600/FLIGHT_LIMITS.cruise,1e-6,"joules for 600 m more of planned path");
  assert.equal(FLIGHT_LIMITS.detour,1.25);
});

function yard(scale,{decks=[],singles=[],buildings=[]}={}){
  const u=m=>m*scale;
  const deck=([x,z])=>({supply:"mains",x:u(x),z:u(z),turn:0,bays:[-1.3,-.2,.9,2].map(offset=>({x:u(x+offset),y:u(.61),z:u(z)}))});
  const single=({supply,x,z})=>({supply,x:u(x),z:u(z),turn:0,bays:[{x:u(x),y:u(1),z:u(z)}]});
  const chargers=[...decks.map(deck),...singles.map(single)].map((charger,k)=>({id:"C"+(k+1),...charger}));
  const height=(x,z)=>buildings.reduce((top,[bx,bz,w,d,h])=>Math.abs(x/scale-bx)<=w/2&&Math.abs(z/scale-bz)<=d/2?Math.max(top,u(h)):top,0);
  return {site:{kind:"test",seed:"yard",city:{scale},chargers},height,safe:()=>true};
}

function allowance(energy,bay){
  const at={x:bay.x,y:bay.y,z:bay.z};
  return energy.returnCost(at,{payload:0})-energy.legCost(at,bay,{payload:0,headwind:true});
}

const priced=(energy,from,bay)=>energy.legCost(from,bay,{payload:0,headwind:true})+allowance(energy,bay);
const seatsOf=(energy,chargers)=>chargers.flatMap(k=>energy.chargers[k].bays.map(({x,y,z})=>({x,y,z})));

function seated(space,level,taken){
  const probe=createEnergy(space,1,{levels:[50],air:calm}),seats=seatsOf(probe,taken);
  const energy=createEnergy(space,1+seats.length,{levels:[level,...seats.map(()=>95)],air:calm});
  return {energy,seats};
}

test("a drone is called back at its reserve by the price its margin keeps, the way to the nearest charger, whichever bay would have it back at work soonest, with the near deck free or full",()=>{
  const space=yard(1,{decks:[[100,0],[-700,300]],singles:[{supply:"swap",x:-1500,z:0}]});
  const pose=point(1,0,40,0),job=[point(1,20,40,0)],options={payload:0};
  for(const full of [false,true]){
    let recalled=0,kept=0;
    for(let level=10;level<=30;level+=.25){
      const {energy,seats}=seated(space,level,[0]),poses=[{...pose},...seats];
      energy.step(poses,.5);
      if(full)seats.forEach((seat,k)=>energy.request(k+1,seat));
      const order=energy.due(poses,.25,()=>true).leave.find(entry=>entry.index===0);
      const threshold=energy.returnCost(pose,options)+policy.reserve,where=(full?"full":"free")+" near deck, "+level+"%: ";
      assert.equal(Boolean(order),level<=threshold,where+(order?"called back to "+order.charger:"kept at work")+", though the margin's price puts its reserve at "+threshold.toFixed(3)+"%");
      if(energy.margin(0,pose,job,options)>=0)assert.equal(order,undefined,where+"a job next door passes its margin, yet it is called back");
      if(order)recalled++;else kept++;
    }
    assert.ok(recalled>0&&kept>0,"recalled "+recalled+", kept "+kept);
  }
});

test("a drone goes to the bay that has it back at work soonest only if it arrives there above the reserve, priced with the queue allowance as every way to a charger is, whether a person sends it or it rotates out",()=>{
  const space=yard(1,{decks:[[88,0],[-1200,400]],singles:[{supply:"swap",x:-3000,z:0}]});
  const pose=point(1,0,40,0),options={payload:0},probe=createEnergy(space,1,{levels:[50],air:calm});
  const far=probe.chargers[1].bays[0],swap=probe.chargers[2].bays[0];
  const reach=probe.legCost(pose,swap,options),price=priced(probe,pose,swap);
  const levels={short:(reach+price+policy.reserve)/2,edge:(reach+price)/2+policy.reserve,plenty:(price+policy.reserve+policy.rotateAt)/2};
  const expected={short:"C1",edge:"C1",plenty:"C3"};
  assert.ok(levels.short>probe.returnCost(pose,options)+policy.reserve&&levels.plenty<policy.rotateAt,"every level should rotate out, none be a recall");
  assert.ok(levels.short-priced(probe,pose,far)<=policy.reserve,"the far deck should be out of reach above the reserve at the short level");
  const arriving=(energy,level,bay)=>(level-priced(energy,pose,bay)).toFixed(2)+"%";
  for(const [name,level] of Object.entries(levels)){
    const asked=createEnergy(space,1,{levels:[level],air:calm}),sent=asked.request(0,pose);
    assert.equal(sent.charger,expected[name],name+" level "+level.toFixed(2)+"%: a person sent it to "+sent.charger+", where it would arrive at "+arriving(asked,level,sent.bay)+" against a reserve of "+policy.reserve+"%");
    const rotating=createEnergy(space,1,{levels:[level],air:calm}),poses=[{...pose}];
    rotating.step(poses,.5);
    const [order]=rotating.due(poses,.25,()=>false).leave;
    assert.equal(order?.critical,false,name+": should rotate out, not be called back");
    assert.equal(order.charger,expected[name],name+" level "+level.toFixed(2)+"%: it rotated out to "+order.charger+", where it would arrive at "+arriving(rotating,level,order.bay));
  }
  const {energy,seats}=seated(space,levels.short,[0]),poses=[{...pose},...seats];
  energy.step(poses,.5);
  seats.forEach((seat,k)=>energy.request(k+1,seat));
  const out=energy.due(poses,.25,()=>false).leave.find(entry=>entry.index===0);
  assert.equal(out,undefined,"with the near deck full it rotated out to "+out?.charger+", where it would arrive at "+(out&&arriving(energy,levels.short,out.bay)));
});

test("a drone at its reserve waits beside its full near deck when it reaches that queue above the reserve, goes short of that to the cheapest free bay it can reach, not the soonest nor the nearest, and waits beside the nearest charger when every bay is taken",()=>{
  const space=yard(1,{decks:[[20,0],[300,0]],singles:[{supply:"mains",x:-150,z:0},{supply:"swap",x:-1500,z:0}],buildings:[[-75,0,20,60,150]]});
  const pose=point(1,0,40,0),probe=createEnergy(space,1,{levels:[50],air:calm});
  const recall=probe.returnCost(pose,{payload:0})+policy.reserve;
  const bayOf=k=>probe.chargers[k].bays[0],price=k=>priced(probe,pose,bayOf(k)),gapTo=k=>Math.hypot(bayOf(k).x-pose.x,bayOf(k).y-pose.y,bayOf(k).z-pose.z);
  assert.ok(gapTo(2)<gapTo(1)&&price(1)<price(2)&&price(1)<price(3)&&Math.max(price(2),price(3))<=policy.reserve,"the nest should be nearer than the far deck but dearer behind the tower, and the swap cabinet dearer yet in reach");
  for(const [taken,level,want] of [[[0],recall,["C1",true]],[[0],policy.reserve,["C2",false]],[[0,1,2,3],recall,["C1",true]]]){
    const {energy,seats}=seated(space,level,taken),poses=[{...pose},...seats];
    energy.step(poses,.5);
    seats.forEach((seat,k)=>energy.request(k+1,seat));
    const order=energy.due(poses,.25,()=>true).leave.find(entry=>entry.index===0);
    assert.equal(order?.critical,true,"at "+level.toFixed(2)+"% it should be called back");
    assert.deepEqual([order.charger,order.queued],want,"chargers "+taken.map(k=>"C"+(k+1)).join(" ")+" taken, at "+level.toFixed(2)+"%: sent to "+order.charger+(order.queued?" to wait":"")+(order.queued?"":", arriving at "+(level-priced(energy,pose,order.bay)).toFixed(2)+"%"));
  }
});

test("a drone that starts under its reserve goes to the cheapest bay it can reach and docks there with what it has left, though a swap cabinet in reach would have it back sooner",()=>{
  const space=yard(1,{decks:[[100,0],[-600,0]],singles:[{supply:"swap",x:-1500,z:0}]});
  const start=point(1,0,40,0),probe=createEnergy(space,1,{levels:[50],air:calm}),level=policy.reserve/2;
  const near=probe.chargers[0].bays[0],swap=probe.chargers[2].bays[0];
  assert.ok(probe.legCost(start,swap,{payload:0})<level&&priced(probe,start,near)+policy.reserve>level,"the swap cabinet should be in reach and no bay in reach above the reserve");
  const asked=createEnergy(space,1,{levels:[level],air:calm}).request(0,start);
  assert.equal(asked.charger,"C1","a person sent it to "+asked.charger);
  const energy=createEnergy(space,1,{levels:[level],air:calm}),pose={...start},flyer=mover(pose,1);
  energy.step([pose],.5);
  const [order]=energy.due([pose],.25).leave;
  assert.deepEqual([order.charger,order.critical,order.queued],["C1",true,false],"sent to "+order.charger);
  flyer.go(order.bay);
  for(let t=0;t<600&&!flyer.idle;t+=.5){flyer.advance(.5);energy.step([pose],.5);}
  assert.equal(energy.snapshot([pose]).drones[0],"charging");
  assert.ok(energy.charge(0)>0&&level-energy.charge(0)<=priced(energy,start,order.bay),"docked at "+energy.charge(0).toFixed(3)+"% from "+level+"%");
});

test("over seeded hours at two decks, a nest and two swap cabinets, calm and in cold wind, a drone is called back by its margin's price, goes to a bay it reaches above the reserve whenever one is free, else waits beside a full charger it reaches above the reserve, is moved from there only to a bay it reaches above the reserve, and falls under the reserve only after a send or move when neither was in reach",()=>{
  const cold={temperature:-5,windSpeed:9,windGust:15,windToward:[.6,.8]},same=(a,b)=>a.x===b.x&&a.y===b.y&&a.z===b.z;
  let fitted=0,waited=0,short=0,critical=0,rotated=0,landed=0,delivered=0;
  for(const [n,air] of [calm,cold,breezy,cold].entries()){
    const scale=n%2?1:.25,random=seeded(9100+n),count=6;
    const space=yard(scale,{decks:[[0,0],[260,-180]],singles:[{supply:"mains",x:-220,z:160},{supply:"swap",x:-520,z:-260},{supply:"swap",x:480,z:380}]});
    const energy=createEnergy(space,count,{levels:Array.from({length:count},()=>13+30*random()),air,seed:"yard"+n});
    const bays=energy.chargers.flatMap(charger=>charger.bays),allowed=bays.map(bay=>allowance(energy,bay));
    const ids=energy.chargers.flatMap(charger=>charger.bays.map(()=>charger.id));
    const spare=(level,pose,k)=>level-energy.legCost(pose,bays[k],{payload:0,headwind:true})-allowed[k];
    const queueSpare=(level,pose,spot,id)=>level-energy.legCost(pose,spot,{payload:0,headwind:true})-allowed[ids.indexOf(id)]/2;
    const poses=Array.from({length:count},(_,i)=>point(scale,-60+24*i,.02,-40));
    const movers=poses.map(pose=>mover(pose,scale)),jobs=Array(count).fill(null),sentShort=Array(count).fill(false),waitsAt=Array(count).fill(null);
    energy.step(poses,.5);
    for(let t=0;t<2400;t+=.5){
      const holders=energy.snapshot(poses).chargers.flatMap(charger=>charger.bays);
      const {leave,moves,back}=energy.due(poses,.5,i=>Boolean(jobs[i]));
      for(const i of back)sentShort[i]=false;
      for(const move of moves){
        const i=move.index,k=bays.findIndex(bay=>same(bay,move.bay)),{id,spot}=waitsAt[i],label="scenario "+n+" at "+t+" s: D"+(i+1)+" waiting for "+id+" at "+energy.charge(i).toFixed(2)+"%";
        const left=j=>energy.charge(i)-energy.legCost(poses[i],bays[j],{payload:0,headwind:true})-(ids[j]===id?0:allowed[j]);
        if(left(k)<=policy.reserve){
          const reachable=holders.map((holder,j)=>holder<0&&left(j)>=0),staying=queueSpare(energy.charge(i),poses[i],spot,id);
          assert.ok(staying<=policy.reserve,label+" was moved to "+move.charger+", arriving at "+left(k).toFixed(2)+"%, though it still reached its queue at "+staying.toFixed(2)+"%");
          assert.ok(bays.every((_,j)=>left(j)<=policy.reserve),label+" was moved to "+move.charger+", arriving at "+left(k).toFixed(2)+"%, though a bay could take it above the reserve once free");
          if(reachable.some(Boolean))assert.ok(holders.every((holder,j)=>holder>=0||left(j)<=left(k)+1e-9),label+" was moved to "+move.charger+", arriving at "+left(k).toFixed(2)+"%, though a cheaper bay was free");
          else assert.equal(ids[k],id,label+" was moved to "+move.charger+", which it cannot reach, rather than onto its own charger");
        }
        sentShort[i]=left(k)<=policy.reserve;
        holders[k]=i;landed++;movers[i].go(move.bay);
      }
      for(const order of leave){
        const i=order.index,pose=poses[i],threshold=energy.returnCost(pose,{payload:0})+policy.reserve,label="scenario "+n+" at "+t+" s: D"+(i+1)+" at "+order.charge.toFixed(2)+"%";
        assert.equal(order.critical,order.charge<=threshold,label+(order.critical?" was called back":" was not called back")+" against the margin's reserve threshold of "+threshold.toFixed(2)+"%");
        const fits=holders.map((holder,k)=>holder<0&&spare(order.charge,pose,k)>policy.reserve),chosen=bays.findIndex(bay=>same(bay,order.bay));
        const free=holders.map((holder,k)=>holder<0?spare(order.charge,pose,k):-Infinity),cheapest=Math.max(...free);
        if(fits.some(Boolean)){
          assert.ok(!order.queued&&fits[chosen],label+" was sent to "+order.charger+(order.queued?" to wait":", arriving at "+spare(order.charge,pose,chosen).toFixed(2)+"% by price")+", though a free bay would have kept its reserve");
          sentShort[i]=false;
          fitted++;
        }
        else if(order.queued){
          const left=queueSpare(order.charge,pose,order.bay,order.charger);
          assert.ok(holders.every((holder,k)=>holder>=0||ids[k]!==order.charger),label+" waits beside "+order.charger+" though a bay there is free");
          if(holders.some(holder=>holder<0))assert.ok(left>policy.reserve,label+" waits beside "+order.charger+", reaching that queue at "+left.toFixed(2)+"%, though a bay is free");
          waitsAt[i]={spot:order.bay,id:order.charger};
          sentShort[i]=left<=policy.reserve;
          if(left>policy.reserve)waited++;else short++;
        }
        else{
          assert.ok(holders.some(holder=>holder<0),label+" took a bay though none is free");
          if(cheapest>=0)assert.ok(spare(order.charge,pose,chosen)>=cheapest-1e-9,label+" was sent to "+order.charger+", arriving at "+spare(order.charge,pose,chosen).toFixed(2)+"%, though a free bay in reach left "+cheapest.toFixed(2)+"%");
          sentShort[i]=true;
          short++;
        }
        if(chosen>=0)holders[chosen]=i;
        if(order.critical)critical++;else rotated++;
        jobs[i]=null;movers[i].go(order.bay);
      }
      poses.forEach((pose,i)=>{
        if(jobs[i]&&movers[i].idle){jobs[i]=null;delivered++;}
        if(jobs[i]||!movers[i].idle||energy.recharging(i))return;
        const angle=2*Math.PI*random(),reach=80+320*random(),drop=point(scale,reach*Math.cos(angle),.02,reach*Math.sin(angle)),payload=2.7*random();
        if(energy.margin(i,pose,[drop],{payload})<0)return;
        jobs[i]={payload};movers[i].go(drop);
      });
      movers.forEach(m=>m.advance(.5));
      energy.step(poses,.5,{payload:jobs.map(job=>job?.payload??0)});
      poses.forEach((_,i)=>assert.ok(energy.charge(i)>=policy.reserve||sentShort[i],"scenario "+n+" at "+t+" s: D"+(i+1)+" fell to "+energy.charge(i).toFixed(3)+"% though no send or move left it short"));
    }
  }
  assert.ok(fitted>=4&&waited>=1&&short>=4&&critical>=8&&rotated>=4&&landed>=1&&delivered>=40,"fitted "+fitted+", waited "+waited+", short "+short+", critical "+critical+", rotated "+rotated+", landed "+landed+", delivered "+delivered);
});


test("a drone at its reserve whose only free bay leaves it under the reserve waits beside the nearer full charger it reaches above the reserve, is not moved to the free deck meanwhile, and docks at the nearer one above the reserve once it frees; short of that queue it leaves at once",()=>{
  const space=yard(1,{decks:[[-400,0]],singles:[{supply:"mains",x:30,z:0}]});
  const pose=point(1,0,40,0),probe=createEnergy(space,1,{levels:[50],air:calm});
  const recall=probe.returnCost(pose,{payload:0})+policy.reserve,near=probe.chargers[1].bays[0],far=probe.chargers[0].bays[0];
  const left=level=>level-priced(probe,pose,far),gapTo=at=>Math.hypot(at.x-pose.x,at.y-pose.y,at.z-pose.z);
  const spot=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:near.x+2.6*dx,y:.02,z:near.z+2.6*dz})).reduce((best,at)=>gapTo(at)<gapTo(best)?at:best);
  const between=policy.reserve+probe.legCost(pose,spot,{payload:0})+allowance(probe,near)/4;
  assert.ok(left(recall)<=policy.reserve&&left(between)>=0,"the far deck should be in reach only under the reserve, leaving "+left(recall).toFixed(2)+"% from the recall level");
  const start=level=>{
    const energy=createEnergy(space,2,{levels:[level,policy.fullAt-1],air:calm}),poses=[{...pose},{x:near.x,y:near.y,z:near.z}];
    energy.step(poses,.5);
    energy.request(1,poses[1]);
    energy.step(poses,.5);
    return {energy,poses,order:energy.due(poses,.25,()=>true).leave.find(entry=>entry.index===0)};
  };
  const short=start(between).order;
  assert.deepEqual([short?.charger,short?.critical,short?.queued],["C1",true,false],"at "+between.toFixed(2)+"% it reaches a spot beside the nest above the reserve but not the hop onto its bay, so it should leave at once for the deck");
  const {energy,poses,order}=start(recall);
  assert.deepEqual([order?.charger,order?.critical,order?.queued],["C2",true,true],"at "+recall.toFixed(2)+"% it should wait beside the nest, not fly to the deck and arrive at "+left(recall).toFixed(2)+"%");
  const flyers=poses.map(at=>mover(at,1));
  flyers[0].go(order.bay);
  let docked=null;
  for(let t=0;t<600&&docked===null;t+=.5){
    const {back,moves}=energy.due(poses,.5,()=>true);
    if(back.includes(1))flyers[1].go(point(1,60,10,60));
    for(const move of moves){
      assert.deepEqual([move.index,move.charger],[0,"C2"],"D"+(move.index+1)+" was moved to "+move.charger);
      flyers[0].go(move.bay);
    }
    flyers.forEach(flyer=>flyer.advance(.5));
    energy.step(poses,.5);
    const state=energy.snapshot(poses);
    assert.ok(state.chargers[0].bays.every(holder=>holder<0),"at "+t+" s the waiting drone was moved to the deck");
    if(state.drones[0]==="charging")docked=energy.charge(0);
  }
  assert.ok(energy.snapshot(poses).waiting[0]>0,"it should have waited parked beside the nest");
  assert.ok(docked>policy.reserve,"it docked at the nest at "+docked?.toFixed(3)+"%");
});

test("three drones at their reserve wait in turn beside one busy swap cabinet rather than fly to a free deck they reach only under the reserve, and each is served, docks above the reserve and is back at work",()=>{
  const space=yard(1,{decks:[[-400,0]],singles:[{supply:"swap",x:30,z:0}]});
  const probe=createEnergy(space,1,{levels:[50],air:calm}),near=probe.chargers[1].bays[0],far=probe.chargers[0].bays[0];
  const starts=[point(1,0,40,8),point(1,4,40,-10),point(1,-6,40,0)];
  const levels=starts.map(start=>probe.returnCost(start,{payload:0})+policy.reserve);
  starts.forEach((start,k)=>assert.ok(levels[k]-priced(probe,start,far)<=policy.reserve&&levels[k]-priced(probe,start,far)>=0,"the deck should be in reach of D"+(k+2)+" only under the reserve"));
  const energy=createEnergy(space,4,{levels:[60,...levels],air:calm}),poses=[{x:near.x,y:near.y,z:near.z},...starts.map(start=>({...start}))];
  energy.step(poses,.5);
  energy.request(0,poses[0]);
  energy.step(poses,.5);
  const sent=energy.due(poses,.25,()=>true).leave;
  assert.deepEqual(sent.map(order=>[order.charger,order.critical,order.queued]),starts.map(()=>["C2",true,true]),"each should wait beside the swap cabinet: "+sent.map(order=>"D"+(order.index+1)+" to "+order.charger+(order.queued?" to wait":"")).join(", "));
  const flyers=poses.map(at=>mover(at,1)),docked=new Map(),charged=new Map(),served=[];
  sent.forEach(order=>flyers[order.index].go(order.bay));
  for(let t=0;t<3600&&served.length<4;t+=.5){
    const {back,moves,leave}=energy.due(poses,.5,()=>true);
    for(const i of back){served.push(i);charged.set(i,energy.charge(i));flyers[i].go(point(1,80+12*i,10,80));}
    for(const order of [...moves,...leave])flyers[order.index].go(order.bay);
    flyers.forEach(flyer=>flyer.advance(.5));
    energy.step(poses,.5);
    const state=energy.snapshot(poses);
    assert.ok(state.chargers[0].bays.every(holder=>holder<0),"at "+t+" s a waiting drone was moved to the deck");
    state.drones.forEach((drone,i)=>{if(drone==="charging"&&!docked.has(i))docked.set(i,energy.charge(i));});
  }
  for(let t=0;t<120;t+=.5){flyers.forEach(flyer=>flyer.advance(.5));energy.step(poses,.5);}
  assert.deepEqual(served,[0,...sent.map(order=>order.index)],"served in the order they queued");
  assert.deepEqual(energy.snapshot(poses).drones,["working","working","working","working"]);
  for(const {index} of sent){
    assert.ok(docked.get(index)>policy.reserve,"D"+(index+1)+" docked at "+docked.get(index)?.toFixed(3)+"%");
    assert.ok(charged.get(index)>=policy.fullAt,"D"+(index+1)+" went back to work at "+charged.get(index)?.toFixed(2)+"%");
  }
});

test("a drone waiting beside a full charger is moved to another charger's free bay only when no bay could ever take it above the reserve and that bay leaves it more than its queue, then to the cheapest, not the nearest, and with nothing in reach still onto its own charger's bay",()=>{
  const towers={decks:[[-400,0]],buildings:[[0,75,60,20,150]]};
  const near=yard(1,{...towers,singles:[{supply:"mains",x:30,z:0},{supply:"mains",x:0,z:150}]}),behind=yard(1,{...towers,singles:[{supply:"mains",x:0,z:150}]});
  const pose=point(1,0,40,0),under=policy.reserve/2,options={payload:0};
  const probe=createEnergy(behind,1,{levels:[50],air:calm}),deck=probe.chargers[0].bays[0],tower=probe.chargers[1].bays[0];
  const towerSpot=point(1,2.6,.02,150),towerHop=Math.max(...[[0,147.4],[0,152.6],[2.6,150],[-2.6,150]].map(([x,z])=>probe.legCost(point(1,x,.02,z),tower,options)));
  assert.ok(under-priced(probe,pose,deck)>=0&&priced(probe,pose,deck)<probe.legCost(pose,towerSpot,options)+towerHop&&priced(probe,pose,deck)<probe.legCost(pose,tower,options),"the deck should be in reach from under the reserve, and cost less than the queue or the bay behind the tower");
  const recall=createEnergy(near,1,{levels:[50],air:calm}).returnCost(pose,options)+policy.reserve;
  const cases=[[near,recall,[0,1,2],[1,6],["C2",[]]],[near,under,[0,1,2],[1,6],["C2",[]]],[near,0,[0,1,2],[5],["C2",[[0,"C2"]]]],[behind,under,[0,1],[1,5],["C2",[[0,"C1"]]]]];
  for(const [space,level,taken,freed,[queue,want]] of cases){
    const {energy,seats}=seated(space,level,taken),poses=[{...pose},...seats],where=(space===near?"beside the nest":"behind the tower")+" at "+level.toFixed(2)+"%";
    energy.step(poses,.5);
    seats.forEach((seat,k)=>energy.request(k+1,seat));
    const order=energy.due(poses,.25,()=>true).leave.find(entry=>entry.index===0);
    assert.deepEqual([order?.charger,order?.queued],[queue,true],where+", with every bay taken, it should wait beside the nearest charger");
    freed.forEach(k=>{poses[k].y+=1;});
    energy.step(poses,.5);
    const {moves}=energy.due(poses,.25,()=>true);
    assert.deepEqual(moves.map(move=>[move.index,move.charger]),want,where+", with "+freed.map(k=>"D"+(k+1)).join(" and ")+" gone: "+(moves.length?"moved to "+moves[0].charger:"kept waiting"));
  }
});

test("a waiting drone still on its way to its spot is priced from where it is: a bay it would reach above the reserve from the spot but not from there is not taken, nor one that leaves it less than its queue, and parked at its spot it docks at its own nest once that frees",()=>{
  const space=yard(1,{decks:[[-150,0]],singles:[{supply:"mains",x:0,z:0}]});
  const probe=createEnergy(space,1,{levels:[50],air:calm}),deck=probe.chargers[0].bays[0],nest=probe.chargers[1].bays[0],options={payload:0};
  const start=point(1,500,40,0),spot=point(1,2.6,.02,0);
  const hop=Math.max(...[[2.6,0],[-2.6,0],[0,2.6],[0,-2.6]].map(([x,z])=>probe.legCost(point(1,x,.02,z),nest,options)));
  const queue=probe.legCost(start,spot,options)+hop,fromSpot=priced(probe,spot,deck),level=policy.reserve+(fromSpot+queue)/2;
  assert.ok(fromSpot<queue&&priced(probe,start,deck)>queue,"the deck should be in reach above the reserve from the spot but not from where the drone starts, and cost more from there than its queue");
  const {energy,seats}=seated(space,level,[0,1]),poses=[{...start},...seats];
  energy.step(poses,.5);
  seats.forEach((seat,k)=>energy.request(k+1,seat));
  const order=energy.due(poses,.25,()=>true).leave.find(entry=>entry.index===0);
  assert.deepEqual([order?.charger,order?.queued],["C2",true],"with every bay taken it should wait beside the nest");
  poses[1].y+=1;
  energy.step(poses,.5);
  const far=energy.due(poses,.25,()=>true).moves;
  assert.deepEqual(far.map(move=>[move.index,move.charger]),[],"still "+(start.x-nest.x).toFixed(0)+" m out at "+energy.charge(0).toFixed(2)+"% it was moved to "+far[0]?.charger+", arriving at "+(energy.charge(0)-priced(energy,poses[0],deck)).toFixed(2)+"%, against "+(energy.charge(0)-queue).toFixed(2)+"% at its queue");
  Object.assign(poses[0],order.bay);
  energy.step(poses,.5);
  poses[5].y+=1;
  energy.step(poses,.5);
  const there=energy.due(poses,.25,()=>true).moves;
  assert.deepEqual(there.map(move=>[move.index,move.charger]),[[0,"C2"]],"parked beside the nest, it should dock there once its bay frees");
});

test("a drone that has to wait goes to the full charger that will take it soonest, by the published charging times of the drones on its bays and of those already waiting there",()=>{
  const space=yard(1,{singles:[{supply:"mains",x:0,z:0},{supply:"mains",x:600,z:0}]});
  const probe=createEnergy(space,1,{levels:[50],air:calm}),seats=seatsOf(probe,[0,1]),waiters=[point(1,-4,30,6),point(1,-6,30,-4)];
  const sendFrom=waiting=>{
    const energy=createEnergy(space,3+waiting.length,{levels:[85,70,50,...waiting.map(()=>14)],air:calm});
    const poses=[...seats,point(1,400,40,0),...waiting.map(at=>({...at}))];
    energy.step(poses,.5);
    seats.forEach((seat,k)=>energy.request(k,poses[k]));
    const queued=waiting.map((_,k)=>energy.request(3+k,poses[3+k]));
    return {queued,order:energy.request(2,poses[2])};
  };
  const alone=sendFrom([]).order;
  assert.deepEqual([alone.charger,alone.queued],["C1",true],"with no one waiting it should wait beside the nest that frees first, not the nearer one: sent to "+alone.charger);
  const {queued,order}=sendFrom(waiters);
  assert.deepEqual(queued.map(entry=>[entry.charger,entry.queued]),waiters.map(()=>["C1",true]),"the two low drones should both wait beside the first nest, the only queue they reach above the reserve");
  assert.deepEqual([order.charger,order.queued],["C2",true],"with two drones waiting there for half an hour each it should wait beside the other nest: sent to "+order.charger);
});

test("a waiting drone that still reaches its queue above the reserve stays in it, though the straight line to its own bay grazes a tower and is priced under the reserve, and is not sent short to another charger's free bay; from its spot it docks",()=>{
  const space=yard(1,{singles:[{supply:"mains",x:0,z:0},{supply:"mains",x:-100,z:250}],buildings:[[-16,-19.7,28,40.6,150]]});
  const probe=createEnergy(space,1,{levels:[50],air:calm}),own=probe.chargers[0].bays[0],other=probe.chargers[1].bays[0];
  const start=point(1,-100,40,1),spot=point(1,0,.02,2.6),options={payload:0};
  const hop=Math.max(...[[2.6,0],[0,2.6],[0,-2.6]].map(([x,z])=>probe.legCost(point(1,x,.02,z),own,options)));
  const queue=probe.legCost(start,spot,options)+hop,level=policy.reserve+(queue+priced(probe,start,other))/2;
  assert.ok(level-queue>policy.reserve&&level-probe.legCost(start,own,options)<=policy.reserve&&level-priced(probe,start,other)>=0&&level-priced(probe,start,other)<policy.reserve,"the drone should reach its queue above the reserve, its own bay in a straight line only under it, and the other nest only under it");
  const {energy,seats}=seated(space,level,[0,1]),poses=[{...start},...seats];
  energy.step(poses,.5);
  seats.forEach((seat,k)=>energy.request(k+1,seat));
  const order=energy.due(poses,.25,()=>true).leave.find(entry=>entry.index===0);
  assert.deepEqual([order?.charger,order?.queued],["C1",true],"with both bays taken it should wait beside the near nest");
  poses[2].y+=1;
  energy.step(poses,.5);
  const away=energy.due(poses,.25,()=>true).moves;
  assert.deepEqual(away.map(move=>[move.index,move.charger]),[],"still reaching its queue at "+(energy.charge(0)-energy.legCost(poses[0],order.bay,options)-hop).toFixed(2)+"%, it was moved to "+away[0]?.charger+", arriving at "+(energy.charge(0)-priced(energy,poses[0],other)).toFixed(2)+"%");
  Object.assign(poses[0],order.bay);
  energy.step(poses,.5);
  poses[1].y+=1;
  energy.step(poses,.5);
  const there=energy.due(poses,.25,()=>true).moves;
  assert.deepEqual(there.map(move=>[move.index,move.charger]),[[0,"C1"]],"parked at its spot with its own bay free, it should dock there");
});

test("drones at the rotate level with no order go to free swap bays they reach above the reserve however many others are away, one to each free bay, while another charges on mains",()=>{
  const space=yard(1,{singles:[{supply:"mains",x:0,z:0},{supply:"swap",x:1300,z:0},{supply:"swap",x:1300,z:30}]});
  const energy=createEnergy(space,4,{levels:[87,policy.rotateAt,policy.rotateAt,(policy.rotateAt+policy.reserve)/2],air:calm}),nest=energy.chargers[0].bays[0];
  const near=point(1,1250,40,15),poses=[{x:nest.x,y:nest.y,z:nest.z},{...near},{...near},{...near}];
  energy.step(poses,.5);
  assert.equal(energy.request(0,poses[0])?.charger,"C1","the first drone should be charging on the mains nest");
  energy.step(poses,.5);
  const sent=[],busy=i=>i===3;
  for(let k=0;k<4;k++)sent.push(...energy.due(poses,.25,busy).leave);
  const rotated=sent.map(order=>[order.index,order.charger,order.critical]).sort((a,b)=>a[0]-b[0]);
  assert.deepEqual(rotated.map(([i,,critical])=>[i,critical]),[[1,false],[2,false]],"with D1 charging on the nest, D2 and D3 at "+policy.rotateAt+"% should rotate out and D4, lower but with an order in hand, stay: sent "+(rotated.map(([i,charger])=>"D"+(i+1)+" to "+charger).join(", ")||"none"));
  assert.deepEqual(rotated.map(([,charger])=>charger).sort(),["C2","C3"],"each should take one of the two free swap cabinets: "+rotated.map(([i,charger])=>"D"+(i+1)+" to "+charger).join(", "));
  assert.equal(energy.recharging(0),true,"the drone on mains should still be charging");
});

test("rotating out onto mains stays one at a time, and a drone at a swap cabinet does not count against it",()=>{
  const space=yard(1,{singles:[{supply:"swap",x:1300,z:0},{supply:"mains",x:0,z:0},{supply:"mains",x:0,z:30}]});
  const energy=createEnergy(space,3,{levels:[30,policy.rotateAt,policy.rotateAt],air:calm}),swap=energy.chargers[0].bays[0];
  const near=point(1,-50,40,15),poses=[{x:swap.x,y:swap.y,z:swap.z},{...near},{...near}];
  energy.step(poses,.5);
  assert.equal(energy.request(0,poses[0])?.charger,"C1","the first drone should be at the swap cabinet");
  energy.step(poses,.5);
  const sent=[];
  for(let k=0;k<4;k++)sent.push(...energy.due(poses,.25,()=>false).leave);
  const label="with D1 at the swap cabinet and both nests free: sent "+(sent.map(order=>"D"+(order.index+1)+" to "+order.charger).join(", ")||"none");
  assert.equal(sent.length,1,label+"; exactly one drone should rotate onto mains");
  assert.deepEqual([sent[0].index,sent[0].critical],[1,false],label);
  assert.ok(["C2","C3"].includes(sent[0].charger),label);
  assert.equal(energy.recharging(0),true,"the drone at the swap cabinet should still be swapping");
});

test("a drone charged full and still standing on its mains bay does not hold back another rotating onto mains",()=>{
  const space=yard(1,{singles:[{supply:"mains",x:0,z:0},{supply:"mains",x:0,z:30}]});
  const energy=createEnergy(space,2,{levels:[policy.fullAt,policy.rotateAt],air:calm}),nest=energy.chargers[0].bays[0];
  const poses=[{x:nest.x,y:nest.y,z:nest.z},point(1,-50,40,15)];
  energy.step(poses,.5);
  assert.equal(energy.request(0,poses[0])?.charger,"C1","the first drone should take the nest it stands on");
  energy.step(poses,.5);
  const sent=[];
  for(let k=0;k<4;k++)sent.push(...energy.due(poses,.25,()=>false).leave);
  assert.equal(energy.snapshot(poses).drones[0],"charged","the first drone should be charged and still on its bay");
  assert.deepEqual(sent.map(order=>[order.index,order.charger,order.critical]),[[1,"C2",false]],"with D1 charged on its nest, D2 at "+policy.rotateAt+"% should rotate onto the free nest: sent "+(sent.map(order=>"D"+(order.index+1)+" to "+order.charger).join(", ")||"none"));
});

test("in wind a leg with the wind behind it is priced below the same leg in calm air, and against the wind above it, and the way back to a charger is priced against the mean wind from every side",()=>{
  const space=world(1,{chargers:[{supply:"mains",x:0,z:0}],buildings:[]}),options={payload:0};
  const windy=createEnergy(space,1,{levels:[80],air:{temperature:-2,windSpeed:8,windGust:13,windToward:[1,0]}});
  const still=createEnergy(space,1,{levels:[80],air:{...calm,temperature:-2}}),bay=windy.chargers[0].bays[0];
  const west=point(1,-1000,40,0),east=point(1,1000,40,0),north=point(1,0,40,1000);
  const behind=windy.legCost(west,bay,options),against=windy.legCost(east,bay,options),across=windy.legCost(north,bay,options),calmly=still.legCost(west,bay,options);
  const label="with the wind behind "+behind.toFixed(2)+"%, in calm air "+calmly.toFixed(2)+"%, across "+across.toFixed(2)+"%, against "+against.toFixed(2)+"%";
  assert.ok(behind<calmly&&calmly<against&&behind<across&&across<against,label);
  const back=[west,east,north].map(at=>windy.returnCost(at,options));
  back.forEach((cost,k)=>close(cost,back[1],1e-9,"the way back from side "+k));
  assert.ok(back[0]>behind+allowance(windy,bay),"the way back with the wind behind should be priced as against it: "+back[0].toFixed(2)+"% against "+(behind+allowance(windy,bay)).toFixed(2)+"%");
});

test("in 10/16 a drone at 45% two kilometres from its charger keeps its parcel: the way back is priced against the mean wind with the gusts' expected energy, not against the peak gust the whole way",()=>{
  const space=world(1,{chargers:[{supply:"mains",x:0,z:0}],buildings:[]}),air={temperature:-2,windSpeed:10,windGust:16,windToward:[1,0]};
  const energy=createEnergy(space,1,{levels:[45],air}),poses=[point(1,2000,40,0)];
  energy.step(poses,.5);
  const back=energy.returnCost(poses[0],{payload:0}),leave=energy.due(poses,.25,()=>true).leave;
  assert.deepEqual(leave.map(order=>[order.index,order.critical]),[],"called back at 45% with the way back priced at "+back.toFixed(2)+"% and a reserve of "+policy.reserve+"%");
});

test("a drone is not sent out where the mean wind at its flight level is above the 12 m/s it is rated for, and that is said as too windy with the numbers, while lower on the same day the margin is the charge's",()=>{
  const space=world(1,{chargers:[{supply:"mains",x:0,z:0}],buildings:[]}),air={temperature:5,windSpeed:10.8,windGust:11,windToward:[1,0]};
  const energy=createEnergy(space,1,{levels:[95],air}),from=energy.chargers[0].bays[0],high=[point(1,400,150,0)],low=[point(1,400,40,0)];
  assert.match(ASSUMPTIONS.windLimit,/^ASSUMPTION/);
  const refused=energy.tooWindy(from,high);
  assert.equal(refused?.limit,quad.windLimit,"at 150 m the drone should be refused as too windy");
  assert.ok(refused.wind>quad.windLimit,"the reported wind "+refused.wind+" should be above "+quad.windLimit+" m/s");
  assert.match(refused.reason,/^too windy: \d+\.\d m\/s at 150 m, above the 12 m\/s the drone is rated for$/);
  assert.equal(energy.margin(0,from,high,{payload:0}),-Infinity);
  assert.equal(energy.tooWindy(from,[...low,point(1,800,150,0)])?.height,150,"a later leg at 150 m should be refused too");
  assert.equal(energy.tooWindy(from,low),null,"at 40 m the mean wind is under the rating");
  assert.ok(energy.margin(0,from,low,{payload:0})>0,"at 40 m the drone has charge to spare");
});

test("the expected energy of a planned path is what flying it uses, within the coordinator's 15%, while the cautious price stays above it",()=>{
  const space=world(1,{chargers:[{supply:"mains",x:-200,z:0}],buildings:[]});
  for(const [label,air,from,to,payload] of [["a long leg with a parcel",calm,point(1,0,40,0),point(1,1000,40,0),2],["a short leg",calm,point(1,0,40,0),point(1,40,40,0),0],
    ["a climb",calm,point(1,0,2,0),point(1,600,60,0),1],["a long leg with the breeze",breezy,point(1,0,40,0),point(1,1000,40,0),0],["a long leg against the breeze",breezy,point(1,1000,40,0),point(1,0,40,0),0],
    ["a long leg into a strong wind",{temperature:5,windSpeed:9,windGust:12,windToward:[-1,0]},point(1,0,40,0),point(1,1000,40,0),0],
    ["a long leg high into a strong wind, slower than cruise",{temperature:5,windSpeed:11,windGust:11.5,windToward:[-1,0]},point(1,0,100,0),point(1,1000,100,0),0]]){
    const energy=createEnergy(space,1,{levels:[90],air}),pose={...from};
    const expected=energy.expectedCost(from,[to],{payload}),priced=energy.pathCost(from,[to],{payload});
    energy.step([pose],.05,{payload:[payload]});
    flyLeg(energy,pose,to,payload,40,.05,1);
    const flown=90-energy.charge(0);
    assert.ok(Math.abs(expected/flown-1)<.15,label+": expected "+expected.toFixed(3)+"% against "+flown.toFixed(3)+"% flown");
    assert.ok(priced>expected,label+": the cautious price "+priced.toFixed(3)+"% should stay above the expected "+expected.toFixed(3)+"%");
  }
});

test("the expected energy adds the winch's hover where a parcel is handled, at hover power",()=>{
  const space=world(1,{chargers:[{supply:"mains",x:-200,z:0}],buildings:[]}),energy=createEnergy(space,1,{levels:[90],air:calm});
  const from=point(1,0,40,0),path=[point(1,300,40,0)],handled=energy.expectedCost(from,path,{payload:1,hover:3})-energy.expectedCost(from,path,{payload:1});
  close(handled,100*flightPower(quad,{payload:1,density:airDensity(15,40)})*3/(pack*batteryFactor(15)),1e-9,"three seconds of hover");
});

test("the expected energy climbs and crosses at the same time, as the time quote does, and hovers out what the crossing leaves of the vertical time",()=>{
  const space=world(1,{chargers:[{supply:"mains",x:-200,z:0}],buildings:[]}),energy=createEnergy(space,1,{levels:[90],air:calm});
  const percent=watts=>100*watts/(pack*batteryFactor(15)),density=airDensity(15,100);
  const level=energy.expectedCost(point(1,0,100,0),[point(1,1000,100,0)],{payload:0}),climbed=energy.expectedCost(point(1,0,40,0),[point(1,1000,100,0)],{payload:0});
  const surplus=flightPower(quad,{airspeed:{x:FLIGHT_LIMITS.cruise,y:FLIGHT_LIMITS.climb},density})-flightPower(quad,{airspeed:{x:FLIGHT_LIMITS.cruise},density});
  close(climbed-level,percent(surplus*60/FLIGHT_LIMITS.climb),1e-9,"a long leg's climb only adds the climbing surplus");
  close(energy.expectedCost(point(1,0,100,0),[point(1,1000,40,0)],{payload:0}),level,1e-12,"a long leg's descent fits inside the crossing");
  const brakes=1/(2*FLIGHT_LIMITS.speedUp)+1/(2*FLIGHT_LIMITS.braking),peak=Math.sqrt(20/brakes),crossing=peak/FLIGHT_LIMITS.speedUp+peak/FLIGHT_LIMITS.braking;
  const short=energy.expectedCost(point(1,0,100,0),[point(1,20,100,0)],{payload:0}),dropped=energy.expectedCost(point(1,0,100,0),[point(1,20,0,0)],{payload:0});
  close(dropped-short,percent(flightPower(quad,{density})*(100/FLIGHT_LIMITS.descent-crossing)),1e-9,"a short leg with a long descent hovers out the rest of the descent");
});
