import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync,mkdtempSync,symlinkSync,copyFileSync,rmSync} from "node:fs";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {gunzipSync} from "node:zlib";
import {createFleetSense,STAGES,stageOf,forWorker,workerFields} from "../../scripts/fleet_sense.js";
import {SENSE_FIELDS,SENSE_PRIVILEGED} from "../../scripts/rover_sense.js";

const recordedWith="203af7dee201cb7fbda3021301d87a9124ceec6fd7ed3b08f2d972725d750652";
const recorderFiles={"trip_record.js":"761d5ddd625176f574f28f65e4d0964f15a44a1fe362e0edb2f44f9a7b10f79d","move_explorer.js":"c43b2386b0bb4823840f9d914c5413b97518d99b51f4dc516576d5073363ce97"};
const scripts=fileURLToPath(new URL("../../scripts/",import.meta.url));
const recorderAt=fileURLToPath(new URL("./fixtures/motion-02/",import.meta.url));
const sha256=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const asset=path=>readFileSync(new URL("../../assets/"+path,import.meta.url));
const manifest=JSON.parse(asset("models/manifest.json"));
const roverSource=JSON.parse(asset("models/delivery_rover.json")).source;
const chicago=JSON.parse(gunzipSync(asset("cities/chicago-downtown.json.gz")));
const place={lat:41.88,lon:-87.63};
const at=name=>SENSE_FIELDS.indexOf(name);

function recorderFolder(){
  const own=Object.keys(recorderFiles);
  const folder=mkdtempSync(join(tmpdir(),"motion-02-recorder-"));
  for(const name of readdirSync(scripts))if(name.endsWith(".js")&&!own.includes(name))symlinkSync(join(scripts,name),join(folder,name));
  for(const name of own)copyFileSync(join(recorderAt,name),join(folder,name));
  return folder;
}

test("the page senses with rover_sense.js exactly as the motion-02-simulator rows were recorded with it, byte for byte",()=>{
  assert.equal(sha256(join(scripts,"rover_sense.js")),recordedWith);
});

test("the recorder kept beside the tests is motion-02-simulator's trip_record.js and move_explorer.js, byte for byte",()=>{
  for(const [name,hash] of Object.entries(recorderFiles))assert.equal(sha256(join(recorderAt,name)),hash,name);
});

test("one seeded Chicago episode on this commit's simulator gives the same rows from the motion-02 recorder and from the page's sensing loop, every field of every second, and sensing moves nothing in the fleet",async t=>{
  const folder=recorderFolder();
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const recorder=await import(pathToFileURL(join(folder,"trip_record.js")).href);
  const world=()=>recorder.roverWorld({layer:chicago,manifest,seed:3,rovers:3,source:roverSource});
  const options={seed:3,seconds:1500,place};
  const recorded=recorder.recordRovers(world(),{...options,sense:true});
  const unsensed=recorder.recordRovers(world(),options);
  const paged=world();
  const loop=createFleetSense({machines:paged.fleet.vehicles,life:paged.life,obstacles:paged.net.obstacles,scale:paged.net.scale,clock:()=>paged.fleet.clock});
  const rows=Object.fromEntries(paged.fleet.vehicles.map(v=>[v.id,[]]));
  const take=()=>{for(const {id,row} of loop.tick()??[])rows[id].push(row);};
  const focusOn=paged.life.focusOn;
  paged.life.focusOn=points=>{take();focusOn(points);};
  const run=recorder.recordRovers(paged,options);
  take();
  assert.deepEqual(STAGES,recorder.STAGES);
  assert.deepEqual(Object.keys(rows),Object.keys(recorded.motion));
  for(const [id,expected] of Object.entries(recorded.motion)){
    assert.equal(rows[id].length,expected.length);
    rows[id].forEach((row,k)=>assert.deepEqual(row,expected[k],id+" at "+expected[k][at("t")]+" s"));
  }
  assert.equal(JSON.stringify([run.decisions,run.tracks]),JSON.stringify([unsensed.decisions,unsensed.tracks]));
  assert.equal(JSON.stringify([recorded.decisions,recorded.tracks]),JSON.stringify([unsensed.decisions,unsensed.tracks]));
  const all=Object.values(rows).flat();
  assert.deepEqual([...new Set(all.map(r=>r[at("stage")]))].sort((a,b)=>a-b),[STAGES.free,STAGES.toPickup,STAGES.atPickup,STAGES.toDrop,STAGES.atDrop,STAGES.home]);
  assert.ok(unsensed.decisions.filter(d=>d.status==="delivered").length>=2);
  assert.ok(all.some(r=>r[at("crossing_change")]>0)&&all.some(r=>r[at("people_near")]>0)&&all.some(r=>r[at("cars_near")]>0));
  assert.ok(all.some(r=>r[at("n0_kind")]===1&&r[at("n0_vf")]!==0),"some person's velocity is sensed");
  assert.ok(all.some(r=>r[at("n0_kind")]!==0&&r[at("n0_vf")]===0&&r[at("n0_vs")]===0),"some body is sensed before its second sighting, with no velocity");
});

