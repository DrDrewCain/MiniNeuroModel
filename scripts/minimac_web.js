// @ts-check
export const manifestHash="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
export const width=896, inner=3584, vocab=8000, layerCount=16;
export const tokenLimit=128;
/** @typedef {Float32Array} Vector */
/** @typedef {{octets:number[],merges:number[][]}} Dictionary */
/** @typedef {(name:string,size:number|null)=>Promise<ArrayBuffer>} Reader */
/** @param {ArrayBuffer} data */
export async function digest(data){
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
}

/** @param {Dictionary} dictionary */
export function tokenizer({octets,merges}){
  const ranks=new Map(merges.map(([a,b,id],rank)=>[a*vocab+b,{rank,id}]));
  const words=/'s|'t|'re|'ve|'m|'ll|'d|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu;
  /** @param {string} text */
  return text=>{
    if(!text.length||text.length>256)throw Error("Invalid MiniMac text length");
    const ids=[];
    for(const piece of text.normalize("NFC").match(words)??[]){
      const row=Array.from(new TextEncoder().encode(piece),b=>octets[b]);
      while(row.length>1){
        let best=Infinity,at=-1,next=0;
        for(let j=1;j<row.length;j++){
          const pair=ranks.get(row[j-1]*vocab+row[j]);
          if(pair&&pair.rank<best){best=pair.rank;at=j-1;next=pair.id;}
        }
        if(at<0)break;
        row.splice(at,2,next);
      }
      ids.push(...row);
    }
    return ids;
  };
}

/** @param {Vector} x @param {Vector} weight */
function norm(x,weight){
  let sum=0;
  for(let i=0;i<width;i++)sum+=x[i]*x[i];
  const scale=1/Math.sqrt(sum/width+1e-6);
  const out=new Float32Array(width);
  for(let i=0;i<width;i++)out[i]=x[i]*scale*weight[i];
  return out;
}

/** @param {Vector} x @param {Vector} residual */
function add(x,residual){
  for(let i=0;i<x.length;i++)x[i]+=residual[i];
}

/** @param {Vector} x @param {number} position */
function rotary(x,position){
  if(position===0)return;
  for(let j=0;j<32;j++){
    const angle=position*10000**(-j/32),c=Math.cos(angle),s=Math.sin(angle);
    for(let i=j;i<x.length;i+=64){
      const a=x[i],b=x[i+32];
      x[i]=a*c-b*s;x[i+32]=b*c+a*s;
    }
  }
}

/** @param {Vector} q @param {Vector[]} keys @param {Vector[]} values */
function attend(q,keys,values){
  const out=new Float32Array(width),scores=new Float64Array(keys.length);
  for(let h=0;h<14;h++){
    const offset=h<7?0:64;
    let peak=-Infinity,total=0;
    for(let p=0;p<keys.length;p++){
      let dot=0;
      for(let i=0;i<64;i++)dot+=q[h*64+i]*keys[p][offset+i];
      scores[p]=dot/8;peak=Math.max(peak,scores[p]);
    }
    for(let p=0;p<keys.length;p++)total+=(scores[p]=Math.exp(scores[p]-peak));
    for(let p=0;p<keys.length;p++){
      const prob=scores[p]/total;
      for(let i=0;i<64;i++)out[h*64+i]+=values[p][offset+i]*prob;
    }
  }
  return out;
}

export const fileLimit=10_000_000;

/** @typedef {{ok:boolean,status:number,headers:Headers,body:{cancel:()=>Promise<void>}|null,arrayBuffer:()=>Promise<ArrayBuffer>}} Answer */

export class Unreached extends Error{}

/** @param {(url:string,options:RequestInit)=>Promise<Answer>} get @param {string} name */
async function reach(get,name){
  try{return await get("/brain/"+name,{credentials:"same-origin",redirect:"error"});}
  catch{throw new Unreached("the page could not reach the model's file "+name);}
}

/** @param {(url:string,options:RequestInit)=>Promise<Answer>} get @returns {Reader} */
export function brainReader(get){
  return async(name,size)=>{
    const response=await reach(get,name);
    if(response.status>=500){await response.body?.cancel().catch(()=>{});throw new Unreached("the server answered "+response.status+" for "+name);}
    if(!response.ok)throw Error("missing "+name);
    const said=response.headers.get("Content-Length");
    const length=said!==null&&/^\d{1,10}$/.test(said)?Number(said):null;
    /** @param {string} problem */
    const refuse=async problem=>{await response.body?.cancel();throw Error("MiniMac-13 "+name+" "+problem);};
    if(length===null)return refuse("did not say its size");
    if(size===null&&length>fileLimit)return refuse("is "+length+" bytes, over the limit");
    if(size!==null&&length!==size)return refuse("is "+length+" bytes, not "+size);
    const data=await response.arrayBuffer().catch(()=>{throw new Unreached("the download of "+name+" broke off");});
    if(data.byteLength!==length)throw new Unreached("the download of "+name+" ended after "+data.byteLength+" of "+length+" bytes");
    return data;
  };
}

