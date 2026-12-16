import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";

const scripts=fileURLToPath(new URL("../../scripts/",import.meta.url));
const importLine=/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']/g;

function localImports(file){
  const source=readFileSync(path.join(scripts,file),"utf8");
  const found=new Set();
  for(const match of source.matchAll(importLine)){
    const target=match[1]??match[2];
    const name=target.startsWith("./")?target.slice(2):target.startsWith("/")?target.slice(1):null;
    if(name&&!name.includes("/")&&name.endsWith(".js"))found.add(name);
  }
  return [...found];
}

function cycles(graph){
  const state=new Map(),found=[];
  function visit(node,trail){
    if(state.get(node)==="done")return;
    if(state.get(node)==="open"){found.push([...trail.slice(trail.indexOf(node)),node].join(" → "));return;}
    state.set(node,"open");
    for(const next of graph.get(node)??[])visit(next,[...trail,node]);
    state.set(node,"done");
  }
  for(const node of graph.keys())visit(node,[]);
  return found;
}

test("the import graph of scripts/*.js has no cycles",()=>{
  const files=readdirSync(scripts).filter(file=>file.endsWith(".js"));
  const graph=new Map(files.map(file=>[file,localImports(file).filter(name=>files.includes(name))]));
  assert.ok(graph.get("drone.js").includes("flight.js"),"the import reader missed drone.js → flight.js");
  assert.deepEqual(cycles(graph),[]);
});