test("a machine's stage comes from its own state, the same numbers the recorder writes, and a trip with no pickup is carried to its drop from the start",()=>{
  const machine=(state,order,aboard)=>({id:"R1",state,order,aboard});
  const order={id:"S1"};
  assert.deepEqual([
    machine("docked",null,false),machine("out",order,false),machine("load",order,true),machine("out",order,true),machine("drop",order,true),
    machine("back",order,false),machine("out",null,false),machine("stuck",null,false)
  ].map(stageOf),[0,1,2,3,4,7,0,8]);
  assert.equal(stageOf(machine("out",{id:null},true)),STAGES.toDrop);
});

test("rows handed on for the worker leave out every privileged field and keep every other field in order",()=>{
  assert.deepEqual(SENSE_PRIVILEGED,["crossing_change"]);
  assert.deepEqual(workerFields,SENSE_FIELDS.filter(name=>name!=="crossing_change"));
  const row=SENSE_FIELDS.map((_,k)=>k+.5);
  assert.deepEqual(forWorker(row),row.filter((_,k)=>k!==at("crossing_change")));
});

function fakeMachine(id){
  return {id,state:"docked",order:null,aboard:false,charge:90,along:0,route:null,dock:{bay:{x:0,z:0}},pace:1,pose:()=>({x:0,z:0,yaw:0})};
}
const quietLife={walkers:[],cars:[],crossings:new Map(),mayCross:()=>true};
const open={solid:()=>false,wet:()=>false};

test("the loop senses once per second of fleet time under uneven frame steps, keeps the last rows for each machine without privileged fields, and counts what each pass cost",()=>{
  let clock=0,ms=0;
  const machines=[fakeMachine("R1"),fakeMachine("W1")];
  const loop=createFleetSense({machines,life:quietLife,obstacles:open,scale:.25,clock:()=>clock,keep:3,timer:()=>ms+=.25});
  const stamps=[];
  for(const dt of Array.from({length:400},(_,k)=>[1/60,1/30,.1,.05][k%4])){
    clock+=dt;
    const sensed=loop.tick();
    if(sensed)stamps.push(sensed[0].row[at("t")]);
  }
  assert.equal(stamps.length,Math.floor(clock));
  stamps.forEach((t,k)=>{assert.ok(t>=k+1&&t<k+1+.1+1e-9,"sensed at "+t);});
  assert.equal(loop.recent("R1").length,3);
  assert.ok(loop.recent("W1").every(row=>row.length===workerFields.length));
  const summary=loop.summary();
  assert.deepEqual(summary.machines,["R1","W1"]);
  assert.deepEqual(summary.cost,{passes:stamps.length,lastMs:.25,maxMs:.25,totalMs:.25*stamps.length});
  assert.equal(summary.failed,"");
});

test("a machine that cannot be sensed stops the loop with the reason and never throws into the page's frame",()=>{
  let clock=0;
  const broken={...fakeMachine("R2"),pose:()=>{throw Error("R2 has no pose");}};
  const loop=createFleetSense({machines:[fakeMachine("R1"),broken],life:quietLife,obstacles:open,scale:1,clock:()=>clock});
  clock=1;
  assert.equal(loop.tick(),null);
  clock=2;
  assert.equal(loop.tick(),null);
  assert.equal(loop.summary().failed,"R2 has no pose");
});