const io=49152;
const page=65536;
export const memoryLimit=1_100_000_000;

/** @param {number} rows @param {number} cols */
const matrixBytes=(rows,cols)=>rows*(4+cols);
/** @param {number} experts */
const layerBytes=experts=>(2+experts)*width*4+matrixBytes(width,width)+2*matrixBytes(128,width)+matrixBytes(width,width);
const expertBytes=2*matrixBytes(inner,width)+matrixBytes(width,inner);
const vocabBytes=width*4+matrixBytes(vocab,width);

/** @param {number[]} experts @returns {Map<string,{at:number,size:number}>} */
function layout(experts){
  const slots=new Map();
  let at=0;
  /** @param {string} name @param {number} size */
  const slot=(name,size)=>{slots.set(name,{at,size});at+=size;};
  slot("vocab.bin",vocabBytes);
  experts.forEach((n,i)=>slot("layer-"+i+".bin",layerBytes(n)));
  experts.forEach((n,i)=>{for(let j=0;j<n;j++)slot("expert-"+i+"-"+j+".bin",expertBytes);});
  return slots;
}

/** @param {number} bytes */
const megabytes=bytes=>Math.round(bytes/1e6).toLocaleString("en-US")+" MB";

/** @param {ArrayBuffer} binary @param {Map<string,{at:number,size:number}>} slots @param {number} limit */
async function kernel(binary,slots,limit){
  const {instance}=await WebAssembly.instantiate(binary);
  const memory=/** @type {WebAssembly.Memory} */(instance.exports.memory);
  const project=/** @type {(m:number,x:number,y:number,r:number,c:number)=>void} */(instance.exports.project);
  const base=memory.buffer.byteLength;
  const weights=[...slots.values()].reduce((sum,{size})=>sum+size,0);
  const refusal=Error("no room in memory for "+megabytes(weights)+" of weights");
  const pages=Math.ceil((io+weights)/page);
  if(base+pages*page>limit)throw refusal;
  try{memory.grow(pages);}catch{throw refusal;}
  const input=base,output=base+16384,start=base+io;
  /** @type {Set<string>} */
  const placed=new Set();
  /** @param {string} name */
  function slotOf(name){
    const slot=slots.get(name);
    if(!slot)throw Error("MiniMac-13 has no slot for "+name);
    return slot;
  }
  /** @param {string} name @param {ArrayBuffer} shard */
  function place(name,shard){
    const {at,size}=slotOf(name);
    if(shard.byteLength!==size)throw Error("MiniMac-13 shard size mismatch "+name);
    new Uint8Array(memory.buffer,start+at,size).set(new Uint8Array(shard));
    placed.add(name);
  }
  /** @param {string} name */
  function matrix(name){
    const {at,size}=slotOf(name);
    /** @param {number} offset @param {number} rows @param {Vector} x */
    return (offset,rows,x)=>{
      if(!placed.has(name))throw Error("MiniMac-13 "+name+" is not in memory");
      if(rows>vocab||x.length>inner||x.length%16||offset<0||offset+rows*(4+x.length)>size)throw Error("Invalid matrix dimensions");
      new Float32Array(memory.buffer,input,x.length).set(x);
      project(start+at+offset,input,output,rows,x.length);
      return new Float32Array(memory.buffer,output,rows).slice();
    };
  }
  return {place,matrix,has:(/** @type {string} */name)=>placed.has(name)};
}

/** @typedef {{bytes:number,experts:number,total:number}} Progress */

