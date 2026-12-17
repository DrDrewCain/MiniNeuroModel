import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite} from "../../scripts/city_layer.js";
import {expedition,airspace,packagesFor,formation,createFleet,heldTracks,routeFleet,headStart} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,createOrderStream} from "../../scripts/delivery.js";
import {createLedger} from "../../scripts/ledger.js";
import {droneLimits} from "../../scripts/drone_limits.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const frame=1/60,blank=new Uint8ClampedArray(160*96*4);
const cold={temperature:-15,windSpeed:8,windGust:12,windToward:[.6,.8]};
const chicago=placeDeliveryPoints(placeChargers(citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),{manifest,label:"chicago-downtown"})));

function memoryStore(){
  const kept=new Map();
  return {get:key=>kept.get(key)??null,set:(key,value)=>kept.set(key,value)};
}

function orderedFleet(site,{seed,air=null,every=30,levels,step=0.25}){
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const ledger=createLedger({vehicles:poses.map((_,i)=>({id:"D"+(i+1),kind:"drone"})),store:memoryStore(),now:()=>0,place:"chicago-downtown"});
  const books=[];
  let spent=0;
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy:createEnergy(space,6,levels?{levels}:{}),sliceMs:4,timer:()=>spent+=step,air:()=>air,
    ledger:{record:event=>{books.push({...event,at:fleet.clock});return ledger.record(event);},enrol:vehicle=>ledger.enrol(vehicle)}});
  const stream=createOrderStream(site,{seed,every,open:3});
  const tick=()=>{
    fleet.tick(frame);
    const order=stream.next(fleet.clock,fleet.openDeliveries);
    if(order)fleet.deliver(order);
    if(fleet.scanning)fleet.observe(blank,160,96);
  };
  return {fleet,space,poses,books,tick,scale:site.city?.scale??1};
}

function frameChecker({poses,scale,fleet}){
  const flatLimit=droneLimits.braking,liftLimit=Math.max(droneLimits.liftUp,droneLimits.liftBraking);
  let last=poses.map(p=>({...p})),was=poses.map(()=>null),worst=null;
  const check=()=>{
    poses.forEach((p,i)=>{
      const velocity=[(p.x-last[i].x)/frame/scale,(p.y-last[i].y)/frame/scale,(p.z-last[i].z)/frame/scale],before=was[i];
      if(before){
        const flat=Math.hypot(velocity[0]-before[0],velocity[2]-before[2])/frame,lift=Math.abs(velocity[1]-before[1])/frame;
        const over=Math.max(flat/flatLimit,lift/liftLimit);
        if(over>1+1e-6&&(!worst||over>worst.over))worst={over,drone:i+1,at:fleet.clock,flat,lift,speed:Math.hypot(before[0],before[2])};
      }
      was[i]=velocity;
    });
    last=poses.map(p=>({...p}));
  };
  return {check,get worst(){return worst;}};
}

function hourOfOrders(site,{seed,air,minutes}){
  const flight=orderedFleet(site,{seed,air}),frames=frameChecker(flight);
  flight.fleet.send("survey");
  for(let n=0;n<minutes*3600;n++){
    flight.tick();
    frames.check();
  }
  return {worst:frames.worst,books:flight.books,clock:flight.fleet.clock};
}

function overLimit(worst){
  return worst&&"D"+worst.drone+" at "+worst.at.toFixed(3)+" s changed its flat velocity at "+worst.flat.toFixed(2)+" m/s² and its vertical at "+worst.lift.toFixed(2)+" m/s² from "+worst.speed.toFixed(2)+" m/s";
}

