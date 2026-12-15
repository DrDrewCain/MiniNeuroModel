import test from "node:test";
import assert from "node:assert/strict";
import {tilesNear,tileManager,TILE} from "../../scripts/city_tiles.js";

function clock(){
  let t=0;
  return {now:()=>t,advance:ms=>{t+=ms;}};
}

test("every tile that reaches within the radius of a focus point is wanted, and no other",()=>{
  const wanted=tilesNear([{x:10,y:0,z:10}],{size:64,radius:96,extent:[-500,500,-500,500]});
  for(let i=-4;i<=3;i++)for(let j=-4;j<=3;j++){
    const dx=Math.max(i*64-10,0,10-(i+1)*64),dz=Math.max(j*64-10,0,10-(j+1)*64);
    assert.equal(wanted.has(i+":"+j),Math.hypot(dx,dz)<=96,i+":"+j);
  }
  assert.equal(tilesNear([{x:10,y:0,z:10}],{size:64,radius:96,extent:[0,60,0,60]}).size,1);
  assert.equal(tilesNear([{x:NaN,y:0,z:0}]).size,0);
});

test("tile need is the 3D distance from the viewpoint to the tallest thing in the tile",()=>{
  const flat=()=>0;
  assert.equal(tilesNear([{x:10,y:200,z:10}],{top:flat}).size,0);
  const ground=tilesNear([{x:10,y:0,z:10}],{top:flat}).size,raised=tilesNear([{x:10,y:60,z:10}],{top:flat}).size;
  assert.ok(raised>0&&raised<ground,ground+" vs "+raised);
  const tower=(i,j)=>i===0&&j===0?180:0;
  assert.deepEqual([...tilesNear([{x:10,y:200,z:10}],{top:tower}).keys()],["0:0"]);
  assert.equal(tilesNear([{x:10,y:-5,z:10}],{top:flat}).size,ground);
});

test("tile work per frame stays within the budget and finishes over later frames",()=>{
  const time=clock();
  const built=[];
  const manager=tileManager({now:time.now,budget:4,build:(i,j)=>{time.advance(1.5);built.push(i+":"+j);return {i,j};},dispose:()=>{}});
  const point=[{x:0,y:0,z:0}];
  const total=tilesNear(point).size;
  let frames=0;
  while(manager.live().length<total&&frames<100){
    manager.focus(point);
    time.advance(16);
    frames++;
  }
  assert.equal(manager.live().length,total);
  assert.ok(manager.stats.frameWork<=4+1.5,"work in one frame "+manager.stats.frameWork);
  assert.ok(frames>=Math.ceil(total/3),"frames "+frames);
  assert.equal(new Set(built).size,built.length,"no tile built twice");
});

test("tiles left behind are disposed after the keep time and a return trip leaves nothing extra",()=>{
  const time=clock();
  const alive=new Set();
  const manager=tileManager({now:time.now,budget:1000,keep:2000,build:(i,j)=>{const key=i+":"+j;alive.add(key);return key;},dispose:key=>{alive.delete(key);}});
  const start=[{x:0,y:0,z:0}];
  for(let k=0;k<3;k++){manager.focus(start);time.advance(16);}
  const before=new Set(manager.live());
  for(let x=0;x<=2000;x+=20){manager.focus([{x,y:0,z:0}]);time.advance(100);}
  for(let x=2000;x>=0;x-=20){manager.focus([{x,y:0,z:0}]);time.advance(100);}
  for(let k=0;k<40;k++){manager.focus(start);time.advance(100);}
  assert.deepEqual(new Set(manager.live()),before);
  assert.deepEqual(alive,before);
  assert.equal(manager.stats.built-manager.stats.disposed,before.size);
  manager.release();
  assert.equal(alive.size,0);
});

test("several focus points keep the tiles around each of them",()=>{
  const time=clock();
  const manager=tileManager({now:time.now,budget:1000,build:(i,j)=>i+":"+j,dispose:()=>{}});
  manager.focus([{x:0,y:0,z:0},{x:20*TILE,y:0,z:0}]);
  const live=new Set(manager.live());
  assert.ok(live.has("0:0")&&live.has("20:0"));
});
