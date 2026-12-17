import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {createHash} from "node:crypto";
import {citySite,cityRequest} from "../../scripts/city_layer.js";
import {loadCitySite} from "../../scripts/city_scene.js";
import {placeIndex} from "../../scripts/places.js";
import {readCity} from "./city_file.mjs";
import {expedition} from "../../scripts/flight.js";
import {placeChargers} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import {createDrone} from "../../scripts/drone.js";
import {DEMAND,ordersPerHour,orderStreams} from "../../scripts/demand.js";
import * as LW from "../../scripts/living_world.js";

const T=await import("../../data/robots-10/three.module.min.js");
const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
const places=JSON.parse(readFileSync(new URL("../../assets/places.json",import.meta.url)));
const populationOf=(name,code)=>places.cities.find(city=>city[0]===name&&city[2]===code)[3];
const CHICAGO=populationOf("Chicago","US.IL"),TOKYO=populationOf("Tokyo","JP.40");
const SIOUX_FALLS=populationOf("Sioux Falls","US.SD"),RAPID_CITY=populationOf("Rapid City","US.SD"),MITCHELL=populationOf("Mitchell","US.SD");
const camp=()=>placeDeliveryPoints(placeChargers(expedition("camp",11,"medium",LW.rng(11),manifest,{})));
const chicagoLayer=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
const chicago=population=>Object.assign(placeDeliveryPoints(placeChargers(citySite(chicagoLayer,{manifest,label:"Chicago"}))),{population});
const row=(order,t)=>[order.id,t,order.from.name,order.to.name,order.parcel.name,order.due];
const digest=list=>createHash("sha256").update(JSON.stringify(list)).digest("hex");

function drawn({express,standard},seconds){
  const placed={express:[],standard:[]};
  for(let n=0;n<=seconds*2;n++){
    const t=n/2,a=express.next(t,0),b=standard.next(t,1,()=>true);
    if(a)placed.express.push(row(a,t));
    if(b)placed.standard.push(row(b,t));
  }
  return placed;
}

const perHour=(list,seconds)=>list.length/(seconds/3600);
const meanGap=list=>(list.at(-1)[1]-list[0][1])/(list.length-1);

test("orders per hour grow as population to the power 1.17, with Chicago at 120",()=>{
  assert.equal(ordersPerHour(CHICAGO),120);
  assert.ok(Math.abs(ordersPerHour(2*CHICAGO)-120*2**1.17)<1e-9);
  assert.ok(Math.abs(ordersPerHour(TOKYO)-120*(TOKYO/CHICAGO)**1.17)<1e-9);
  assert.ok(ordersPerHour(TOKYO)>500&&ordersPerHour(TOKYO)<600);
});

test("a small place gets at least 4 orders an hour and Sioux Falls stays above that",()=>{
  assert.equal(ordersPerHour(MITCHELL),4);
  assert.equal(ordersPerHour(RAPID_CITY),4);
  assert.ok(ordersPerHour(SIOUX_FALLS)>4&&ordersPerHour(SIOUX_FALLS)<6);
});

test("a place without a population has no rate",()=>{
  for(const missing of [undefined,null,0,-5,Number.NaN,Infinity,"2664452"])assert.equal(ordersPerHour(missing),null,String(missing));
});

test("the same seed gives the same orders in Chicago and the camp before and after the first commit",()=>{
  const before={
    chicago:{express:[117,"2d754ee18c26900686e3ff54fc79a10cd3e0a373f61a3704db70de2d656cb1d2"],standard:[86,"5126e3a13e12bc455c8c89542746833e98488c11decdd967e7fc9db67e1f2c9c"]},
    camp:{express:[120,"7190620185b7bb1cecfae1359b025f164c1f53405251d0a9f3a6fd67d5b088e0"],standard:[91,"46f813f61ed37be9703f49d479e508ddcab045409f139468ac13b3599a163545"]}};
  for(const [name,site] of [["chicago",chicago(CHICAGO)],["camp",camp()]]){
    const placed=drawn(orderStreams(site),3600);
    for(const tier of ["express","standard"]){
      assert.deepEqual([placed[tier].length,digest(placed[tier])],before[name][tier],name+" "+tier);
    }
  }
});

test("the express stream offers orders at the place's rate and the first after 6 s",()=>{
  for(const [population,seconds] of [[SIOUX_FALLS,20*3600],[MITCHELL,40*3600],[TOKYO,3600]]){
    const {express}=drawn(orderStreams(chicago(population)),seconds);
    assert.equal(express[0][1],6,String(population));
    const rate=perHour(express,seconds),wanted=ordersPerHour(population);
    assert.ok(Math.abs(rate-wanted)<.1*wanted,population+": "+rate.toFixed(2)+" against "+wanted.toFixed(2));
  }
});

