// @ts-check
import {blendOf,createGates,gateStep,remember as keepCompared,latelyOf,opensWith,plannerNumber,statedAt,readIn,settledWith,GATE,TARGETS as TARGET_NAMES} from "./stated_number.js";
export const LEARNER_FORMAT="minimac-live-learner",LEARNER_VERSION=3;
export const KIND_CAP=300,SCORED_WINDOW=40;
export const USUAL_QUOTE="quote with its usual miss",JOINED="joined",STATED="stated";
export const WINDOWS=Object.freeze([300,100,30]);
export const USUAL_LIMIT=Object.freeze({seconds:3600,energy:100});
export const HEAD_RATIOS=Object.freeze([.01,1,100]);
export const MACHINE_RATIOS=Object.freeze([1,10,100]);

/** @typedef {{seconds:number,energy:number}} Estimate */
/** @typedef {{mean:Float64Array,scale:Float64Array,level:Float64Array,rows:Float64Array[],alpha:Float64Array,chosen:number[],held:number[][]}} Fit */
/** @typedef {{inputs:Float64Array[],targets:Float64Array[],seqs:number[],fits:(Fit|null)[],misses:Float64Array[][]}} Bank */
/** @typedef {{residuals:Float64Array[],seqs:number[],misses:Float64Array[][]}} Shift */
/** @typedef {{t:number,error:Record<string,Estimate|null>}} Scored */
/** @typedef {{lessons:number,scored:Scored[],seqs:number[]}} Tally */
/** @typedef {{x?:Float32Array|Float64Array,bank:(number[]|null)[],shift:{residual:number[],each:number[][]}|null}} LessonHead */
/** @typedef {{seq:number,kind:string,machine:string,t:number,y:number[],scored:Scored,heads:Record<string,LessonHead>}} Lesson */
/** @typedef {Readonly<Record<string,string|number>>} Identity */
/** @typedef {{seconds:number,energy:number,count:number}} Usual */
/** @typedef {import("./stated_number.js").Stated} Stated */
/** @typedef {import("./stated_number.js").Gates} Gates */
/** @typedef {{hidden:string,raw:string}} Blend */
/** @typedef {{seqs:number[],seconds:number[],energy:number[]}} Errors */
/** @typedef {{hidden:Errors,raw:Errors}} Windows */
/** @typedef {{kind:string,machine:string,t:number,quote:Estimate,inputs:Map<string,Float64Array>,bases:Map<string,Float64Array>,predictions:Map<string,Estimate>,stated:Stated|null,share:Estimate}} Offer */

const TARGETS=2;
/** @param {unknown} v @returns {v is number} */
const finite=v=>typeof v==="number"&&Number.isFinite(v);
/** @param {unknown} e @returns {e is Estimate} */
const isEstimate=e=>typeof e==="object"&&e!==null&&"seconds" in e&&"energy" in e&&finite(e.seconds)&&finite(e.energy);
/** @param {unknown} v @returns {v is Record<string,unknown>} */
const isRecord=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
/** @param {unknown} v @returns {v is number[]} */
const isNumbers=v=>Array.isArray(v)&&v.every(finite);
/** @param {unknown} e @returns {e is Estimate|null} */
const isMiss=e=>e===null||isEstimate(e);
/** @param {unknown} s @returns {s is Scored} */
const isScored=s=>isRecord(s)&&finite(s.t)&&isRecord(s.error)&&Object.values(s.error).every(isMiss);
/** @param {unknown} v @returns {v is number[]} */
const isPair=v=>isNumbers(v)&&v.length===TARGETS;
/** @param {unknown} v @returns {v is Float32Array|Float64Array|number[]} */
const isVector=v=>(v instanceof Float32Array||v instanceof Float64Array||Array.isArray(v))&&v.length>0&&Array.from(v).every(finite);
/** @param {unknown} v @returns {v is LessonHead} */
const isLessonHead=v=>isRecord(v)&&(v.x===undefined||isVector(v.x))&&Array.isArray(v.bank)&&v.bank.length===WINDOWS.length&&v.bank.every(p=>p===null||isPair(p))
  &&(v.shift===null||isRecord(v.shift)&&isPair(v.shift.residual)&&Array.isArray(v.shift.each)&&v.shift.each.length===WINDOWS.length*MACHINE_RATIOS.length&&v.shift.each.every(isPair));
