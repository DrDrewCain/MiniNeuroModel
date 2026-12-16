// @ts-check
// MiniMac-13. Only the selected expert is evaluated at each layer and token.
// Keep each shard outside linear memory until it is used. SIMD needs one 10 MB scratch area.
export const manifestHash="06ca99e4da0c4bda9308257d19ddfb2f299240a8f3373df3948575e06e5f5357";
const width=896, inner=3584, vocab=8000, layerCount=16;
/** @typedef {Float32Array} Vector */
/** @typedef {{octets:number[],merges:number[][]}} Dictionary */
/** @typedef {(name:string)=>Promise<ArrayBuffer>} Reader */
/** @param {ArrayBuffer} data */
export async function digest(data){
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
}

/** @param {Dictionary} dictionary */
function tokenizer({octets,merges}){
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

/** @param {ArrayBuffer} binary */
async function kernel(binary){
  const {instance}=await WebAssembly.instantiate(binary);
  const memory=/** @type {WebAssembly.Memory} */(instance.exports.memory);
  const project=/** @type {(m:number,x:number,y:number,r:number,c:number)=>void} */(instance.exports.project);
  const base=memory.buffer.byteLength;
  memory.grow(152);
  const input=base, output=base+16384, weights=base+49152;
  const raw=new Uint8Array(memory.buffer,weights);
  /** @param {ArrayBuffer} shard */
  return shard=>{
    raw.set(new Uint8Array(shard));
    /** @param {number} offset @param {number} rows @param {Vector} x */
    return (offset,rows,x)=>{
      if(rows>vocab||x.length>inner||x.length%16||offset<0||offset+rows*(4+x.length)>shard.byteLength)throw Error("Invalid matrix dimensions");
      new Float32Array(memory.buffer,input,x.length).set(x);
      project(weights+offset,input,output,rows,x.length);
      return new Float32Array(memory.buffer,output,rows).slice();
    };
  };
}

/** @param {Reader} read @param {(count:number,bytes:number)=>void} [progress] */
export async function loadMiniMac(read,progress=()=>{}){
  const manifest=await read("manifest.json");
  if(await digest(manifest)!==manifestHash)throw Error("MiniMac-13 manifest mismatch");
  const meta=/** @type {{files:Record<string,string>,experts:number[],checkpoint:string}} */(JSON.parse(new TextDecoder().decode(manifest)));
  let bytes=0,count=0;
  /** @param {string} name */
  async function get(name){
    const data=await read(name);
    if(await digest(data)!==meta.files[name])throw Error("MiniMac-13 shard mismatch "+name);
    progress(++count,bytes+=data.byteLength);
    return data;
  }
  const [wasm,vectors,dictionary]=await Promise.all(["dot.wasm","vocab.bin","bpe.json"].map(get));
  const mount=await kernel(wasm);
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
  const layers=await Promise.all(meta.experts.map((_,i)=>get("layer-"+i+".bin")));
  /** @type {Map<string,ArrayBuffer>} */
  const cache=new Map();
  /** @param {string} name */
  async function expert(name){
    const shard=cache.get(name)??await get(name);
    cache.delete(name);cache.set(name,shard);
    if(cache.size>40)cache.delete(cache.keys().next().value??"");
    return shard;
  }
  /** @param {Vector[][]} sequences */
  async function forward(sequences){
    const tokens=sequences.reduce((n,seq)=>n+seq.length,0);
    if(!tokens||tokens>64||sequences.some(seq=>!seq.length||seq.some(x=>x.length!==width||!x.every(Number.isFinite))))throw Error("Invalid inference batch");
    const runs=sequences.map(seq=>seq.map(x=>x.slice()));
    const routes=runs.map(seq=>seq.map(()=>/** @type {number[]} */([])));
    for(let i=0;i<layerCount;i++){
      const layer=layers[i],n=meta.experts[i],project=mount(layer);
      const attnNorm=new Float32Array(layer,0,width),ffNorm=new Float32Array(layer,width*4,width);
      const router=new Float32Array(layer,width*8,n*width);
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
      await Promise.all([...groups].map(async ([id,rows])=>{
        const ff=mount(await expert("expert-"+i+"-"+id+".bin"));
        for(const {x,h} of rows){
          const gate=ff(0,inner,h),up=ff(inner*step,inner,h);
          for(let j=0;j<inner;j++)gate[j]=gate[j]*up[j]/(1+Math.exp(-gate[j]));
          add(x,ff(2*inner*step,width,gate));
        }
      }));
    }
    const hidden=runs.map(seq=>norm(seq[seq.length-1],normWeight));
    if(hidden.some(x=>!x.every(Number.isFinite)))throw Error("Invalid MiniMac-13 output");
    return {hidden,routes};
  }
  /** @param {Vector} x */
  function logits(x){return mount(vectors)(width*4,vocab,x);}
  return {encode,embed,forward,logits,checkpoint:meta.checkpoint};
}