function campFuzz(seed){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const pick=LW.rng(LW.hash(seed,"fuzz")),levels=Array.from({length:6},()=>30+70*pick());
  const flight=orderedFleet(site,{seed,every:20,levels,step:[.05,.25,2][seed%3]}),{fleet,space}=flight,frames=frameChecker(flight);
  const [x0,x1,z0,z1]=site.extent;
  const spot=()=>{
    for(let k=0;k<60;k++){
      const near=pick()<.5,x=near?space.home.x+(pick()-.5)*50:x0+(x1-x0)*(.08+.84*pick()),z=near?space.home.z+(pick()-.5)*50:z0+(z1-z0)*(.08+.84*pick());
      if(space.safe(x,Math.max(2.3,space.height(x,z)+.65),z))return [x,z];
    }
    return [space.home.x,space.home.z];
  };
  const act=index=>{
    const roll=pick(),drone=1+Math.floor(6*pick());
    if(roll<.3){const [x,z]=spot();fleet.errand(x,z,"c"+index);return;}
    if(roll<.42){fleet.send("stop");return;}
    if(roll<.6){fleet.send("resume");return;}
    if(roll<.68){fleet.send("survey");return;}
    if(roll<.72){fleet.send("return home");return;}
    if(roll<.77){const [x,z]=spot();fleet.send("fly to "+x.toFixed(1)+" "+z.toFixed(1));return;}
    if(roll<.82){fleet.send("D"+drone+" go recharge");return;}
    if(roll<.88){const [x,z]=spot();fleet.send("D"+drone+" go to "+x.toFixed(1)+" "+z.toFixed(1));return;}
    if(roll<.92){fleet.send("D"+drone+" home");return;}
    if(roll<.95){fleet.send("D"+drone+" hold");return;}
    if(roll<.98){fleet.send("D"+drone+" back to survey");return;}
    fleet.send("find the red parcel");
  };
  fleet.send("survey");
  for(let index=0;index<60;index++){
    const seconds=pick()<.35?.05+.6*pick():pick()<.7?1+5*pick():5+15*pick();
    for(let n=0;n<Math.round(seconds/frame);n++){flight.tick();frames.check();}
    act(index);
  }
  return frames.worst;
}

for(const {seed,minutes} of [{seed:21,minutes:75},{seed:8,minutes:60}]){
  test("an hour of mixed orders in cold Chicago wind, order seed "+seed+": however often a plan is replaced, no drone changes speed faster than its braking or lift limits in any frame, and the fleet still delivers in the last ten minutes",()=>{
    const {worst,books,clock}=hourOfOrders(chicago,{seed,air:cold,minutes});
    assert.equal(worst,null,overLimit(worst));
    assert.ok(books.some(book=>book.type==="delivered"&&book.at>clock-600),"nothing was delivered in the last ten minutes");
  });
}

test("sixty random clicks and commands at the camp, a second click during a descent among them, never change a drone's velocity faster than its braking or lift limits in any frame",()=>{
  for(const seed of [11,1,2,3,4,5,6,7,8,9]){
    const worst=campFuzz(seed);
    assert.equal(worst,null,"seed "+seed+": "+overLimit(worst));
  }
});

test("a plan replaced again and again before it is adopted always keeps a braked end: no held track ends while it moves, and no frame changes speed faster than braking",()=>{
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels")))),start={x:space.home.x,y:12,z:space.home.z,yaw:0};
  const cruise=droneLimits.cruise,frames=2400,stride=7;
  const flying=Float64Array.from({length:(frames+1)*stride},(_,k)=>{
    const n=Math.floor(k/stride);
    return [start.x+cruise*frame*n,start.y,start.z,cruise,0,0,0][k%stride];
  });
  let previous={tracks:[{data:flying,top:-1,end:frames}],index:0};
  for(let replan=0;replan<12;replan++){
    const [track]=heldTracks(space,previous,[start],120);
    const at=n=>[track.data[n*stride],track.data[n*stride+1],track.data[n*stride+2]];
    const end=track.end*stride;
    assert.deepEqual([track.data[end+3],track.data[end+4],track.data[end+5]],[0,0,0],"re-plan "+replan+": the held track ends at "+Math.hypot(track.data[end+3],track.data[end+5]).toFixed(2)+" m/s");
    for(let n=2;n<=track.end+1;n++){
      const [a,b,c]=[at(n-2),at(Math.min(n-1,track.end)),at(Math.min(n,track.end))];
      const change=Math.hypot(c[0]-2*b[0]+a[0],c[2]-2*b[2]+a[2])/frame/frame;
      assert.ok(change<=droneLimits.braking*(1+1e-6),"re-plan "+replan+", frame "+n+": speed changes at "+change.toFixed(2)+" m/s²");
    }
    previous={tracks:[track],index:60};
  }
});

