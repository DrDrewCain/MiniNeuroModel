import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {gzipSync} from "node:zlib";
import {droneWorld,recordDrones,roverWorld,recordRovers,trainingRows} from "./trip_record.js";
import {placeFor} from "./sky.js";
import {readCity} from "./city_file.js";

const root=new URL("../",import.meta.url);
const IMPORTED=/(?:from|import)\s*\(?\s*"\.\/([A-Za-z0-9_]+\.js)"/g;

const readJson=path=>JSON.parse(readFileSync(new URL(path,root)));

export function simulatorFiles(entries=["trip_record.js","city_file.js"]){
  const seen=new Set(),queue=[...entries];
  while(queue.length){
    const name=queue.pop();
    if(seen.has(name))continue;
    seen.add(name);
    for(const match of readFileSync(new URL("scripts/"+name,root),"utf8").matchAll(IMPORTED))queue.push(match[1]);
  }
  return [...seen].sort();
}

export function simulatorDigest(){
  const hash=createHash("sha256");
  for(const name of simulatorFiles())hash.update(name).update(readFileSync(new URL("scripts/"+name,root)));
  return hash.digest("hex");
}

export function episodePlan({machine,kinds=[],cities=[],seeds,seconds,machines=machine==="drone"?6:3,explore=0,sense=false,drain=0,bySeed=false,caps={},moves=0}){
  const places=machine==="drone"?[...kinds.map(kind=>({kind,city:null})),...cities.map(city=>({kind:"city",city}))]:cities.map(city=>({kind:"city",city}));
  const episode=(place,seed)=>({machine,...place,seed,seconds,machines,explore,sense,drain,moves});
  const planned=bySeed?seeds.flatMap(seed=>places.map(place=>episode(place,seed))):places.flatMap(place=>seeds.map(seed=>episode(place,seed)));
  return planned.filter(e=>!(e.city in caps)||e.seed<=caps[e.city]);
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
  const layer=episode.city?readCity(episode.city):null;
  if(episode.machine==="drone"){
    const world=droneWorld({kind:episode.kind,seed:episode.seed,manifest,layer,drones:episode.machines});
    return recordDrones(world,{seed:episode.seed,seconds:episode.seconds,place,simulator});
  }
  const world=roverWorld({layer,manifest,seed:episode.seed,rovers:episode.machines,source:roverSource,moves:episode.moves??0});
  return recordRovers(world,{seed:episode.seed,seconds:episode.seconds,place,explore:episode.explore??0,sense:episode.sense??false,drain:episode.drain??0,simulator});
}

function write(out,name,episode){
  const path=join(out,name+".json.gz"),tmp=path+".tmp";
  writeFileSync(tmp,gzipSync(JSON.stringify(episode)));
  renameSync(tmp,path);
}

function settingsOf(plan,simulator){
  const first=plan[0]??{};
  return {simulator,machine:first.machine??null,seconds:first.seconds??null,machines:first.machines??null,explore:first.explore??0,sense:first.sense??false,drain:first.drain??0,moves:first.moves??0};
}

function claimFolder(out,settings){
  const path=join(out,"collection.json");
  if(!existsSync(path)){writeFileSync(path,JSON.stringify(settings,null,1));return;}
  const held=JSON.parse(readFileSync(path));
  const differ=Object.keys(settings).filter(key=>JSON.stringify(held[key])!==JSON.stringify(settings[key]));
  if(differ.length)throw new Error(out+" holds a collection with another "+differ.join(", ")+"; write to a new folder");
}

export function collect({out,plan,budgetSeconds,now=()=>performance.now()/1000,after=()=>{},until=Infinity,wall=()=>Date.now(),simulator=simulatorDigest()}){
  mkdirSync(out,{recursive:true});
  claimFolder(out,settingsOf(plan,simulator));
  const context={manifest:readJson("assets/models/manifest.json"),index:readJson("assets/cities/index.json"),
    roverSource:readJson("assets/models/delivery_rover.json").source,simulator};
  const began=now(),written=[],skipped=[],remaining=[],rows={};
  for(const episode of plan){
    const name=episodeName(episode);
    if(existsSync(join(out,name+".json.gz"))){skipped.push(name);continue;}
    if(now()-began>=budgetSeconds||wall()>=until){remaining.push(name);continue;}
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
    seconds:Number(flags.seconds??600),budget:Number(flags.budget??200),machines:flags.machines?Number(flags.machines):undefined,explore:Number(flags.explore??0),moves:Number(flags.moves??0),
    sense:flags.sense==="1",drain:Number(flags.drain??0),bySeed:flags["by-seed"]==="1",until:flags.until?deadline(flags.until):Infinity,
    caps:Object.fromEntries(listOf(flags.cap).map(entry=>{const [city,most]=entry.split(":");return [city,Number(most)];}))};
}

export function deadline(clock,from=new Date()){
  const [hours,minutes]=clock.split(":").map(Number),at=new Date(from);
  at.setHours(hours,minutes,0,0);
  if(at<=from)at.setDate(at.getDate()+1);
  return at.getTime();
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const o=options(process.argv.slice(2));
  const plan=episodePlan({machine:o.machine,kinds:o.kinds,cities:o.cities,seeds:o.seeds,seconds:o.seconds,explore:o.explore,sense:o.sense,drain:o.drain,bySeed:o.bySeed,caps:o.caps,moves:o.moves,...(o.machines?{machines:o.machines}:{})});
  const report=collect({out:o.out,plan,budgetSeconds:o.budget,until:o.until,after:name=>process.stdout.write(name+"\n")});
  process.stdout.write(JSON.stringify({written:report.written.length,skipped:report.skipped.length,remaining:report.remaining.length,rows:report.rows})+"\n");
}
