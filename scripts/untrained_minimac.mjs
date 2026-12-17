import {readFile} from "node:fs/promises";
import {width,inner,vocab} from "./minimac_web.js";

export const spread=0.02;
const checks=[
  '  if(await digest(manifest)!==manifestHash)throw Error("MiniMac-13 manifest mismatch");\n',
  '    if(await digest(data)!==meta.files[name])throw Error("MiniMac-13 shard mismatch "+name);\n',
];

const hash=text=>{let h=2166136261;for(const c of text){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return h>>>0;};

function normals(seed){
  let a=seed>>>0,b=0x9e3779b9,c=0x243f6a88,d=0xb7e15162;
  const next=()=>{a>>>=0;b>>>=0;c>>>=0;d>>>=0;const t=(a+b|0)+d|0;d=d+1|0;a=b^b>>>9;b=c+(c<<3)|0;c=c<<21|c>>>11;c=c+t|0;return (t>>>0)/4294967296;};
  for(let i=0;i<16;i++)next();
  let spare=null;
  return ()=>{
    if(spare!==null){const v=spare;spare=null;return v;}
    let u=next();while(u<=0)u=next();
    const v=next(),r=Math.sqrt(-2*Math.log(u)),t=2*Math.PI*v;
    spare=r*Math.sin(t);return r*Math.cos(t);
  };
}

function quantized(rows,cols,normal){
  const out=new ArrayBuffer(rows*(4+cols)),scales=new Float32Array(out,0,rows),values=new Int8Array(out,rows*4),row=new Float32Array(cols);
  for(let r=0;r<rows;r++){
    let peak=0;
    for(let c=0;c<cols;c++){row[c]=normal()*spread;peak=Math.max(peak,Math.abs(row[c]));}
    const scale=Math.fround(Math.max(peak,1e-12)/127);
    scales[r]=scale;
    for(let c=0;c<cols;c++)values[r*cols+c]=Math.max(-127,Math.min(127,Math.round(row[c]/scale)));
  }
  return new Uint8Array(out);
}

const ones=n=>new Uint8Array(new Float32Array(n).fill(1).buffer);
const floats=(n,normal)=>{const f=new Float32Array(n);for(let i=0;i<n;i++)f[i]=normal()*spread;return new Uint8Array(f.buffer);};
const joined=parts=>{const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){out.set(p,at);at+=p.length;}return out.buffer;};

export function untrainedShard(name,experts,seed){
  const normal=normals(hash(seed+":"+name));
  if(name==="vocab.bin")return joined([ones(width),quantized(vocab,width,normal)]);
  const layer=/^layer-(\d+)\.bin$/.exec(name);
  if(layer){
    const n=experts[Number(layer[1])];
    return joined([ones(width),ones(width),floats(n*width,normal),quantized(width,width,normal),quantized(128,width,normal),quantized(128,width,normal),quantized(width,width,normal)]);
  }
  if(/^expert-\d+-\d+\.bin$/.test(name))return joined([quantized(inner,width,normal),quantized(inner,width,normal),quantized(width,inner,normal)]);
  return null;
}

export function untrainedReader(read,seed){
  let experts=null;
  return async(name,size)=>{
    if(name==="manifest.json"){const data=await read(name,size);experts=JSON.parse(new TextDecoder().decode(data)).experts;return data;}
    if(!experts)throw Error("the manifest comes first");
    const made=untrainedShard(name,experts,seed);
    if(!made)return read(name,size);
    if(size!==null&&made.byteLength!==size)throw Error(name+" is "+made.byteLength+" bytes, not "+size);
    return made;
  };
}

export function uncheckedSource(page){
  return checks.reduce((text,check)=>{
    if(text.split(check).length!==2)throw Error("the page's loader changed: "+check.trim());
    return text.replace(check,"");
  },page);
}

export async function loadUntrainedMiniMac(read,seed){
  const page=await readFile(new URL("./minimac_web.js",import.meta.url),"utf8");
  const {loadMiniMac}=await import("data:text/javascript;base64,"+Buffer.from(uncheckedSource(page)).toString("base64"));
  return loadMiniMac(untrainedReader(read,seed));
}
