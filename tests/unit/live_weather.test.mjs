import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as sky from "../../scripts/sky.js";
import {WORLD_SCALE} from "../../scripts/city_layer.js";

const MINUTE=60000,HOUR=3600000,DAY=86400000;
const near=(a,b,eps=1e-9)=>Math.abs(a-b)<=eps;
const page=()=>readFileSync(new URL("../../scripts/world_lab.html",import.meta.url),"utf8");
const clockAt=(now,zone=360)=>({now:()=>now,zone:()=>zone});
const placeAt=(now,extra={})=>({seed:11,lat:41.88,lon:-87.63,start:now-5*HOUR,clock:clockAt(now),...extra});
const READING=Object.freeze({temperature:-3.4,humidity:.81,windSpeed:6.2,windGust:11.8,windFrom:250,rain:1.2,snow:.2,cloud:.96,visibility:2400,code:71,thunder:false,freezing:true});
const answer=(reading=READING,extra={})=>({source:"live",provider:"Open-Meteo",observed:Date.UTC(2026,11,15,0,30),fetched:Date.UTC(2026,11,15,0,35),reading:{...reading},...extra});

test("a reading becomes the sky's own weather: cloud, snow, rain, fog and wind toward where it blows",()=>{
  const snowy=sky.liveSky(READING);
  assert.equal(snowy.condition,"snow");
  assert.ok(near(snowy.cloud,.96));
  assert.ok(snowy.snow>=.3&&snowy.snow<=1&&snowy.rain>0);
  assert.ok(near(snowy.speed,6.2)&&near(snowy.gust,11.8));
  const east=sky.liveSky({...READING,windFrom:270}).toward,south=sky.liveSky({...READING,windFrom:0}).toward;
  assert.ok(near(east[0],1)&&near(east[1],0,1e-12),"a west wind blows toward +x, east: "+east);
  assert.ok(near(south[0],0,1e-12)&&near(south[1],1),"a north wind blows toward +z, south: "+south);
  const [x,z]=sky.liveSky({...READING,windFrom:45}).toward;
  const bearing=(Math.atan2(x,-z)*180/Math.PI+360)%360;
  assert.ok(near(bearing,225,1e-9),"the page's own bearing reads it as blowing toward 225: "+bearing);
  const storm=sky.liveSky({...READING,code:95,thunder:true,rain:0,snow:0,temperature:22,freezing:false});
  assert.equal(storm.condition,"rain");
  assert.ok(storm.rain>=.8,"thunder brings rain heavy enough for lightning");
  const fog=sky.liveSky({...READING,code:45,rain:0,snow:0,visibility:300,windSpeed:1,windGust:2,cloud:1});
  assert.equal(fog.condition,"fog");
  assert.ok(fog.fog>0&&fog.fog<.75,"a measured visibility sets the fog, not the code: "+fog.fog);
  assert.ok(near(sky.liveSky({...READING,code:45,rain:0,snow:0,visibility:null}).fog,.75),"the code sets it only when no visibility is reported");
  assert.equal(sky.liveSky({...READING,code:1,rain:0,snow:0,cloud:.2,visibility:800,windSpeed:1,windGust:2}).condition,"fog","air that hides a kilometre is fog whatever the code");
  const clear=sky.liveSky({...READING,code:0,rain:0,snow:0,cloud:.05,visibility:24000,windSpeed:2,windGust:4});
  assert.deepEqual([clear.condition,clear.rain,clear.snow,clear.fog],["clear",0,0,0]);
  assert.equal(sky.liveSky({...READING,code:3,rain:0,snow:0,cloud:.9,visibility:20000,windSpeed:3,windGust:5}).condition,"overcast");
  assert.equal(sky.liveSky({...READING,code:2,rain:0,snow:0,cloud:.4,visibility:20000,windSpeed:13,windGust:19}).condition,"wind");
  assert.ok(sky.liveSky({...READING,rain:0,snow:0,code:3,visibility:null}).fog===0,"no visibility reported means no fog from it");
});

