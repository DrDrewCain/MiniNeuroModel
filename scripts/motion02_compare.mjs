import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {gunzipSync} from "node:zlib";
import {createFleetSense} from "./fleet_sense.js";

const tagCommit="30269183e5d6fca216545a8bec60862d31231775";
const root=fileURLToPath(new URL("../",import.meta.url));
const scripts=join(root,"scripts");
const recorderFiles=["trip_record.js","move_explorer.js"];

function tagTree(){
  const folder=mkdtempSync(join(tmpdir(),"motion-02-tag-"));
  execFileSync("tar",["-x","-C",folder],{input:execFileSync("git",["-C",root,"archive","--format=tar",tagCommit,"scripts"],{maxBuffer:1<<30})});
  symlinkSync(join(root,"assets"),join(folder,"assets"));
  return folder;
}

function recorderHere(){
  const folder=mkdtempSync(join(tmpdir(),"motion-02-here-"));
  for(const name of readdirSync(scripts))if(name.endsWith(".js")&&!recorderFiles.includes(name))symlinkSync(join(scripts,name),join(folder,name));
  for(const name of recorderFiles)copyFileSync(join(root,"tests/unit/fixtures/motion-02",name),join(folder,name));
  return folder;
}

function pageRows(recorder,world,options){
  const loop=createFleetSense({machines:world.fleet.vehicles,life:world.life,obstacles:world.net.obstacles,scale:world.net.scale,clock:()=>world.fleet.clock});
  const rows=Object.fromEntries(world.fleet.vehicles.map(v=>[v.id,[]]));
  const take=()=>{for(const {id,row} of loop.tick()??[])rows[id].push(row);};
  const focusOn=world.life.focusOn;
  world.life.focusOn=points=>{take();focusOn(points);};
  const run=recorder.recordRovers(world,options);
  take();
  return {rows,run};
}

function firstDifference(a,b){
  for(const id of Object.keys(a)){
    const k=a[id].findIndex((row,i)=>JSON.stringify(row)!==JSON.stringify(b[id]?.[i]));
    if(k>=0)return {machine:id,second:k+1};
  }
  return null;
}

const seconds=Number(process.argv[2]??1500);
const read=path=>readFileSync(join(root,"assets",path));
const manifest=JSON.parse(read("models/manifest.json"));
const source=JSON.parse(read("models/delivery_rover.json")).source;
const layer=JSON.parse(gunzipSync(read("cities/chicago-downtown.json.gz")));
const episode={layer,manifest,seed:3,rovers:3,source},options={seed:3,seconds,place:{lat:41.88,lon:-87.63}};
const tag=tagTree(),here=recorderHere();
try{
  const atTag=await import(pathToFileURL(join(tag,"scripts/trip_record.js")).href);
  const recorded=atTag.recordRovers(atTag.roverWorld(episode),{...options,sense:true});
  const recorder=await import(pathToFileURL(join(here,"trip_record.js")).href);
  const {rows,run}=pageRows(recorder,recorder.roverWorld(episode),options);
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  console.log(JSON.stringify({tag:tagCommit,episode:"Chicago, seed 3, 3 rovers, "+seconds+" s",
    rows:Object.fromEntries(Object.entries(rows).map(([id,list])=>[id,list.length])),
    identical:{rows:same(rows,recorded.motion),trips:same(run.decisions,recorded.decisions),tracks:same(run.tracks,recorded.tracks)},
    firstDifference:firstDifference(recorded.motion,rows)}));
}finally{
  rmSync(tag,{recursive:true,force:true});
  rmSync(here,{recursive:true,force:true});
}
