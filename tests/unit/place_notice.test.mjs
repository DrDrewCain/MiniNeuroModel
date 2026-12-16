import test from "node:test";
import assert from "node:assert/strict";
import {unmappedNotice} from "../../scripts/city_scene.js";

test("a place we cannot map is named back in plain words with what was drawn instead",()=>{
  assert.equal(unmappedNotice("xyzzy qwerty"),"No map for “xyzzy qwerty”, so this is a generated site. Try a city such as Chicago or Tokyo, or a coast, canyon or forest camp.");
});

test("markup in the place stays literal text for textContent and long or blank text is tidied",()=>{
  assert.ok(unmappedNotice('<img src=x onerror="go()">').includes('“<img src=x onerror="go()">”'));
  const long=unmappedNotice("a ".repeat(200));
  assert.ok(/“(?:a ){29}a…”/.test(long),long);
  assert.equal(unmappedNotice("  \n "),"This is a generated site. Try a city such as Chicago or Tokyo, or a coast, canyon or forest camp.");
  assert.equal(unmappedNotice(null),unmappedNotice(""));
});