test("live wind stays alive between readings, between the sustained speed and the gust and never above",()=>{
  const now=Date.UTC(2026,11,15,0,40);
  const place=placeAt(now);
  place.live=sky.nextLive(null,answer(),now-10*MINUTE);
  let low=Infinity,high=-Infinity;
  for(let s=0;s<600;s++){
    place.clock=clockAt(now+s*1000);
    const state=sky.skyState(place,100);
    const speed=Math.hypot(...state.wind)*sky.AIR_SCALE.wind;
    assert.ok(speed>=6.2-1e-9&&speed<=11.8+1e-9,"speed "+speed+" at "+s+" s");
    low=Math.min(low,speed);high=Math.max(high,speed);
    const [x,z]=state.wind;
    assert.ok(near((Math.atan2(x,-z)*180/Math.PI+360)%360,70,1e-6),"blows toward 70 degrees");
  }
  assert.ok(low<6.2+.25*5.6&&high>6.2+.75*5.6,"gusts come and go: "+low+" to "+high);
});

test("a new reading eases in over a minute instead of jumping",()=>{
  const now=Date.UTC(2026,11,15,0,40);
  const place=placeAt(now);
  place.live=sky.nextLive(null,answer(),now-20*MINUTE);
  const clearer=answer({...READING,cloud:.1,snow:0,rain:0,code:1,temperature:-1},{observed:Date.UTC(2026,11,15,0,45)});
  place.live=sky.nextLive(place.live,clearer,now);
  const at=ms=>{place.clock=clockAt(now+ms);return sky.skyState(place,100);};
  assert.ok(near(at(0).cloud,.96,1e-9));
  assert.ok(at(30000).cloud<.96&&at(30000).cloud>.1);
  assert.ok(near(at(sky.AIR_SCALE.ease).cloud,.1,1e-9));
  assert.ok(near(at(sky.AIR_SCALE.ease).air.temperature,-1));
  const again=sky.nextLive(place.live,clearer,now+5*MINUTE);
  assert.equal(again,place.live,"the same observation again is not eased twice");
  const staled=sky.nextLive(place.live,{...clearer,source:"stale"},now+11*MINUTE);
  assert.equal(staled.to.source,"stale");
  assert.equal(staled.to.observed,clearer.observed);
});

test("no reading, a bad reading or a switched-off feed leaves the seeded weather",()=>{
  const now=Date.UTC(2026,11,15,0,40);
  assert.equal(sky.nextLive(null,{source:"none",provider:null,observed:null,fetched:null,reading:null},now),null);
  for(const bad of [{temperature:"cold"},{windSpeed:-1},{windGust:Number.NaN},{cloud:2},{code:12},{rain:Infinity},{thunder:"yes"},{visibility:-5}])
    assert.equal(sky.nextLive(null,answer({...READING,...bad}),now),null,JSON.stringify(bad));
  assert.equal(sky.nextLive(null,answer(READING,{source:"other"}),now),null);
  assert.equal(sky.nextLive(null,null,now),null);
  const place=placeAt(now),seeded=JSON.stringify(sky.skyState(place,100));
  place.live=null;
  assert.equal(JSON.stringify(sky.skyState(place,100)),seeded);
  place.live=sky.nextLive(null,answer(),now);
  assert.notEqual(JSON.stringify(sky.skyState(place,100)),seeded);
  const pinnedLook=sky.skyState(place,100,{hour:12,condition:"rain",intensity:1});
  assert.equal(pinnedLook.condition,"rain","a pinned look still wins over live weather");
  assert.deepEqual([pinnedLook.air.source,pinnedLook.air.rain>0,pinnedLook.air.snow],["simulated",true,0],"and the machines feel the pinned weather, not the live reading");
});

