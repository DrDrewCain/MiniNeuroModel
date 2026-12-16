// @ts-check
import {digest} from "./minimac_web.js";

export const worldFormat="minimac-world-1";
export const batchLimit=64;

/** @typedef {Float32Array} Vector */
/** @typedef {{shape:number[],offset:number}} TensorEntry */
/** @typedef {{format:string,trunk:string,features:string[],outcomes:string[],activation:string,tensors:Record<string,TensorEntry>,file:string,sha256:string}} WorldManifest */
/** @typedef {{checkpoint:string,forward:(sequences:Vector[][])=>Promise<{hidden:Vector[],routes:number[][][]}>}} Trunk */
/** @typedef {(name:string)=>Promise<ArrayBuffer>} Reader */
/** @typedef {{weight:Float32Array,bias:Float32Array,rows:number,columns:number}} Linear */

const activations={
  gelu_tanh:(/** @type {number} */x)=>.5*x*(1+Math.tanh(.7978845608028654*(x+.044715*x*x*x))),
  silu:(/** @type {number} */x)=>x/(1+Math.exp(-x)),
  relu:(/** @type {number} */x)=>x>0?x:0
};
const stages=["situation","predictor.in","predictor.out","readout"];

/** @param {unknown} value @returns {value is string[]} */
const names=value=>Array.isArray(value)&&value.length>0&&value.every(v=>typeof v==="string"&&v.length>0&&v.length<=64);

/** @param {unknown} raw @returns {WorldManifest} */
export function readWorldManifest(raw){
  if(!raw||typeof raw!=="object")throw Error("World package manifest is not an object");
  const m=/** @type {Record<string,unknown>} */(raw);
  if(m.format!==worldFormat)throw Error("World package format "+String(m.format)+" is not "+worldFormat);
  if(typeof m.trunk!=="string"||!names(m.features)||!names(m.outcomes))throw Error("World package manifest is incomplete");
  if(typeof m.activation!=="string"||!Object.hasOwn(activations,m.activation))throw Error("World package activation "+String(m.activation)+" is not supported");
  if(typeof m.file!=="string"||!/^[a-z0-9][a-z0-9_-]{0,31}\.bin$/.test(m.file)||typeof m.sha256!=="string"||!/^[0-9a-f]{64}$/.test(m.sha256))throw Error("World package tensor file is not named safely");
  if(!m.tensors||typeof m.tensors!=="object")throw Error("World package lists no tensors");
  const tensors=/** @type {Record<string,TensorEntry>} */(m.tensors);
  for(const stage of stages)for(const part of ["weight","bias"]){
    const entry=tensors[stage+"."+part];
    if(!entry||!Array.isArray(entry.shape)||!entry.shape.every(n=>Number.isInteger(n)&&n>0)||!Number.isInteger(entry.offset)||entry.offset<0||entry.offset%4)throw Error("World package tensor "+stage+"."+part+" is missing or malformed");
  }
  return {format:worldFormat,trunk:m.trunk,features:m.features,outcomes:m.outcomes,activation:m.activation,tensors,file:m.file,sha256:m.sha256};
}

/** @param {ArrayBuffer} data @param {Record<string,TensorEntry>} tensors @param {string} stage @returns {Linear} */
function linear(data,tensors,stage){
  const w=tensors[stage+".weight"],b=tensors[stage+".bias"];
  if(w.shape.length!==2||b.shape.length!==1||b.shape[0]!==w.shape[0])throw Error("World package stage "+stage+" has mismatched shapes");
  const [rows,columns]=w.shape;
  if(w.offset+rows*columns*4>data.byteLength||b.offset+rows*4>data.byteLength)throw Error("World package stage "+stage+" runs past the tensor file");
  const weight=new Float32Array(data.slice(w.offset,w.offset+rows*columns*4)),bias=new Float32Array(data.slice(b.offset,b.offset+rows*4));
  if(!weight.every(Number.isFinite)||!bias.every(Number.isFinite))throw Error("World package stage "+stage+" holds a value that is not finite");
  return {weight,bias,rows,columns};
}

/** @param {Linear} layer @param {ArrayLike<number>} x @param {(v:number)=>number} [then] */
function apply({weight,bias,rows,columns},x,then){
  const y=new Float32Array(rows);
  for(let r=0;r<rows;r++){
    let sum=bias[r];
    for(let c=0;c<columns;c++)sum+=weight[r*columns+c]*x[c];
    y[r]=then?then(sum):sum;
  }
  return y;
}

/** @param {Reader} read @param {Trunk} trunk @param {number} width */
export async function loadWorldPackage(read,trunk,width){
  const manifest=readWorldManifest(JSON.parse(new TextDecoder().decode(await read("manifest.json"))));
  if(manifest.trunk!==trunk.checkpoint)throw Error("World package was trained on another trunk");
  const data=await read(manifest.file);
  if(await digest(data)!==manifest.sha256)throw Error("World package tensor file does not match its manifest");
  const [situation,hiddenIn,hiddenOut,readout]=stages.map(stage=>linear(data,manifest.tensors,stage));
  const latent=hiddenOut.rows;
  if(situation.columns!==manifest.features.length||situation.rows!==width||hiddenIn.columns!==width||hiddenOut.columns!==hiddenIn.rows||readout.columns!==latent||readout.rows!==manifest.outcomes.length)
    throw Error("World package stages do not chain from "+manifest.features.length+" features through the trunk to "+manifest.outcomes.length+" outcomes");
  const act=activations[/** @type {keyof typeof activations} */(manifest.activation)];
  /** @param {ArrayLike<number>[]} rows */
  async function predict(rows){
    if(!Array.isArray(rows)||!rows.length||rows.length>batchLimit||rows.some(row=>row.length!==situation.columns||!Array.from(row).every(Number.isFinite)))throw Error("Invalid situation batch");
    const {hidden,routes}=await trunk.forward(rows.map(row=>[apply(situation,row)]));
    const latents=hidden.map(h=>apply(hiddenOut,apply(hiddenIn,h,act)));
    const outcomes=latents.map(z=>apply(readout,z));
    if(!outcomes.every(y=>y.every(Number.isFinite)))throw Error("Invalid world model output");
    return {latents,outcomes,routes};
  }
  return {features:manifest.features,outcomes:manifest.outcomes,latent,predict};
}
