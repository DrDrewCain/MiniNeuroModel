import test from "node:test";
import assert from "node:assert/strict";
import {TERRAIN,createWindField,roughnessFactor,turbulenceFactor} from "../../scripts/wind_field.js";

const close=(actual,expected,tolerance,label)=>assert.ok(Math.abs(actual-expected)<=tolerance,label+": "+actual+" is not within "+tolerance+" of "+expected);
const air={windSpeed:8,windGust:13,windToward:[1,0],temperature:10};
const openSite={kind:"camp"},citySite=scale=>({kind:"city",city:{scale}});
const tower=scale=>(x,z)=>x>=-60*scale&&x<=-40*scale&&Math.abs(z)<=10*scale?45*scale:0;
const magnitude=({x,y,z})=>Math.hypot(x,y,z);

test("the mean wind follows the Eurocode log law over open country and over a city",()=>{
  const open=createWindField({site:openSite,seed:1});
  close(open.mean(air,10),8,1e-9,"open country at 10 m reads the station");
  const kr=roughnessFactor(TERRAIN.city),basic=8/(roughnessFactor(TERRAIN.open)*Math.log(10/TERRAIN.open.roughness));
  const city=createWindField({site:citySite(1),seed:1});
  close(city.mean(air,100),kr*Math.log(100/TERRAIN.city.roughness)*basic,1e-9,"city at 100 m");
  close(city.mean(air,3),city.mean(air,TERRAIN.city.lowest),1e-12,"constant below the lowest height");
  assert.ok(city.mean(air,30)<open.mean(air,30),"a city slows the wind");
  assert.ok(open.mean(air,80)>open.mean(air,20),"wind grows with height");
});

test("still air gives no wind anywhere",()=>{
  const field=createWindField({site:citySite(.25),seed:3,heightAt:tower(.25)});
  for(const t of [0,7.5,300])assert.deepEqual(field.at({windSpeed:0,windGust:0,windToward:[1,0]},10,5,3,t),{x:0,y:0,z:0});
});

test("gusts rise and fall over seconds with the turbulence the observed gust implies",()=>{
  const field=createWindField({site:openSite,seed:7}),height=40,samples=[];
  for(let t=0;t<3600;t+=.5)samples.push(magnitude(field.at(air,0,height,0,t)));
  const mean=samples.reduce((a,b)=>a+b,0)/samples.length;
  const spread=Math.sqrt(samples.reduce((a,b)=>a+(b-mean)**2,0)/samples.length);
  close(mean,field.mean(air,height),.06*field.mean(air,height),"mean over an hour");
  close(spread,field.sigma(air),.2*field.sigma(air),"standard deviation over an hour");
  close(field.sigma(air),(13-8)/3.5*roughnessFactor(TERRAIN.open)/roughnessFactor(TERRAIN.open),1e-9,"open-country sigma from the gust");
  const steps=samples.slice(1).map((value,i)=>Math.abs(value-samples[i]));
  assert.ok(Math.max(...steps)<.6*field.sigma(air),"no jumps between half-second samples");
  close(field.gust(air,height),field.mean(air,height)+3.5*field.sigma(air),1e-9,"peak gust");
});

test("the turbulence factor falls back to the Eurocode value when the gust is missing or below the mean",()=>{
  assert.equal(turbulenceFactor({windSpeed:8}),1);
  assert.equal(turbulenceFactor({windSpeed:7,windGust:5}),1);
  close(turbulenceFactor({windSpeed:8,windGust:15}),(15-8)/3.5/(roughnessFactor(TERRAIN.open)*8/(roughnessFactor(TERRAIN.open)*Math.log(10/TERRAIN.open.roughness))),1e-12,"gust 15 on 8");
  assert.ok(turbulenceFactor({windSpeed:8,windGust:13})<1,"a gust ratio under the Eurocode 1.66 means calmer air than the standard assumes");
});

test("a tall building upwind shelters the air in its lee and the shelter fades within six building heights",()=>{
  const scale=.25,field=createWindField({site:citySite(scale),seed:2,heightAt:tower(scale)}),bare=createWindField({site:citySite(scale),seed:2});
  const lee=field.meanAt(air,-35*scale,20*scale,0),open=bare.meanAt(air,-35*scale,20*scale,0);
  assert.ok(lee<.8*open,"lee "+lee+" against "+open);
  close(open,bare.mean(air,20),1e-12,"no buildings, no shelter");
  const fading=[100,150,200,250].map(gap=>field.meanAt(air,(-40+gap)*scale,20*scale,0));
  fading.slice(1).forEach((value,i)=>assert.ok(value>=fading[i],"shelter fades downwind"));
  close(field.meanAt(air,300*scale,20*scale,0),open,1e-12,"far downwind");
  close(field.meanAt(air,-120*scale,20*scale,0),open,1e-12,"upwind of the building");
});

test("the same real place gives the same wind at one metre per unit and at four",()=>{
  const one=createWindField({site:citySite(1),seed:5,heightAt:tower(1)}),four=createWindField({site:citySite(.25),seed:5,heightAt:tower(.25)});
  for(const [x,y,z,t] of [[-35,20,2,0],[10,60,-30,12.5],[400,15,80,999]]){
    const a=one.at(air,x,y,z,t),b=four.at(air,x*.25,y*.25,z*.25,t);
    for(const axis of ["x","y","z"])close(a[axis],b[axis],1e-9,axis+" at "+[x,y,z,t]);
  }
});

test("the wind is deterministic for a seed and differs between seeds",()=>{
  const a=createWindField({site:openSite,seed:9}),b=createWindField({site:openSite,seed:9}),c=createWindField({site:openSite,seed:10});
  assert.deepEqual(a.at(air,5,30,-2,42),b.at(air,5,30,-2,42));
  assert.notDeepEqual(a.at(air,5,30,-2,42),c.at(air,5,30,-2,42));
});

test("nearby drones feel related gusts and distant drones feel different ones",()=>{
  const field=createWindField({site:openSite,seed:4}),series=x=>Array.from({length:2400},(_,k)=>magnitude(field.at(air,x,40,0,k*.5)));
  const correlation=(a,b)=>{
    const mean=v=>v.reduce((s,q)=>s+q,0)/v.length,ma=mean(a),mb=mean(b);
    let ab=0,aa=0,bb=0;
    a.forEach((v,i)=>{ab+=(v-ma)*(b[i]-mb);aa+=(v-ma)**2;bb+=(b[i]-mb)**2;});
    return ab/Math.sqrt(aa*bb);
  };
  const here=series(0);
  assert.ok(correlation(here,series(2))>.9,"two metres apart");
  assert.ok(Math.abs(correlation(here,series(-3000)))<.5,"three kilometres apart");
});
