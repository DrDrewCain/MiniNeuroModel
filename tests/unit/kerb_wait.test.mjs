import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph,drawnSolids,railPillars} from "../../scripts/city_layer.js";
import {groundObstacles,groundNetwork,streetLife,streetFleet,dockApron} from "../../scripts/ground.js";

const CHICAGO=process.env.CHICAGO_LAYER??new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url);
const KYIV=new URL("../../assets/cities/kyiv.json.gz",import.meta.url);
const LONGEST_STILL_S=90;

function city(file,home,seed){
  const loop=cityArea(JSON.parse(gunzipSync(readFileSync(file))),0),graph=streetGraph(loop),scale=loop.scale;
  const {outlines,parts}=drawnSolids(loop);
  const obstacles=groundObstacles({buildings:[...outlines,...parts].map(b=>b.rings),water:loop.water.map(w=>w.rings),posts:railPillars(loop)});
  const net=groundNetwork(graph,{obstacles,scale});
  let life=null;
  const fleet=streetFleet(net,()=>life,{home,count:1,seed});
  life=streetLife(graph,obstacles,{scale,seed,keep:dockApron(fleet)});
  return {life,scale,home};
}

function stillest({life,scale,home},seconds,dt=1/60){
  const was=new Map(),still=new Map();
  let worst={seconds:0};
  for(let t=0;t<seconds;t+=dt){
    life.focusOn([{x:home[0],z:home[1]}]);
    life.step(dt);
    for(const w of life.walkers){
      const p=was.get(w);
      was.set(w,{x:w.pose.x,z:w.pose.z});
      if(!w.way||!p||w.standing){still.delete(w);continue;}
      if(Math.hypot(w.pose.x-p.x,w.pose.z-p.z)/scale>1e-5){still.delete(w);continue;}
      const run=(still.get(w)??0)+dt;
      still.set(w,run);
      if(run>worst.seconds)worst={seconds:+run.toFixed(1),who:life.walkers.indexOf(w),way:w.way.edge.class,next:w.next?.edge.class??null,kerb:w.kerb,x:+w.pose.x.toFixed(1),z:+w.pose.z.toFixed(1)};
    }
  }
  return worst;
}

test("a person at a kerb whose crossing is held by a standing car while the light lets them go walks away after 4 s instead of waiting for the car: over three minutes at the page's frame rate in Chicago nobody outside a station queue stands still for more than "+LONGEST_STILL_S+" s",()=>{
  const worst=stillest(city(CHICAGO,[-150,40],7),180);
  assert.ok(worst.seconds<=LONGEST_STILL_S,JSON.stringify(worst));
});

test("the same holds over three minutes in Kyiv",()=>{
  const worst=stillest(city(KYIV,[0,0],7),180);
  assert.ok(worst.seconds<=LONGEST_STILL_S,JSON.stringify(worst));
});