test("wet ground and snow cover build up under live rain and snow and dry off after",()=>{
  const now=Date.UTC(2026,11,15,0,0);
  const rain={...READING,temperature:6,freezing:false,snow:0,rain:4,code:63};
  let live=sky.nextLive(null,answer(rain),now);
  const first=live.to.ground.wet;
  for(let k=1;k<=6;k++)live=sky.nextLive(live,answer(rain,{observed:now+k*10*MINUTE}),now+k*10*MINUTE);
  assert.ok(live.to.ground.wet>first&&live.to.ground.wet>.9,"wet "+first+" then "+live.to.ground.wet);
  const dry={...rain,rain:0,code:1,cloud:.2};
  for(let k=7;k<=30;k++)live=sky.nextLive(live,answer(dry,{observed:now+k*10*MINUTE}),now+k*10*MINUTE);
  assert.ok(live.to.ground.wet<.4,"dries over four hours: "+live.to.ground.wet);
  const snow={...READING,rain:0,snow:1.5,code:73};
  let white=sky.nextLive(null,answer(snow),now);
  for(let k=1;k<=12;k++)white=sky.nextLive(white,answer(snow,{observed:now+k*10*MINUTE}),now+k*10*MINUTE);
  assert.ok(white.to.ground.snowCover>.9);
  const cold={...snow,snow:0,code:2},warm={...cold,temperature:8,freezing:false};
  let frozen=white,thawing=white;
  for(let k=13;k<=36;k++){
    frozen=sky.nextLive(frozen,answer(cold,{observed:now+k*10*MINUTE}),now+k*10*MINUTE);
    thawing=sky.nextLive(thawing,answer(warm,{observed:now+k*10*MINUTE}),now+k*10*MINUTE);
  }
  assert.ok(frozen.to.ground.snowCover>.8&&thawing.to.ground.snowCover<.5,"snow lies below freezing and melts above: "+frozen.to.ground.snowCover+" / "+thawing.to.ground.snowCover);
});

test("machines read one air contract whatever the source",()=>{
  const keys=["source","observedAt","temperature","windSpeed","windGust","windToward","rain","snow","visibility","thunder","freezing","wet","snowCover"];
  const now=Date.UTC(2026,11,15,0,40);
  const seeded=sky.exposedWeather(sky.skyState(placeAt(now),100)).air;
  const place=placeAt(now);place.live=sky.nextLive(null,answer(),now-5*MINUTE);
  const live=sky.exposedWeather(sky.skyState(place,100)).air;
  for(const air of [seeded,live]){
    assert.deepEqual(Object.keys(air),keys);
    assert.ok(near(Math.hypot(...air.windToward),1,1e-9)&&air.windToward.length===2);
    assert.ok(air.windGust>=air.windSpeed&&air.windSpeed>=0);
    assert.ok(air.wet>=0&&air.wet<=1&&air.snowCover>=0&&air.snowCover<=1&&air.rain>=0&&air.snow>=0);
    assert.equal(typeof air.thunder,"boolean");assert.equal(typeof air.freezing,"boolean");
    assert.deepEqual(JSON.parse(JSON.stringify(air)),air);
  }
  assert.deepEqual([live.source,live.observedAt,live.temperature,live.windSpeed,live.windGust,live.rain,live.snow,live.visibility,live.thunder,live.freezing],
    ["live",Date.UTC(2026,11,15,0,30),-3.4,6.2,11.8,1.2,.2,2400,false,true]);
  assert.ok(near(live.windToward[0],Math.sin(70*Math.PI/180))&&near(live.windToward[1],-Math.cos(70*Math.PI/180)));
  assert.equal(seeded.source,"simulated");
  const shown=sky.skyState(placeAt(now),100);
  assert.equal(seeded.observedAt,shown.ms,"simulated air is observed at the moment the sky shows, so a pinned look renders the same when the device clock moves");
});

