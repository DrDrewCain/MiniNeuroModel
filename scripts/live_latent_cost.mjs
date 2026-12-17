import {createLearner,learn,multiplies,randomBatch} from "./live_latent.js";

const base={frame:96,width:256,latent:Number(process.argv[2]??128),readout:64,directions:256,horizons:[1,2,3,5,8],weight:0.5,outputs:6,chance:[true,true,false,false,true,true]};
const rows=[8,16,32];
const results=[];

for(const context of [1,4]){
  for(const decode of [0,0.5]){
    const setting={...base,context,decode};
    for(const batchRows of rows){
      const learner=createLearner(setting,1),batch=randomBatch(setting,batchRows,2);
      learn(learner,batch,1e-3);
      const times=[];
      for(let k=0;k<5;k++){
        const start=performance.now();
        learn(learner,batch,1e-3);
        times.push(performance.now()-start);
      }
      times.sort((a,b)=>a-b);
      const count=multiplies(setting,batchRows);
      results.push({context,objective:decode>0?"latent and sensed":"latent only",rows:batchRows,median_ms:Math.round(times[2]),multiplies_millions:Math.round(count.total/1e5)/10,
        waves_thousands:Math.round(count.waves/1e3),per_second_millions:Math.round(count.total/times[2]/1e2)/10});
    }
  }
}
console.log(JSON.stringify({node:process.version,latent:base.latent,results},null,1));
