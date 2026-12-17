import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {drawVisit,visitOf,hasPickupPoint,VISIT_KINDS} from "../../scripts/visit_draw.js";
import {expedition} from "../../scripts/flight.js";
import {placeChargers} from "../../scripts/energy.js";
import {placeDeliveryPoints} from "../../scripts/delivery.js";
import {rng} from "../../scripts/living_world.js";

const manifestPath=new URL("../../assets/models/manifest.json",import.meta.url);
const manifest=(()=>{try{return JSON.parse(readFileSync(manifestPath,"utf8"));}catch{return null;}})();
const siteOf=({kind,size,seed})=>placeDeliveryPoints(placeChargers(expedition(kind,seed,size,rng(seed),manifest)));
const known=new Map();
const hasPickup=visit=>{
  const key=visit.kind+" "+visit.size+" "+visit.seed;
  if(!known.has(key))known.set(key,hasPickupPoint(siteOf(visit)));
  return known.get(key);
};

function seeded(seed){
  let a=seed>>>0;
  return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
}

test("over 500 plain visits every site drawn has a pickup point, and camp, coast and canyon keep their shares",{skip:manifest?false:"needs the built models' manifest"},()=>{
  const random=seeded(43),shares=Object.fromEntries(VISIT_KINDS.map(kind=>[kind,0])),meant={...shares};
  let moved=0,camps=0;
  for(let n=0;n<500;n++){
    const seed=Math.floor(random()*2**31),plain=visitOf(seed),drawn=drawVisit(seed,hasPickup);
    assert.ok(hasPickup(drawn),"no pickup point at "+JSON.stringify(drawn));
    assert.ok(Number.isInteger(drawn.seed)&&drawn.seed>=0&&drawn.seed<2**31);
    meant[plain.kind]++;
    shares[drawn.kind]++;
    if(drawn.seed!==seed)moved++;
    if(drawn.kind!==plain.kind||drawn.size!==plain.size){camps++;assert.equal(drawn.kind,"camp");}
  }
  assert.ok(moved>0,"some plain seeds have no pickup point, so the draw had to move");
  assert.ok(camps<=2,camps+" visits ran out of tries");
  for(const kind of VISIT_KINDS)assert.ok(Math.abs(shares[kind]-meant[kind])<=camps,kind+": "+shares[kind]+" of 500, meant "+meant[kind]);
});

test("a seed with a pickup point is kept as it is, and what was asked for is kept",()=>{
  assert.deepEqual(drawVisit(7,()=>true),visitOf(7));
  assert.deepEqual(drawVisit(7,()=>true,{kind:"coast",size:"medium"}),{kind:"coast",size:"medium",seed:7});
  const tried=[];
  const drawn=drawVisit(9,visit=>{tried.push(visit);return tried.length===3;},{kind:"coast"});
  assert.equal(drawn.kind,"coast");
  assert.equal(drawn.size,visitOf(9).size);
  assert.equal(new Set(tried.map(visit=>visit.seed)).size,3,"each try is another layout");
  assert.ok(tried.every(visit=>visit.seed%12===9%12),"another layout of the same kind and size");
});

test("when no try has a pickup point the visit goes to a camp, and a seed at the top of the range stays in it",()=>{
  const top=2**31-1,drawn=drawVisit(top,visit=>visit.kind==="camp");
  assert.equal(drawn.kind,"camp");
  const seeds=[];
  drawVisit(top,visit=>{seeds.push(visit.seed);return false;});
  assert.ok(seeds.every(seed=>Number.isInteger(seed)&&seed>=0&&seed<2**31),seeds.join(" "));
  assert.deepEqual(drawVisit(9,()=>false,{kind:"coast",size:"small"}),{kind:"coast",size:"small",seed:9},"a kind asked for by address is kept, and the Observatory says why no order comes");
});