/** @param {unknown} v @returns {v is Lesson} */
const isLesson=v=>isRecord(v)&&Number.isInteger(v.seq)&&typeof v.kind==="string"&&typeof v.machine==="string"&&finite(v.t)&&isPair(v.y)&&isScored(v.scored)&&isRecord(v.heads)&&Object.values(v.heads).every(isLessonHead);
/** @param {unknown} v @returns {v is Usual} */
const isUsual=v=>isRecord(v)&&finite(v.seconds)&&finite(v.energy)&&typeof v.count==="number"&&Number.isInteger(v.count)&&v.count>=1
  &&Math.abs(v.seconds/v.count)<=USUAL_LIMIT.seconds&&Math.abs(v.energy/v.count)<=USUAL_LIMIT.energy;

/**
 * @param {Estimate} miss
 * @param {Usual} [usual]
 * @returns {{corrected:Estimate|null,usual:Usual}}
 */
export function withUsualMiss(miss,usual={seconds:0,energy:0,count:0}){
  const corrected=usual.count?{seconds:miss.seconds-usual.seconds/usual.count,energy:miss.energy-usual.energy/usual.count}:null;
  return {corrected,usual:{seconds:usual.seconds+miss.seconds,energy:usual.energy+miss.energy,count:usual.count+1}};
}

/** @param {Float64Array} x @returns {Float32Array|Float64Array} */
const packed=x=>x.every(v=>Math.fround(v)===v)?Float32Array.from(x):Float64Array.from(x);

/** @param {Float64Array} a @param {number} n @returns {Float64Array} */
function cholesky(a,n){
  const l=new Float64Array(n*n);
  for(let i=0;i<n;i++)for(let k=0;k<=i;k++){
    let sum=a[i*n+k];
    for(let p=0;p<k;p++)sum-=l[i*n+p]*l[k*n+p];
    if(i===k){if(!(sum>0))throw Error("the lessons do not give a positive definite system");l[i*n+i]=Math.sqrt(sum);}
    else l[i*n+k]=sum/l[k*n+k];
  }
  return l;
}

/** @param {Float64Array} l @param {number} n @param {Float64Array} b @param {number} stride @param {number} column */
function solveColumn(l,n,b,stride,column){
  const y=new Float64Array(n),x=new Float64Array(n);
  for(let i=0;i<n;i++){let sum=b[i*stride+column];for(let p=0;p<i;p++)sum-=l[i*n+p]*y[p];y[i]=sum/l[i*n+i];}
  for(let i=n-1;i>=0;i--){let sum=y[i];for(let p=i+1;p<n;p++)sum-=l[p*n+i]*x[p];x[i]=sum/l[i*n+i];}
  return x;
}

/** @param {Float64Array[]} inputs @param {Float64Array[]} targets @returns {Fit|null} */
export function fitWindow(inputs,targets,ratios=HEAD_RATIOS){
  const n=inputs.length;
  if(!n)return null;
  const width=inputs[0].length,mean=new Float64Array(width),scale=new Float64Array(width),level=new Float64Array(TARGETS);
  for(let f=0;f<width;f++){
    const first=inputs[0][f];
    if(inputs.every(x=>x[f]===first)){mean[f]=first;scale[f]=0;continue;}
    let sum=0;
    for(const x of inputs)sum+=x[f];
    mean[f]=sum/n;
    let spread=0;
    for(const x of inputs)spread+=(x[f]-mean[f])**2;
    scale[f]=Math.sqrt(spread/n);
  }
  for(let j=0;j<TARGETS;j++){let sum=0;for(const y of targets)sum+=y[j];level[j]=sum/n;}
  const rows=inputs.map(x=>standard(x,mean,scale));
  const varying=scale.reduce((count,s)=>count+(s>0?1:0),0);
  const gram=new Float64Array(n*n);
  for(let i=0;i<n;i++)for(let k=0;k<=i;k++){let sum=0;for(let f=0;f<width;f++)sum+=rows[i][f]*rows[k][f];gram[i*n+k]=gram[k*n+i]=sum;}
  const centred=new Float64Array(n*TARGETS);
  targets.forEach((y,i)=>{for(let j=0;j<TARGETS;j++)centred[i*TARGETS+j]=y[j]-level[j];});
  const solved=ratios.map(ratio=>{
    const delta=ratio*Math.max(varying,1),a=gram.slice();
    for(let i=0;i<n;i++)a[i*n+i]+=delta;
    const l=cholesky(a,n),alpha=new Float64Array(n*TARGETS),diagonal=inverseDiagonal(l,n);
    for(let j=0;j<TARGETS;j++)solveColumn(l,n,centred,TARGETS,j).forEach((v,i)=>{alpha[i*TARGETS+j]=v;});
    const held=Array.from({length:TARGETS},(_,j)=>{let sum=0;for(let i=0;i<n;i++)sum+=(alpha[i*TARGETS+j]/diagonal[i])**2;return sum/n;});
    return {alpha,held};
  });
  const chosen=Array.from({length:TARGETS},(_,j)=>solved.reduce((best,s,k)=>s.held[j]<solved[best].held[j]?k:best,0));
  const alpha=new Float64Array(n*TARGETS);
  for(let i=0;i<n;i++)for(let j=0;j<TARGETS;j++)alpha[i*TARGETS+j]=solved[chosen[j]].alpha[i*TARGETS+j];
  return {mean,scale,level,rows,alpha,chosen,held:solved.map(s=>s.held)};
}

