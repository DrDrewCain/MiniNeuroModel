import * as LW from "./living_world.js";

const MEAN_HOLD_S=3.5,LONGEST_HOLD_S=6,BUSY_SHARE=.8;

function startChance(share){
  if(!(share>0))return 0;
  return share/(MEAN_HOLD_S*(1-share)+share);
}

export function moveExplorer({seed,p}){
  const random=LW.rng(LW.hash(seed,"moves"));
  const routeRandom=LW.rng(LW.hash(seed,"routes"));
  const holds=new Map(),logs=new Map(),routeLogs=new Map();
  const logOf=(store,id)=>{if(!store.has(id))store.set(id,[]);return store.get(id);};
  const shareFor=({kerb,crowd})=>kerb||crowd?Math.min(BUSY_SHARE,2*p):p;
  function release(id,clock){
    const hold=holds.get(id);
    if(hold&&clock<hold.entry.from+hold.entry.held)hold.entry.held=clock-hold.entry.from;
    holds.delete(id);
  }
  return {
    steer({id,clock,options,kerb=false,crowd=false}){
      const hold=holds.get(id);
      if(hold&&clock<hold.entry.from+hold.entry.held-1e-9){
        const k=options.indexOf(hold.entry.pace);
        if(k>=0)return k;
        release(id,clock);
      }
      else if(hold)holds.delete(id);
      if(!options.length||random()>=startChance(shareFor({kerb,crowd})))return null;
      const choice=Math.floor(random()*options.length),held=1+Math.floor(random()*LONGEST_HOLD_S);
      const entry={from:clock,held,choice,pace:options[choice],options:[...options],explored:true,kerb,crowd};
      logOf(logs,id).push(entry);
      holds.set(id,{entry});
      return choice;
    },
    routes({id,clock,options}){
      if(options.length<2||routeRandom()>=p)return null;
      const choice=Math.floor(routeRandom()*options.length);
      logOf(routeLogs,id).push({clock,choice,options:options.map(o=>({length:o.length,crossings:o.crossings}))});
      return choice;
    },
    log:id=>logOf(logs,id),
    routeLog:id=>logOf(routeLogs,id)
  };
}
