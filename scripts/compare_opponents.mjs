import {readFileSync} from "node:fs";
import {parseArgs} from "node:util";
import {pathToFileURL} from "node:url";

export const VERDICTS=Object.freeze({helps:"The trained model helps",opponent:"The opponent is as good or better",none:"No difference shown"});
const ORDERS=["recorded","offers-first"],TARGETS=["seconds","energy"],KINDS=["drone","rover","walker"],CITIES=["Tokyo","Chicago"],Z90=1.6449;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const r=v=>v===null?null:Number(v.toPrecision(4));
const miss=(error,head,target)=>error[head]&&Number.isFinite(error[head][target])?Math.abs(error[head][target]):null;
const quoted=(run,kind)=>run.scored.filter(s=>s.kind===kind&&s.error.quote);
const late=list=>list.slice(10);
const alone=(list,head,target)=>r(mean(late(list).map(s=>miss(s.error,head,target)).filter(v=>v!==null)));
const gateOf=(run,kind,target)=>run.gates[kind]?.[target]?{first:run.gates[kind][target].first,open:run.gates[kind][target].open}:null;

export function reportLines(minimac,opponents,seeds,order){
  const lines=[];
  for(const [k,run] of minimac.entries()){
    for(const kind of KINDS){
      const mine=quoted(run,kind);
      if(mine.length<11)continue;
      for(const target of TARGETS){
        const line={order,place:run.place,kind,target,n:mine.length,
          minimac:{joined:alone(mine,"joined",target),stated:alone(mine,"stated",target),minimacAlone:alone(mine,"hidden B",target),plainAlone:alone(mine,"raw B",target),planner:alone(mine,"quote with its usual miss",target),page:gateOf(run,kind,target)},
          maps:[],ahead:0};
        for(const [j,seed] of seeds.entries()){
          const other=opponents[j][k];
          if(other.place!==run.place)throw Error("runs out of step");
          const theirs=quoted(other,kind),byKey=new Map(theirs.map(s=>[s.key,s]));
          const paired=late(mine).map(s=>{const o=byKey.get(s.key);const a=miss(s.error,"joined",target),b=o?miss(o.error,"joined",target):null;return a!==null&&b!==null?b-a:null;}).filter(v=>v!==null);
          line.maps.push({seed,n:theirs.length,joined:alone(theirs,"joined",target),stated:alone(theirs,"stated",target),mapAlone:alone(theirs,"hidden B",target),plainAlone:alone(theirs,"raw B",target),
            gain:r(mean(paired)),paired:paired.length,page:gateOf(other,kind,target)});
        }
        line.ahead=line.maps.filter(m=>m.gain>0).length;
        lines.push(line);
      }
    }
  }
  return lines;
}

export function verdict(minimac,opponents,kind,target){
  const cities={};
  for(const [k,run] of minimac.entries()){
    if(!CITIES.includes(run.place))continue;
    const mine=late(quoted(run,kind)),perSeed=opponents.map(o=>new Map(quoted(o[k],kind).map(s=>[s.key,s])));
    const each=[],gains=opponents.map(()=>[]);
    for(const s of mine){
      const a=miss(s.error,"joined",target);
      if(a===null)continue;
      const g=perSeed.map(m=>{const o=m.get(s.key);const b=o?miss(o.error,"joined",target):null;return b===null?null:b-a;});
      if(g.some(v=>v===null))continue;
      g.forEach((v,j)=>gains[j].push(v));
      each.push(mean(g));
    }
    const m=mean(each),sd=Math.sqrt(each.reduce((a,v)=>a+(v-m)**2,0)/(each.length-1)),half=Z90*sd/Math.sqrt(each.length);
    const seedGains=gains.map(mean);
    cities[run.place]={deliveries:each.length,seedGains:seedGains.map(r),minimacAhead:seedGains.filter(v=>v>0).length,mapAhead:seedGains.filter(v=>v<0).length,meanGain:r(m),interval90:[r(m-half),r(m+half)]};
  }
  const both=CITIES.map(c=>cities[c]);
  const helps=both.every(c=>c.minimacAhead===opponents.length&&c.interval90[0]>0);
  const asGood=both.every(c=>c.mapAhead>=Math.floor(opponents.length/2)+1);
  return {kind,target,cities,verdict:helps?VERDICTS.helps:asGood?VERDICTS.opponent:VERDICTS.none};
}

function main(){
  const {values}=parseArgs({options:{dir:{type:"string"},opponent:{type:"string",default:"map"},seeds:{type:"string",default:"1,2,3,4,5"}}});
  if(!values.dir)throw Error("usage: --dir <kept runs> [--opponent map] [--seeds 1,2,3,4,5]");
  const seeds=values.seeds.split(",").map(Number);
  const load=name=>JSON.parse(readFileSync(values.dir+"/"+name+".json","utf8"));
  const runs=order=>({minimac:load("minimac-"+order),opponents:seeds.map(seed=>load(values.opponent+"-"+seed+"-"+order))});
  for(const order of ORDERS){const {minimac,opponents}=runs(order);for(const line of reportLines(minimac,opponents,seeds,order))console.log(JSON.stringify(line));}
  for(const [role,order] of [["deciding","recorded"],["reported","offers-first"]]){const {minimac,opponents}=runs(order);console.log(JSON.stringify({[role]:{order,...verdict(minimac,opponents,"drone","seconds")}}));}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main();
