import test from "node:test";
import assert from "node:assert/strict";
import {batteryFactor,traction,icing} from "../../scripts/weather_physics.js";

const near=(a,b,eps=1e-9)=>Math.abs(a-b)<=eps;

test("battery capacity follows the design figures and is linear between them",()=>{
  const pinned=[[-40,.6],[-20,.6],[-10,.72],[0,.85],[20,1],[30,1],[40,1],[40.5,.95],[55,.95]];
  for(const [temperature,factor] of pinned)assert.ok(near(batteryFactor(temperature),factor),temperature+" °C gives "+batteryFactor(temperature));
  assert.ok(near(batteryFactor(-15),.66));
  assert.ok(near(batteryFactor(-5),.785));
  assert.ok(near(batteryFactor(10),.925));
  for(let t=-30;t<40;t+=.25)assert.ok(batteryFactor(t+.25)>=batteryFactor(t),"never drops as it warms below 40 °C: "+t);
  assert.ok(Number.isNaN(batteryFactor(Number.NaN)));
});

test("wheels and legs lose grip on wet ground, snow and ice by the design figures",()=>{
  const surfaces={dry:{wet:0,snowCover:0,freezing:false},wet:{wet:1,snowCover:0,freezing:false},snow:{wet:0,snowCover:1,freezing:false},ice:{wet:1,snowCover:0,freezing:true}};
  const figures={wheels:{dry:1,wet:.85,snow:.6,ice:.45},legs:{dry:1,wet:.9,snow:.75,ice:.6}};
  for(const [kind,row] of Object.entries(figures))for(const [surface,grip] of Object.entries(row))
    assert.ok(near(traction(surfaces[surface],kind),grip),kind+" on "+surface+" gives "+traction(surfaces[surface],kind));
  assert.ok(near(traction({wet:0,snowCover:0,freezing:true},"wheels"),1),"dry frozen ground is not ice");
  assert.ok(near(traction({wet:1,snowCover:1,freezing:true},"wheels"),.45),"the worst surface present decides");
  assert.ok(near(traction({wet:1,snowCover:1,freezing:false},"legs"),.75));
  assert.ok(near(traction({wet:.5,snowCover:0,freezing:false},"wheels"),.925),"part-wet ground lies between dry and wet");
  assert.ok(near(traction({wet:.5,snowCover:0,freezing:true},"wheels"),.725));
  assert.throws(()=>traction(surfaces.dry,"tracks"),/wheels or legs/);
});

test("airframes ice at or below one degree in rain, snow or cloud thick enough to hide a kilometre",()=>{
  const air={temperature:1,rain:0,snow:0,visibility:20000};
  assert.equal(icing(air),false,"cold clear air does not ice");
  assert.equal(icing({...air,rain:.2}),true);
  assert.equal(icing({...air,snow:.1}),true);
  assert.equal(icing({...air,visibility:999}),true);
  assert.equal(icing({...air,visibility:1000}),false,"exactly a kilometre is not under one");
  assert.equal(icing({...air,temperature:1.01,rain:5,snow:2,visibility:50}),false,"above one degree nothing ices");
  assert.equal(icing({...air,temperature:-12,rain:.1}),true);
  assert.equal(icing({temperature:0,rain:0,snow:0,visibility:null}),false,"an unknown visibility does not ice by itself");
  assert.equal(icing({temperature:Number.NaN,rain:5,snow:0,visibility:50}),false,"an unknown temperature does not ice");
  assert.equal(icing({rain:5,snow:0,visibility:50}),false);
});