test("seeded air is physically plausible for the place, the season and the sky",()=>{
  const at=(lat,lon,iso,pin,zone=0)=>{const now=Date.parse(iso);return sky.exposedWeather(sky.skyState({seed:2,lat,lon,start:now,clock:clockAt(now,zone)},0,pin)).air;};
  const clear={condition:"clear",intensity:1};
  const chicagoJanuary=at(41.88,-87.63,"2026-01-20T21:00:00Z",{...clear,hour:15});
  const chicagoJuly=at(41.88,-87.63,"2026-07-20T20:00:00Z",{...clear,hour:15});
  const kyivJanuary=at(50.45,30.52,"2026-01-20T05:00:00Z",{...clear,hour:6});
  const singapore=at(1.29,103.85,"2026-01-20T07:00:00Z",{...clear,hour:15});
  const sydneyJanuary=at(-33.87,151.21,"2026-01-20T04:00:00Z",{...clear,hour:15});
  assert.ok(chicagoJanuary.temperature>-8&&chicagoJanuary.temperature<6,"Chicago January "+chicagoJanuary.temperature);
  assert.ok(chicagoJuly.temperature>20&&chicagoJuly.temperature<32,"Chicago July "+chicagoJuly.temperature);
  assert.ok(kyivJanuary.temperature>-18&&kyivJanuary.temperature<-2,"Kyiv January dawn "+kyivJanuary.temperature);
  assert.ok(singapore.temperature>24&&singapore.temperature<35,"Singapore "+singapore.temperature);
  assert.ok(sydneyJanuary.temperature>18&&sydneyJanuary.temperature<32,"Sydney summer "+sydneyJanuary.temperature);
  const snowing=at(41.88,-87.63,"2026-01-20T21:00:00Z",{condition:"snow",intensity:1,hour:15});
  assert.ok(snowing.temperature<=.5&&snowing.snow>0&&snowing.freezing===(snowing.temperature<=0));
  const springSnow=at(41.88,-87.63,"2026-04-10T20:00:00Z",{condition:"snow",intensity:1,hour:15});
  const springDry=at(41.88,-87.63,"2026-04-10T20:00:00Z",{condition:"overcast",intensity:1,hour:15});
  assert.ok(springDry.temperature>2&&springSnow.temperature<=.5,"snow falls only at or below half a degree: "+springSnow.temperature+" on a "+springDry.temperature+" day");
  const raining=at(41.88,-87.63,"2026-01-20T21:00:00Z",{condition:"rain",intensity:1,hour:15});
  assert.ok(raining.temperature>=1.5&&raining.rain>0&&raining.thunder===true,"heavy seeded rain can carry lightning");
  const windy=at(41.88,-87.63,"2026-07-20T20:00:00Z",{condition:"wind",intensity:1,hour:15});
  assert.ok(near(windy.windSpeed,3*sky.AIR_SCALE.wind)&&near(windy.windGust,1.5*windy.windSpeed));
  const foggy=at(41.88,-87.63,"2026-07-20T20:00:00Z",{condition:"fog",intensity:1,hour:15});
  assert.ok(foggy.visibility<200&&chicagoJuly.visibility>10000,"fog hides the street: "+foggy.visibility+" against "+chicagoJuly.visibility);
  assert.deepEqual(at(41.88,-87.63,"2026-07-20T20:00:00Z",{...clear,hour:15}),chicagoJuly,"the same moment gives the same air");
});

