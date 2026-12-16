export const MATERIAL_SLOTS=Object.freeze({
  asphalt:{metres:4},paving:{metres:2},concrete:{metres:3},grass:{metres:3},roofing:{metres:3},bark:{metres:1},
  brick:{metres:1.6},plaster:{metres:2.5},metal:{metres:2},facade_glass:{metres:7},facade_masonry:{metres:7}
});
export const SLOT_PREFIX="city_";
const MAP_KINDS=["colour","normal","orm"];

export function slotMaps(manifest,tier="hero"){
  const entries=Array.isArray(manifest?.models)?manifest.models:[];
  const found={};
  for(const slot of Object.keys(MATERIAL_SLOTS)){
    const listed=entries.find(m=>m?.name===SLOT_PREFIX+slot)?.maps?.[tier];
    const maps={};
    for(const kind of MAP_KINDS){
      const file=listed?.[kind];
      if(file?.file===`maps/${SLOT_PREFIX}${slot}.${tier}.${kind}.png`&&typeof file.sha256==="string")maps[kind]="/models/"+file.file;
    }
    if(maps.colour)found[slot]=maps;
  }
  return found;
}

let library=null;

function loadTexture(T,url,colour){
  return new Promise(resolve=>new T.TextureLoader().load(url,texture=>{
    texture.wrapS=texture.wrapT=T.RepeatWrapping;
    texture.anisotropy=8;
    if(colour)texture.colorSpace=T.SRGBColorSpace;
    resolve(texture);
  },undefined,()=>resolve(null)));
}

async function loadSlots(T){
  const response=await fetch("/models/manifest.json").catch(()=>null);
  const manifest=response?.ok?await response.json().catch(()=>null):null;
  const slots={};
  for(const [slot,maps] of Object.entries(slotMaps(manifest))){
    const [colour,normal,orm]=await Promise.all(MAP_KINDS.map(kind=>maps[kind]?loadTexture(T,maps[kind],kind==="colour"):null));
    if(colour)slots[slot]={colour,normal,orm,metres:MATERIAL_SLOTS[slot].metres};
  }
  return slots;
}

export function materialSlots(T){
  library??=loadSlots(T).catch(()=>({}));
  return library;
}
