import test from "node:test";
import assert from "node:assert/strict";
import {leafAtlas,treeParts,TREE_CARDS,CANOPY} from "../../scripts/city_trees.js";

test("the leaf atlas is clusters of leaves with see-through gaps, not a solid blob",()=>{
  const {size,data}=leafAtlas(128);
  assert.equal(data.length,size*size*4);
  let opaque=0,edges=0;
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const a=data[(y*size+x)*4+3]>127;
    if(a)opaque++;
    if(x>0&&a!==(data[(y*size+x-1)*4+3]>127))edges++;
  }
  const cover=opaque/(size*size);
  assert.ok(cover>.3&&cover<.75,"leaf cover "+cover.toFixed(2));
  assert.ok(edges>size*8,"leaf edges "+edges);
  assert.deepEqual(leafAtlas(128).data,data);
});

test("a tree has a tapering trunk, limbs into the crown and a crown of leaf cards lit as one rounded canopy",()=>{
  const tree=treeParts();
  const count=tree.position.length/3;
  assert.equal(tree.leaf.length,count);
  assert.equal(tree.uv.length,count*2);
  const wood=[],cards=[];
  for(let i=0;i<count;i++)(tree.leaf[i]?cards:wood).push(i);
  assert.equal(cards.length,TREE_CARDS*4);
  const y=i=>tree.position[i*3+1];
  assert.ok(Math.min(...wood.map(y))===0&&Math.max(...wood.map(y))<.75);
  assert.ok(Math.min(...cards.map(y))>.25&&Math.max(...cards.map(y))<=1.0001);
  const radiusAt=level=>Math.max(...wood.filter(i=>Math.abs(y(i)-level)<1e-6).map(i=>Math.hypot(tree.position[i*3],tree.position[i*3+2])));
  assert.ok(radiusAt(0)>radiusAt(.5));
  const [cx,cy,cz]=CANOPY.centre;
  for(const i of cards){
    const [x,yy,z]=tree.position.slice(i*3,i*3+3),[nx,ny,nz]=tree.normal.slice(i*3,i*3+3);
    assert.ok(nx*(x-cx)+ny*(yy-cy)+nz*(z-cz)>0);
    assert.ok(Math.abs(Math.hypot(nx,ny,nz)-1)<1e-6);
  }
  const shade=cards.map(i=>tree.color[i*3+1]);
  assert.ok(Math.max(...shade)-Math.min(...shade)>.2);
  assert.equal(tree.index.length%3,0);
  assert.ok(tree.index.length/3<300);
});
