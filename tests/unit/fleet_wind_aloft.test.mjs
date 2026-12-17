import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const storm={temperature:5,windSpeed:16,windGust:25,windToward:[1,0]};

function stormAloft(){
  let weather=null;
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop"),parcel=parcelKinds[0];
  const energy=createEnergy(space,6,{}),trips=[],lines=[];
  const fleet=createFleet(space,poses,()=>{},(title,line)=>{if((title+line).includes("for the wind"))lines.push(title+" · "+line);},{energy,air:()=>weather});
  fleet.onTrip(trip=>trips.push(trip));
  fleet.send("survey");
  fleet.deliver({id:"W1",kind:"deliver",from,to,parcel,payload:parcel.kg,due:3600,placed:"auto"});
  const run=(seconds,done=()=>false)=>{
    for(let n=0;n<seconds*60&&!done();n++){
      fleet.tick(frame);
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
    return done();
  };
  const errand=()=>fleet.errands.find(e=>e.id==="W1");
  const flyingToDrop=()=>{const job=errand();return Boolean(job?.carrying&&!job.winch&&job.set.x===to.set.x&&job.set.z===to.set.z&&Math.hypot(...Object.values(fleet.velocities[job.index]))>1);};
  assert.ok(run(600,flyingToDrop),"the parcel never left the pickup");
  const i=errand().index,last={...poses[i]};
  weather=storm;
  lines.length=0;
  let stillInStorm=0;
  run(900,()=>{
    const p=poses[i],job=errand();
    if(job&&!job.winch&&Math.hypot(p.x-last.x,p.y-last.y,p.z-last.z)===0)stillInStorm+=frame;
    Object.assign(last,p);
    return !errand();
  });
  return {i,to,stillInStorm,lines,trip:trips.find(report=>report.job?.id==="W1")};
}

test("a carrier in the air whose straight drop leg turns too windy, with no refusal from the planner, flies on and delivers: it never stands for the wind, its line never says it waits for the wind, and its trip names no wind",()=>{
  const {i,to,stillInStorm,lines,trip}=stormAloft();
  assert.ok(stillInStorm<1,"D"+(i+1)+" stood still "+stillInStorm.toFixed(2)+" s on its way to "+to.name+" in the wind");
  assert.deepEqual(lines.slice(0,3),[]);
  assert.equal(trip?.outcome,"delivered","the parcel was not delivered");
  assert.equal(trip.legs.reduce((sum,leg)=>sum+leg.waits.wind,0),0,"the trip names wind: "+JSON.stringify(trip.legs.map(leg=>leg.waits)));
});
