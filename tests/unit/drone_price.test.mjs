import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor,formation,createFleet,flownPath} from "../../scripts/flight.js";
import {placeChargers,createEnergy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds,hoverOver} from "../../scripts/delivery.js";
import {chooseVehicle} from "../../scripts/dispatch.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const flat=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);

function campWith(levels){
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const energy=createEnergy(space,6,{levels});
  const fleet=createFleet(space,poses,()=>{},()=>{},{energy});
  const from=site.points.reduce((far,point)=>flat(point,poses[0])>flat(far,poses[0])?point:far);
  const to=site.points.filter(point=>point!==from).reduce((near,point)=>flat(point,from)<flat(near,from)?point:near);
  const order={id:"P1",kind:"deliver",from:hoverOver(space,from.set),to:hoverOver(space,to.set),parcel:parcelKinds[0],payload:1.2,due:3600,at:fleet.clock};
  const offer=()=>chooseVehicle(fleet.vehicles.filter(vehicle=>vehicle.id==="D1"),order);
  return {space,poses,energy,fleet,order,offer};
}

test("a drone whose charge covers a delivery by the expected price but not by the cautious one is refused, the long pickup leg priced cautiously",()=>{
  const full=campWith([100,100,100,100,100,100]),[toPickup,toDrop]=full.offer().bids[0].legs;
  assert.ok(toPickup.length>toDrop.length,"the pickup leg is not the long one");
  assert.ok(Number.isFinite(toPickup.price),"the pickup leg carries no cautious price beside its energy");
  const cautious=full.energy.pathCost(full.poses[0],flownPath(full.space,full.poses[0],full.order.from),{payload:0});
  assert.ok(Math.abs(toPickup.price-cautious)<1e-9,"the pickup leg's price "+toPickup.price+" is not the cautious "+cautious);
  assert.ok(toPickup.energy<toPickup.price,"the pickup leg's energy "+toPickup.energy+" is not the expected price below the cautious "+toPickup.price);
  const level=100-toDrop.spare+toPickup.energy+(toPickup.price-toPickup.energy)/10;
  const low=campWith([level,100,100,100,100,100]),pick=low.offer(),[pickupLeg,dropLeg]=pick.bids[0].legs;
  assert.ok(dropLeg.spare-pickupLeg.energy>0&&dropLeg.spare-pickupLeg.price<0,"at "+level.toFixed(2)+"% the charge does not lie between the two prices");
  assert.equal(pick.vehicle,null,"D1 took an order its reserve does not cover by the cautious price");
  assert.equal(pick.bids[0].cause,"charge");
  assert.match(pick.reason,/^Waiting for charge: the best placed drone, D1 at [\d.]+%, is [\d.]+% short of /);
  const cautiousShort=Math.round(pickupLeg.price-dropLeg.spare),expectedShort=Math.round(Math.max(0,pickupLeg.energy-dropLeg.spare));
  assert.notEqual(cautiousShort,expectedShort,"the two prices give the same shortfall here, "+cautiousShort+"%");
  assert.ok(pick.reason.includes(", is "+cautiousShort+"% short of "),"the shortfall is not counted by the cautious price: "+pick.reason);
});

test("the expected price holds the same seconds of hovering for the winch at the pickup and at the drop of a delivery, and none on a click",()=>{
  const full=campWith([100,100,100,100,100,100]),[toPickup,toDrop]=full.offer().bids[0].legs;
  const [clicked]=chooseVehicle(full.fleet.vehicles.filter(vehicle=>vehicle.id==="D1"),{id:"C1",kind:"click",to:full.order.from,at:full.fleet.clock}).bids[0].legs;
  const pickupPath=flownPath(full.space,full.poses[0],full.order.from),dropPath=flownPath(full.space,full.order.from,full.order.to);
  const hoveringIn=(leg,from,path,payload)=>{
    const still=full.energy.expectedCost(from,path,{payload,hover:0}),perSecond=full.energy.expectedCost(from,path,{payload,hover:1})-still;
    return (leg.energy-still)/perSecond;
  };
  const onClick=hoveringIn(clicked,full.poses[0],pickupPath,0),atPickup=hoveringIn(toPickup,full.poses[0],pickupPath,0),atDrop=hoveringIn(toDrop,full.order.from,dropPath,full.order.payload);
  assert.ok(Math.abs(onClick)<1e-6,"a click's price holds "+onClick+" s of hovering");
  assert.ok(atPickup>0,"the pickup leg's price holds "+atPickup+" s of hovering");
  assert.ok(Math.abs(atPickup-atDrop)<1e-6,"the pickup leg holds "+atPickup+" s of hovering and the drop leg "+atDrop+" s");
});
