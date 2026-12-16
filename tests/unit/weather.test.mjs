import test from "node:test";
import assert from "node:assert/strict";
import {solarPosition,sunVector,skyState,weatherAt,conditionsFor,exposedWeather,windDrift,labelSight,veilLabel,
  readingRange,resolutionLimit,placeFor,fogFor,skyColours,SKY_COLOURS,SITE_WATER,EXPOSURE,exposureFor,SKY_RATE,CONDITIONS,TICK_SECONDS} from "../../scripts/sky.js";
import {readLabel,labelCells,parcels} from "../../scripts/flight.js";
import {rng,kelvin,TICK_HZ} from "../../scripts/living_world.js";
import {specularSky,environmentWork,ENVIRONMENT,NIGHT_LIGHT,nightLight} from "../../scripts/sky.js";
import {look} from "../../scripts/living_world.js";
import * as THREE from "../../data/robots-10/three.module.min.js";

const deg=r=>r*180/Math.PI;
const CHICAGO={lat:41.88,lon:-87.63};
const SYDNEY={lat:-33.87,lon:151.21};
const MINUTE=60000,HOUR=3600000,DAY=86400000;
const fixedClock=(now,zone=0)=>({now:()=>now,zone:()=>zone});

function daySamples(place,dayStart){
  return Array.from({length:24*60},(_,m)=>({m,...solarPosition(place.lat,place.lon,dayStart+m*MINUTE)}));
}
const noon=samples=>samples.reduce((best,s)=>s.elevation>best.elevation?s:best);

test("Chicago solar noon elevation matches the solstice values",()=>{
  const june=noon(daySamples(CHICAGO,Date.UTC(2026,5,21)));
  const december=noon(daySamples(CHICAGO,Date.UTC(2026,11,21)));
  assert.ok(Math.abs(deg(june.elevation)-71.6)<=0.5,"June "+deg(june.elevation));
  assert.ok(Math.abs(deg(december.elevation)-24.7)<=0.5,"December "+deg(december.elevation));
});

test("Chicago sunrise is east of south, sunset west of south, midnight is dark",()=>{
  const samples=daySamples(CHICAGO,Date.UTC(2026,2,20,6));
  const rise=samples.find((s,i)=>i>0&&samples[i-1].elevation<0&&s.elevation>=0);
  const set=samples.find((s,i)=>i>0&&samples[i-1].elevation>=0&&s.elevation<0);
  assert.ok(rise&&set);
  assert.ok(deg(rise.azimuth)>0&&deg(rise.azimuth)<180,"rise "+deg(rise.azimuth));
  assert.ok(deg(set.azimuth)>180&&deg(set.azimuth)<360,"set "+deg(set.azimuth));
  const localMidnight=Date.UTC(2026,11,15,6);
  assert.ok(solarPosition(CHICAGO.lat,CHICAGO.lon,localMidnight).elevation<0);
  assert.ok(solarPosition(CHICAGO.lat,CHICAGO.lon,Date.UTC(2026,5,22,5,45)).elevation<0);
});

test("a southern-hemisphere noon sun is to the north",()=>{
  for(const month of [0,5,11]){
    const top=noon(daySamples(SYDNEY,Date.UTC(2026,month,10)));
    const az=deg(top.azimuth);
    assert.ok(az<20||az>340,"Sydney noon azimuth "+az);
  }
});

test("sun vectors use x east, y up, z south",()=>{
  const [x,y,z]=sunVector({elevation:0,azimuth:Math.PI/2});
  assert.ok(Math.abs(x-1)<1e-9&&Math.abs(y)<1e-9&&Math.abs(z)<1e-9);
  const north=sunVector({elevation:0,azimuth:0});
  assert.ok(north[2]<-0.999);
  assert.ok(Math.abs(sunVector({elevation:Math.PI/2,azimuth:1})[1]-1)<1e-9);
});

