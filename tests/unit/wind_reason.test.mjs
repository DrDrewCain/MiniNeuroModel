import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,createFleet,flownPath} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds,hoverOver} from "../../scripts/delivery.js";
import {chooseVehicle,bidRow} from "../../scripts/dispatch.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const blank=new Uint8ClampedArray(160*96*4),frame=1/60;
const storm={temperature:5,windSpeed:16,windGust:25,windToward:[1,0]};

function stormyCamp(){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const energy=createEnergy(space,6,{}),rows=[];
  const fleet=createFleet(space,poses,row=>rows.push(row),()=>{},{energy,air:()=>storm});
  fleet.send("survey");
  for(let n=0;n<2*60;n++){fleet.tick(frame);if(fleet.scanning)fleet.observe(blank,160,96);}
  const from=site.points.find(point=>point.role==="pickup"),to=site.points.find(point=>point.role==="drop");
  return {site,space,poses,energy,fleet,rows,from,to};
}

test("in wind above the drone's rating every drone's bid names the wind and the energy's own reason, and the waiting order says so without a shortfall",()=>{
  const {space,poses,energy,fleet,rows,from,to}=stormyCamp();
  const toPickup=flownPath(space,poses[0],hoverOver(space,from.set)),windy=energy.tooWindy(poses[0],toPickup);
  assert.ok(windy,"the energy does not find this storm too windy for D1");
  const order={id:"A1",kind:"deliver",from,to,parcel:parcelKinds[0],payload:1.2,due:3600};
  const pick=chooseVehicle(fleet.vehicles.filter(vehicle=>vehicle.kind==="drone"),{...order,from:hoverOver(space,from.set),to:hoverOver(space,to.set),at:fleet.clock});
  assert.equal(pick.vehicle,null);
  const drones=pick.bids.map(bidRow);
  assert.deepEqual(drones.map(row=>row.cause),drones.map(()=>"wind"));
  assert.equal(drones.find(row=>row.vehicle==="D1").reason,"D1 is nearer but "+windy.reason);
  fleet.deliver(order);
  const waited=rows.find(row=>row.event==="waiting"&&row.id==="A1");
  assert.ok(waited,"no row says the order is waiting");
  assert.doesNotMatch(waited.message,/Infinity|short/);
  assert.match(waited.message,/^Too windy: .*m\/s/);
});

test("a drone sent somewhere in wind above its rating gives the energy's reason, not its battery",()=>{
  const {space,poses,energy,fleet,to}=stormyCamp();
  const point={x:to.x,y:space.height(to.x,to.z)+3,z:to.z},windy=energy.tooWindy(poses[1],flownPath(space,poses[1],hoverOver(space,point)));
  assert.ok(windy,"the energy does not find this storm too windy for D2");
  const said=fleet.send("D2 go to "+to.x.toFixed(1)+" "+to.z.toFixed(1))??"";
  assert.match(said,/^D2 cannot make it to .+, too windy: /);
  assert.doesNotMatch(said,/%/);
});

test("a drone told to hold where it is is never refused, also in wind above its rating",()=>{
  const {fleet,rows}=stormyCamp();
  assert.equal(fleet.send("D5 hold"),null);
  assert.ok(rows.some(row=>row.event==="command"&&row.command==="D5 to Holding"),"no command row says D5 holds");
  assert.ok(fleet.errands.some(errand=>errand.index===4&&errand.kind==="hold"),"D5 has no errand to hold");
});
