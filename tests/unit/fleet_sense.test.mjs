import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";

const recordedWith="203af7dee201cb7fbda3021301d87a9124ceec6fd7ed3b08f2d972725d750652";

test("the page senses with rover_sense.js exactly as the motion-02-simulator rows were recorded with it, byte for byte",()=>{
  const file=readFileSync(new URL("../../scripts/rover_sense.js",import.meta.url));
  assert.equal(createHash("sha256").update(file).digest("hex"),recordedWith);
});