test("the rovers' stream slows by the same factor in slower places and keeps its pace in faster ones",()=>{
  const seconds=60*3600,site=chicago(SIOUX_FALLS),slow=drawn(orderStreams(site),seconds).standard;
  const usual=drawn(orderStreams(chicago(null)),seconds).standard;
  const factor=120/ordersPerHour(SIOUX_FALLS),ratio=meanGap(slow)/meanGap(usual);
  assert.ok(Math.abs(ratio-factor)<.12*factor,"gap ratio "+ratio.toFixed(2)+" against "+factor.toFixed(2));
  const fast=chicago(TOKYO);
  assert.deepEqual(drawn(orderStreams(fast),3600).standard,drawn(orderStreams(chicago(CHICAGO)),3600).standard);
});

function pageOrders(site,seconds){
  const unit=new T.BoxGeometry(1,1,1);
  const paint=color=>color instanceof T.Material?color:new T.MeshBasicMaterial({color});
  const block=(parent,x,y,z,w,h,d,color)=>{const m=new T.Mesh(unit,paint(color));m.position.set(x,y,z);m.scale.set(w,h,d);parent.add(m);return m;};
  const cyl=(parent,x,y,z,r,h,color)=>{const m=new T.Mesh(new T.CylinderGeometry(r,r,h,8),paint(color));m.position.set(x,y,z);parent.add(m);return m;};
  const rows=[];
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({fillStyle:"",fillRect(){}})})};
  const drone=createDrone({T,block,cyl,scene:new T.Scene(),site,pose:{x:site.start[0],y:0,z:site.start[1],yaw:0},random:LW.rng(LW.hash(site.seed,"parcels")),
    record:entry=>rows.push(entry),report:()=>{},asset:null,chargerAsset:()=>null,count:6});
  delete globalThis.document;
  const blank=new Uint8ClampedArray(160*96*4);
  for(let n=0;n<seconds*60;n++){
    drone.tick(1/60);
    if(drone.scanning)drone.observe(blank,160,96);
  }
  return rows.filter(entry=>entry.event==="order").map(entry=>entry.id);
}

test("the page draws its orders at the place's rate",()=>{
  const town=pageOrders(chicago(MITCHELL),300),city=pageOrders(chicago(CHICAGO),300);
  assert.deepEqual(town,["S1"]);
  assert.ok(city.filter(id=>id.startsWith("S")).length>=3,city.join(" "));
});

const gazetteer=placeIndex(places);
const mapped=JSON.parse(readFileSync(new URL("../../assets/cities/index.json",import.meta.url))).cities;

test("every mapped city finds the population of its own place, and Chicago's is the reference",()=>{
  for(const city of mapped){
    const population=gazetteer.population([city.name,...(city.aliases??[])],city.center[0]);
    assert.ok(Number.isFinite(population)&&population>400000,city.slug+" "+population);
  }
  const find=slug=>{const city=mapped.find(c=>c.slug===slug);return gazetteer.population([city.name,...(city.aliases??[])],city.center[0]);};
  assert.equal(find("chicago-downtown"),CHICAGO);
  assert.equal(DEMAND.reference.population,CHICAGO);
  assert.equal(find("new-york"),populationOf("New York City","US.NY"));
  assert.equal(find("washington"),populationOf("Washington","US.DC"));
  assert.equal(find("san-jose"),populationOf("San Jose","US.CA"));
  assert.equal(find("vancouver"),populationOf("Vancouver","CA.02"));
});

test("a mapped request carries its city's population whatever name led to it",()=>{
  const ask=text=>cityRequest(mapped,text,gazetteer(text),gazetteer.population);
  assert.equal(ask("Chicago").population,CHICAGO);
  assert.equal(ask("show me the Loop").population,CHICAGO);
  assert.equal(ask("Golden Gate Bridge").population,populationOf("San Francisco","US.CA"));
  assert.equal(ask("Lower Manhattan").population,populationOf("New York City","US.NY"));
  assert.equal(cityRequest(mapped,"Chicago",gazetteer("Chicago")).population,null);
});

test("the mapped city site keeps the population of its request",async()=>{
  const layer=readCity("kyiv"),fetched=globalThis.fetch;
  globalThis.fetch=async()=>({ok:true,json:async()=>layer});
  try{
    const kyiv=populationOf("Kyiv","UA.12");
    assert.equal((await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv",population:kyiv},null)).population,kyiv);
    assert.equal((await loadCitySite({city:{slug:"kyiv",area:0},seed:7,label:"Kyiv"},null)).population,null);
  }finally{globalThis.fetch=fetched;}
});

test("a generated place's request carries the same demand population as a mapped one",()=>{
  assert.equal(gazetteer("Sioux Falls").population,SIOUX_FALLS);
  assert.equal(gazetteer("South Dakota").population,SIOUX_FALLS);
  assert.equal(gazetteer("Paris, Texas").population,populationOf("Paris","US.TX"));
  const tokyo=mapped.find(city=>city.slug==="tokyo");
  assert.equal(gazetteer("Tokyo").population,gazetteer.population([tokyo.name],tokyo.center[0]));
});