/** @param {Float64Array} l @param {number} n */
function inverseDiagonal(l,n){
  const out=new Float64Array(n),column=new Float64Array(n);
  for(let c=0;c<n;c++){
    column.fill(0);
    for(let i=c;i<n;i++){let sum=i===c?1:0;for(let p=c;p<i;p++)sum-=l[i*n+p]*column[p];column[i]=sum/l[i*n+i];}
    for(let i=c;i<n;i++)out[c]+=column[i]*column[i];
  }
  return out;
}

/** @param {ArrayLike<number>} x @param {Float64Array} mean @param {Float64Array} scale */
function standard(x,mean,scale){
  const out=new Float64Array(mean.length);
  for(let f=0;f<mean.length;f++)out[f]=scale[f]>0?(x[f]-mean[f])/scale[f]:0;
  return out;
}

/** @param {Fit} fit @param {Float64Array} x @returns {Float64Array} */
function predictFit(fit,x){
  const z=standard(x,fit.mean,fit.scale),out=Float64Array.from(fit.level);
  fit.rows.forEach((row,i)=>{
    let k=0;
    for(let f=0;f<z.length;f++)k+=z[f]*row[f];
    for(let j=0;j<TARGETS;j++)out[j]+=k*fit.alpha[i*TARGETS+j];
  });
  return out;
}

/** @returns {Bank} */
export function createBank(){
  return {inputs:[],targets:[],seqs:[],fits:WINDOWS.map(()=>null),misses:WINDOWS.map(()=>[])};
}

/** @param {Bank} bank */
function refit(bank){
  bank.fits=WINDOWS.map(window=>{
    const from=Math.max(0,bank.inputs.length-window);
    return fitWindow(bank.inputs.slice(from),bank.targets.slice(from));
  });
}

/** @param {Float64Array[][]} misses @param {(Float64Array|null)[]} each */
function combine(misses,each){
  const out=new Float64Array(TARGETS);
  for(let j=0;j<TARGETS;j++){
    const errors=misses.map(list=>list.length?list.reduce((sum,miss)=>sum+miss[j]*miss[j],0)/list.length:Infinity);
    const known=errors.every(Number.isFinite);
    const weights=errors.map(e=>known?1/Math.max(e,1e-12):1);
    let total=0,sum=0;
    each.forEach((p,k)=>{if(p){sum+=weights[k]*p[j];total+=weights[k];}});
    out[j]=sum/total;
  }
  return out;
}

/** @param {Bank} bank @param {Float64Array} x @returns {Float64Array|null} */
export function predictBank(bank,x){
  if(!bank.inputs.length)return null;
  return combine(bank.misses,bank.fits.map(fit=>fit?predictFit(fit,x):null));
}

/** @param {Float64Array[][]} misses @param {(Float64Array|null)[]} each @param {Float64Array} y */
function remember(misses,each,y){
  each.forEach((p,k)=>{
    if(!p)return;
    misses[k].push(Float64Array.from(p,(v,j)=>v-y[j]));
    if(misses[k].length>SCORED_WINDOW)misses[k].shift();
  });
}

