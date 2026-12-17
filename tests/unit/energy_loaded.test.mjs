import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {expedition,airspace,packagesFor} from "../../scripts/flight.js";
import {placeChargers,createEnergy,policy} from "../../scripts/energy.js";
import {placeDeliveryPoints,parcelKinds,hoverOver} from "../../scripts/delivery.js";
import * as LW from "../../scripts/living_world.js";

const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));

test("a drone with a parcel aboard is called back to charge by the price of its way there with that parcel, so at a charge where the same drone empty stays out, loaded it goes",()=>{
  const site=placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
  const space=airspace(site,packagesFor(site,LW.rng(LW.hash(site.seed,"parcels"))));
  const heaviest=Math.max(...parcelKinds.map(kind=>kind.kg));
  const probe=createEnergy(space,1,{});
  const pose=site.points.map(point=>hoverOver(space,point.set)).reduce((far,p)=>probe.returnCost(p,{payload:0})>probe.returnCost(far,{payload:0})?p:far);
  const need=kg=>probe.returnCost(pose,{payload:kg})+policy.reserve;
  assert.ok(need(heaviest)>need(0),"the way back costs no more with the parcel aboard");
  const level=(need(0)+need(heaviest))/2;
  const calledBack=kg=>{
    const energy=createEnergy(space,1,{levels:[level]});
    energy.step([pose],0,{payload:[kg]});
    return energy.due([pose],policy.every,()=>true).leave.map(({critical})=>critical);
  };
  assert.deepEqual(calledBack(0),[],"called back empty");
  assert.deepEqual(calledBack(heaviest),[true],"not called back with the parcel aboard");
});
