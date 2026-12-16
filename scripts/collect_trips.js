import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {gunzipSync,gzipSync} from "node:zlib";
import {droneWorld,recordDrones,roverWorld,recordRovers,trainingRows} from "./trip_record.js";
import {placeFor} from "./sky.js";

const root=new URL("../",import.meta.url);
const SIMULATOR_FILES=["flight.js","dispatch.js","delivery.js","energy.js","ground.js","city_life.js","city_layer.js","sky.js","living_world.js","trip_record.js"];

const readJson=path=>JSON.parse(readFileSync(new URL(path,root)));
const cityLayer=slug=>JSON.parse(gunzipSync(readFileSync(new URL("assets/cities/"+slug+".json.gz",root))));

export function simulatorDigest(){
  const hash=createHash("sha256");
  for(const name of SIMULATOR_FILES)hash.update(name).update(readFileSync(new URL("scripts/"+name,root)));
  return hash.digest("hex");
}

export function episodePlan({machine,kinds=[],cities=[],seeds,seconds,machines=machine==="drone"?6:3,explore=0}){
  const places=machine==="drone"?[...kinds.map(kind=>({kind,city:null})),...cities.map(city=>({kind:"city",city}))]:cities.map(city=>({kind:"city",city}));
  return places.flatMap(place=>seeds.map(seed=>({machine,...place,seed,seconds,machines,explore})));
}

export function episodeName({machine,kind,city,seed}){
  return [machine,city??kind,seed].join("-");
}

function placeOf({kind,city},index){
  if(!city)return placeFor({kind},[],0);
  const entry=index.cities.find(c=>c.slug===city||city.startsWith(c.slug));
  return entry?{lat:entry.center[0],lon:entry.center[1]}:{lat:45,lon:0};
}

export function runEpisode(episode,{manifest,index,roverSource,simulator}){
  const place=placeOf(episode,index);
  const layer=episode.city?cityLayer(episode.city):null;
  if(episode.machine==="drone"){
    const world=droneWorld({kind:episode.kind,seed:episode.seed,manifest,layer,drones:episode.machines});
    return recordDrones(world,{seed:episode.seed,seconds:episode.seconds,place,simulator});
  }
  const world=roverWorld({layer,manifest,seed:episode.seed,rovers:episode.machines,source:roverSource});
  return recordRovers(world,{seed:episode.seed,seconds:episode.seconds,place,explore:episode.explore??0,simulator});
}

function write(out,name,episode){
  const path=join(out,name+".json.gz"),tmp=path+".tmp";
  writeFileSync(tmp,gzipSync(JSON.stringify(episode)));
  renameSync(tmp,path);
}

export function collect({out,plan,budgetSeconds,now=()=>performance.now()/1000,after=()=>{}}){
  mkdirSync(out,{recursive:true});
  const context={manifest:readJson("assets/models/manifest.json"),index:readJson("assets/cities/index.json"),
    roverSource:readJson("assets/models/delivery_rover.json").source,simulator:simulatorDigest()};
  const began=now(),written=[],skipped=[],remaining=[],rows={};
  for(const episode of plan){
    const name=episodeName(episode);
    if(existsSync(join(out,name+".json.gz"))){skipped.push(name);continue;}
    if(now()-began>=budgetSeconds){remaining.push(name);continue;}
    const result=runEpisode(episode,context);
    write(out,name,result);
    written.push(name);
    rows[name]=trainingRows(result).length;
    after(name);
  }
  return {written,skipped,remaining,rows};
}

function listOf(text){
  return text?text.split(",").map(s=>s.trim()).filter(Boolean):[];
}

function seedsOf(text){
  const [a,b]=text.split(":").map(Number);
  return Array.from({length:(b??a)-a+1},(_,k)=>a+k);
}

function options(argv){
  const flags=Object.fromEntries(argv.map((arg,k)=>arg.startsWith("--")?[arg.slice(2),argv[k+1]]:null).filter(Boolean));
  return {out:flags.out??"data/trips-01",machine:flags.machine??"drone",kinds:listOf(flags.kinds),cities:listOf(flags.cities),seeds:seedsOf(flags.seeds??"1:4"),
    seconds:Number(flags.seconds??600),budget:Number(flags.budget??200),machines:flags.machines?Number(flags.machines):undefined,explore:Number(flags.explore??0)};
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const o=options(process.argv.slice(2));
  const plan=episodePlan({machine:o.machine,kinds:o.kinds,cities:o.cities,seeds:o.seeds,seconds:o.seconds,explore:o.explore,...(o.machines?{machines:o.machines}:{})});
  const report=collect({out:o.out,plan,budgetSeconds:o.budget,after:name=>process.stdout.write(name+"\n")});
  process.stdout.write(JSON.stringify({written:report.written.length,skipped:report.skipped.length,remaining:report.remaining.length,rows:report.rows})+"\n");
}