test("a simulated day of weather passes in twelve minutes of world clock while the time of day holds to the device's clock",()=>{
  assert.equal(SKY_RATE,120);
  assert.equal(TICK_SECONDS,1/TICK_HZ);
  const start=Date.UTC(2026,11,14,18),place={seed:5,lat:41.88,lon:-87.63,start,clock:fixedClock(start,360)};
  const first=skyState(place,0),seen=new Set();
  for(let tick=0;tick<=720*TICK_HZ;tick+=4){
    const state=skyState(place,tick);
    seen.add(state.condition);
    assert.equal(state.ms,first.ms);
  }
  assert.deepEqual([...seen].sort(),[...CONDITIONS].sort());
});

const sequence=(seed,place,from,hours)=>Array.from({length:hours*4},(_,i)=>weatherAt(seed,place.lat,from+i*HOUR/4,from));

test("the same seed repeats the weather and another seed differs",()=>{
  const from=Date.UTC(2026,11,14);
  const a=sequence(11,CHICAGO,from,48),b=sequence(11,CHICAGO,from,48),c=sequence(12,CHICAGO,from,48);
  assert.deepEqual(a,b);
  assert.notDeepEqual(a.map(w=>w.condition),c.map(w=>w.condition));
});

test("every plausible condition appears within any one simulated day",()=>{
  for(const [place,month,snow] of [[CHICAGO,11,true],[CHICAGO,6,false],[SYDNEY,11,false],[SYDNEY,6,false],[{lat:64.1},2,true]]){
    const plausible=conditionsFor(place.lat,Date.UTC(2026,month,10));
    assert.equal(plausible.includes("snow"),snow,place.lat+" "+month);
    for(const seed of [1,2,3,40,999]){
      for(const offset of [0,5.5,13,21]){
        const from=Date.UTC(2026,month,10)+offset*HOUR;
        const seen=new Set();
        for(let t=0;t<=DAY;t+=5*MINUTE)seen.add(weatherAt(seed,place.lat,from+t,from).condition);
        for(const name of plausible)assert.ok(seen.has(name),name+" missing for seed "+seed);
        for(const name of seen)assert.ok(plausible.includes(name),name+" is implausible");
      }
    }
  }
  assert.deepEqual(CONDITIONS,["clear","overcast","rain","fog","wind","snow"]);
});

test("conditions last long enough to see and short enough to see several in a few minutes",()=>{
  const runs=[];
  let current=null,length=0;
  const tick=TICK_SECONDS*SKY_RATE*1000;
  for(let t=0;t<3*DAY;t+=tick){
    const name=weatherAt(7,CHICAGO.lat,Date.UTC(2026,11,1)+t,Date.UTC(2026,11,1)).condition;
    if(name===current){length++;continue;}
    if(current)runs.push(length*TICK_SECONDS);
    current=name;length=1;
  }
  runs.shift();
  assert.ok(Math.min(...runs)>=40,"shortest "+Math.min(...runs)+" s");
  assert.ok(Math.max(...runs)<=110,"longest "+Math.max(...runs)+" s");
  const mean=runs.reduce((s,v)=>s+v,0)/runs.length;
  assert.ok(mean<=80,"mean "+mean);
});

test("every exposed value moves smoothly as the world ticks and the device's clock runs fifteen seconds a tick",()=>{
  const bounds={intensity:0.02,daylight:0.01,wind:0.05,logVisibility:0.1,wet:0.01,readingRange:0.1};
  const worst={intensity:0,daylight:0,wind:0,logVisibility:0,wet:0,readingRange:0};
  const clockStep=15*1000;
  for(const [seed,lat,lon,month,zone] of [[3,41.88,-87.63,11,360],[9,-33.87,151.21,0,-660],[21,36.1,-112.1,6,420]]){
    const start=Date.UTC(2026,month,3,7);
    let wall=start;
    const place={seed,lat,lon,start,clock:{now:()=>wall,zone:()=>zone}};
    let before=exposedWeather(skyState(place,0));
    for(let tick=1;tick<3*DAY/clockStep;tick++){
      wall=start+tick*clockStep;
      const now=exposedWeather(skyState(place,tick));
      worst.intensity=Math.max(worst.intensity,Math.abs(now.intensity-before.intensity));
      worst.daylight=Math.max(worst.daylight,Math.abs(now.daylight-before.daylight));
      worst.wind=Math.max(worst.wind,Math.hypot(now.wind[0]-before.wind[0],now.wind[1]-before.wind[1]));
      worst.logVisibility=Math.max(worst.logVisibility,Math.abs(Math.log(now.visibility/before.visibility)));
      worst.wet=Math.max(worst.wet,Math.abs(now.wet-before.wet));
      worst.readingRange=Math.max(worst.readingRange,Math.abs(now.readingRange-before.readingRange));
      before=now;
    }
  }
  for(const key of Object.keys(bounds))assert.ok(worst[key]<=bounds[key],key+" jumped "+worst[key]);
});

