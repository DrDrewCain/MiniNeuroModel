import test from "node:test";
import assert from "node:assert/strict";
import {slotMaps,MATERIAL_SLOTS,SLOT_PREFIX} from "../../scripts/city_materials.js";

const entry=(slot,kinds,tier="hero")=>({name:SLOT_PREFIX+slot,maps:{[tier]:Object.fromEntries(kinds.map(kind=>[kind,{file:`maps/${SLOT_PREFIX}${slot}.${tier}.${kind}.png`,sha256:"ab".repeat(32)}]))}});

test("material slots use maps only when the model manifest lists them with a hash",()=>{
  assert.deepEqual(slotMaps(null),{});
  assert.deepEqual(slotMaps({models:[{name:"survey_quad"}]}),{});
  const maps=slotMaps({models:[entry("asphalt",["colour","normal","orm"]),entry("brick",["colour"]),entry("grass",["normal"]),
    {name:SLOT_PREFIX+"paving",maps:{hero:{colour:{file:"maps/elsewhere.png",sha256:"x"}}}},
    {name:SLOT_PREFIX+"metal",maps:{hero:{colour:{file:`maps/${SLOT_PREFIX}metal.hero.colour.png`}}}}]});
  assert.deepEqual(Object.keys(maps).sort(),["asphalt","brick"]);
  assert.deepEqual(maps.asphalt,{colour:"/models/maps/city_asphalt.hero.colour.png",normal:"/models/maps/city_asphalt.hero.normal.png",orm:"/models/maps/city_asphalt.hero.orm.png"});
  assert.deepEqual(maps.brick,{colour:"/models/maps/city_brick.hero.colour.png"});
});

test("every slot names a real-world tile size and fits the server's map file names",()=>{
  for(const [slot,{metres}] of Object.entries(MATERIAL_SLOTS)){
    assert.ok(metres>0&&metres<10);
    assert.match(`${SLOT_PREFIX}${slot}.hero.colour.png`,/^[a-z][a-z0-9_]{0,47}\.(far|room|hero)\.(colour|normal|orm)\.png$/);
  }
  assert.equal(Object.keys(MATERIAL_SLOTS).length,11);
});
