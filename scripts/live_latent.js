// @ts-check

/** @typedef {{frame:number,context:number,width:number,latent:number,readout:number,directions:number,horizons:number[],decode:number,weight:number,outputs:number,chance?:boolean[]}} Setting */
/** @typedef {{w:Float64Array,b:Float64Array,inputs:number,outputs:number}} Layer */
/** @typedef {{w:Float64Array,b:Float64Array}} Grad */
/** @typedef {{encoder:Layer[],predictor:Layer[],decoder:Layer[],readout:Layer[]}} Parts */
/** @typedef {{[K in keyof Parts]:Grad[]}} Grads */
/** @typedef {{rows:number,now:Float64Array,pace:Float64Array,later:Float64Array[],sensed:Float64Array[],targets:Float64Array}} Batch */
/** @typedef {{setting:Setting,parts:Parts,moments:{m:Grads,v:Grads},directions:Float64Array,random:()=>number,steps:number,frozen:Set<string>}} Learner */

const knots=Array.from({length:17},(_,k)=>-5+10*k/16);
const gaussian=knots.map(t=>Math.exp(-0.5*t*t));
const spacing=10/16;
const trapezoid=knots.map((_,k)=>k===0||k===knots.length-1?spacing/2:spacing);
const root=Math.sqrt(2/Math.PI);

/** @param {number} seed */
function uniform(seed){
  let state=seed>>>0;
  return ()=>{
    state=(state+0x6d2b79f5)>>>0;
    let t=state;
    t=Math.imul(t^(t>>>15),t|1);
    t^=t+Math.imul(t^(t>>>7),t|61);
    return((t^(t>>>14))>>>0)/4294967296;
  };
}

/** @param {()=>number} random */
function normal(random){
  return Math.sqrt(-2*Math.log(1-random()))*Math.cos(2*Math.PI*random());
}

/** @param {number} inputs @param {number} outputs @param {()=>number} random @returns {Layer} */
function layer(inputs,outputs,random){
  const bound=1/Math.sqrt(inputs);
  const draw=()=>(2*random()-1)*bound;
  return {w:Float64Array.from({length:inputs*outputs},draw),b:Float64Array.from({length:outputs},draw),inputs,outputs};
}

/** @param {number[]} sizes @param {()=>number} random */
function stack(sizes,random){
  return sizes.slice(1).map((size,i)=>layer(sizes[i],size,random));
}

/** @param {Setting} s */
function shapes(s){
  return {
    encoder:[s.context*s.frame,s.width,s.width,s.latent],
    predictor:[s.latent+1,s.width,s.width,s.latent],
    decoder:s.decode>0?[s.latent,s.width,s.frame]:[],
    readout:[s.latent,s.readout,s.outputs]
  };
}

/** @param {Layer[]} layers @returns {Grad[]} */
function zeros(layers){
  return layers.map(l=>({w:new Float64Array(l.w.length),b:new Float64Array(l.b.length)}));
}

/** @param {Parts} parts @returns {Grads} */
function gradsFor(parts){
  return {encoder:zeros(parts.encoder),predictor:zeros(parts.predictor),decoder:zeros(parts.decoder),readout:zeros(parts.readout)};
}

/** @param {number} latent @param {number} count @param {()=>number} random */
function unitDirections(latent,count,random){
  const d=Float64Array.from({length:latent*count},()=>normal(random));
  for(let m=0;m<count;m++){
    let n=0;
    for(let i=0;i<latent;i++)n+=d[i*count+m]**2;
    n=Math.sqrt(n);
    for(let i=0;i<latent;i++)d[i*count+m]/=n;
  }
  return d;
}

