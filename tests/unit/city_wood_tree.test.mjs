import test from "node:test";
import assert from "node:assert/strict";
import {treeParts,WOOD_TREE,CANOPY,TREE_CARDS} from "../../scripts/city_trees.js";

const triangles=parts=>parts.index.length/3;
const leafCards=parts=>parts.leaf.filter(v=>v===1).length/4;

test("a wood tree is a light tree: a short trunk and fewer, larger leaf cards, under a third of a street tree",()=>{
  const street=treeParts(),wood=treeParts(WOOD_TREE);
  assert.ok(triangles(wood)*3<triangles(street),triangles(wood)+" against "+triangles(street));
  assert.equal(leafCards(wood),WOOD_TREE.cards);
  assert.ok(WOOD_TREE.cards*WOOD_TREE.card**2>=.9*TREE_CARDS*CANOPY.card**2,"the crown keeps its leaf cover");
  const bark=wood.leaf.map((v,i)=>v===0?wood.position[i*3+1]:null).filter(v=>v!==null);
  assert.ok(Math.max(...bark)<=CANOPY.centre[1],"the trunk ends inside the crown");
  assert.ok(Math.min(...bark)===0,"the trunk stands on the ground");
});

test("a street tree is unchanged by the wood tree options",()=>{
  const street=treeParts();
  assert.equal(leafCards(street),TREE_CARDS);
  assert.equal(triangles(street),170);
});
