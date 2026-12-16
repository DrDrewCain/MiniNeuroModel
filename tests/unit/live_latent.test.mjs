import test from "node:test";
import assert from "node:assert/strict";
import {createLearner,lossOf,learn,multiplies,randomBatch} from "../../scripts/live_latent.js";

const small={frame:6,context:2,width:8,latent:4,readout:5,directions:5,horizons:[1,2,3],decode:0.3,weight:0.4,outputs:2};

function parameters(learner){
  return Object.entries(learner.parts).flatMap(([part,layers])=>layers.flatMap((layer,i)=>[[part,i,"w",layer.w],[part,i,"b",layer.b]]));
}

test("every gradient of the watching loss matches a finite difference",()=>{
  const learner=createLearner(small,7),batch=randomBatch(small,3,11);
  const {grads}=lossOf(learner,batch);
  for(const [part,i,kind,values] of parameters(learner)){
    if(part==="readout")continue;
    for(const k of [0,Math.floor(values.length/2),values.length-1]){
      const keep=values[k],h=1e-5;
      values[k]=keep+h;const up=lossOf(learner,batch).watch;
      values[k]=keep-h;const down=lossOf(learner,batch).watch;
      values[k]=keep;
      const found=grads[part][i][kind][k],expected=(up-down)/(2*h);
      assert.ok(Math.abs(found-expected)<=1e-6+1e-4*Math.abs(expected),`${part} ${i} ${kind}[${k}]: ${found} against ${expected}`);
    }
  }
});

test("the readout learns from a stopped latent and moves no weight of the encoder",()=>{
  const learner=createLearner(small,7),batch=randomBatch(small,3,11);
  const {grads}=lossOf(learner,batch);
  for(const layer of learner.parts.readout){
    const keep=layer.w[0],h=1e-5;
    layer.w[0]=keep+h;const up=lossOf(learner,batch).read;
    layer.w[0]=keep-h;const down=lossOf(learner,batch).read;
    layer.w[0]=keep;
    assert.ok(Math.abs(grads.readout[learner.parts.readout.indexOf(layer)].w[0]-(up-down)/(2*h))<1e-6);
  }
  const before=learner.parts.encoder.map(layer=>layer.w.slice());
  learn({...learner,frozen:new Set(["encoder","predictor","decoder"])},batch,1e-2);
  learner.parts.encoder.forEach((layer,i)=>assert.deepEqual(layer.w,before[i]));
});

test("repeated steps on one batch bring the whole loss down",()=>{
  const learner=createLearner(small,3),batch=randomBatch(small,8,5);
  const first=lossOf(learner,batch);
  for(let i=0;i<200;i++)learn(learner,batch,3e-3);
  const last=lossOf(learner,batch);
  assert.ok(last.watch<first.watch*0.8,`watch ${first.watch} then ${last.watch}`);
  assert.ok(last.read<first.read*0.8,`read ${first.read} then ${last.read}`);
});

test("the multiply count follows the layer sizes",()=>{
  const plain={...small,decode:0};
  const encoder=12*8+8*8+8*4,predictor=5*8+8*8+8*4,readout=4*5+5*2,directions=4*5;
  const forward=encoder*(1+3)+predictor*3+readout+directions;
  assert.equal(multiplies(plain,1).forward,forward);
  assert.equal(multiplies(plain,4).forward,4*forward);
});
