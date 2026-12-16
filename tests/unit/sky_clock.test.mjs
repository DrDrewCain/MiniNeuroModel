import test from "node:test";
import assert from "node:assert/strict";
import {skyState,solarPosition} from "../../scripts/sky.js";
import {look,TICK_HZ} from "../../scripts/living_world.js";

const MINUTE=60000,HOUR=3600000;
const CITIES={
  chicago:{lat:41.88,lon:-87.63},
  tokyo:{lat:35.68,lon:139.69},
  sydney:{lat:-33.87,lon:151.21},
  reykjavik:{lat:64.15,lon:-21.94},
  longyearbyen:{lat:78.22,lon:15.65},
};
const ZONES={chicagoWinter:360,chicagoSummer:300,tokyo:-540,kolkata:-330,kathmandu:-345,london:0,aucklandSummer:-780,stJohns:210};
const deviceShows=(zone,year,month,day,hour,minute=0)=>Date.UTC(year,month,day,hour,minute)+zone*MINUTE;
const device=(wall,zone)=>({now:()=>wall,zone:()=>zone});
const placeAt=(city,wall,zone,extra={})=>({seed:7,...city,start:wall,clock:device(wall,zone),...extra});
const apart=(a,b)=>Math.abs(((a-b)%24+36)%24-12);
const timeOfDay=s=>({ms:s.ms,hour:s.hour,sun:s.sun,daylight:s.daylight,night:s.night});

test("every place shows the hour on the device's clock, on the device's date, with the sun's path of its own latitude",()=>{
  for(const [zoneName,zone] of Object.entries(ZONES)){
    for(const [hour,minute] of [[0,0],[6,30],[12,0],[16,30],[21,45]]){
      const wall=deviceShows(zone,2026,11,15,hour,minute),shown=hour+minute/60;
      for(const [name,city] of Object.entries(CITIES)){
        const state=skyState(placeAt(city,wall,zone),0);
        assert.ok(apart(state.hour,shown)<1/60,name+" on a "+zoneName+" device at "+shown+" shows "+state.hour);
        const sun=solarPosition(city.lat,city.lon,Date.UTC(2026,11,15,hour,minute)-city.lon/15*HOUR);
        assert.ok(Math.abs(state.sun.elevation-sun.elevation)<1e-9&&Math.abs(state.sun.azimuth-sun.azimuth)<1e-9,name+" "+zoneName+" "+shown+" sun");
      }
    }
  }
});

test("the place choice shows each place's own present hour from the same instant, and the device choice is the default",()=>{
  const wall=Date.UTC(2026,11,15,3);
  for(const [name,city] of Object.entries(CITIES)){
    const own=skyState(placeAt(city,wall,360,{hours:"place"}),0);
    assert.ok(apart(own.hour,3+city.lon/15)<1/60,name+" own hour "+own.hour);
    assert.equal(own.sun.elevation,solarPosition(city.lat,city.lon,wall).elevation);
    assert.deepEqual(skyState(placeAt(city,wall,360,{hours:"device"}),0),skyState(placeAt(city,wall,360),0));
  }
  assert.ok(apart(skyState(placeAt(CITIES.tokyo,wall,360),0).hour,21)<1/60);
});

test("an hour on the device's clock moves the sky one hour, and the world's ticks move it not at all",()=>{
  const start=deviceShows(360,2026,11,15,15);
  let wall=start;
  const place={seed:7,...CITIES.chicago,start,clock:{now:()=>wall,zone:()=>360}};
  const before=skyState(place,0);
  wall+=HOUR;
  const after=skyState(place,TICK_HZ*3600);
  assert.equal(after.ms-before.ms,HOUR);
  assert.ok(apart(after.hour,before.hour+1)<1e-9,"hour "+before.hour+" then "+after.hour);
  assert.ok(after.daylight<before.daylight,"the afternoon dims toward the 16:20 sunset");
  assert.deepEqual(timeOfDay(skyState(place,TICK_HZ*3600*4)),timeOfDay(after));
});

test("a page that has run for 37 minutes and a page loaded at that instant show the same time of day",()=>{
  const loaded=deviceShows(360,2026,11,15,16),ran=37*MINUTE,wall=loaded+ran;
  const running={seed:7,...CITIES.chicago,start:loaded,clock:device(wall,360)};
  const reloaded={seed:7,...CITIES.chicago,start:wall,clock:device(wall,360)};
  assert.deepEqual(timeOfDay(skyState(running,TICK_HZ*ran/1000)),timeOfDay(skyState(reloaded,0)));
});

