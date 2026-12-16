// @ts-check
import {digest} from "./minimac_web.js";

export const motionHash="c217fef021f410217c6dd914994e4426ec0950e9341fdba2149c9064d757154c";
/** @typedef {{weight:Float32Array,bias:Float32Array}} Layer */
/** @typedef {{x:number,z:number,vx:number,vz:number}} State */
/** @typedef {{frame:number,command:number[],features:Float32Array[],velocity:number[],offset:number[]}} Sample */
/** @param {number} v */
const clip=v=>Math.min(1,Math.max(-1,v));

/** @param {Layer} layer @param {ArrayLike<number>} input @param {boolean} [activate] */
function dense({weight,bias},input,activate=true){
  const out=new Float32Array(bias.length);
  for(let i=0,k=0;i<out.length;i++){
    let sum=bias[i];
    for(let j=0;j<input.length;j++)sum+=weight[k++]*input[j];
    out[i]=activate?sum/(1+Math.exp(-sum)):sum;
  }
  return out;
}

/** @param {ArrayBuffer} raw */
export async function motionWeights(raw){
  if(raw.byteLength!==67960||await digest(raw)!==motionHash)throw Error("Unverified motion package");
  const source=new Float32Array(raw,4);
  return ()=>{
    const weights=source.slice();
    let offset=0;
    /** @param {number} n */
    function take(n){offset+=n;return weights.subarray(offset-n,offset);}
    /** @param {number} inputs @param {number} outputs */
    function network(inputs,outputs){
      const first={weight:take(inputs*64),bias:take(64)};
      const second={weight:take(4096),bias:take(64)};
      const last={weight:take(64*outputs),bias:take(outputs)};
      /** @param {ArrayLike<number>} x */
      const hidden=x=>dense(second,dense(first,x));
      /** @param {ArrayLike<number>} x */
      const run=x=>dense(last,hidden(x),false);
      return {hidden,last,run};
    }
    const lag=take(2),policy=network(12,9),encoder=network(7,16),transition=network(21,2);
    return {lag,policy,encoder,transition};
  };
}

/** @param {ReturnType<Awaited<ReturnType<typeof motionWeights>>>} model */
export function createPilot({lag,policy,encoder,transition}){
  const head=transition.last,base=head.weight.slice();
  let applied=0,revision=0,totalError=0;
  /** @type {number[]|null} */
  let last=null;
  /** @param {Float32Array} h */
  function offset(h){
    let value=0;
    for(let j=0;j<h.length;j++)value+=(head.weight[64+j]-base[64+j])*h[j];
    return value;
  }
  // Match MotionWorld.infer(local_fit=True) for a one-observation rolling window.
  // The ridge solution for one row x is x * dv / (x.x + 0.001).
  /** @param {number} v0 @param {number} v @param {number} u0 @param {number} u @param {number} dp */
  function forecast(v0,v,u0,u,dp){
    const dv=v-v0;
    const context=encoder.run([-dp,v0,u0,dv,dv*u0,dv*v0,dp]);
    const free=clip(v+(Math.abs(v)<1?dv*(v0*v+u0*u+1)/(v0*v0+u0*u0+1.001):0));
    const features=transition.hidden([...context,0,free,u,0,0]);
    return {features,velocity:clip(free+dense(head,features,false)[1])};
  }

  /** @param {number} speed */
  function track(speed){
    /** @type {Sample[]} */
    const samples=[];
    let prev=[0,0],older=[0,0],v0=[0,0],px=0,pz=0,previousFrame=-6;
    /** @param {number} frame @param {State} s @param {number} dx @param {number} dz */
    function steer(frame,s,dx,dz){
      const x=clip(s.vx/speed),z=clip(s.vz/speed),reach=Math.max(speed,Math.hypot(dx,dz)/.7);
      if(!frame||frame!==previousFrame+6){
        px=s.x;pz=s.z;v0=[x,z];prev=[0,0];older=[0,0];
      }
      const logits=policy.run([0,0,x,z,dx/reach,dz/reach,...prev,...lag,x-v0[0],z-v0[1]]);
      const id=logits.indexOf(Math.max(...logits)),command=[.8*(Math.floor(id/3)-1),.8*(id%3-1)];
      const velocity=[x,z],step=[(s.x-px)/speed,(s.z-pz)/speed];
      const axes=velocity.map((v,i)=>forecast(v0[i],v,prev[i]+lag[i]*(older[i]-prev[i]),
        command[i]+lag[i]*(prev[i]-command[i]),step[i]));
      const predicted=axes.map(a=>a.velocity);
      samples.push({frame:frame+6,command,velocity:predicted,features:axes.map(a=>a.features),offset:axes.map(a=>offset(a.features))});
      previousFrame=frame;older=prev;prev=command;v0=velocity;px=s.x;pz=s.z;
      return command.map((u,i)=>u+2*(predicted[i]-velocity[i]));
    }
    return {steer,samples};
  }

  // Only consume frames reached by the simulator. A proposed path, abandoned
  // replan, repeated render or paused clock cannot train the velocity head.
  const consumed=new WeakSet();
  /** @param {Sample} sample @param {number[]} observed */
  function observe(sample,observed){
    if(consumed.has(sample)||observed.length!==2||!observed.every(Number.isFinite))return;
    consumed.add(sample);
    applied++;last=sample.command;
    let changed=false;
    for(let axis=0;axis<2;axis++){
      const h=sample.features[axis],error=clip(observed[axis])-sample.velocity[axis];
      totalError+=Math.abs(error)/2;
      const correction=offset(h)-sample.offset[axis];
      let size=1;
      for(let j=0;j<h.length;j++)size+=h[j]*h[j];
      // Bounded normalized least-mean-squares update of the velocity row only.
      const rate=.025*Math.max(-.1,Math.min(.1,error-correction))/size;
      for(let j=0;j<h.length;j++){
        const k=64+j,old=head.weight[k];
        head.weight[k]=base[k]+Math.max(-.01,Math.min(.01,old-base[k]+rate*h[j]));
        changed ||= old!==head.weight[k];
      }
    }
    if(changed)revision++;
  }
  function stats(){
    return {model:"planner-06",world:"world-02 + online-language-06",applied,revision,last,
      delta:Math.hypot(...head.weight.map((v,i)=>v-base[i])),velocityMAE:applied?totalError/applied:null};
  }
  return {track,observe,stats};
}