/** @param {Setting} setting @param {number} seed @returns {Learner} */
export function createLearner(setting,seed){
  const random=uniform(seed);
  const sizes=shapes(setting);
  /** @type {Parts} */
  const parts={encoder:stack(sizes.encoder,random),predictor:stack(sizes.predictor,random),decoder:sizes.decoder.length?stack(sizes.decoder,random):[],readout:stack(sizes.readout,random)};
  return {setting,parts,moments:{m:gradsFor(parts),v:gradsFor(parts)},directions:unitDirections(setting.latent,setting.directions,random),random,steps:0,frozen:new Set()};
}

/** @param {Setting} setting @param {number} rows @param {number} seed @returns {Batch} */
export function randomBatch(setting,rows,seed){
  const random=uniform(seed);
  const draw=(/** @type {number} */n)=>Float64Array.from({length:n},()=>normal(random));
  const chance=setting.chance??[];
  return {
    rows,now:draw(rows*setting.context*setting.frame),pace:Float64Array.from({length:rows},()=>random()),
    later:setting.horizons.map(()=>draw(rows*setting.context*setting.frame)),sensed:setting.horizons.map(()=>draw(rows*setting.frame)),
    targets:Float64Array.from({length:rows*setting.outputs},(_,k)=>chance[k%setting.outputs]?(random()<0.3?1:0):normal(random))
  };
}

/** @param {Layer} l @param {Float64Array} x @param {number} rows */
function affine(l,x,rows){
  const y=new Float64Array(rows*l.outputs),{w,b,inputs,outputs}=l;
  for(let r=0;r<rows;r++){
    const at=r*outputs;
    for(let j=0;j<outputs;j++)y[at+j]=b[j];
    for(let i=0;i<inputs;i++){
      const v=x[r*inputs+i];
      if(v===0)continue;
      const row=i*outputs;
      for(let j=0;j<outputs;j++)y[at+j]+=v*w[row+j];
    }
  }
  return y;
}

/** @param {Layer} l @param {Float64Array} x @param {Float64Array} dy @param {number} rows @param {Grad} g @param {boolean} wantInput */
function affineBack(l,x,dy,rows,g,wantInput){
  const {w,inputs,outputs}=l,dx=wantInput?new Float64Array(rows*inputs):null;
  for(let r=0;r<rows;r++){
    const at=r*outputs;
    for(let j=0;j<outputs;j++)g.b[j]+=dy[at+j];
    for(let i=0;i<inputs;i++){
      const v=x[r*inputs+i],row=i*outputs;
      let sum=0;
      for(let j=0;j<outputs;j++){
        const d=dy[at+j];
        g.w[row+j]+=v*d;
        sum+=d*w[row+j];
      }
      if(dx)dx[r*inputs+i]=sum;
    }
  }
  return dx;
}

/** @param {number} x */
function gelu(x){return 0.5*x*(1+Math.tanh(root*(x+0.044715*x*x*x)));}

/** @param {number} x */
function geluSlope(x){
  const u=root*(x+0.044715*x*x*x),t=Math.tanh(u);
  return 0.5*(1+t)+0.5*x*(1-t*t)*root*(1+3*0.044715*x*x);
}

/** @param {Layer[]} layers @param {Float64Array} x @param {number} rows */
function run(layers,x,rows){
  const inputs=[x],pres=[];
  let a=x;
  for(const [n,l] of layers.entries()){
    const p=affine(l,a,rows);
    pres.push(p);
    a=n===layers.length-1?p:p.map(gelu);
    if(n<layers.length-1)inputs.push(a);
  }
  return {inputs,pres,out:a};
}

/** @param {Layer[]} layers @param {{inputs:Float64Array[],pres:Float64Array[]}} cache @param {Float64Array} dy @param {number} rows @param {Grad[]} grads @param {boolean} wantInput */
function runBack(layers,cache,dy,rows,grads,wantInput){
  let d=dy;
  for(let n=layers.length-1;n>=0;n--){
    if(n<layers.length-1){
      const p=cache.pres[n];
      d=d.map((v,k)=>v*geluSlope(p[k]));
    }
    const dx=affineBack(layers[n],cache.inputs[n],d,rows,grads[n],wantInput||n>0);
    if(dx)d=dx;
  }
  return wantInput?d:null;
}

