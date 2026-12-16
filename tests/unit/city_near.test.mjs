import test from "node:test";
import assert from "node:assert/strict";
import {insetRing,parapetFor,kerbRuns,treePit,ringArea} from "../../scripts/city_near.js";

const S=.25;
const inside=(ring,[x,z])=>{
  let hit=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [xi,zi]=ring[i],[xj,zj]=ring[j];
    if((zi>z)!==(zj>z)&&x<(xj-xi)*(z-zi)/(zj-zi)+xi)hit=!hit;
  }
  return hit;
};
const gap=([x,z],[ax,az],[bx,bz])=>{
  const dx=bx-ax,dz=bz-az,t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz)));
  return Math.hypot(ax+t*dx-x,az+t*dz-z);
};
const edgeGap=(ring,p)=>Math.min(...ring.map((a,i)=>gap(p,a,ring[(i+1)%ring.length])));

test("a parapet's inner face sits a wall's thickness inside the roof edge whichever way the outline winds",()=>{
  const square=[[0,0],[10,0],[10,10],[0,10]];
  for(const ring of [square,[...square].reverse()]){
    const inner=insetRing(ring,1);
    for(const p of inner){
      assert.ok(inside(ring,p),JSON.stringify(p));
      assert.ok(Math.abs(edgeGap(ring,p)-1)<1e-9);
    }
    assert.ok(Math.abs(Math.abs(ringArea(inner))-64)<1e-9);
  }
  const ell=[[0,0],[10,0],[10,4],[4,4],[4,10],[0,10]];
  const lineGap=([x,z],[ax,az],[bx,bz])=>Math.abs((bx-ax)*(az-z)-(ax-x)*(bz-az))/Math.hypot(bx-ax,bz-az);
  insetRing(ell,.5).forEach((p,i)=>{
    const before=ell[(i+ell.length-1)%ell.length],at=ell[i],after=ell[(i+1)%ell.length];
    assert.ok(inside(ell,p),JSON.stringify(p));
    assert.ok(Math.abs(lineGap(p,before,at)-.5)<1e-9&&Math.abs(lineGap(p,at,after)-.5)<1e-9,JSON.stringify(p));
  });
});

test("only flat roofs big and high enough get a parapet, taller on towers",()=>{
  const ring=[[0,0],[3,0],[3,3],[0,3]];
  const low=parapetFor({rings:[ring],h:12*S,mh:0},S);
  assert.ok(low&&Math.abs(low.top-low.base-.9*S)<1e-9&&low.base===12*S);
  assert.ok(Math.abs(parapetFor({rings:[ring],h:80*S,mh:0},S).top-80*S-1.2*S)<1e-9);
  assert.equal(parapetFor({rings:[ring],h:12*S,mh:0,rs:"gabled"},S),null);
  assert.equal(parapetFor({rings:[ring],h:12*S,mh:10.5*S},S),null);
  assert.equal(parapetFor({rings:[[[0,0],[1,0],[1,1],[0,1]]],h:12*S,mh:0},S),null);
});

test("kerbs line both sides of a street and stop where another street crosses",()=>{
  const ew={id:"a",c:"secondary",w:12*S,line:[[-40,0],[40,0]]};
  const ns={id:"b",c:"residential",w:8*S,line:[[0,-40],[0,40]]};
  const lane={id:"c",c:"footway",w:2*S,line:[[-40,20],[40,20]]};
  const tunnel={id:"d",c:"primary",w:10*S,t:1,line:[[-40,-30],[40,-30]]};
  const runs=kerbRuns([ew,ns,lane,tunnel],S);
  assert.equal(runs.length,8);
  for(const run of runs)for(const p of run){
    const own=[ew,ns].find(r=>Math.abs(gap(p,r.line[0],r.line[1])-r.w/2)<1e-9),other=own===ew?ns:ew;
    assert.ok(own,JSON.stringify(p));
    assert.ok(gap(p,other.line[0],other.line[1])>=other.w/2+.3*S-1e-9,JSON.stringify(p));
    assert.ok(Math.abs(gap(p,own.line[0],own.line[1])-own.w/2)<1e-9);
  }
  assert.equal(kerbRuns([ew],S,x=>x<0).length,2);
  for(const run of runs)assert.equal(run.length,2,JSON.stringify(run));
  const ewOnly=kerbRuns([ew,ns,lane,tunnel],S,()=>true,[ew]);
  assert.equal(ewOnly.length,4);
  assert.deepEqual([...ewOnly,...kerbRuns([ew,ns,lane,tunnel],S,()=>true,[ns,lane,tunnel])],runs);
  const bend={id:"e",c:"tertiary",w:6*S,line:[[0,60],[30,60],[30,90]]};
  const bent=kerbRuns([bend],S);
  assert.deepEqual(bent.map(run=>run.length),[3,3]);
});

test("a street tree gets a pit a metre and a half across",()=>{
  const pit=treePit({x:4,z:-2,h:3},S);
  assert.equal(pit.length,4);
  assert.ok(Math.abs(Math.abs(ringArea(pit))-(1.5*S)**2)<1e-12);
  assert.ok(inside(pit,[4,-2]));
});
