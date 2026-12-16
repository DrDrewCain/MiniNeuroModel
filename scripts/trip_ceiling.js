import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {gunzipSync} from "node:zlib";
import {cityGround,roverWorld,replayTrip} from "./trip_record.js";
import {parcelKinds} from "./delivery.js";

const root=new URL("../",import.meta.url);
const readJson=path=>JSON.parse(readFileSync(new URL(path,root)));

export function ceilingOrders(site,count){
  const pickups=site.points.filter(p=>p.role==="pickup"),drops=site.points.filter(p=>p.role==="drop");
  const parcel=parcelKinds.find(kind=>kind.name==="delivery_carton_small");
  const pairs=pickups.flatMap(from=>drops.map(to=>({from,to})));
  const stride=Math.max(1,Math.floor(pairs.length/count));
  return pairs.filter((_,k)=>k%stride===0).slice(0,count).map(({from,to},k)=>({id:"C"+(k+1),from,to,parcel,payload:parcel.kg,due:null}));
}

export function spread(values){
  const sorted=[...values].sort((a,b)=>a-b),mid=sorted.length>>1;
  const median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  const mean=values.reduce((t,v)=>t+v,0)/values.length;
  return {median,mean,absolute:values.reduce((t,v)=>t+Math.abs(v-median),0)/values.length,
    deviation:Math.sqrt(values.reduce((t,v)=>t+(v-mean)**2,0)/Math.max(1,values.length-1)),low:sorted[0],high:sorted.at(-1)};
}

function runOrder(ground,order,traffic,source){
  return traffic.map(seed=>({traffic:seed,...replayTrip(roverWorld({ground,seed:1,rovers:2,source,trafficSeed:seed}),{rover:0,order,warmup:60,limit:3600})}));
}

export function summarise(out){
  const files=readdirSync(out).filter(name=>name.endsWith(".json")&&name!=="summary.json");
  const orders=files.map(name=>JSON.parse(readFileSync(join(out,name))));
  const rows=orders.map(o=>({city:o.city,order:o.order,...spread(o.runs.filter(r=>r.outcome==="delivered").map(r=>r.seconds))}));
  const replays=orders.flatMap(o=>{const s=spread(o.runs.filter(r=>r.outcome==="delivered").map(r=>r.seconds));return o.runs.filter(r=>r.outcome==="delivered").map(r=>Math.abs(r.seconds-s.median));});
  return {orders:rows.length,replays:replays.length,floor:replays.reduce((t,v)=>t+v,0)/Math.max(1,replays.length),rows};
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const flags=Object.fromEntries(process.argv.slice(2).map((a,k,all)=>a.startsWith("--")?[a.slice(2),all[k+1]]:null).filter(Boolean));
  const out=flags.out??"data/ceiling-01",cities=(flags.cities??"boston").split(","),count=Number(flags.orders??6),budget=Number(flags.budget??200);
  const [a,b]=(flags.traffic??"1:8").split(":").map(Number),traffic=Array.from({length:b-a+1},(_,k)=>a+k);
  const manifest=readJson("assets/models/manifest.json"),source=readJson("assets/models/delivery_rover.json").source;
  mkdirSync(out,{recursive:true});
  const began=performance.now();
  for(const city of cities){
    const names=Array.from({length:count},(_,k)=>join(out,city+"-"+(k+1)+".json"));
    if(names.every(existsSync))continue;
    if((performance.now()-began)/1000>budget)break;
    const ground=cityGround({layer:JSON.parse(gunzipSync(readFileSync(new URL("assets/cities/"+city+".json.gz",root)))),manifest});
    for(const [k,order] of ceilingOrders(ground.site,count).entries()){
      if(existsSync(names[k]))continue;
      if((performance.now()-began)/1000>budget)break;
      const runs=runOrder(ground,order,traffic,source);
      writeFileSync(names[k]+".tmp",JSON.stringify({city,order:order.id,from:order.from.name,to:order.to.name,runs}));
      renameSync(names[k]+".tmp",names[k]);
      process.stdout.write(city+" "+order.id+" "+runs.map(r=>r.seconds).join(",")+"\n");
    }
  }
  const summary=summarise(out);
  writeFileSync(join(out,"summary.json"),JSON.stringify(summary,null,1));
  process.stdout.write(JSON.stringify({orders:summary.orders,replays:summary.replays,floor:summary.floor})+"\n");
}