/** @param {Float64Array} z @param {Float64Array} directions @param {number} rows @param {number} latent @param {number} count */
function sigreg(z,directions,rows,latent,count){
  const p=new Float64Array(rows*count);
  for(let r=0;r<rows;r++)for(let i=0;i<latent;i++){
    const v=z[r*latent+i];
    for(let m=0;m<count;m++)p[r*count+m]+=v*directions[i*count+m];
  }
  const dp=new Float64Array(rows*count);
  let value=0;
  for(let m=0;m<count;m++){
    for(let k=0;k<knots.length;k++){
      let re=0,im=0;
      for(let r=0;r<rows;r++){const a=p[r*count+m]*knots[k];re+=Math.cos(a);im+=Math.sin(a);}
      re/=rows;im/=rows;
      const g=gaussian[k],scale=rows*trapezoid[k]/count;
      value+=((re-g)**2+im*im)*g*scale;
      const dRe=2*(re-g)*g*scale/rows,dIm=2*im*g*scale/rows;
      for(let r=0;r<rows;r++){
        const a=p[r*count+m]*knots[k];
        dp[r*count+m]+=(-dRe*Math.sin(a)+dIm*Math.cos(a))*knots[k];
      }
    }
  }
  const dz=new Float64Array(rows*latent);
  for(let r=0;r<rows;r++)for(let i=0;i<latent;i++){
    let sum=0;
    for(let m=0;m<count;m++)sum+=dp[r*count+m]*directions[i*count+m];
    dz[r*latent+i]=sum;
  }
  return {value,dz};
}

/** @param {Float64Array} r @param {Float64Array} pace @param {number} rows @param {number} latent */
function withPace(r,pace,rows,latent){
  const x=new Float64Array(rows*(latent+1));
  for(let k=0;k<rows;k++){
    x.set(r.subarray(k*latent,(k+1)*latent),k*(latent+1));
    x[k*(latent+1)+latent]=pace[k];
  }
  return x;
}

/** @param {Float64Array} d @param {number} rows @param {number} latent */
function dropPace(d,rows,latent){
  const out=new Float64Array(rows*latent);
  for(let k=0;k<rows;k++)out.set(d.subarray(k*(latent+1),k*(latent+1)+latent),k*latent);
  return out;
}

/** @param {Learner} learner @param {Batch} batch @param {Grads} grads @param {Float64Array} z */
function readLoss(learner,batch,grads,z){
  const {setting,parts}=learner,rows=batch.rows,o=setting.outputs,chance=setting.chance??[];
  const cache=run(parts.readout,z,rows),out=cache.out;
  let known=0;
  for(const t of batch.targets)if(Number.isFinite(t))known++;
  const d=new Float64Array(out.length);
  let loss=0;
  for(let k=0;k<out.length;k++){
    const t=batch.targets[k];
    if(!Number.isFinite(t))continue;
    const p=chance[k%o]?1/(1+Math.exp(-out[k])):out[k];
    loss+=(p-t)**2/known;
    d[k]=2*(p-t)/known*(chance[k%o]?p*(1-p):1);
  }
  runBack(parts.readout,cache,d,rows,grads.readout,false);
  return loss;
}

