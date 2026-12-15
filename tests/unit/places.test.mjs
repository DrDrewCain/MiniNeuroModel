import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {airspace,createFleet,expedition,formation,packagesFor,regions,worldRequest} from "../../scripts/flight.js";
import {hash,rng} from "../../scripts/living_world.js";
import {placeIndex} from "../../scripts/places.js";
import {materialTags} from "../../scripts/field_detail.js";

const json=path=>JSON.parse(readFileSync(new URL("../../assets/"+path,import.meta.url)));
const assets=json("models/manifest.json");
const places=placeIndex(json("places.json"));
const locate=text=>places(text)??worldRequest(text);

test("short place names and sentences share the same prompt",()=>{
  for(const [input,kind] of [
    ["Factory","workshop"],["a factory","workshop"],["industrial plant","workshop"],
    ["Warehouse","racking"],["Office","offices"],["I want a spider biome","spider"],
    ["Ukraine battlefield","fields"],["Lake Synevyr","synevyr"],["Show me Ukraine","synevyr"],
    ["Forest","camp"],["Chicago","city"],["New York City","city"],["Paris, Texas","city"]
  ])assert.equal(locate(input)?.kind,kind,input);
  for(const input of ["find the red parcel","inspect the nearest pine","go home","patrol the river","stop","resume","up 1 m"]){
    assert.equal(locate(input),null,input);
  }
  assert.equal(locate("Chicago").seed,locate("Show me Chicago, Illinois").seed);
  assert.equal(locate("Paris, Texas").profile.country,"US");
  assert.equal(locate("Paris, France").profile.country,"FR");
  assert.equal(locate("São Paulo").seed,locate("Sao Paulo").seed);
  assert.ok(locate("Springfield").choices.some(label=>label.includes("Illinois")));
  for(const option of locate("Springfield").choices)assert.equal(locate(option)?.kind,"city");
});

test("an unrecognized request does not interrupt a running survey or resume a stopped one",()=>{
  const s=expedition("camp",11,"small",rng(11),assets);
  const space=airspace(s,packagesFor(s,rng(5)));
  const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
  const fleet=createFleet(space,poses,()=>{},()=>{});
  fleet.send("survey");
  const before=structuredClone(poses);
  assert.ok(fleet.send("unmatched city"));
  assert.equal(fleet.held,false);
  fleet.tick(.5);
  assert.notDeepEqual(before,poses);
  fleet.stop();
  fleet.send("another unrecognized place");
  assert.ok(fleet.held);
});

test("outdoor sites keep six separated cases and continue surveying through changing assignments",()=>{
  const blank=new Uint8ClampedArray(160*96*4);
  for(const kind of Object.keys(regions))for(const size of ["small","medium","large"]){
    for(let seed=0;seed<8;seed++){
      const s=expedition(kind,seed,size,rng(seed),assets);
      const cases=packagesFor(s,rng(hash(seed,"parcels")));
      assert.equal(cases.length,6,kind+" "+size+" "+seed);
      const space=airspace(s,cases);
      const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
      const events=[];
      const fleet=createFleet(space,poses,e=>events.push(e),()=>{});
      fleet.send("survey");
      for(let n=0;n<140;n++){
        fleet.tick(15);
        if(fleet.scanning)fleet.observe(blank,160,96);
      }
      assert.ok(!fleet.held,JSON.stringify(events.at(-1)));
      assert.ok(events.filter(e=>e.event==="assignment").length>=4);
    }
  }
});

test("tagging uses asset parts and preserves distinctions between film, glass and foliage",()=>{
  const tags=name=>materialTags(name,json("models/"+name+".json").parts);
  assert.deepEqual(tags("crate_low"),["metal","wood"]);
  assert.ok(tags("pallet_wrapped").includes("stretch film"));
  assert.ok(!tags("pallet_wrapped").includes("glass"));
  assert.ok(tags("vehicle_van").includes("glass"));
  assert.ok(!tags("field_pine").includes("fabric"));
  assert.deepEqual(materialTags("unlisted",[]),[]);
});

test("named cities generate a whole district with distributed survey positions",()=>{
  for(const name of ["Tokyo","Paris, Texas","Chicago","Chicago Loop","Downtown Chicago"]){
    const {seed,profile}=locate(name);
    const city=expedition("city",seed,"small",rng(seed),assets,profile);
    assert.ok(city.district.width>=180&&city.district.depth>=160);
    assert.equal(new Set(city.zones.map(zone=>zone.name)).size,64);
    assert.equal(city.district.mapped,Boolean(profile.map));
    assert.ok(city.district.buildings>100);
    if(profile.map){
      assert.equal(seed,4887398);
      assert.ok(city.district.roads.length>=100);
      assert.ok(city.district.water.length>2);
    }
    const cases=packagesFor(city,rng(hash(seed,"parcels")));
    assert.equal(cases.length,6);
    for(const axis of ["x","z"]){
      const coords=cases.map(p=>p[axis]);
      assert.ok(Math.max(...coords)-Math.min(...coords)>45);
    }
    const space=airspace(city,cases);
    const poses=formation(space,space.home,6).map(p=>({...p,yaw:0}));
    const events=[];
    const fleet=createFleet(space,poses,e=>events.push(e),()=>{});
    fleet.send("survey");
    const blank=new Uint8ClampedArray(160*96*4);
    for(let i=0;i<900;i++){
      fleet.tick(.25);
      for(const p of poses)assert.ok(space.safe(p.x,p.y,p.z));
      if(fleet.scanning)fleet.observe(blank,160,96);
    }
    assert.equal(fleet.held,false,name);
    assert.ok(events.filter(e=>e.event==="assignment").length>=3);
  }
});
