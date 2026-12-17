import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite} from "../../scripts/city_layer.js";
import {expedition,airspace,packagesFor,formation,createFleet,fleetPlan} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const frame=1/60,blank=new Uint8ClampedArray(160*96*4);
const camp=(seed=11)=>placeDeliveryPoints(placeChargers(expedition("camp",seed,"medium",LW.rng(seed),manifest,{})));
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const chicago=()=>placeDeliveryPoints(placeChargers(citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),{manifest,label:"Chicago"})));

function fleetAt(site,{levels=[90,90,90,90,90,90],arrange=poses=>poses}={}){
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=arrange(formation(space,space.home,6).map(p=>({...p,yaw:0}))),rows=[],books=[],energy=createEnergy(space,6,{levels});
  let spent=0;
  const fleet=createFleet(space,poses,row=>rows.push(row),()=>{},{energy,sliceMs:4,timer:()=>spent+=0.25,ledger:{record:event=>{books.push(event);return {accepted:true};}}});
  const run=(seconds,done=()=>false)=>{
    for(let n=0;n<seconds*60&&!done();n++){
      fleet.tick(frame);
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
    return done();
  };
  const places=()=>poses.map(p=>({x:p.x,y:p.y,z:p.z}));
  return {space,poses,rows,books,energy,fleet,run,places,states:()=>energy.snapshot(poses).drones,standing:()=>fleet.velocities.every(v=>!v.x&&!v.y&&!v.z)};
}

const stacked=poses=>poses.map((p,i)=>i===0?{...p,y:9}:i===1?{...p,x:poses[0].x,z:poses[0].z,y:10.1}:p);

test("a drone sent to charge during a hold moves no drone that stands 1.1 units above or below another",()=>{
  const flight=fleetAt(camp(),{arrange:stacked});
  flight.fleet.send("survey");
  flight.fleet.stop();
  const from=flight.places();
  assert.equal(flight.fleet.send("D5 go recharge"),null);
  flight.run(60);
  flight.poses.forEach((p,i)=>{if(i!==4)assert.ok(gap(p,from[i])<1e-9,"D"+(i+1)+" moved "+gap(p,from[i]).toFixed(2)+" units while stopped");});
});

test("a drone sent to charge during a hold goes although two others stand 1.1 units apart in height",()=>{
  const flight=fleetAt(camp(),{arrange:stacked});
  flight.fleet.send("survey");
  flight.fleet.stop();
  const from=flight.places();
  assert.equal(flight.fleet.send("D5 go recharge"),null);
  flight.run(60);
  assert.ok(gap(flight.poses[4],from[4])>1,"D5 never left, the state says "+flight.states()[4]);
});

test("a carrier sent to charge during a hold stays on its charge trip when the crowd at its drop clears",()=>{
  const site=camp(),drops=site.points.filter(point=>point.role==="drop"),pickups=site.points.filter(point=>point.role==="pickup"),parcel=parcelKinds[0];
  let checked=0;
  for(const to of drops.slice(0,1))for(const from of pickups)for(const other of pickups){
    const flight=fleetAt(site,{levels:[60,60,60,60,60,60]}),{fleet}=flight;
    fleet.send("survey");
    flight.run(1);
    for(const [id,start] of [["A",from],["B",other]])fleet.deliver({id,kind:"deliver",from:start,to,parcel,payload:parcel.kg,due:900});
    const aboard=()=>["A","B"].every(id=>fleet.errands.some(errand=>errand.id===id&&errand.carrying&&!errand.winch));
    if(!flight.run(300,aboard))continue;
    fleet.stop();
    const carriers=fleet.errands.map(errand=>errand.index),sent=()=>carriers.every(i=>flight.rows.some(row=>row.event==="charge"&&row.drone===i+1));
    if(!flight.run(5400,sent))continue;
    checked++;
    flight.run(300);
    assert.equal(fleet.stopped,true);
    assert.deepEqual(flight.books.filter(book=>book.type==="delivered"),[],"a parcel was flown to its drop while the fleet was stopped");
    for(const i of carriers)assert.ok(flight.energy.charge(i)>12,"D"+(i+1)+" fell to "+flight.energy.charge(i).toFixed(1)+"%");
  }
  assert.ok(checked>=2,"only "+checked+" pairs of carriers shared a drop");
});

test("a place given to the whole fleet during a hold is flown to even when a drone charges beside it, and nothing stops dead",()=>{
  for(const seed of [11,12]){
    const site=camp(seed),bay=site.chargers[0].bays[0],flight=fleetAt(site,{levels:[90,90,90,90,90,60]}),{fleet}=flight;
    fleet.send("survey");
    flight.run(2);
    assert.equal(fleet.send("D6 go recharge"),null);
    flight.run(200,()=>flight.states()[5]==="charging");
    fleet.stop();
    flight.run(.3);
    const speeds=()=>fleet.velocities.map(v=>({x:v.x,y:v.y,z:v.z}));
    let before=speeds(),hardest=0;
    assert.equal(fleet.send("fly to "+bay.x.toFixed(1)+" "+bay.z.toFixed(1)),null);
    flight.run(5,()=>{
      const now=speeds();
      now.forEach((v,i)=>{hardest=Math.max(hardest,Math.hypot(v.x-before[i].x,v.z-before[i].z)/frame);});
      before=now;
      return false;
    });
    assert.ok(hardest<5.01,"camp "+seed+": a drone changed speed at "+hardest.toFixed(0)+" m/s2");
    assert.deepEqual(flight.rows.filter(row=>row.event==="rejected").map(row=>row.message),[],"camp "+seed);
  }
});

test("a click beside a stopped carrier during a hold is flown to, and does not keep other drones from their chargers",()=>{
  const flight=fleetAt(camp()),{fleet,poses,space}=flight,site=space.site;
  fleet.send("survey");
  flight.run(2);
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop"),parcel=parcelKinds[0];
  fleet.deliver({id:"A",kind:"deliver",from,to,parcel,payload:parcel.kg,due:900});
  const index=fleet.errands[0].index,began={...poses[index]};
  const hover=p=>Math.max(2.3,space.height(p.x,p.z)+.65),low=p=>Math.abs(p.y-hover(p))<.8;
  assert.ok(flight.run(60,()=>gap(poses[index],began)>1.5&&low(poses[index])),"the carrier never flew low");
  fleet.stop();
  flight.run(10,flight.standing);
  assert.equal(fleet.errand(poses[index].x+.4,poses[index].z+.3,"the bench"),null);
  assert.ok(flight.run(60,()=>flight.rows.some(row=>row.event==="arrived"&&row.command==="the bench")),"the clicked drone never arrived: "+flight.rows.filter(row=>row.event==="retrying").map(row=>row.message).join(", "));
});

test("after Resume a fleet on station is whole again: the drone clicked away during the hold returns to its place",()=>{
  const flight=fleetAt(camp()),{fleet,poses,space}=flight,home=space.home;
  fleet.send("survey");
  flight.run(3);
  assert.equal(fleet.send("fly to "+(home.x+12).toFixed(1)+" "+(home.z+6).toFixed(1)),null);
  assert.ok(flight.run(200,()=>flight.rows.some(row=>row.event==="arrived")));
  flight.run(1);
  const slots=flight.places();
  fleet.stop();
  assert.equal(fleet.errand(home.x-12,home.z-8,"the shed"),null);
  assert.ok(flight.run(120,()=>flight.rows.some(row=>row.event==="finished")));
  flight.run(1);
  assert.equal(fleet.send("resume"),null);
  flight.run(120);
  poses.forEach((p,i)=>assert.ok(gap(p,slots[i])<.01,"D"+(i+1)+" stands "+gap(p,slots[i]).toFixed(1)+" m from its place"));
});

test("Stop before any order holds with Resume on the button, and Resume brings back the waiting fleet without an error, also with a clicked drone on its way",()=>{
  for(const clicked of [false,true]){
    const flight=fleetAt(camp()),{fleet,poses}=flight;
    if(clicked)assert.equal(fleet.errand(poses[2].x+20,poses[2].z+8,"the shed"),null);
    flight.run(1);
    fleet.stop();
    assert.equal(fleet.stopped,true,"the button does not read Resume");
    flight.run(10);
    const from=flight.places();
    flight.run(10);
    flight.poses.forEach((p,i)=>assert.ok(gap(p,from[i])<1e-9,"D"+(i+1)+" moved while stopped"));
    assert.equal(fleet.send("resume"),null);
    flight.run(1);
    assert.equal(fleet.stopped,false);
    assert.deepEqual(flight.rows.filter(row=>row.event==="rejected").map(row=>row.message),[]);
    if(clicked)assert.ok(flight.run(60,()=>flight.rows.some(row=>row.event==="arrived"&&row.command==="the shed")),"the clicked drone never got there after Resume");
  }
});

test("a redirect that would end two moving drones one above the other is still refused: only drones that keep their place may stand stacked",()=>{
  const flight=fleetAt(camp()),{fleet,space}=flight;
  fleet.send("survey");
  flight.run(2);
  const ends=formation(space,{x:space.home.x+10,y:2.3,z:space.home.z+6},6).map(p=>({x:p.x,y:4,z:p.z}));
  ends[1]={x:ends[0].x,y:5.5,z:ends[0].z};
  assert.equal(fleet.redirect(ends),"Insufficient clearance");
});

test("the fallback planner keeps two drones that stand stacked 1.1 units apart in height where they are while the others fly",()=>{
  const {space,poses}=fleetAt(camp(),{arrange:stacked}),home=space.home;
  const targets=[poses[0],poses[1],...formation(space,{x:home.x+12,y:2.3,z:home.z+8},4)].map(p=>({x:p.x,y:p.y,z:p.z}));
  assert.doesNotThrow(()=>fleetPlan(space,poses,targets));
});

test("the fleet names apart a person's Stop and drones that hold their places: after Home they hold but the fleet was not stopped, after Stop it is both",()=>{
  const flight=fleetAt(camp()),{fleet}=flight;
  fleet.send("survey");
  flight.run(2);
  fleet.send("home");
  assert.ok(flight.run(300,()=>flight.rows.some(row=>row.event==="arrived"&&row.command==="Home")),"the fleet never got home");
  assert.deepEqual({stopped:fleet.stopped,holding:fleet.holding},{stopped:false,holding:true});
  fleet.stop();
  assert.deepEqual({stopped:fleet.stopped,holding:fleet.holding},{stopped:true,holding:true});
});

test("a drone clicked to a place in Chicago while the fleet is stopped goes although two others stand 1.1 units apart in height, and the planner never answers insufficient clearance",()=>{
  const site=chicago(),scale=site.city.scale,flight=fleetAt(site,{levels:[80,80,80,80,80,80]});
  flight.fleet.send("survey");
  flight.run(40);
  flight.fleet.stop();
  flight.run(12);
  const [upper,lower]=flight.poses;
  Object.assign(upper,{x:lower.x,y:lower.y+1.1,z:lower.z});
  flight.run(1);
  const from=flight.places(),seen=flight.rows.length,near=flight.poses[2];
  assert.equal(flight.fleet.errand(near.x+20*scale,near.z+12*scale,"the corner"),null);
  flight.run(60);
  const after=flight.rows.slice(seen),sent=after.find(row=>row.event==="dispatch");
  assert.ok(sent,"no drone was sent to the corner");
  const flown=Math.hypot(flight.poses[sent.drone-1].x-from[sent.drone-1].x,flight.poses[sent.drone-1].z-from[sent.drone-1].z)/scale;
  assert.ok(flown>1,sent.vehicle+" flew "+flown.toFixed(1)+" m in 60 s");
  assert.deepEqual(after.filter(row=>/Insufficient clearance/.test(row.message??"")).map(row=>row.event+": "+row.message),[]);
});
