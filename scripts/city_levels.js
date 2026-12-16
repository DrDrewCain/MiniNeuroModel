import {channelCarving,edgeIndex,splitLine,nearWall} from "./city_water.js";

export const RISER_M=.17;
export const RAMP_SLOPE=1/8;
export const LAYER_TOLERANCE_M=.25;
export const LAYER_QUANTUM_M=.1;
export const WALL_PRECISION_M=LAYER_TOLERANCE_M+LAYER_QUANTUM_M*Math.SQRT2;

export function levelWays(area,ways,lines,uses,keyOf,reaches){
  const walls=area.world?.channels?.length?channelCarving(area).flatMap(c=>c.walls):[];
  const index=walls.length?edgeIndex(walls):null,reach=WALL_PRECISION_M*(area.scale??1);
  const pieces=ways.map(([way,kind],i)=>{
    const runs=index&&gradable(way,kind)&&reaches(lines[i])?runsOf(lines[i],area,index,reach):[{points:lines[i],level:0}];
    return runs.flatMap(run=>piecesOf(run,uses,keyOf,way,kind));
  });
  const flights=index?connect(pieces.flat(),keyOf,index,reach):new Map();
  return {pieces:pieces.map(list=>list.map(finish)),flights};
}

function gradable(way,kind){
  return kind==="path"&&!way.b&&!way.t;
}

function runsOf(line,area,index,reach){
  const raw=splitLine(line,index,(x,z)=>area.walkAt(x,z));
  if(raw.length<2)return [{points:line,level:raw[0]?.kind??0}];
  const real=raw.map(r=>r.line.some(p=>!nearWall(index,p,reach)));
  if(!real.some(Boolean))return [{points:line,level:0}];
  const levels=raw.map((r,i)=>real[i]?r.kind:raw[nearestReal(real,i)].kind);
  return raw.reduce((out,r,i)=>{
    const last=out.at(-1);
    if(last&&last.level===levels[i]){last.points.push(...r.line.slice(1));return out;}
    out.push({points:[...r.line],level:levels[i]});
    return out;
  },[]);
}

function nearestReal(real,i){
  for(let k=i-1;k>=0;k--)if(real[k])return k;
  return real.indexOf(true,i+1);
}

function piecesOf({points,level},uses,keyOf,way,kind){
  const out=[];
  let start=0;
  for(let i=1;i<points.length;i++){
    if(i<points.length-1&&!(uses.get(keyOf(points[i]))>=2))continue;
    out.push({points:points.slice(start,i+1),level,way,kind,target:[null,null]});
    start=i;
  }
  return out;
}

function connect(pieces,keyOf,index,reach){
  const at=new Map(),flights=new Map();
  for(const piece of pieces)for(const end of [0,1]){
    const key=keyOf(end?piece.points.at(-1):piece.points[0]);
    if(!at.has(key))at.set(key,[]);
    at.get(key).push({piece,end});
  }
  for(const [key,entries] of at){
    if(new Set(entries.map(e=>e.piece.level)).size>1)meet(key,entries,flights);
    else if(entries.length===1)climbOut(entries[0],index,reach);
  }
  return flights;
}

function meet(key,entries,flights){
  const groups=Map.groupBy(entries,e=>e.piece.level);
  const lone=entries.filter(e=>groups.get(e.piece.level).length===1&&gradable(e.piece.way,e.piece.kind));
  if(!lone.length){flights.set(key,spread(entries));return;}
  const chosen=lone.sort(preferred)[0],rest=entries.filter(e=>e!==chosen);
  const target=modeOf(rest.map(e=>e.piece.level));
  chosen.piece.target[chosen.end]=target;
  if(new Set(rest.map(e=>e.piece.level)).size>1)flights.set(key,spread(rest));
}

function stepped(way){
  return way.c==="steps"||way.k>0;
}

function ramped(way){
  return way.r===1||way.wc===1;
}

function preferred(a,b){
  const steps=e=>stepped(e.piece.way)?0:1;
  return steps(a)-steps(b)||a.piece.level-b.piece.level||lengthOf(b.piece.points)-lengthOf(a.piece.points);
}

function modeOf(levels){
  const counts=Map.groupBy(levels,v=>v);
  return [...counts].sort((a,b)=>b[1].length-a[1].length||b[0]-a[0])[0][0];
}

function spread(entries){
  const levels=entries.map(e=>e.piece.level);
  return Math.max(...levels)-Math.min(...levels);
}

function climbOut({piece,end},index,reach){
  if(!stepped(piece.way)||piece.level===0||!gradable(piece.way,piece.kind))return;
  if(nearWall(index,end?piece.points.at(-1):piece.points[0],reach))piece.target[end]=0;
}

function lengthOf(points){
  let total=0;
  for(let i=1;i<points.length;i++)total+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1]);
  return total;
}

function finish({points,level,target,way}){
  const from=target[0]??level,to=target[1]??level;
  if(from===to)return {points,y:points.map(()=>from),grade:"level",rise:0,slope:0};
  const total=lengthOf(points);
  let along=0;
  const last=points.length-1,y=points.map((p,i)=>{
    if(i)along+=Math.hypot(p[0]-points[i-1][0],p[1]-points[i-1][1]);
    return i===last||!total?to:from+(to-from)*along/total;
  });
  const slope=total?Math.abs(to-from)/total:Infinity;
  return {points,y,grade:gradeOf(way,slope),rise:to-from,slope};
}

function gradeOf(way,slope){
  if(ramped(way))return "ramp";
  if(stepped(way))return "flight";
  return slope<=RAMP_SLOPE?"ramp":"flight";
}
