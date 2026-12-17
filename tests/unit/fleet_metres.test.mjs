import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite} from "../../scripts/city_layer.js";
import {expedition,airspace,packagesFor,formation,createFleet} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const sites=[
  ["Chicago",placeDeliveryPoints(placeChargers(citySite(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),{manifest,label:"Chicago"})))],
  ["camp",placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})))]
];
const kerbAt=(x,z)=>({x:x+.5,z,d:.5,metres:2});

function quotingRover(id,{x,z},quoted){
  return {id,kind:"rover",air:false,speed:1000,payload:20,range:5000,whPerKm:1e6,busy:false,charge:90,
    pose:()=>({x,y:0,z,yaw:0}),
    routeTo:(point,from)=>{
      const length=Math.hypot(point.x-from.x,point.z-from.z);
      quoted.push(length);
      return {length,seconds:length/1000,climb:0,energy:length*.01,spare:90-length*.02-12};
    },
    assign:()=>true};
}

for(const [name,site] of sites){
  test(name+": a ground machine's dispatch row gives its route and its legs in metres, at "+(site.city?.scale??1)+" scene units per metre",()=>{
    const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels")))),rows=[],quoted=[];
    const fleet=createFleet(space,formation(space,space.home,6).map(p=>({...p,yaw:0})),row=>rows.push(row),()=>{},{energy:createEnergy(space,6,{}),timer:()=>0});
    const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop"),perMetre=site.city?.scale??1;
    assert.deepEqual(fleet.join(quotingRover("R1",{x:from.x+60*perMetre,z:from.z},quoted),kerbAt),{accepted:true});
    fleet.deliver({id:"T1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:900,tier:"standard"});
    const sent=rows.filter(row=>row.event==="dispatch").at(-1);
    assert.equal(sent.vehicle,"R1");
    const metres=(quoted.at(-2)+quoted.at(-1))/perMetre;
    assert.ok(Math.abs(sent.route-metres)<=0.001+1e-9,"the row says "+sent.route+" m, the rover quoted "+metres.toFixed(3)+" m");
    assert.ok(Math.abs(sent.quote.pickup-quoted.at(-2)/perMetre)<=0.001+1e-9&&Math.abs(sent.quote.drop-quoted.at(-1)/perMetre)<=0.001+1e-9,"the legs are not the rover's quoted legs in metres");
  });
}

test("the dispatch row says a nearer machine the wind keeps back cannot make it there in this wind",()=>{
  const site=sites[1][1],space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels")))),rows=[];
  const fleet=createFleet(space,formation(space,space.home,6).map(p=>({...p,yaw:0})),row=>rows.push(row),()=>{},{energy:createEnergy(space,6,{}),timer:()=>0});
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop");
  const keptBack={...quotingRover("R1",{x:from.x+1,z:from.z},[]),routeTo:()=>({length:1,seconds:.001,climb:0,energy:Infinity,spare:-Infinity})};
  assert.deepEqual(fleet.join(keptBack,kerbAt),{accepted:true});
  fleet.deliver({id:"W1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:900});
  const sent=rows.filter(row=>row.event==="dispatch").at(-1);
  assert.match(sent.vehicle,/^D\d$/);
  assert.deepEqual(sent.nearer.filter(entry=>entry.vehicle==="R1").map(entry=>entry.why),["cannot make it there in this wind"]);
});
