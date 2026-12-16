import test from "node:test";
import assert from "node:assert/strict";
import {createSensor,SENSE_FIELDS} from "../../scripts/rover_sense.js";
import {STAGES} from "../../scripts/trip_record.js";

function situation(scale){
  const at=(x,z)=>({x:x*scale,z:z*scale});
  const pose={...at(10,5),yaw:.3};
  const route={points:[[10,5],[20,8],[30,8],[40,20]].map(([x,z])=>[x*scale,z*scale]),holds:[{s:12*scale,node:7,span:4*scale}]};
  const rover={id:"R1",state:"out",charge:80,along:0,route,dock:{bay:at(0,0)},order:{payload:2,pickup:at(30,8),stop:at(40,20)},pose:()=>({...pose})};
  const other={id:"R2",state:"docked",charge:60,along:0,route:null,dock:{bay:at(0,0)},order:null,pose:()=>({...at(2,1),yaw:0})};
  const walker={way:{},pose:{...at(14,6),yaw:0}},car={way:{},pose:{...at(18,2),yaw:1}},far={way:{},pose:{...at(90,90),yaw:0}};
  const life={walkers:[walker,far],cars:[car],crossings:new Map([[7,{signal:{},crossed:0}]]),mayCross:(node,time)=>Math.floor(time/20)%2===0};
  const obstacles={solid:(x,z)=>x/scale>16&&Math.abs(z/scale-5)<3,wet:()=>false};
  const sensor=createSensor({fleet:{vehicles:[rover,other]},life,obstacles,scale,stages:STAGES});
  sensor.remember(0);
  const step=(x,z)=>({x:x*scale,z:z*scale});
  Object.assign(pose,step(11,5.4),{yaw:.35});
  rover.along=1.08*scale;
  Object.assign(walker.pose,step(14.5,6));
  Object.assign(car.pose,step(17,2));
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
