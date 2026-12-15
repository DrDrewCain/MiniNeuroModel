// Pipe to a JSON file for assets/blender/assemble_valley.py.
import {readFileSync} from "node:fs";
import {airspace,formation,labelCells,packagesFor,expedition,regions} from "./flight.js";
import {placeIndex} from "./places.js";
import {hash,rng} from "./living_world.js";
const seed=Number(process.argv[2]??11);
if(!Number.isInteger(seed)||seed<0||seed>=2**31)throw Error("Invalid site seed");
const kind=process.argv[3]??"valley";
if(!Object.hasOwn(regions,kind))throw Error("Unknown field site");
const manifest=JSON.parse(readFileSync(new URL("../assets/models/manifest.json",import.meta.url)));
const city=kind==="city"&&process.argv[4]?placeIndex(JSON.parse(readFileSync(new URL("../assets/places.json",import.meta.url))))(process.argv[4]):null;
if(process.argv[4]&&city?.seed!==seed)throw Error("Use the city’s GeoNames ID as the seed");
const site=expedition(kind,seed,"small",rng(seed),manifest,city?.profile);
const packages=packagesFor(site,rng(hash(seed,"parcels")));
const space=airspace(site,packages);
const props=site.boxes.map(([x,z,w],i)=>{
  if(site.models?.[i]){
    const {name,k,turn,stretch}=site.models[i];
    return {name,x,z,altitude:0,scale:stretch?[stretch[0],stretch[2],stretch[1]]:k,turn:turn*Math.PI/2};
  }
  const tag=site.tags[i];
  return {name:"field_"+tag,x,z,altitude:0,scale:w/({pine:2.8,aspen:2.8,stone:1.8,stump:1})[tag],
    turn:(hash(site.seed,i,"model")%4)*Math.PI/2};
});
const tagged=packages.map(p=>({...p,cells:labelCells(p.color[2])}));
console.log(JSON.stringify({seed,terrain:site.terrain??"river_valley",title:city?.label??regions[kind],district:site.district,biome:site.biome,props,agents:formation(space,space.home,6),packages:tagged}));
