import test from "node:test";
import assert from "node:assert/strict";
import {createSensor,SENSE_FIELDS,SENSE_PRIVILEGED} from "../../scripts/rover_sense.js";
import {STAGES} from "../../scripts/trip_record.js";

function situation(scale){
  const at=(x,z)=>({x:x*scale,z:z*scale});
  const pose={...at(10,5),yaw:.3};
  const route={points:[[10,5],[20,8],[30,8],[40,20]].map(([x,z])=>[x*scale,z*scale]),holds:[{s:12*scale,node:7,span:4*scale}]};
  const rover={id:"R1",state:"out",charge:80,along:0,route,dock:{bay:at(0,0)},order:{payload:2,pickup:at(30,8),stop:at(40,20)},pose:()=>({...pose})};
  const other={id:"R2",state:"docked",charge:60,along:0,route:null,dock:{bay:at(0,0)},order:null,pose:()=>({...at(2,1),yaw:0})};
  const walker={way:{},pose:{...at(14,6),yaw:0}},car={way:{},pose:{...at(14,0),yaw:1}},far={way:{},pose:{...at(90,90),yaw:0}};
  const life={walkers:[walker,far],cars:[car],crossings:new Map([[7,{signal:{},crossed:0}]]),mayCross:(node,time)=>Math.floor(time/20)%2===0};
  const obstacles={solid:(x,z)=>x/scale>16&&Math.abs(z/scale-5)<3,wet:()=>false};
  const sensor=createSensor({fleet:{vehicles:[rover,other]},life,obstacles,scale,stages:STAGES});
  sensor.remember(0);
  const step=(x,z)=>({x:x*scale,z:z*scale});
  Object.assign(pose,step(11,5.4),{yaw:.35});
  rover.along=1.08*scale;
  Object.assign(walker.pose,step(14.5,6));
  Object.assign(car.pose,step(13,1));
  return sensor.sense(rover,STAGES.toPickup,1);
}

test("the same situation drawn at 1 unit and at 0.25 units per metre gives the same sensed row, in metres",()=>{
  const plain=situation(1),drawn=situation(.25);
  assert.equal(plain.length,SENSE_FIELDS.length);
  plain.forEach((value,k)=>assert.ok(Math.abs(value-drawn[k])<=2e-3,SENSE_FIELDS[k]+": "+value+" against "+drawn[k]));
  const at=name=>plain[SENSE_FIELDS.indexOf(name)];
  assert.ok(Math.abs(at("speed")-Math.hypot(1,.4))<1e-3);
  assert.ok(Math.abs(at("accel")-Math.hypot(1,.4))<1e-3);
  assert.ok(Math.abs(at("goal_f")-Math.hypot(19,2.6)*Math.cos(Math.atan2(2.6,19)-.35))<1e-2);
  assert.equal(at("people_near"),1);
  assert.equal(at("cars_near"),1);
  assert.equal(at("machines_near"),1);
});

test("only what a robot could sense from its own sensors, map and plan is an input; the signal countdown is marked privileged",()=>{
  assert.deepEqual(SENSE_PRIVILEGED,["crossing_change"]);
  assert.ok(SENSE_PRIVILEGED.every(name=>SENSE_FIELDS.includes(name)));
});

test("a person or car hidden behind a building is not sensed, while fleet machines are known by their shared positions",()=>{
  const scale=1,vehicle={id:"R1",state:"out",charge:80,along:0,route:null,dock:{bay:{x:0,z:0}},order:null,pose:()=>({x:0,z:0,yaw:0})};
  const peer={id:"R2",state:"out",charge:70,along:0,route:null,dock:{bay:{x:0,z:0}},order:null,pose:()=>({x:10,z:0,yaw:0})};
  const seen={way:{},pose:{x:0,z:8,yaw:0}},hidden={way:{},pose:{x:12,z:0,yaw:0}},hiddenCar={way:{},pose:{x:9,z:.5,yaw:0}};
  const life={walkers:[seen,hidden],cars:[hiddenCar],crossings:new Map(),mayCross:()=>true};
  const wall={solid:(x,z)=>x>4&&x<6&&Math.abs(z)<3,wet:()=>false};
  const sensor=createSensor({fleet:{vehicles:[vehicle,peer]},life,obstacles:wall,scale,stages:STAGES});
  sensor.remember(0);
  const row=sensor.sense(vehicle,STAGES.toPickup,1),at=name=>row[SENSE_FIELDS.indexOf(name)];
  assert.equal(at("people_near"),1);
  assert.equal(at("cars_near"),0);
  assert.equal(at("machines_near"),1);
  assert.equal(at("n0_kind"),1);
  assert.equal(at("n1_kind"),3);
});