const stride=7;
const campSite=()=>placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
const spaceOf=site=>airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));

function safeSpots(space,seed,count){
  const pick=LW.rng(LW.hash(seed,"spots")),perMetre=space.site.city?.scale??1,home=space.home,spots=[];
  for(let k=0;spots.length<count&&k<count*80;k++){
    const x=home.x+(pick()-.5)*120*perMetre,z=home.z+(pick()-.5)*120*perMetre,y=Math.max(2.3*perMetre,space.height(x,z)+.65*perMetre);
    if(space.safe(x,y,z))spots.push({x,y,z});
  }
  return spots;
}

function frameAt(data,n){
  const k=n*stride;
  return {x:data[k],y:data[k+1],z:data[k+2],vx:data[k+3],vy:data[k+4],vz:data[k+5],yaw:data[k+6]};
}

test("every frame of a planned flight before its last records the velocity that carried the drone into it, at the camp and in Chicago",()=>{
  for(const [name,site] of [["camp",campSite()],["Chicago",chicago]]){
    const space=spaceOf(site),perMetre=site.city?.scale??1,start={...formation(space,space.home,6)[0],yaw:0};
    const spots=safeSpots(space,5,10);
    assert.ok(spots.length>=8,name+": too few places to fly to");
    for(const [k,target] of spots.entries()){
      const {data,end}=routeFleet(space,[start],[target]).tracks[0];
      for(let n=1;n<end;n++){
        const before=frameAt(data,n-1),now=frameAt(data,n);
        const moved=[(now.x-before.x)/frame,(now.y-before.y)/frame,(now.z-before.z)/frame],said=[now.vx,now.vy,now.vz];
        const off=Math.hypot(...moved.map((v,a)=>v-said[a]))/perMetre;
        assert.ok(off<=1e-6,name+", flight "+k+", frame "+n+" of "+end+": the drone moved at "+(Math.hypot(moved[0],moved[2])/perMetre).toFixed(4)+" m/s across but the frame says "+(Math.hypot(said[0],said[2])/perMetre).toFixed(4)+" m/s");
      }
    }
  }
});

test("a new plan begun at the frame where a drone settles over its point and sent back the way it came never changes the drone's velocity faster than braking",()=>{
  const site=campSite(),space=spaceOf(site),start={...formation(space,space.home,6)[0],yaw:0};
  let tried=0;
  for(const target of safeSpots(space,9,24)){
    const {data,top}=routeFleet(space,[start],[target]).tracks[0];
    const before=frameAt(data,top-1),settled=frameAt(data,top);
    const into=[(settled.x-before.x)/frame,(settled.z-before.z)/frame],speed=Math.hypot(...into);
    if(speed<0.02)continue;
    const back={x:settled.x-20*into[0]/speed,y:settled.y,z:settled.z-20*into[1]/speed};
    const next=headStart(space,[{x:settled.x,y:settled.y,z:settled.z,yaw:settled.yaw}],[back],[{x:settled.vx,y:settled.vy,z:settled.vz}],60);
    if(!next)continue;
    tried++;
    const first=frameAt(next[0].data,1),out=[(first.x-settled.x)/frame,(first.z-settled.z)/frame];
    const change=Math.hypot(out[0]-into[0],out[1]-into[1])/frame;
    assert.ok(change<=droneLimits.braking*(1+1e-6),"settled at "+settled.x.toFixed(2)+" "+settled.z.toFixed(2)+" moving "+speed.toFixed(3)+" m/s: the new plan changes the velocity at "+change.toFixed(2)+" m/s² in its first frame");
  }
  assert.ok(tried>=3,"only "+tried+" flights settled while still moving");
});