/** @param {Bank} bank @param {Float64Array} x @param {Float64Array} y @param {(Float64Array|null)[]} each @param {number} seq */
function addBank(bank,x,y,each,seq){
  if(bank.inputs.length&&bank.inputs[0].length!==x.length)throw Error("a lesson of another width");
  remember(bank.misses,each,y);
  bank.inputs.push(x);
  bank.targets.push(y);
  bank.seqs.push(seq);
  if(bank.inputs.length>KIND_CAP){bank.inputs.shift();bank.targets.shift();bank.seqs.shift();}
}

/** @param {Bank} bank @param {Float64Array} x @param {Float64Array} y @returns {(Float64Array|null)[]} */
export function learnBank(bank,x,y,seq=0){
  const each=bank.fits.map(fit=>fit?predictFit(fit,x):null);
  addBank(bank,x,y,each,seq);
  refit(bank);
  return each;
}

/** @returns {Shift} */
const createShift=()=>({residuals:[],seqs:[],misses:WINDOWS.flatMap(()=>MACHINE_RATIOS.map(()=>[]))});
/** @param {Shift} shift */
function shiftEach(shift){
  return WINDOWS.flatMap(window=>{
    const kept=shift.residuals.slice(-window),sum=new Float64Array(TARGETS);
    for(const r of kept)for(let j=0;j<TARGETS;j++)sum[j]+=r[j];
    return MACHINE_RATIOS.map(ratio=>Float64Array.from(sum,v=>v/(kept.length+ratio)));
  });
}
/** @param {Shift} shift */
const predictShift=shift=>shift.residuals.length?combine(shift.misses,shiftEach(shift)):new Float64Array(TARGETS);
/** @param {Shift} shift @param {Float64Array} residual @param {Float64Array[]} each @param {number} seq */
function addShift(shift,residual,each,seq){
  remember(shift.misses,each,residual);
  shift.residuals.push(residual);
  shift.seqs.push(seq);
  if(shift.residuals.length>KIND_CAP){shift.residuals.shift();shift.seqs.shift();}
}
/** @param {Shift} shift @param {Float64Array} residual @param {number} seq */
function learnShift(shift,residual,seq){
  const each=shiftEach(shift);
  addShift(shift,residual,each,seq);
  return each;
}


/** @param {unknown} told @param {unknown} identity @returns {number|null} */
const keptSince=(told,identity)=>isRecord(told)&&JSON.stringify(told.identity)===JSON.stringify(identity)&&finite(told.since)?told.since:null;

/** @returns {Errors} */
const createErrors=()=>({seqs:[],seconds:[],energy:[]});
/** @param {Errors} errors @param {number} seq @param {Estimate} error */
function pushErrors(errors,seq,error){
  errors.seqs.push(seq);errors.seconds.push(Math.abs(error.seconds));errors.energy.push(Math.abs(error.energy));
  if(errors.seqs.length>SCORED_WINDOW){errors.seqs.shift();errors.seconds.shift();errors.energy.shift();}
}
/** @param {unknown} v @returns {v is {open:boolean,first:number|null,seen:number}} */
const isGateFlags=v=>isRecord(v)&&typeof v.open==="boolean"&&(v.first===null||Number.isInteger(v.first))&&Number.isInteger(v.seen);