/** @param {Learner} learner @param {Batch} batch */
export function lossOf(learner,batch){
  const {setting:s,parts}=learner,rows=batch.rows,L=s.latent,top=Math.max(...s.horizons);
  const grads=gradsFor(parts);
  const now=run(parts.encoder,batch.now,rows),z=now.out;
  const steps=[];
  let r=z;
  for(let step=1;step<=top;step++){
    const cache=run(parts.predictor,withPace(r,batch.pace,rows,L),rows);
    steps.push(cache);
    r=cache.out;
  }
  const dr=Array.from({length:top+1},()=>new Float64Array(rows*L));
  const n=s.horizons.length*rows*L;
  let prediction=0,decoded=0;
  const goals=s.horizons.map((k,h)=>{
    const goal=run(parts.encoder,batch.later[h],rows),rolled=steps[k-1].out,dg=new Float64Array(rows*L);
    for(let j=0;j<rows*L;j++){
      const e=rolled[j]-goal.out[j];
      prediction+=e*e/n;
      dr[k][j]+=2*(1-s.weight)*e/n;
      dg[j]=-2*(1-s.weight)*e/n;
    }
    if(s.decode>0){
      const view=run(parts.decoder,rolled,rows),m=s.horizons.length*rows*s.frame,dv=new Float64Array(rows*s.frame);
      for(let j=0;j<rows*s.frame;j++){
        const e=view.out[j]-batch.sensed[h][j];
        decoded+=e*e/m;
        dv[j]=2*s.decode*e/m;
      }
      const back=runBack(parts.decoder,view,dv,rows,grads.decoder,true);
      if(back)for(let j=0;j<rows*L;j++)dr[k][j]+=back[j];
    }
    return {goal,dg};
  });
  for(const {goal,dg} of goals)runBack(parts.encoder,goal,dg,rows,grads.encoder,false);
  for(let step=top;step>=1;step--){
    const back=runBack(parts.predictor,steps[step-1],dr[step],rows,grads.predictor,true);
    if(back){
      const d=dropPace(back,rows,L);
      for(let j=0;j<rows*L;j++)dr[step-1][j]+=d[j];
    }
  }
  const spread=sigreg(z,learner.directions,rows,L,s.directions);
  for(let j=0;j<rows*L;j++)dr[0][j]+=s.weight*spread.dz[j];
  runBack(parts.encoder,now,dr[0],rows,grads.encoder,false);
  const watch=(1-s.weight)*prediction+s.weight*spread.value+s.decode*decoded;
  const read=readLoss(learner,batch,grads,z);
  return {watch,read,prediction,regulariser:spread.value,decoded,grads,latent:z};
}

/** @param {Learner} learner @param {Batch} batch @param {number} rate */
export function learn(learner,batch,rate){
  const found=lossOf(learner,batch);
  learner.steps++;
  const t=learner.steps,c1=1-0.9**t,c2=1-0.999**t;
  for(const part of /** @type {(keyof Parts)[]} */(["encoder","predictor","decoder","readout"])){
    if(learner.frozen.has(part))continue;
    learner.parts[part].forEach((l,n)=>{
      for(const key of /** @type {("w"|"b")[]} */(["w","b"])){
        const value=l[key],g=found.grads[part][n][key],m=learner.moments.m[part][n][key],v=learner.moments.v[part][n][key];
        for(let k=0;k<value.length;k++){
          m[k]=0.9*m[k]+0.1*g[k];
          v[k]=0.999*v[k]+0.001*g[k]*g[k];
          value[k]-=rate*((m[k]/c1)/(Math.sqrt(v[k]/c2)+1e-8)+1e-4*value[k]);
        }
      }
    });
  }
  learner.directions=unitDirections(learner.setting.latent,learner.setting.directions,learner.random);
  return found;
}

/** @param {number[]} sizes */
function products(sizes){
  return sizes.slice(1).reduce((sum,size,i)=>sum+sizes[i]*size,0);
}

/** @param {Setting} setting @param {number} rows */
export function multiplies(setting,rows){
  const sizes=shapes(setting),top=Math.max(...setting.horizons),k=setting.horizons.length;
  const learned=products(sizes.encoder)*(1+k)+products(sizes.predictor)*top+products(sizes.decoder)*k+products(sizes.readout);
  const forward=rows*(learned+setting.latent*setting.directions);
  const backward=rows*(2*learned+2*setting.latent*setting.directions);
  const waves=rows*setting.directions*knots.length*2;
  return {forward,backward,total:forward+backward,waves};
}