test("midnight is night and noon is day on the device's clock in December and June, and the far north does not break",()=>{
  const at=(city,month,hour)=>{const zone=month===11?360:300;return skyState(placeAt(city,deviceShows(zone,2026,month,15,hour),zone),0);};
  for(const month of [11,5]){
    for(const name of ["chicago","tokyo","sydney"]){
      const midnight=at(CITIES[name],month,0),noon=at(CITIES[name],month,12);
      assert.equal(midnight.night,1,name+" midnight in month "+month);
      assert.equal(midnight.daylight,0,name+" midnight in month "+month);
      assert.equal(noon.daylight,1,name+" noon in month "+month);
      assert.equal(noon.night,0,name+" noon in month "+month);
    }
  }
  const icelandWinterNoon=at(CITIES.reykjavik,11,12),icelandSummerMidnight=at(CITIES.reykjavik,5,0);
  assert.equal(at(CITIES.reykjavik,11,0).night,1);
  assert.ok(icelandWinterNoon.sun.elevation>0&&icelandWinterNoon.daylight>0.3&&icelandWinterNoon.daylight<0.8,"a low December sun "+icelandWinterNoon.daylight);
  assert.equal(at(CITIES.reykjavik,5,12).daylight,1);
  assert.ok(icelandSummerMidnight.sun.elevation<0&&icelandSummerMidnight.night<0.5&&icelandSummerMidnight.daylight>0,"a June white night "+icelandSummerMidnight.night);
  const polarNoon=at(CITIES.longyearbyen,11,12),midnightSun=at(CITIES.longyearbyen,5,0);
  assert.ok(polarNoon.sun.elevation<0&&polarNoon.night===1&&polarNoon.daylight===0,"polar night at noon");
  assert.ok(midnightSun.sun.elevation>0&&midnightSun.daylight===1&&midnightSun.night===0,"midnight sun");
  for(const state of [polarNoon,midnightSun,icelandWinterNoon,icelandSummerMidnight])
    for(const value of [state.ms,state.hour,state.daylight,state.night,state.sun.elevation,state.sun.azimuth,...state.sun.dir,state.visibility,state.fogDensity])assert.ok(Number.isFinite(value));
});

const tenMinutes=place=>{
  const runs=[];
  let wet=0,cover=0,flashes=0,wind=0;
  for(let tick=0;tick<TICK_HZ*600;tick++){
    const s=skyState(place(tick),tick);
    if(runs.at(-1)?.[0]!==s.condition)runs.push([s.condition,tick]);
    wet=Math.max(wet,s.wet);
    cover=Math.max(cover,s.snowCover);
    if(s.flash>0.01)flashes++;
    wind+=Math.hypot(...s.wind)/(TICK_HZ*600);
  }
  return {runs,wet:+wet.toFixed(6),cover:+cover.toFixed(6),flashes,wind:+wind.toFixed(6)};
};

test("ten minutes of page time from a December evening bring the same weather, wet ground, snow cover and lightning as before",()=>{
  const start=deviceShows(360,2026,11,15,16);
  const seen=tenMinutes(tick=>({seed:7,...CITIES.chicago,start,clock:device(start+tick*1000/TICK_HZ,360)}));
  assert.deepEqual(seen,{runs:[["overcast",0],["fog",31],["overcast",480],["clear",966],["rain",1418],["snow",1880],["wind",2366],["fog",2864],["rain",3360],["clear",3854],["wind",4369]],
    wet:0.819286,cover:0.426763,flashes:24,wind:0.805069});
  assert.deepEqual(tenMinutes(tick=>({seed:7,...CITIES.chicago,start,hours:"place",clock:device(start+tick*1000/TICK_HZ,-540)})),seen);
});

test("snow follows the device's date, not the weather's own fast clock",()=>{
  const conditions=(month,ranHours)=>{
    const start=Date.UTC(2026,month,15,18),seen=new Set();
    for(let tick=ranHours*3600*TICK_HZ;tick<(ranHours*3600+720)*TICK_HZ;tick+=4)
      seen.add(skyState({seed:7,...CITIES.chicago,start,clock:device(start+tick*1000/TICK_HZ,360)},tick).condition);
    return seen;
  };
  assert.equal(conditions(10,6).has("snow"),false,"Chicago in mid-November after six hours on the page");
  assert.equal(conditions(11,6).has("snow"),true,"Chicago in mid-December after six hours on the page");
  assert.equal(conditions(5,0).has("snow"),false,"Chicago in June");
});

test("a pinned hour and condition hold whatever the device's clock says, on the day the sky is showing",()=>{
  for(const hours of ["device","place"]){
    for(const wall of [deviceShows(360,2026,11,15,3),deviceShows(360,2026,11,15,21),deviceShows(-540,2026,5,15,12)]){
      const state=skyState(placeAt(CITIES.chicago,wall,360,{hours}),77,{hour:9.5,condition:"rain",intensity:0.7});
      assert.ok(apart(state.hour,9.5)<1e-9,hours+" pinned hour "+state.hour);
      assert.equal(state.condition,"rain");
      assert.equal(state.intensity,0.7);
      assert.equal(state.wet,0.7);
    }
  }
  const evening=skyState(placeAt(CITIES.chicago,deviceShows(360,2026,11,15,21),360),0,{hour:0,condition:"clear"});
  assert.ok(Math.abs(evening.ms-(Date.UTC(2026,11,15)-CITIES.chicago.lon/15*HOUR))<1,"midnight that began 15 December, not the one after");
});

test("the sky reads the time only from the clock it is given",()=>{
  const RealDate=Date;
  globalThis.Date=class extends RealDate{
    constructor(...parts){if(!parts.length)throw Error("read the device clock");super(...parts);}
    static now(){throw Error("read the device clock");}
  };
  try{
    const place=placeAt(CITIES.chicago,RealDate.UTC(2026,11,15,18),360);
    assert.ok(Number.isFinite(skyState(place,99).hour));
    assert.ok(Number.isFinite(skyState(place,99,{hour:3,condition:"fog"}).hour));
    assert.equal(look(3,40,"drift",null,null,place).sky.hour,skyState(place,40).hour);
    assert.equal(look(3,40,"drift").sky,undefined);
  }finally{
    globalThis.Date=RealDate;
  }
});
