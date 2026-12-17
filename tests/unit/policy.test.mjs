import test from "node:test";
import assert from "node:assert/strict";
import {teaches} from "../../scripts/policy.js";

test("a trip teaches only when it delivered a first offer that was placed automatically and was never held by a Stop, and anything missing or unknown teaches nothing",()=>{
  const trip=(outcome,offer,placed)=>({id:"D1",kind:"drone",outcome,distance:1,energy:1,seconds:1,held:0,legs:[],quoted:null,job:{id:"A",kind:"deliver",at:0,due:9,offer,placed}});
  assert.equal(teaches(trip("delivered",1,"auto")),true);
  for(const [outcome,offer,placed] of [["failed",1,"auto"],["released",1,"auto"],[null,1,"auto"],["delivered",2,"auto"],["delivered",null,"auto"],["delivered","1","auto"],["delivered",0,"auto"],
    ["delivered",1,"click"],["delivered",1,"demo"],["delivered",1,null],["delivered",1,"Auto"],["delivered",1,undefined]])
    assert.equal(teaches(trip(outcome,offer,placed)),false,JSON.stringify([outcome,offer,placed]));
  assert.equal(teaches({...trip("delivered",1,"auto"),job:null}),false);
  for(const held of [120,1/60,undefined,null,"0",-0.5])assert.equal(teaches({...trip("delivered",1,"auto"),held}),false,"held "+String(held));
  assert.equal(teaches(null),false);
  assert.equal(teaches(undefined),false);
});
