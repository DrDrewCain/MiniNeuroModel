import {readFile} from "node:fs/promises";
import {readFileSync,appendFileSync,existsSync} from "node:fs";
import {parseArgs} from "node:util";
import {tokenLimit} from "./minimac_web.js";
import {loadUntrainedMiniMac} from "./untrained_minimac.mjs";

const {values}=parseArgs({options:{prep:{type:"string"},out:{type:"string"},wall:{type:"string",default:"205"},seed:{type:"string",default:"1"},limit:{type:"string"}}});
if(!values.prep||!values.out)throw Error("usage: --prep <prep.json> --out <states.jsonl> [--wall seconds] [--seed n] [--limit texts]");
const out=values.out,wallS=Number(values.wall),seed=Number(values.seed),limit=values.limit?Number(values.limit):Infinity;
const root=new URL("../checkpoints/minimac-web/",import.meta.url);
const real=async name=>{const bytes=await readFile(new URL(name,root));return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);};
const done=new Set(existsSync(out)?readFileSync(out,"utf8").trim().split("\n").filter(Boolean).map(line=>JSON.parse(line).key):[]);
const lessons=JSON.parse(readFileSync(values.prep,"utf8")).flatMap(run=>run.lessons).filter(l=>typeof l.textB==="string"&&!done.has(l.key));
const began=performance.now();
const net=await loadUntrainedMiniMac(real,seed);
const loaded=performance.now();
const round=v=>Number(v.toPrecision(5));
const byText=new Map();
for(const l of lessons){const keys=byText.get(l.textB)??[];keys.push(l.key);byText.set(l.textB,keys);}
const queue=[...byText].slice(0,limit).map(([text,keys])=>({text,keys,ids:net.encode(text)})).filter(q=>q.ids.length<=tokenLimit);
let written=0,texts=0,forwardMs=0,calls=0,i=0;
while(i<queue.length&&(performance.now()-began)/1000<wallS){
  const batch=[];let size=0;
  while(i<queue.length&&size+queue[i].ids.length<=tokenLimit){batch.push(queue[i]);size+=queue[i].ids.length;i++;}
  if(!batch.length)throw Error("a text alone is over "+tokenLimit+" tokens");
  const t0=performance.now();
  const {hidden}=await net.forward(batch.map(item=>item.ids.map(id=>net.embed(id))));
  forwardMs+=performance.now()-t0;calls++;
  batch.forEach((item,k)=>{
    const B=Array.from(hidden[k],round);
    for(const key of item.keys){appendFileSync(out,JSON.stringify({key,A:null,B})+"\n");written++;}
    texts++;
  });
}
console.log(JSON.stringify({seed,texts,written,leftTexts:queue.length-texts,loadS:Math.round(loaded-began)/1000,calls,forwardS:Math.round(forwardMs)/1000,rssMB:Math.round(process.memoryUsage().rss/1e6)}));
