import test from "node:test";
import assert from "node:assert/strict";
import {renderScore,sampleRate} from "../../scripts/lofi_score.js";

test("Lake Street loops on a bar line and keeps headroom across the stereo mix",()=>{
  const {left,right}=renderScore();
  const bar=4*60/75*sampleRate;
  const intro=renderScore(true);
  assert.equal(intro.left.length,2*bar);
  for(const [start,full] of [[intro.left,left],[intro.right,right]]){
    assert.ok(Math.abs(start.at(-1)-full[2*bar])<.015,"click at piano handoff");
  }
  assert.equal(left.length,bar*40);
  assert.equal(right.length,left.length);
  let width=0;
  for(const channel of [left,right]){
    assert.ok(Math.abs(channel[0]-channel.at(-1))<.01,"click at loop seam");
    for(let start=0;start<channel.length;start+=bar){
      let power=0,peak=0;
      for(let i=start;i<start+bar;i++){
        power+=channel[i]**2;
        peak=Math.max(peak,Math.abs(channel[i]));
        width+=(left[i]-right[i])**2;
      }
      const rms=Math.sqrt(power/bar);
      assert.ok(rms>.03&&rms<.25,"silent or loud bar "+start/bar);
      assert.ok(peak<.85,"peak too close to full scale");
    }
  }
  assert.ok(Math.sqrt(width/(2*left.length))>.01,"mix collapsed to mono");
});