test("nothing advances while the world clock and the device's clock are stopped",()=>{
  const place={seed:4,lat:41.88,lon:-87.63,start:Date.UTC(2026,11,14,22),clock:fixedClock(Date.UTC(2026,11,14,22),360)};
  const tick=1234,rate=0;
  const frozen=JSON.stringify(skyState(place,tick));
  for(let frame=0;frame<600;frame++)assert.equal(JSON.stringify(skyState(place,tick+rate*frame)),frozen);
});

test("the exposed weather object is plain data with the documented fields",()=>{
  const state=skyState({seed:8,lat:41.88,lon:-87.63,start:Date.UTC(2026,11,14,15),clock:fixedClock(Date.UTC(2026,11,14,15),360)},100);
  const w=exposedWeather(state);
  assert.deepEqual(Object.keys(w).sort(),["air","condition","daylight","intensity","readingRange","visibility","wet","wind"]);
  assert.ok(CONDITIONS.includes(w.condition));
  assert.ok(w.intensity>=0&&w.intensity<=1&&w.daylight>=0&&w.daylight<=1);
  assert.ok(Array.isArray(w.wind)&&w.wind.length===2&&w.wind.every(Number.isFinite));
  assert.ok(w.visibility>0&&Number.isFinite(w.visibility));
  assert.deepEqual(JSON.parse(JSON.stringify(w)),w);
});

test("wind drift is zero in still air and scales with wind and time step",()=>{
  const pose={x:3,y:4,z:-2};
  assert.deepEqual(windDrift(pose,[0,0],0.5),{x:0,z:0});
  const one=windDrift(pose,[1.5,-0.5],0.1),two=windDrift(pose,[3,-1],0.1),long=windDrift(pose,[1.5,-0.5],0.3);
  assert.ok(one.x>0&&one.z<0);
  assert.ok(Math.abs(two.x-2*one.x)<1e-12&&Math.abs(two.z-2*one.z)<1e-12);
  assert.ok(Math.abs(long.x-3*one.x)<1e-12&&Math.abs(long.z-3*one.z)<1e-12);
  assert.deepEqual(windDrift(pose,[2,1],0),{x:0,z:0});
  assert.ok(windDrift({x:0,y:30,z:0},[1,0],1).x>windDrift({x:0,y:1,z:0},[1,0],1).x);
});

const W=160,H=96;
function frameAt(id,distance){
  const pixels=new Uint8Array(W*H*4);
  for(let k=0;k<W*H;k++){pixels.set([92,98,90,255],k*4);}
  const size=Math.round(0.34*H/(2*distance*Math.tan(Math.PI/6)));
  const x0=Math.floor(W/2-size/2),y0=Math.floor(H/2-size/2);
  const cells=labelCells(id).map(hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)));
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const px=x0+x,py=y0+y;
    if(px<0||py<0||px>=W||py>=H)continue;
    const cell=cells[Math.floor(y*6/size)*6+Math.floor(x*6/size)];
    pixels.set([...cell,255],(py*W+px)*4);
  }
  return {pixels,rect:[x0,y0,size,size]};
}

