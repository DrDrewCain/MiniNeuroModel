import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {citySite} from "../../scripts/city_layer.js";
import {placeChargers} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import {createDrone} from "../../scripts/drone.js";
import {orderStreams} from "../../scripts/demand.js";
import * as LW from "../../scripts/living_world.js";

const T=await import("../../data/robots-10/three.module.min.js");
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const layer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const chicago=()=>Object.assign(placeDeliveryPoints(placeChargers(citySite(layer,{manifest,label:"Chicago"}))),{population:2664452});

test("as many express orders may be open as there are drones, and no more",()=>{
  for(const drones of [2,6,9]){
    const express=()=>orderStreams(chicago(),{drones}).express;
    assert.ok(express().next(6,drones-1),drones+" drones, "+(drones-1)+" open");
    assert.equal(express().next(6,drones),null,drones+" drones, "+drones+" open");
  }
});

test("a place without a population keeps three open express orders",()=>{
  const express=()=>orderStreams(Object.assign(chicago(),{population:null}),{drones:6}).express;
  assert.ok(express().next(6,2));
  assert.equal(express().next(6,3),null);
});

function openExpress(site,count,seconds){
  const unit=new T.BoxGeometry(1,1,1);
  const paint=color=>color instanceof T.Material?color:new T.MeshBasicMaterial({color});
  const block=(parent,x,y,z,w,h,d,color)=>{const m=new T.Mesh(unit,paint(color));m.position.set(x,y,z);m.scale.set(w,h,d);parent.add(m);return m;};
  const cyl=(parent,x,y,z,r,h,color)=>{const m=new T.Mesh(new T.CylinderGeometry(r,r,h,8),paint(color));m.position.set(x,y,z);parent.add(m);return m;};
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({fillStyle:"",fillRect(){}})})};
  const drone=createDrone({T,block,cyl,scene:new T.Scene(),site,pose:{x:site.start[0],y:0,z:site.start[1],yaw:0},random:LW.rng(LW.hash(site.seed,"parcels")),
    record:()=>{},report:()=>{},asset:null,chargerAsset:()=>null,count});
  delete globalThis.document;
  const open=new Set(),counts=[];
  drone.ledger={record:book=>{
    if(book.type==="order"&&book.kind==="deliver"&&book.tier==="express")open.add(book.id);
    if(["delivered","failed","cancelled"].includes(book.type))open.delete(book.id);
    return {accepted:true};
  },enrol:()=>{}};
  const blank=new Uint8ClampedArray(160*96*4);
  for(let n=0;n<seconds*60;n++){
    drone.tick(1/60);
    if(drone.scanning)drone.observe(blank,160,96);
    counts.push(open.size);
  }
  return counts;
}

test("a busy city keeps more express orders open than three, never more than its drones",()=>{
  const counts=openExpress(chicago(),6,900),most=Math.max(...counts);
  assert.ok(most>=4,"at most "+most+" open");
  assert.ok(most<=6,"at most "+most+" open");
});
