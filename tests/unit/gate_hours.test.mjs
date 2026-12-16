import test from "node:test";
import assert from "node:assert/strict";
import * as checks from "../../scripts/world_checks.js";
import * as LW from "../../scripts/living_world.js";
import {skyState} from "../../scripts/sky.js";

const MINUTE=60000,HOUR=3600000;
const CHICAGO={lat:41.88,lon:-87.63};
const DEVICE_ZONE=360;
const deviceShows=(hour,minute=0)=>Date.UTC(2026,2,20,hour,minute)+DEVICE_ZONE*MINUTE;
const STEP=6*HOUR+37*MINUTE;

function deviceClock(start){
  let now=start;
  return {now:()=>now,zone:()=>DEVICE_ZONE,step:ms=>{now+=ms;}};
}
const placeOn=clock=>({seed:7,...CHICAGO,start:deviceShows(0),glow:1,clock});
const BANDS={night:h=>h>=21||h<4,dawn:h=>h>=5&&h<8,noon:h=>h>=11&&h<13,dusk:h=>h>=16&&h<20};
const bandOf=hour=>Object.keys(BANDS).find(name=>BANDS[name](hour))??"between";

function rendered(look,place){
  const state=checks.lookState(look);
  return LW.look(state.seed,state.tick,state.mode,state.over,state.range,place);
}

test("every look in the gate plan names an hour, spread over the whole day and covering night, dawn, noon and dusk",()=>{
  const plan=checks.lookPlan(LW);
  assert.ok(plan.length>=216);
  for(const look of plan)assert.ok(Number.isFinite(look.hour)&&look.hour>=0&&look.hour<24,look.name+" names hour "+look.hour);
  const counts={night:0,dawn:0,noon:0,dusk:0,between:0};
  for(const look of plan)counts[bandOf(look.hour)]++;
  for(const name of Object.keys(BANDS))assert.ok(counts[name]>=plan.length/24,name+" has "+counts[name]+" looks");
  const hours=new Set(plan.map(look=>Math.floor(look.hour)));
  assert.equal(hours.size,24,"every hour of the day is covered");
  const sorted=plan.map(look=>look.hour).sort((a,b)=>a-b);
  const gaps=sorted.map((hour,i)=>i?hour-sorted[i-1]:hour+24-sorted.at(-1));
  assert.ok(Math.max(...gaps)<1.5,"widest gap between named hours "+Math.max(...gaps).toFixed(2)+" h");
  for(const look of plan.filter(l=>l.name==="night dim"))assert.equal(bandOf(look.hour),"night","night dim at "+look.hour);
  for(const look of plan.filter(l=>l.name==="noon glare"))assert.equal(bandOf(look.hour),"noon","noon glare at "+look.hour);
});

test("the named hours light a real place as they say: dark at night, full day at noon, half light at dawn and dusk",()=>{
  const place=placeOn(deviceClock(deviceShows(3)));
  const plan=checks.lookPlan(LW);
  const daylight=band=>plan.filter(look=>bandOf(look.hour)===band).map(look=>rendered(look,place).sky.daylight);
  for(const value of daylight("night"))assert.ok(value<0.05,"night daylight "+value);
  for(const value of daylight("noon"))assert.ok(value>0.95,"noon daylight "+value);
  const twilight=[...daylight("dawn"),...daylight("dusk")];
  assert.ok(twilight.some(value=>value>0.05&&value<0.95),"some dawn or dusk look is in half light");
  assert.ok(twilight.some(value=>value>=0.95),"some dawn or dusk look is in full light");
});

test("a look renders the same on a sky site after the device clock has moved on, as the gate's repeat render needs",()=>{
  const plan=checks.lookPlan(LW);
  const clock=deviceClock(deviceShows(3));
  const place=placeOn(clock);
  const sample=[...plan.slice(0,6),...plan.filter(look=>look.name==="random").slice(0,10)];
  const first=sample.map(look=>rendered(look,place));
  clock.step(STEP);
  const again=sample.map(look=>rendered(look,place));
  sample.forEach((look,i)=>{
    assert.deepEqual(again[i],first[i],look.name+" "+i+" changed when the clock moved");
    assert.ok(Math.abs(first[i].sky.hour-look.hour)<1e-9,look.name+" shows "+first[i].sky.hour+" for "+look.hour);
  });
});

test("the gate's state still pauses the world and keeps each extreme's own overrides",()=>{
  for(const look of checks.lookPlan(LW)){
    const state=checks.lookState(look);
    assert.equal(state.paused,true);
    assert.deepEqual([state.seed,state.tick,state.mode,state.range,state.quality],[look.seed,look.tick,look.mode,look.range,look.quality]);
    for(const [key,value] of Object.entries(look.over??{}))assert.equal(state.over[key],value,look.name+" keeps "+key);
  }
});

test("a pinned hour names the very same instant from any moment of the device's day",()=>{
  const devices=[[CHICAGO,360],[{lat:35.68,lon:139.69},-540],[{lat:-33.87,lon:151.21},-660]];
  for(const [city,zone] of devices){
    const midnight=Date.UTC(2026,11,15,0)+zone*MINUTE;
    for(const hour of [0,5.75,12,13.2345678,18.5,23.999]){
      const at=seconds=>skyState({seed:7,...city,start:midnight,glow:1,clock:{now:()=>midnight+seconds*1000,zone:()=>zone}},0,{hour}).ms;
      const first=at(1);
      for(let seconds=37;seconds<86400;seconds+=997)assert.equal(at(seconds),first,city.lon+" hour "+hour+" read at second "+seconds);
    }
  }
});

test("a page with no pin still follows the device clock",()=>{
  const clock=deviceClock(deviceShows(3));
  const place=placeOn(clock);
  const before=LW.look(11,500,"drift",null,null,place).sky.hour;
  clock.step(STEP);
  const after=LW.look(11,500,"drift",null,null,place).sky.hour;
  assert.ok(Math.abs(before-3)<1e-9,"starts at "+before);
  assert.ok(Math.abs(after-before-STEP/HOUR)<1e-9,"moved from "+before+" to "+after);
});
