// @ts-check
/** @typedef {Float32Array} Vector */
/** @typedef {{id:string,seconds:number,energy:number,charge:number}} Quote */
/** @typedef {Awaited<ReturnType<typeof import("./minimac_web.js").loadMiniMac>>} Network */
/** @param {number} x */
const unit=x=>Math.max(0,Math.min(1,x));
/** @param {Vector} a @param {Vector} b */
function dot(a,b){
  let value=0;
  for(let i=0;i<a.length;i++)value+=a[i]*b[i];
  return value;
}
/** @param {Vector} a @param {Vector} b @param {number} t */
const between=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
/** @param {number} seconds @param {number} energy @param {number} charge */
const profile=(seconds,energy,charge)=>[seconds/(40+seconds),unit(1-(charge-energy)/100)];

/**
 * Project continuous telemetry between pairs of known token embeddings. This is a new
 * simulator readout on the 1B backbone. It never interprets generated text as controls.
 * @param {Network} net
 */
export async function createReadout(net){
  /** @param {string} word */
  const word=word=>net.embed(net.encode(" "+word)[0]);
  const short=word("short"),long=word("long"),high=word("high"),low=word("low");
  /** @param {number[]} pair */
  const sequence=pair=>[between(short,long,pair[0]),between(high,low,pair[1])];
  const {hidden:[a,b,c,d]}=await net.forward([[0,0],[1,0],[0,1],[1,1]].map(sequence));
  // Two orthogonalized least-squares contrasts. A longer job costs up to 4 s,
  // a depleted pack up to 8 s. All hard constraints are checked by the fleet.
  const time=a.map((v,i)=>(b[i]+d[i]-v-c[i])/2);
  const drain=a.map((v,i)=>(c[i]+d[i]-v-b[i])/2);
  const mean=a.map((v,i)=>(v+b[i]+c[i]+d[i])/4);
  const aa=dot(time,time),ab=dot(time,drain),bb=dot(drain,drain),det=aa*bb-ab*ab;
  if(!(det>1e-8))throw Error("Indistinguishable dispatch anchors");
  const initial=time.map((v,i)=>((4*bb-8*ab)*v+(8*aa-4*ab)*drain[i])/det);
  const delta=new Float32Array(initial.length);
  let revision=0;
  /** @param {Vector} x */
  const penalty=x=>Math.min(12,Math.max(0,6+dot(initial,x)+dot(delta,x)));
  // Shadow joint-embedding predictor. Context is the selected drone's reserve
  // and proposed trip. The target encodes the measured outcome with the same,
  // detached MoE. Learn a bounded, low-rank residual over the identity baseline.
  /** @type {{input:Vector,residual:Vector}[]} */
  const memory=[];
  let pairs=0,loss=0,identityLoss=0;
  /** @param {Vector} x */
  function predict(x){
    const y=x.slice();
    for(const {input,residual} of memory){
      const similarity=dot(x,input)/Math.sqrt((1+dot(x,x))*(1+dot(input,input)));
      const rate=.15*Math.max(0,similarity)**2;
      for(let j=0;j<y.length;j++)y[j]+=rate*residual[j];
    }
    return y;
  }
  /** @param {Quote[]} offers */
  async function rank(offers){
    if(offers.length<1||offers.length>12||offers.some(o=>![o.seconds,o.energy,o.charge].every(v=>Number.isFinite(v)&&v>=0)||o.charge>100))throw Error("Invalid dispatch offers");
    const {hidden,routes}=await net.forward(offers.map(o=>sequence(profile(o.seconds,o.energy,o.charge))));
    return offers.map((o,i)=>{
      const vector=hidden[i].map((x,j)=>x-mean[j]);
      return {id:o.id,vector,prediction:predict(vector),cost:penalty(vector),revision,experts:routes[i]};
    });
  }
  /** @param {Vector} x @param {Vector} prediction @param {number} seconds @param {number} energy @param {number} charge */
  async function learn(x,prediction,seconds,energy,charge){
    if(prediction.length!==initial.length||!prediction.every(Number.isFinite)||x.length!==initial.length||!x.every(Number.isFinite)||![seconds,energy,charge].every(v=>Number.isFinite(v)&&v>=0))return;
    const [duration,drain]=profile(seconds,energy,charge);
    const {hidden:[observed]}=await net.forward([sequence([duration,drain])]);
    const target=observed.map((v,i)=>v-mean[i]);
    const residual=target.map((v,i)=>v-prediction[i]),raw=target.map((v,i)=>v-x[i]);
    // Evaluate the saved prediction before updating, including overlapping jobs.
    pairs++;
    loss+=dot(residual,residual)/x.length;
    identityLoss+=dot(raw,raw)/x.length;
    const scaleResidual=Math.min(1,Math.sqrt(x.length/(1+dot(residual,residual))));
    memory.push({input:x,residual:residual.map(v=>v*scaleResidual)});
    if(memory.length>16)memory.shift();
    const error=4*duration+8*drain-penalty(x);
    const step=.15*Math.max(-3,Math.min(3,error))/(1+dot(x,x));
    if(!Number.isFinite(step)||step===0)return;
    for(let j=0;j<x.length;j++)delta[j]+=step*x[j];
    const scale=Math.min(1,.5*Math.sqrt(dot(initial,initial)/dot(delta,delta)));
    for(let j=0;j<x.length;j++)delta[j]*=scale;
    revision++;
  }
  function shadow(){return {pairs,mse:pairs?loss/pairs:null,baseline:pairs?identityLoss/pairs:null};}
  return {rank,learn,shadow,get revision(){return revision;}};
}
