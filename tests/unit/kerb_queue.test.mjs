import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {cityArea,streetGraph} from "../../scripts/city_layer.js";
import {cityLife} from "../../scripts/city_life.js";

const loop=cityArea(JSON.parse(gunzipSync(readFileSync(process.env.CHICAGO_LAYER ?? new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url)))),0);
const graph=streetGraph(loop),scale=loop.scale,dt=1/10,BODY_M=.6,KERB_M=10,QUEUE_M=4,STILL_S=.5;
const homes=[{x:-150,z:40},{x:-310,z:-40},{x:-200,z:-120}];

function watch(seed,people,focus,frames){
  const life=cityLife(graph,{scale,seed,people,radius:40*scale});
  life.focusOn(focus);
  const was=new Map(),since=new Map(),episode=new Map(),reached=new Map(),close=[],queued=new Map(),behind=new Map();
  for(let frame=0;frame<frames;frame++){
    life.step(dt);
    const standing=[];
    for(const w of life.walkers){
      const p=was.get(w);
      was.set(w,{x:w.pose.x,z:w.pose.z,way:w.way});
      if(p?.way&&w.way&&p.way!==w.way&&w.way.edge.class==="crossing"&&p.way.edge.class!=="crossing"){
        const ep=episode.get(w);
        if(ep&&ep.entry===null&&ep.next===w.way)ep.entry=frame;
      }
      const kerbward=w.way&&w.next?.edge.class==="crossing"&&w.way.edge.class!=="crossing";
      if(!kerbward||w.way.length-w.s>=QUEUE_M*scale||reached.get(w)?.way!==w.way)reached.delete(w);
      if(kerbward&&w.way.length-w.s<QUEUE_M*scale&&!reached.has(w))reached.set(w,{way:w.way,frame});
      const atKerb=kerbward&&w.way.length-w.s<KERB_M*scale;
      if(!atKerb||!p||p.way!==w.way||Math.hypot(p.x-w.pose.x,p.z-w.pose.z)>1e-9){since.delete(w);continue;}
      if(!since.has(w)){const ep={who:life.walkers.indexOf(w),frame,reached:reached.get(w)?.frame??frame,way:w.way,next:w.next,entry:null};since.set(w,ep);episode.set(w,ep);}
      if(frame-since.get(w).frame>=STILL_S/dt-1)standing.push(w);
    }
    for(const a of standing)for(const b of life.walkers){
      if(b===a||b.way!==a.way||b.next!==a.next||b.s>=a.s)continue;
      const ep=since.get(a),pairs=behind.get(ep)??new Map();
      if(!pairs.has(b))pairs.set(b,{who:life.walkers.indexOf(b),entry:null,way:b.way,next:b.next});
      behind.set(ep,pairs);
    }
    for(const pairs of behind.values())for(const [b,rec] of pairs)if(rec.entry===null&&b.way!==rec.way){rec.entry=b.way===rec.next?frame:-1;}
    for(let i=0;i<standing.length;i++)for(let j=i+1;j<standing.length;j++){
      const a=since.get(standing[i]),b=since.get(standing[j]),gap=Math.hypot(standing[i].pose.x-standing[j].pose.x,standing[i].pose.z-standing[j].pose.z);
      if(gap<BODY_M*scale)close.push({frame,gap:+(gap/scale).toFixed(3)});
      if(a.next!==b.next||a.way!==b.way)continue;
      const [front,back]=standing[i].s>standing[j].s?[a,b]:[b,a];
      queued.set(front,(queued.get(front)??new Map()).set(back,a.frame<b.reached?[a,b]:b.frame<a.reached?[b,a]:null));
    }
  }
  const order=[],after=[];
  for(const [front,pairs] of behind)for(const rec of pairs.values()){
    if(front.entry===null||rec.entry===null||rec.entry<0)continue;
    after.push({tag:front.who+">"+rec.who+"@"+front.frame,ok:front.entry<rec.entry,front:front.entry,back:rec.entry});
  }
  for(const [front,backs] of queued)for(const [back,arrival] of backs){
    if(front.entry===null||back.entry===null)continue;
    order.push({tag:front.who+">"+back.who+"@"+front.frame,ok:front.entry<back.entry,front:front.entry,back:back.entry});
  }
  return {close,pairs:[...queued.values()].reduce((t,m)=>t+m.size,0),order,after};
}

const runs=[watch(3,72,[homes[0]],3000),watch(5,220,homes,3000)];

test("people waiting at a crossing stand a body width apart, never stacked on one kerb point",()=>{
  for(const r of runs)assert.deepEqual(r.close.slice(0,4),[]);
  assert.ok(runs[1].pairs>=20,"queued pairs "+runs[1].pairs);
});

test("a kerb queue along one footway drains front first when the light changes",()=>{
  const order=runs.flatMap(r=>r.order);
  assert.ok(order.length>=20,"queued pairs that drained "+order.length);
  assert.deepEqual(order.filter(o=>!o.ok).slice(0,4),[]);
});

test("nobody coming up behind someone standing at the kerb crosses before them",()=>{
  const after=runs.flatMap(r=>r.after);
  assert.ok(after.length>=50,"people behind a standing one who then crossed "+after.length);
  assert.deepEqual(after.filter(o=>!o.ok).slice(0,4),[]);
});
