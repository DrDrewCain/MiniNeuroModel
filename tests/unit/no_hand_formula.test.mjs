import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";

const scripts=new URL("../../scripts/",import.meta.url);
const shipped=readdirSync(scripts).filter(name=>/\.(js|html)$/.test(name)).map(name=>({name,text:readFileSync(new URL(name,scripts),"utf8")}));
const modelFiles=["minimac_web.js","minimac_worker.js","machine_model.js","world_package.js","fleet_inference.js","flight_brain.js","motion.js"];
const simulator=["flight.js","dispatch.js","drone.js","ground.js","delivery.js","energy.js","ledger.js"];

test("no fitted formula, fixed readout or hand-set scoring weight lives in the shipped scripts",()=>{
  const banned=[
    /\b\d+(?:\.\d+)?\s*\*\s*(?:duration|drain)\b/,
    /\bcreateReadout\b|\bidentityLoss\b|\bpenaltyLimit\b|\blearnedPenalty\b|\banchorWords\b/,
    /["'`] ?short["'`]\s*,\s*["'`] ?long["'`]|["'`] ?high["'`]\s*,\s*["'`] ?low["'`]/,
    /\branking\s*:/
  ];
  const found=shipped.flatMap(({name,text})=>banned.filter(rule=>rule.test(text)).map(rule=>name+" matches "+rule));
  assert.deepEqual(found,[]);
});

test("the simulator's dispatch and flight code import nothing from the model",()=>{
  const found=shipped.filter(({name})=>simulator.includes(name)).flatMap(({name,text})=>
    [...text.matchAll(/(?:import|from)\s*\(?\s*["']([^"']+)["']/g)].map(m=>m[1].split("/").pop()??"").filter(file=>modelFiles.includes(file)).map(file=>name+" imports "+file));
  assert.deepEqual(found,[]);
});

test("the learned steering policy is not reachable from the page or the fleet",()=>{
  const found=shipped.filter(({name})=>name!=="motion.js").filter(({text})=>/["'\/]motion\.(?:js|bin)\b|\bcreatePilot\b|\bmotionWeights\b/.test(text)).map(({name})=>name);
  assert.deepEqual(found,[]);
});