/** @param {{heads:Readonly<Record<string,Identity>>,quote:Identity,blend?:Blend|null}} shape */
export function createLiveLearner({heads,quote,blend=null}){
  const names=Object.keys(heads);
  /** @type {Map<string,{width:number|null,since:number,kinds:Map<string,Bank>,machines:Map<string,Shift>,taught:Map<string,number>}>} */
  const state=new Map(names.map(name=>[name,{width:null,since:0,kinds:new Map(),machines:new Map(),taught:new Map()}]));
  let quoteSince=0;
  const blendIdentity=blend?{hidden:heads[blend.hidden],raw:heads[blend.raw],quote}:null;
  let blendSince=0;
  /** @type {Map<string,Windows>} */
  const windows=new Map();
  /** @type {Map<string,Gates>} */
  const gates=new Map();
  /** @param {string} kind */
  function windowsOf(kind){
    const known=windows.get(kind);
    if(known)return known;
    const made={hidden:createErrors(),raw:createErrors()};
    windows.set(kind,made);
    return made;
  }
  /** @param {string} kind */
  function gatesOf(kind){
    const known=gates.get(kind);
    if(known)return known;
    const made=createGates();
    gates.set(kind,made);
    return made;
  }
  /** @type {Map<string,Offer>} */
  const offers=new Map();
  /** @type {Map<string,Tally>} */
  const tallies=new Map();
  /** @type {Map<string,Usual>} */
  const usuals=new Map();
  let lastSeq=0;
  /** @param {string} head */
  function stateOf(head){
    const known=state.get(head);
    if(!known)throw Error("no head called "+head);
    return known;
  }
  /** @param {string} head @param {string} kind */
  function bankOf(head,kind){
    const kinds=stateOf(head).kinds,known=kinds.get(kind);
    if(known)return known;
    const made=createBank();
    kinds.set(kind,made);
    return made;
  }
  /** @param {string} head @param {string} machine */
  function shiftOf(head,machine){
    const machines=stateOf(head).machines,known=machines.get(machine);
    if(known)return known;
    const made=createShift();
    machines.set(machine,made);
    return made;
  }
  /** @param {string} head @param {ArrayLike<number>} values @returns {Float64Array|null} */
  function accepted(head,values){
    const known=state.get(head);
    if(!known||!values||!values.length||!Array.from(values).every(finite))return null;
    if(known.width!==null&&known.width!==values.length)return null;
    known.width=values.length;
    return Float64Array.from(values);
  }
  /** @param {Offer} offered @param {string} head @param {Float64Array} x */
  function predictHead(offered,head,x){
    offered.inputs.set(head,x);
    const base=predictBank(bankOf(head,offered.kind),x);
    if(!base)return null;
    const shift=predictShift(shiftOf(head,offered.machine));
    offered.bases.set(head,base);
    const estimate={seconds:base[0]+shift[0],energy:base[1]+shift[1]};
    offered.predictions.set(head,estimate);
    return estimate;
  }
  /** @param {Offer} offered @returns {Record<string,Estimate|null>} */
  const predictionsOf=offered=>Object.fromEntries([["quote",offered.quote],...names.map(head=>[head,offered.predictions.get(head)??null]),...(blend?[[JOINED,offered.predictions.get(JOINED)??null]]:[])]);
  /** @param {Offer} offered */
  function join(offered){
    if(!blend)return;
    const own=windowsOf(offered.kind);
    const joined=blendOf(offered.predictions.get(blend.raw)??null,offered.predictions.get(blend.hidden)??null,{hidden:own.hidden,raw:own.raw});
    if(!joined){offered.predictions.delete(JOINED);return;}
    offered.predictions.set(JOINED,joined.estimate);
    offered.share=joined.share;
  }
  /**
   * @param {{job:string,kind:string,machine:string,t:number,quote:Estimate,inputs:Record<string,ArrayLike<number>>,reads?:boolean}} offered
   * @returns {Record<string,Estimate|null>|null}
   */
  function offer({job,kind,machine,t,quote,inputs,reads=true}){
    if(typeof job!=="string"||offers.has(job)||!isEstimate(quote))return null;
    /** @type {Offer} */
    const made={kind,machine,t,quote:{seconds:quote.seconds,energy:quote.energy},inputs:new Map(),bases:new Map(),predictions:new Map(),stated:null,share:{seconds:0,energy:0}};
    offers.set(job,made);
    for(const [head,values] of Object.entries(inputs)){
      const x=accepted(head,values);
      if(x)predictHead(made,head,x);
    }
    join(made);
    if(blend)made.stated=statedAt(reads?gates.get(kind):null,plannerNumber(made.quote,usuals.get(kind)));
    return predictionsOf(made);
  }
  /** @param {string} job @param {string} head @param {ArrayLike<number>} values @returns {Estimate|null} */
  function hear(job,head,values){
    const known=offers.get(job);
    if(!known||known.inputs.has(head))return null;
    const x=accepted(head,values);
    if(!x)return null;
    for(const [other,input] of known.inputs)predictHead(known,other,input);
    const estimate=predictHead(known,head,x);
    join(known);
    if(known.stated&&head===blend?.hidden)known.stated=readIn(known.stated,known.predictions.get(JOINED)??null,known.share);
    return estimate;
  }
  /** @param {string} key @param {Scored} scored @param {number} seq */
  function keep(key,scored,seq){
    const tally=tallies.get(key)??{lessons:0,scored:[],seqs:[]};
    tally.lessons++;
    tally.scored.push(scored);
    tally.seqs.push(seq);
    if(tally.scored.length>SCORED_WINDOW){tally.scored.shift();tally.seqs.shift();}
    tallies.set(key,tally);
  }
  /** @param {string} job @param {{outcome:Estimate,teaches:boolean}} done @returns {(Scored&{lesson:Lesson})|null} */
  function deliver(job,{outcome,teaches}){
    const known=offers.get(job);
    if(!known)return null;
    offers.delete(job);
    if(!teaches||!isEstimate(outcome))return null;
    /** @param {Estimate|null} p @returns {Estimate|null} */
    const miss=p=>p?{seconds:p.seconds-outcome.seconds,energy:p.energy-outcome.energy}:null;
    /** @type {Record<string,Estimate|null>} */
    const error=Object.fromEntries(Object.entries(predictionsOf(known)).map(([source,p])=>[source,miss(p)]));
    const quoted=error.quote;
    if(quoted){
      const step=withUsualMiss(quoted,usuals.get(known.kind));
      error[USUAL_QUOTE]=step.corrected;
      usuals.set(known.kind,step.usual);
    }
    const seq=++lastSeq;
    if(blend&&known.stated){
      const stated=settledWith(known.stated,known.predictions.get(JOINED)??null);
      error[STATED]=miss({seconds:stated.seconds.value??stated.seconds.planner,energy:stated.energy.value??stated.energy.planner});
      learnBlend(known.kind,seq,error,known.inputs.has(blend.hidden));
    }
    const scored={t:known.t,error};
    const y=Float64Array.of(outcome.seconds,outcome.energy);
    /** @type {Record<string,LessonHead>} */
    const parts={};
    for(const [head,x] of known.inputs){
      const taught=stateOf(head).taught;
      for(const key of ["kind:"+known.kind,"machine:"+known.machine])taught.set(key,(taught.get(key)??0)+1);
      const base=known.bases.get(head);
      const residual=base?Float64Array.of(y[0]-base[0],y[1]-base[1]):null;
      const shift=residual?{residual:Array.from(residual),each:learnShift(shiftOf(head,known.machine),residual,seq).map(p=>Array.from(p))}:null;
      const bank=learnBank(bankOf(head,known.kind),x,y,seq).map(p=>p?Array.from(p):null);
      parts[head]={x:packed(x),bank,shift};
    }
    keep("kind:"+known.kind,scored,seq);
    keep("machine:"+known.machine,scored,seq);
    return {...scored,lesson:{seq,kind:known.kind,machine:known.machine,t:known.t,y:Array.from(y),scored,heads:parts}};
  }
  /** @param {string} kind @param {number} seq @param {Record<string,Estimate|null>} error @param {boolean} read */
  function learnBlend(kind,seq,error,read){
    if(!blend)return;
    const own=gatesOf(kind),quoted=error.quote,base=error[USUAL_QUOTE]??quoted,learned=error[JOINED]??null;
    if(base&&read)for(const target of TARGET_NAMES)gateStep(own[target],{seq,planner:Math.abs(base[target]),minimac:learned?Math.abs(learned[target]):null});
    rememberErrors(kind,seq,error);
  }
  /** @param {string} kind @param {number} seq @param {Record<string,Estimate|null>} error */
  function rememberErrors(kind,seq,error){
    if(!blend)return;
    const own=windowsOf(kind),hidden=error[blend.hidden],raw=error[blend.raw];
    if(hidden)pushErrors(own.hidden,seq,hidden);
    if(raw)pushErrors(own.raw,seq,raw);
  }
  /** @param {string} kind */
  function gateStatus(kind){
    const own=gates.get(kind);
    /** @param {import("./stated_number.js").Gate|undefined} gate */
    const one=gate=>gate?{open:gate.open,first:gate.first,seen:gate.seen,lately:latelyOf(gate)}:{open:false,first:null,seen:0,lately:null};
    return {seconds:one(own?.seconds),energy:one(own?.energy)};
  }
  /** @param {string} key */
  function status(key){
    const tally=tallies.get(key)??{lessons:0,scored:[]};
    const sources=["quote",...names];
    /** @param {string} source @param {"seconds"|"energy"} target */
    const against=(source,target)=>{
      const paired=tally.scored.filter(s=>s.error[source]&&s.error.quote);
      return {paired:paired.length,mean:paired.length?paired.reduce((sum,s)=>sum+Math.abs(s.error[source]?.[target]??0),0)/paired.length:null,
        quote:paired.length?paired.reduce((sum,s)=>sum+Math.abs(s.error.quote?.[target]??0),0)/paired.length:null};
    };
    return {lessons:tally.lessons,taught:Object.fromEntries(names.map(head=>[head,stateOf(head).taught.get(key)??0])),
      errors:Object.fromEntries(sources.map(source=>[source,{seconds:against(source,"seconds"),energy:against(source,"energy")}])),
      recent:tally.scored.map(s=>({t:s.t,error:{...s.error}})),
      gates:blend&&key.startsWith("kind:")?gateStatus(key.slice(5)):null};
  }
  function save(){
    return {format:LEARNER_FORMAT,version:LEARNER_VERSION,
      heads:Object.fromEntries(names.map(name=>{
        const s=stateOf(name);
        return [name,{identity:heads[name],width:s.width,since:s.since,taught:Object.fromEntries(s.taught)}];
      })),
      quote:{identity:quote,since:quoteSince},
      tallies:Object.fromEntries([...tallies].map(([key,t])=>[key,{lessons:t.lessons}])),
      usual:Object.fromEntries(usuals),
      blend:blendIdentity?{identity:blendIdentity,since:blendSince,gates:Object.fromEntries([...gates].map(([kind,g])=>[kind,Object.fromEntries(TARGET_NAMES.map(target=>[target,{open:g[target].open,first:g[target].first,seen:g[target].seen}]))]))}:null};
  }
  function needed(){
    /** @type {Set<number>} */
    const seqs=new Set();
    for(const s of state.values()){
      for(const bank of s.kinds.values())for(const seq of bank.seqs)seqs.add(seq);
      for(const shift of s.machines.values())for(const seq of shift.seqs)seqs.add(seq);
    }
    for(const tally of tallies.values())for(const seq of tally.seqs)seqs.add(seq);
    for(const own of windows.values())for(const seq of [...own.hidden.seqs,...own.raw.seqs])seqs.add(seq);
    for(const own of gates.values())for(const target of TARGET_NAMES)for(const row of own[target].rows)seqs.add(row.seq);
    return seqs;
  }
  function inputsNeeded(){
    /** @type {Set<string>} */
    const keys=new Set();
    for(const [name,s] of state)for(const bank of s.kinds.values())for(const seq of bank.seqs)keys.add(seq+"|"+name);
    return keys;
  }
  /** @param {string} head @param {Lesson} lesson @param {LessonHead} part */
  function replayHead(head,lesson,part){
    const y=Float64Array.from(lesson.y);
    if(part.shift)addShift(shiftOf(head,lesson.machine),Float64Array.from(part.shift.residual),part.shift.each.map(p=>Float64Array.from(p)),lesson.seq);
    if(part.x)addBank(bankOf(head,lesson.kind),Float64Array.from(part.x),y,part.bank.map(p=>p?Float64Array.from(p):null),lesson.seq);
  }
  /** @param {string} kind @param {number} seq @param {Record<string,Estimate|null>} error @param {boolean} read */
  function replayBlend(kind,seq,error,read){
    const own=gatesOf(kind),base=error[USUAL_QUOTE]??error.quote,learned=error[JOINED]??null;
    if(base&&learned&&read)for(const target of TARGET_NAMES)keepCompared(own[target],{seq,planner:Math.abs(base[target]),minimac:Math.abs(learned[target])});
    rememberErrors(kind,seq,error);
  }
  /** @param {unknown} saved @param {unknown} [lessons] @returns {{loaded:string[],refused:string[]}} */
  function restore(saved,lessons=[]){
    /** @type {string[]} */
    const loaded=[];
    /** @type {string[]} */
    const refused=[];
    if(!isRecord(saved)||saved.format!==LEARNER_FORMAT||saved.version!==LEARNER_VERSION||!isRecord(saved.heads)||!isRecord(saved.tallies)||!Array.isArray(lessons)||!lessons.every(isLesson))return {loaded,refused:[...names]};
    const ordered=[...lessons].sort((a,b)=>a.seq-b.seq);
    const next=ordered.reduce((top,lesson)=>Math.max(top,lesson.seq),lastSeq)+1;
    for(const name of names){
      const s=stateOf(name);
      s.since=next;
      const dumped=saved.heads[name];
      if(!isRecord(dumped)||JSON.stringify(dumped.identity)!==JSON.stringify(heads[name])){refused.push(name);continue;}
      const width=dumped.width,taught=dumped.taught,since=finite(dumped.since)?dumped.since:0;
      if(!(width===null||finite(width))||!isRecord(taught)||!ordered.every(lesson=>{const x=lesson.heads[name]?.x;return lesson.seq<since||!x||x.length===width;})){refused.push(name);continue;}
      s.since=since;
      s.width=width;
      s.taught=new Map(Object.entries(taught).filter(/** @returns {entry is [string,number]} */entry=>finite(entry[1])));
      loaded.push(name);
    }
    const quoteKept=keptSince(saved.quote,quote);
    quoteSince=quoteKept??next;
    const blendKept=blendIdentity&&refused.length===0?keptSince(saved.blend,blendIdentity):null;
    blendSince=blendKept??next;
    for(const lesson of ordered){
      for(const name of loaded){const part=lesson.heads[name];if(part&&lesson.seq>=stateOf(name).since)replayHead(name,lesson,part);}
      /** @param {string} source */
      const stale=source=>source==="quote"||source===USUAL_QUOTE?lesson.seq<quoteSince:source===JOINED||source===STATED?lesson.seq<blendSince:state.has(source)&&lesson.seq<stateOf(source).since;
      const scored={t:lesson.scored.t,error:Object.fromEntries(Object.entries(lesson.scored.error).map(([source,e])=>[source,stale(source)?null:e]))};
      if(blend&&lesson.seq>=blendSince)replayBlend(lesson.kind,lesson.seq,scored.error,Object.hasOwn(lesson.heads,blend.hidden));
      keep("kind:"+lesson.kind,scored,lesson.seq);
      keep("machine:"+lesson.machine,scored,lesson.seq);
      lastSeq=Math.max(lastSeq,lesson.seq);
    }
    for(const [key,t] of Object.entries(saved.tallies)){
      if(!isRecord(t)||!finite(t.lessons))continue;
      const tally=tallies.get(key)??{lessons:0,scored:[],seqs:[]};
      tally.lessons=t.lessons;
      tallies.set(key,tally);
    }
    if(quoteKept!==null&&isRecord(saved.usual))for(const [kind,usual] of Object.entries(saved.usual))if(isUsual(usual))usuals.set(kind,{seconds:usual.seconds,energy:usual.energy,count:usual.count});
    if(blendKept!==null&&isRecord(saved.blend)&&isRecord(saved.blend.gates))for(const [kind,flags] of Object.entries(saved.blend.gates)){
      if(!isRecord(flags))continue;
      const own=gatesOf(kind);
      for(const target of TARGET_NAMES){
        const kept=flags[target],rows=own[target].rows;
        if(isGateFlags(kept)){own[target].open=kept.open&&rows.length>=GATE.least&&opensWith(rows,true);own[target].first=kept.first;own[target].seen=kept.seen;}
      }
    }
    for(const name of loaded)for(const bank of stateOf(name).kinds.values())refit(bank);
    return {loaded,refused};
  }
  /** @param {string} head @param {string} machine */
  const lessonsOf=(head,machine)=>state.get(head)?.machines.get(machine)?.residuals.length??0;
  /** @param {string} job @returns {Stated|null} */
  const statedOf=job=>{const stated=offers.get(job)?.stated;return stated?structuredClone(stated):null;};
  const joinedOf=(/** @type {string} */job)=>{const joined=offers.get(job)?.predictions.get(JOINED);return joined?{...joined}:null;};
  return {offer,hear,deliver,statedOf,joinedOf,known:()=>[...tallies.keys()],drop:(/** @type {string} */job)=>offers.delete(job),pending:(/** @type {string} */job)=>offers.has(job),status,save,restore,needed,inputsNeeded,lessonsOf,
    memory:(/** @type {string} */head,/** @type {string} */kind)=>state.get(head)?.kinds.get(kind)?.inputs.length??0,
    kind:(/** @type {string} */kind)=>status("kind:"+kind),machine:(/** @type {string} */machine)=>status("machine:"+machine),heads:names};
}