function weatherState(over){
  const base=skyState({seed:1,lat:41.88,lon:-87.63,start:Date.UTC(2026,5,21,17),clock:fixedClock(Date.UTC(2026,5,21,17),300)},0);
  return {...base,...over};
}
const LABEL_Y=1.26;
const states={
  clearDay:weatherState({daylight:1,night:0,cloud:0.05,fog:0,rain:0,snow:0,fogDensity:0.012}),
  fog:weatherState({daylight:1,night:0,cloud:0.55,fog:1,rain:0,snow:0,fogDensity:fogFor({fog:1,rain:0,snow:0})}),
  heavyRain:weatherState({daylight:0.8,night:0.1,cloud:1,fog:0.15,rain:1,snow:0,fogDensity:fogFor({fog:0.15,rain:1,snow:0})}),
  snow:weatherState({daylight:0.8,night:0.1,cloud:1,fog:0.25,rain:0,snow:1,fogDensity:fogFor({fog:0.25,rain:0,snow:1})}),
  clearNight:weatherState({daylight:0,night:1,cloud:0.05,fog:0,rain:0,snow:0,fogDensity:0.012}),
};

function readRate(state,distance,frames=120,seed=5){
  const random=rng(seed);
  let read=0,wrong=0;
  for(let f=0;f<frames;f++){
    for(const [,,id] of parcels){
      const {pixels,rect}=frameAt(id,distance);
      veilLabel(pixels,W,H,rect,labelSight(state,LABEL_Y+distance,LABEL_Y,distance,random),random);
      const result=readLabel(pixels,W,H);
      if(result&&result.id===id)read++;
      else if(result)wrong++;
    }
  }
  return {rate:read/(frames*parcels.length),wrong};
}

test("clear daylight reads every label inside the camera's resolution limit",()=>{
  const limit=resolutionLimit();
  assert.ok(limit>2&&limit<2.3,"limit "+limit);
  assert.equal(readingRange(states.clearDay,LABEL_Y),limit);
  for(const d of [0.6,1,1.6,2]){
    const {rate,wrong}=readRate(states.clearDay,d,20);
    assert.equal(rate,1,"clear at "+d);
    assert.equal(wrong,0);
  }
});

test("fog shortens the reading range and nothing beyond it is ever read",()=>{
  const clear=readingRange(states.clearDay,LABEL_Y),fog=readingRange(states.fog,LABEL_Y);
  assert.ok(fog<clear/1.4,"fog "+fog+" clear "+clear);
  for(const d of [fog+0.05,fog+0.3,clear+0.1]){
    const {rate,wrong}=readRate(states.fog,d,60,11);
    assert.equal(rate,0,"fog read at "+d);
    assert.equal(wrong,0);
  }
});

test("fog, heavy rain, snow and night slow reading at hover height without misreading",()=>{
  const hover=readRate(states.clearDay,1,60);
  assert.equal(hover.rate,1);
  for(const name of ["fog","heavyRain","snow","clearNight"]){
    const near=readRate(states[name],1,80,17);
    assert.ok(near.rate<0.98,name+" reads everything at hover height "+near.rate);
    assert.ok(near.rate>0.05,name+" never reads at hover height "+near.rate);
    assert.equal(near.wrong,0,name+" misread");
    assert.ok(readingRange(states[name],LABEL_Y)<readingRange(states.clearDay,LABEL_Y),name);
  }
});

test("degraded frames never decode to another parcel",()=>{
  const random=rng(77);
  let wrong=0,read=0;
  for(let f=0;f<300;f++){
    const fog=random(),rain=random()*(random()<0.5),snow=random()*(random()<0.3),daylight=random();
    const state=weatherState({daylight,night:1-daylight,cloud:random(),fog,rain,snow,fogDensity:fogFor({fog,rain,snow})});
    const d=0.5+random()*2;
    const [,,id]=parcels[f%parcels.length];
    const {pixels,rect}=frameAt(id,d);
    veilLabel(pixels,W,H,rect,labelSight(state,LABEL_Y+d,LABEL_Y,d,random),random);
    const result=readLabel(pixels,W,H);
    if(result&&result.id!==id)wrong++;
    if(result)read++;
  }
  assert.equal(wrong,0);
  assert.ok(read>30);
});

