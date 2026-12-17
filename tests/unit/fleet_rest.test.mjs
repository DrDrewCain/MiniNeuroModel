import test from "node:test";
import assert from "node:assert/strict";
import {trappedGroup,columnGroup,unplannedGroup,flyGroup} from "./rest_groups.mjs";
import {droneLimits} from "../../scripts/drone_limits.js";
import {flownPath} from "../../scripts/flight.js";

test("the group Tokyo seed 2 left standing at 3846 s, all sent off in one tick with one sent to the place another still holds, has every sent drone moving within 60 s and arriving",()=>{
  const {sent,longest,unfinished}=flyGroup(trappedGroup);
  assert.deepEqual(sent.filter(i=>longest[i]>60).map(i=>"D"+(i+1)+" stood "+longest[i].toFixed(1)+" s"),[]);
  assert.deepEqual(unfinished.map(i=>"D"+(i+1)),[],"these never arrived");
});

test("in that group the first drone whose way is planned sets off while the others are still being planned, not in the same frame as the next",()=>{
  const {sent,setOff}=flyGroup(trappedGroup);
  assert.ok(sent.every(i=>setOff[i]!==null),"some never set off: "+sent.map(i=>"D"+(i+1)+" "+setOff[i]).join(", "));
  const [first,second]=sent.map(i=>setOff[i]).sort((a,b)=>a-b);
  assert.ok(first<second,"the first two set off together at frame "+first);
});

test("the column Tokyo seed 2 left standing at 4497 s, a drone hovering above its pickup with another drone in that column below it, has every sent drone moving within 60 s and arriving",()=>{
  const {sent,longest,unfinished}=flyGroup(columnGroup);
  assert.deepEqual(sent.filter(i=>longest[i]>60).map(i=>"D"+(i+1)+" stood "+longest[i].toFixed(1)+" s"),[]);
  assert.deepEqual(unfinished.map(i=>"D"+(i+1)),[],"these never arrived");
});

test("the group Tokyo seed 2 left standing at 3878 s, where one drone's way is not found even after 50 million planning steps, still has every sent drone moving within 60 s and arriving",()=>{
  const {sent,longest,unfinished}=flyGroup(unplannedGroup);
  assert.deepEqual(sent.filter(i=>longest[i]>60).map(i=>"D"+(i+1)+" stood "+longest[i].toFixed(1)+" s"),[]);
  assert.deepEqual(unfinished.map(i=>"D"+(i+1)),[],"these never arrived");
});

for(const [name,group] of [["trapped group at 3846 s",trappedGroup],["column at 4497 s",columnGroup],["group at 3878 s",unplannedGroup]]){
  test("in the Tokyo seed 2 "+name+", a drone that sets off while the others are still being planned never jumps ahead along its way: in no frame does any drone move faster across than its cruise, up than its climb or down than its descent",()=>{
    const {fastest}=flyGroup(group),limits={across:droneLimits.cruise,up:droneLimits.climb,down:droneLimits.descent},rounding=1e-9;
    assert.deepEqual(fastest.flatMap((top,i)=>Object.entries(limits).filter(([way,limit])=>top[way]>limit*(1+rounding)).map(([way])=>"D"+(i+1)+" "+way+" at "+top[way].toFixed(3)+" m/s")),[]);
  });
  test("in the Tokyo seed 2 "+name+", no two drones ever come inside the separation of 1.2 scene units across and 1 above",()=>{
    assert.deepEqual(flyGroup(group).tooNear,[]);
  });
}

test("with planning ten times slower, so that drones are held longer for the time planning took, no two drones in the Tokyo seed 2 trapped group at 3846 s ever come inside the separation",()=>{
  assert.deepEqual(flyGroup(trappedGroup,{lookCost:20}).tooNear,[]);
});

test("the Tokyo seed 2 trapped group, with other planning run between the fleet's ticks while it settles, settles exactly as without it: the settle's limit counts only its own search",()=>{
  const across=[{x:-188.9,y:2.8,z:-179.6},{x:-19.6,y:10.3,z:112.3}];
  const planningElsewhere=(space,n)=>{if(n<300)for(let k=0;k<10;k++)flownPath(space,...across);};
  const plain=flyGroup(trappedGroup),busy=flyGroup(trappedGroup,{between:planningElsewhere});
  assert.deepEqual(busy.rows,plain.rows);
  assert.deepEqual(busy.setOff,plain.setOff);
});
