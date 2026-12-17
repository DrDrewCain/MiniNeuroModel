import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea} from "../../scripts/city_layer.js";
import {cityGround,GROUND_KINDS,GROUND_MODELS} from "../../scripts/ground.js";
import {senseGround,STAGES} from "../../scripts/fleet_sense.js";
import {SENSE_FIELDS} from "../../scripts/rover_sense.js";

const area=cityArea(JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const home=[-150,40],seed=7;
const at=name=>SENSE_FIELDS.indexOf(name);
const neighbours=row=>Array.from({length:8},(_,k)=>row[at("n"+k+"_kind")]);

async function groundModels(T){
  const {geometry:buffers}=await import("../../scripts/model_loader.js");
  const file=path=>new URL("../../assets/models/"+path+".json",import.meta.url);
  const tier=data=>({geometry:buffers(T,data),materials:[],source:data.source??null});
  const names=GROUND_MODELS.filter(name=>["rover","walker"].some(kind=>{const spec=GROUND_KINDS[kind];return name===spec.model||name===spec.lid||name===spec.dock||name.startsWith(spec.model+"_")||(spec.parcels??[]).includes(name);}));
  return new Map(names.map(name=>{
    const room=tier(JSON.parse(readFileSync(file(name))));
    return [name,existsSync(file("far/"+name))?{...room,far:tier(JSON.parse(readFileSync(file("far/"+name))))}:room];
  }));
}

test("on the page's own ground of three rovers and two walking couriers, one sensor reads every machine once a second of fleet time under uneven frames, rovers and couriers sense each other as machines, and the ground moves exactly as it does unsensed",async()=>{
  const T=await import("../../data/robots-10/three.module.min.js");
  const assets=await groundModels(T);
  const build=()=>cityGround(T,{site:{city:area,boxes:[],start:home,seed},parent:new T.Group(),assets,host:{clientWidth:800,clientHeight:600},camera:new T.PerspectiveCamera()});
  const plain=build(),sensed=build(),senses=senseGround(sensed);
  const ids=["R1","R2","R3","W1","W2"];
  assert.deepEqual(sensed.machines.map(v=>v.id),ids);
  const rows=new Map(ids.map(id=>[id,[]]));
  let clock=0;
  for(const dt of Array.from({length:1200},(_,k)=>[1/60,1/30,.1,.05][k%4])){
    plain.tick(dt);sensed.tick(dt);clock+=dt;
    for(const {id,row} of senses.tick()??[])rows.get(id).push(row);
  }
  const look=ground=>JSON.stringify(ground.machines.map(v=>[v.id,v.state,v.pose(),v.charge,v.along]));
  assert.equal(look(sensed),look(plain));
  assert.equal(JSON.stringify(sensed.life.walkers.map(w=>w.pose)),JSON.stringify(plain.life.walkers.map(w=>w.pose)));
  for(const [id,list] of rows){
    assert.equal(list.length,Math.floor(clock+1e-6),id);
    list.forEach((row,k)=>assert.ok(row[at("t")]>=k+1-1e-6&&row[at("t")]<k+1.1,id+" sensed at "+row[at("t")]));
  }
  const all=[...rows.values()].flat();
  assert.ok(all.some(row=>row[at("stage")]===STAGES.toDrop),"a demo trip is sensed as carrying its parcel to the drop");
  for(const id of ["R1","W1"])assert.ok(rows.get(id).some(row=>row[at("machines_near")]>=1&&neighbours(row).includes(3)),id+" never sensed another machine");
  assert.deepEqual(senses.summary().machines,ids);
  assert.equal(senses.summary().failed,"");
  assert.equal(senses.summary().cost.passes,Math.floor(clock+1e-6));
  plain.dispose();sensed.dispose();
});