test("colours added for weather and night stay clear of label cyan and dock magenta in day and night light",()=>{
  const lin=c=>(c/=255)<=.04045?c/12.92:((c+.055)/1.055)**2.4;
  const lights={day:[[1,1,1],kelvin(5600),kelvin(6500),kelvin(9000)],night:[kelvin(2000),kelvin(2700),kelvin(12000),kelvin(14000)]};
  const entries=Object.entries(SKY_COLOURS);
  assert.ok(entries.length>=10);
  for(const [name,colour] of entries){
    for(const [when,list] of Object.entries(lights)){
      for(const light of list){
        const [r,g,b]=colour.map((v,i)=>v*light[i]);
        const magenta=Math.max(lin(201)/Math.max(r,1e-9),lin(136)/Math.max(b,1e-9))/(g>0?Math.min(6,lin(94)/g):6);
        const cyan=Math.max(lin(181)/Math.max(g,1e-9),lin(191)/Math.max(b,1e-9))/(r>0?Math.min(6,lin(69)/r):6);
        assert.ok(magenta>=2.5&&cyan>=2.5,name+" in "+when+" light "+light.map(v=>v.toFixed(2)));
      }
    }
  }
});

test("sky and fog colours stay clear of the markers through a whole simulated day of weather",()=>{
  const lin=c=>(c/=255)<=.04045?c/12.92:((c+.055)/1.055)**2.4;
  const safe=([r,g,b])=>{
    const magenta=Math.max(lin(201)/Math.max(r,1e-9),lin(136)/Math.max(b,1e-9))/(g>0?Math.min(6,lin(94)/g):6);
    const cyan=Math.max(lin(181)/Math.max(g,1e-9),lin(191)/Math.max(b,1e-9))/(r>0?Math.min(6,lin(69)/r):6);
    return magenta>=2.5&&cyan>=2.5;
  };
  for(const [lat,lon,month] of [[41.88,-87.63,11],[-33.87,151.21,0],[64.1,-21.9,1]]){
    const start=Date.UTC(2026,month,2),clockStep=15*1000;
    let wall=start;
    const place={seed:13,lat,lon,start,clock:{now:()=>wall,zone:()=>0}};
    for(let tick=0;tick<DAY/clockStep;tick+=7){
      wall=start+tick*clockStep;
      const colours=skyColours(skyState(place,tick));
      for(const key of ["zenith","horizon","fog","ground"])assert.ok(safe(colours[key]),key+" at tick "+tick+" "+colours[key].map(v=>v.toFixed(3)));
    }
  }
});

test("place coordinates come from the mapped district, then the city index, then an assumed meridian",()=>{
  const map={source:"https://api.openstreetmap.org/api/0.6/map?bbox=-87.6368,41.8790,-87.6256,41.8870"};
  const chicago=placeFor({kind:"city",label:"Chicago, Illinois, US",profile:{latitude:40,map}},[],360);
  assert.ok(Math.abs(chicago.lat-41.883)<0.001&&Math.abs(chicago.lon+87.6312)<0.001);
  assert.equal(chicago.source,"mapped district");
  const index=[{name:"Sydney",center:[-33.8625,151.2115]},{name:"Paris",center:[48.859,2.2945]}];
  const sydney=placeFor({kind:"city",label:"Sydney, New South Wales, AU",profile:{latitude:-35}},index,360);
  assert.ok(Math.abs(sydney.lat+33.8625)<1e-9&&Math.abs(sydney.lon-151.2115)<1e-9);
  assert.equal(sydney.source,"city index");
  const nova=placeFor({kind:"city",label:"Sydney, Nova Scotia, CA",profile:{latitude:45}},index,360);
  assert.equal(nova.source,"assumed meridian");
  assert.equal(nova.lat,47.5);
  assert.equal(nova.lon,-90);
  const canyon=placeFor({kind:"canyon"},index,300);
  assert.equal(canyon.lon,-75);
  assert.ok(canyon.lat>30&&canyon.lat<40);
});