test("the scene draws the air's visibility through its own 1.25 km haze by one extinction law, live and seeded",()=>{
  const metres=state=>state.visibility*sky.AIR_SCALE.metres;
  const haze=sky.visibilityFor(sky.fogFor({fog:0,rain:0,snow:0}))*sky.AIR_SCALE.metres;
  const gap=(drawn,air)=>Math.abs(1/drawn-(1/Math.min(air,sky.AIR_SCALE.clearView)+1/haze-1/sky.AIR_SCALE.clearView))*drawn;
  assert.equal(sky.AIR_SCALE.metres,1/WORLD_SCALE,"a scene unit is the map's own four metres");
  assert.ok(near(haze,1251.84,.01),"the clearest the scene draws: "+haze);
  const now=Date.UTC(2026,11,15,1,35);
  for(const reading of [READING,{...READING,code:0,rain:0,snow:0,cloud:.1},{...READING,code:95,thunder:true,rain:20,snow:0,temperature:22,freezing:false}])
    for(const visibility of [26900,20000,5000,2400,1000,300,120,60]){
      const place=placeAt(now);place.live=sky.nextLive(null,answer({...reading,visibility}),now-5*MINUTE);
      const state=sky.skyState(place,100);
      assert.equal(state.air.visibility,visibility);
      assert.ok(gap(metres(state),visibility)<1e-9,"live "+visibility+" m under code "+reading.code+" draws "+metres(state)+" m");
    }
  const clear=placeAt(now);clear.live=sky.nextLive(null,answer({...READING,code:0,rain:0,snow:0,cloud:.11,visibility:26900}),now-5*MINUTE);
  assert.ok(near(metres(sky.skyState(clear,100)),haze,1e-9),"air clearer than 20 km draws the scene's clearest");
  const thick=placeAt(now);thick.live=sky.nextLive(null,answer({...READING,code:45,rain:0,snow:0,visibility:0}),now-5*MINUTE);
  assert.ok(near(metres(sky.skyState(thick,100)),sky.visibilityFor(sky.fogFor({fog:1,rain:1,snow:1}))*sky.AIR_SCALE.metres,1e-9),"no air thinner than the scene's thickest fog is drawn");
  for(const pin of [null,{hour:15,condition:"clear",intensity:1},{hour:2,condition:"snow",intensity:.83},{hour:9,condition:"fog",intensity:1},{hour:20,condition:"rain",intensity:.6}]){
    const state=sky.skyState(placeAt(now),100,pin);
    assert.ok(gap(metres(state),state.air.visibility)<1e-9,"seeded "+(pin?.condition??"weather")+": air "+state.air.visibility+" m, drawn "+metres(state)+" m");
  }
});

test("live weather is asked only in an ordinary browser: seeded under ?check= and navigator.webdriver, ?weather=live opts in, ?weather=sim never asks",()=>{
  const wanted=(query,webdriver)=>sky.liveWeatherWanted(new URLSearchParams(query),webdriver);
  assert.equal(wanted("place=Chicago",false),true);
  assert.equal(wanted("place=Chicago",true),false,"a headless run is seeded unless it opts in");
  assert.equal(wanted("check=gate",false),false,"the vision gate is seeded");
  assert.equal(wanted("place=Chicago&weather=sim",false),false);
  assert.equal(wanted("place=Chicago&weather=live",true),true);
  assert.equal(wanted("check=gate&weather=live",false),true);
  assert.equal(wanted("weather=sim&check=gate",true),false);
  const text=page();
  assert.match(text,/const liveWanted = liveWeatherWanted\(params, navigator\.webdriver === true\);/);
  assert.match(text,/if \(!liveWanted \|\| !slug\) \{ showWeatherCredit\(null\); return; \}/);
  assert.match(text,/fetch\("\/weather\.json\?place=" \+ slug\)/);
  assert.equal(text.match(/\/weather\.json/g).length,1,"one place in the page asks for weather");
  assert.doesNotMatch(text,/open-meteo\.com\/v1|api\.open-meteo/,"the page never names the outside service's API");
});

test("the credit line says which weather is showing and credits Open-Meteo",()=>{
  const observed=new Date(2026,11,15,18,45).getTime();
  assert.deepEqual(sky.weatherCredit(null),{text:"Weather: simulated",link:null});
  assert.deepEqual(sky.weatherCredit({to:{source:"live",observed}}),{text:"Weather: live, Open-Meteo, 18:45",link:{text:"CC BY 4.0",href:"https://open-meteo.com/"}});
  assert.deepEqual(sky.weatherCredit({to:{source:"stale",observed:new Date(2026,11,15,7,5).getTime()}}),{text:"Weather: last reading 07:05, Open-Meteo",link:{text:"CC BY 4.0",href:"https://open-meteo.com/"}});
});