/** @param {Reader} read @param {(progress:Progress)=>void} [progress] @param {{limit?:number}} [options] */
export async function loadMiniMac(read,progress=()=>{},{limit=memoryLimit}={}){
  const manifest=await read("manifest.json",null);
  if(await digest(manifest)!==manifestHash)throw Error("MiniMac-13 manifest mismatch");
  const meta=/** @type {{files:Record<string,string>,experts:number[],checkpoint:string}} */(JSON.parse(new TextDecoder().decode(manifest)));
  const slots=layout(meta.experts);
  const names=meta.experts.flatMap((n,i)=>Array.from({length:n},(_,j)=>"expert-"+i+"-"+j+".bin"));
  let bytes=0,experts=0;
  const report=()=>progress({bytes,experts,total:names.length});
  /** @param {string} name */
  async function get(name){
    const data=await read(name,slots.get(name)?.size??null);
    if(await digest(data)!==meta.files[name])throw Error("MiniMac-13 shard mismatch "+name);
    bytes+=data.byteLength;
    return data;
  }
  const [wasm,vectors,dictionary]=await Promise.all(["dot.wasm","vocab.bin","bpe.json"].map(get));
  report();
  const memory=await kernel(wasm,slots,limit);
  memory.place("vocab.bin",vectors);
  const encode=tokenizer(JSON.parse(new TextDecoder().decode(dictionary)));
  const normWeight=new Float32Array(vectors,0,width);
  const scales=new Float32Array(vectors,width*4,vocab);
  const entries=new Int8Array(vectors,(width+vocab)*4);
  /** @param {number} id */
  function embed(id){
    if(!Number.isInteger(id)||id<0||id>=vocab)throw Error("Invalid vocabulary id");
    const x=new Float32Array(width);
    for(let i=0;i<width;i++)x[i]=entries[id*width+i]*scales[id];
    return x;
  }
  const layers=await Promise.all(meta.experts.map(async(n,i)=>{
    const name="layer-"+i+".bin",shard=await get(name);
    report();
    memory.place(name,shard);
    return {project:memory.matrix(name),attnNorm:new Float32Array(shard,0,width).slice(),ffNorm:new Float32Array(shard,width*4,width).slice(),
      router:new Float32Array(shard,width*8,n*width).slice()};
  }));
  /** @type {Map<string,Promise<void>>} */
  const loading=new Map();
  /** @param {string} name @returns {Promise<void>} */
  function expert(name){
    if(memory.has(name))return Promise.resolve();
    const known=loading.get(name);
    if(known)return known;
    const job=get(name).then(shard=>{memory.place(name,shard);experts++;report();}).finally(()=>loading.delete(name));
    loading.set(name,job);
    return job;
  }
  async function warm(){
    const name=names.find(name=>!memory.has(name));
    if(!name)return false;
    await expert(name);
    return true;
  }
  /** @param {Vector[][]} sequences */
  async function forward(sequences){
    const tokens=sequences.reduce((n,seq)=>n+seq.length,0);
    if(!tokens||tokens>tokenLimit||sequences.some(seq=>!seq.length||seq.some(x=>x.length!==width||!x.every(Number.isFinite))))throw Error("Invalid inference batch");
    const runs=sequences.map(seq=>seq.map(x=>x.slice()));
    const routes=runs.map(seq=>seq.map(()=>/** @type {number[]} */([])));
    for(let i=0;i<layerCount;i++){
      const {project,attnNorm,ffNorm,router}=layers[i],n=meta.experts[i];
      const start=width*(n+2)*4,step=width+4;
      /** @type {Map<number,{x:Vector,h:Vector}[]>} */
      const groups=new Map();
      for(const [s,seq] of runs.entries()){
        /** @type {Vector[]} */
        const keys=[],values=[];
        for(const [p,x] of seq.entries()){
          const h=norm(x,attnNorm);
          const q=project(start,width,h),k=project(start+width*step,128,h),v=project(start+(width+128)*step,128,h);
          rotary(q,p);rotary(k,p);
          keys.push(k);values.push(v);
          add(x,project(start+(width+256)*step,width,attend(q,keys,values)));
          const z=norm(x,ffNorm);
          let best=-Infinity,id=0;
          for(let e=0;e<n;e++){
            let score=0;
            for(let j=0;j<width;j++)score+=z[j]*router[e*width+j];
            if(score>best){best=score;id=e;}
          }
          routes[s][p].push(id);
          const group=groups.get(id)??[];
          group.push({x,h:z});groups.set(id,group);
        }
      }
      await Promise.all([...groups.keys()].map(id=>expert("expert-"+i+"-"+id+".bin")));
      for(const [id,rows] of groups){
        const ff=memory.matrix("expert-"+i+"-"+id+".bin");
        for(const {x,h} of rows){
          const gate=ff(0,inner,h),up=ff(inner*step,inner,h);
          for(let j=0;j<inner;j++)gate[j]=gate[j]*up[j]/(1+Math.exp(-gate[j]));
          add(x,ff(2*inner*step,width,gate));
        }
      }
    }
    const hidden=runs.map(seq=>norm(seq[seq.length-1],normWeight));
    if(hidden.some(x=>!x.every(Number.isFinite)))throw Error("Invalid MiniMac-13 output");
    return {hidden,routes};
  }
  const logit=memory.matrix("vocab.bin");
  /** @param {Vector} x */
  function logits(x){return logit(width*4,vocab,x);}
  return {encode,embed,forward,logits,warm,experts:()=>({loaded:experts,total:names.length}),checkpoint:meta.checkpoint};
}