test("water past the edge of a city is exactly the city's own water colour so it adds no new hue to the drone camera",()=>{
  const lin=c=>(c/=255)<=.04045?c/12.92:((c+.055)/1.055)**2.4;
  const cityWater=[0x2f,0x6f,0x86].map(lin);
  SITE_WATER.forEach((v,i)=>assert.ok(Math.abs(v-cityWater[i])<0.002,"channel "+i));
  assert.ok(SKY_COLOURS.surroundLand&&SKY_COLOURS.foam);
});

test("exposure opens up smoothly as daylight goes and never jumps between ticks",()=>{
  assert.equal(exposureFor({daylight:1}),EXPOSURE.day);
  assert.equal(exposureFor({daylight:0}),EXPOSURE.night);
  assert.ok(EXPOSURE.night>EXPOSURE.day);
  let last=exposureFor({daylight:0});
  for(let k=1;k<=100;k++){
    const next=exposureFor({daylight:k/100});
    assert.ok(next<=last+1e-12&&last-next<0.02);
    last=next;
  }
});

test("sky reflections mirror the sky on glossy surfaces without adding a second ambient light",()=>{
  const chunk=THREE.ShaderChunk.lights_fragment_maps;
  assert.match(chunk,/getIBLIrradiance/);
  const specular=specularSky(chunk);
  assert.doesNotMatch(specular,/getIBLIrradiance/);
  assert.match(specular,/getIBLRadiance/);
  assert.equal(specularSky(specular),specular);
  assert.equal(specularSky("nothing to change"),null);
});

test("the sky reflection refresh does one small piece of work per frame and rests between refreshes",()=>{
  let stage=-1,dueAt=0;
  const log=[];
  for(let frame=0;frame<400;frame++){
    const now=frame*16;
    const next=environmentWork(stage,now,dueAt);
    stage=next.stage;dueAt=next.dueAt;
    log.push({now,work:next.work});
  }
  const busy=log.filter(f=>f.work);
  assert.deepEqual(busy.slice(0,7).map(f=>f.work),["face 0","face 1","face 2","face 3","face 4","face 5","filter"]);
  assert.deepEqual(busy.slice(0,7).map(f=>f.now),[0,16,32,48,64,80,96]);
  const second=busy[7];
  assert.equal(second.work,"face 0");
  assert.ok(second.now>=96+ENVIRONMENT.every&&second.now<96+ENVIRONMENT.every+32,"rests "+ENVIRONMENT.every+" ms");
  assert.ok(ENVIRONMENT.size<=128);
});

test("open country goes properly dark at night while a city keeps its sky glow, and days are unchanged",()=>{
  const at=(glow,hour)=>look(3,0,"drift",{sky:{hour,condition:"clear",intensity:1}},null,{seed:5,lat:36.1,lon:-112.1,start:Date.UTC(2026,11,15,7),clock:fixedClock(Date.UTC(2026,11,15,7),420),glow});
  const light=l=>(l.sun.intensity*Math.max(0,l.sun.dir[1])+l.hemi.intensity)/l.exposure;
  const [openNoon,cityNoon,openNight,cityNight]=[at(0,12.5),at(1,12.5),at(0,0),at(1,0)];
  assert.ok(Math.abs(light(openNoon)-light(cityNoon))<1e-9,"days match");
  assert.ok(Math.abs(cityNight.hemi.intensity/cityNight.exposure-0.42)<1e-9,"city nights are as before");
  assert.ok(light(openNight)<light(openNoon)/18,"open night "+light(openNight).toFixed(3)+" against noon "+light(openNoon).toFixed(3));
  assert.ok(light(openNight)<light(cityNight)*0.4);
  assert.ok(Math.max(...openNight.haze.color)<Math.max(...cityNight.haze.color)*0.4,"night haze darkens with the land");
  assert.equal(nightLight({glow:1}),NIGHT_LIGHT.city);
  assert.equal(nightLight({glow:0}),NIGHT_LIGHT.open);
  assert.equal(skyState({seed:1,lat:41.88,lon:-87.63,start:0,clock:fixedClock(0)},0).glow,1);
});
