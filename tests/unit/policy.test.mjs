import test from "node:test";
import assert from "node:assert/strict";
import {teaches,PLANNER_WAIT_S} from "../../scripts/policy.js";

test("a trip teaches only when it delivered a first offer that was placed automatically and was never held by a Stop, and anything missing or unknown teaches nothing",()=>{
  const trip=(outcome,offer,placed)=>({id:"D1",kind:"drone",outcome,distance:1,energy:1,seconds:1,held:0,legs:[{distance:1,energy:1,seconds:1,waits:{signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0}}],quoted:null,job:{id:"A",kind:"deliver",at:0,due:9,offer,placed}});
  assert.equal(teaches(trip("delivered",1,"auto")),true);
  for(const [outcome,offer,placed] of [["failed",1,"auto"],["released",1,"auto"],[null,1,"auto"],["delivered",2,"auto"],["delivered",null,"auto"],["delivered","1","auto"],["delivered",0,"auto"],
    ["delivered",1,"click"],["delivered",1,"demo"],["delivered",1,null],["delivered",1,"Auto"],["delivered",1,undefined]])
    assert.equal(teaches(trip(outcome,offer,placed)),false,JSON.stringify([outcome,offer,placed]));
  assert.equal(teaches({...trip("delivered",1,"auto"),job:null}),false);
  for(const held of [120,1/60,undefined,null,"0",-0.5])assert.equal(teaches({...trip("delivered",1,"auto"),held}),false,"held "+String(held));
  assert.equal(teaches(null),false);
  assert.equal(teaches(undefined),false);
});

test("a trip that waited for the wind or charged on the way teaches nothing, the waits that belong to a trip still teach, and a report without its legs or a leg without its wind or charging seconds teaches nothing",()=>{
  const still={signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0};
  const leg=waits=>({distance:1,energy:1,seconds:1,waits});
  const trip=(...legs)=>({id:"D1",kind:"drone",outcome:"delivered",distance:2,energy:2,seconds:2,held:0,legs,quoted:null,job:{id:"A",kind:"deliver",at:0,due:9,offer:1,placed:"auto"}});
  assert.equal(teaches(trip(leg(still),leg(still))),true);
  for(const name of ["signal","giveWay","start","handling","pointTaken"])assert.equal(teaches(trip(leg(still),leg({...still,[name]:40}))),true,name+" 40 s");
  for(const name of ["wind","charging"]){
    assert.equal(teaches(trip(leg(still),leg({...still,[name]:1723}))),false,name+" 1723 s");
    assert.equal(teaches(trip(leg({...still,[name]:1/60}),leg(still))),false,name+" one frame");
    for(const value of [undefined,null,"0",NaN,-1])assert.equal(teaches(trip(leg(still),leg({...still,[name]:value}))),false,name+" "+String(value));
    const {[name]:gone,...without}=still;
    assert.equal(teaches(trip(leg(still),leg(without))),false,"a leg without "+name);
  }
  assert.equal(teaches(trip(leg(still),{distance:1,energy:1,seconds:1})),false,"a leg without waits");
  assert.equal(teaches({...trip(leg(still)),legs:undefined}),false,"a report without legs");
  assert.equal(teaches({...trip(leg(still)),legs:[]}),false,"a report with no legs");
});

test("a trip whose drone stood still more than 10 s in all while its way was planned teaches nothing, a shorter wait still teaches, and a leg that names no planner wait counts none",()=>{
  const still={signal:0,giveWay:0,start:0,handling:0,held:0,pointTaken:0,planner:0,charging:0,wind:0};
  const leg=waits=>({distance:1,energy:1,seconds:1,waits});
  const trip=(...legs)=>({id:"D1",kind:"drone",outcome:"delivered",distance:2,energy:2,seconds:2,held:0,legs,quoted:null,job:{id:"A",kind:"deliver",at:0,due:9,offer:1,placed:"auto"}});
  assert.equal(PLANNER_WAIT_S,10);
  assert.equal(teaches(trip(leg({...still,planner:4}),leg({...still,planner:6}))),true,"10 s in all");
  assert.equal(teaches(trip(leg({...still,planner:6}),leg({...still,planner:4.1}))),false,"10.1 s in all");
  assert.equal(teaches(trip(leg(still),leg({...still,planner:40}))),false,"40 s on one leg");
  assert.equal(teaches(trip(leg({...still,planner:1}),leg({...still,giveWay:30,pointTaken:12}))),true,"other waits do not count");
  const {planner:gone,...ground}=still;
  assert.equal(teaches(trip(leg(ground),leg(ground))),true,"a ground machine's legs name no planner wait");
  for(const value of [null,"0",NaN,-1,Infinity])assert.equal(teaches(trip(leg(still),leg({...still,planner:value}))),false,"planner "+String(value));
});
