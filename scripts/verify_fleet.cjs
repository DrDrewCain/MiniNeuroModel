// Requires locally installed Playwright and Chrome. Uses only the loopback simulator.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const {chromium} = require("playwright");
const origin = "http://127.0.0.1:"+(process.env.PORT||"7466")+"/";

async function verify(page, out) {
  const errors = [];
  page.on("pageerror", e=>errors.push(e.message));
  await page.route("**/*", route=>route.request().url().startsWith(origin)?route.continue():route.abort());
  await page.goto(origin);
  const events = async ()=>JSON.parse(await page.locator("#flightLog").textContent());
  const send = async text=>{
    await page.fill("#instruction",text);
    await page.press("#instruction","Enter");
  };
  const wait = async (event,count)=>page.waitForFunction(({event,count})=>{
    const records=JSON.parse(document.querySelector("#flightLog").textContent||"[]");
    return records.filter(r=>r.event===event).length>=count;
  },{event,count},{timeout:60000});
  const status = async text=>page.getByRole("status").filter({hasText:text}).waitFor({timeout:60000});
  const screenshot = async name=>page.screenshot({path:path.join(out,name+".png")});
  // Two new sessions should need no input. A link with an explicit seed
  // remains available for the repeatable camera and rover assertions below.
  await wait("assignment",1);
  const initial=(await events())[0];
  assert.ok(["camp","coast","canyon","synevyr"].includes(initial.kind));
  assert.equal(initial.objective,"Survey");
  await status("Surveying");
  assert.equal(await page.inputValue("#instruction"),"");
  assert.deepEqual(await page.locator("nav button").allTextContents(),["Flight","Flight Record","Diagnostics","Observatory"]);
  await page.click("nav button[data-view=observatory]");
  await page.locator("#observatory .obs-row").first().waitFor({timeout:30000});
  const listed=await page.locator("#observatory .obs-row b").allTextContents();
  const fleet=(await page.locator("#flightLabels > *").allTextContents()).map(text=>text.trim().split(/\s+/)[0]);
  assert.ok(fleet.length>0,"no drone tags on the page");
  assert.deepEqual([...listed].sort(),[...fleet].sort(),"the Observatory does not list every vehicle");
  await page.click("nav button[data-view=flight]");
  assert.equal(await page.locator("select").count(),0);
  for(const id of ["diagnostics","record","map","inset"])assert.equal(await page.isVisible("#"+id),false);
  await wait("assignment",2);
  assert.equal((await events()).filter(r=>r.event==="scan").length,6);
  await screenshot("autonomous");
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await wait("assignment",1);
  assert.notEqual((await events())[0].seed,initial.seed);
  await page.waitForFunction(()=>window.lab?.frameTimes.length>4);
  await screenshot("autonomous-mobile");
  await page.click("#halt");
  await status("Stopped");
  await page.click("#halt");
  await status("Surveying");
  await wait("resumed",1);
  await page.setViewportSize({width:1360,height:800});
  await page.goto(origin+"?kind=valley&size=small&siteSeed=11&look=1&rate=4");
  await wait("assignment",1);
  assert.equal(await page.locator("#flightLabels button").count(),6);
  await status("Surveying");
  await wait("assignment",2);
  const labels=(await events()).filter(r=>r.event==="scan").map(r=>r.observed);
  assert.deepEqual(labels.sort((a,b)=>a-b),[45,90,114,135,153,198]);
  await send("find the red parcel");
  await wait("confirmed",2);
  const [second,first]=(await events()).filter(r=>r.event==="confirmed");
  assert.equal(first.id,45);
  assert.equal(second.drone,first.drone);
  assert.deepEqual(first.xyz,second.xyz);
  assert.ok(second.pass>first.pass);
  await screenshot("fleet-overview");
  await page.click('[data-view="record"]');
  await page.click("#raw");
  assert.ok(await page.isVisible("#flightLog"));
  await page.click('[data-view="diagnostics"]');
  assert.ok(await page.isVisible("#map"));
  await page.keyboard.press("Escape");
  await page.keyboard.press("f");
  await page.waitForFunction(()=>window.lab.camMode==="orbit");
  await screenshot("fleet-inspection");
  await page.click("#fleetView");
  await send("patrol the river");
  await status("On station");
  await page.click("#halt");
  await status("Stopped");
  await send("go home");
  await status("Fleet home");
  const history=(await events()).reverse();
  assert.equal(history.filter(r=>r.event==="rejected").length,0);
  assert.deepEqual(history.at(-1).xyz,[0,2.3,7]);
  for(const [kind,description] of [
    ["spider","I want a spider biome"],["fields","I want a Ukraine battlefield"],
    ["coast","Build a beach world"],["canyon","Create a canyon"],["camp","Build a forest camp"],
    ["synevyr","Show me Lake Synevyr"],["city","Chicago"],["racking","Create a warehouse"],
    ["workshop","Factory"]
  ]){
    await send(description);
    await page.waitForFunction(kind=>window.lab.site?.kind===kind&&document.querySelector("#notice").hidden,kind,{timeout:30000});
    await status("Surveying");
    assert.equal(await page.locator("#flightLabels button").count(),6);
    assert.equal(await page.isVisible("#credit"),kind==="synevyr"||kind==="city");
    await page.waitForFunction(()=>window.lab.inventory.some(item=>item.materials.length>0));
    if(!["racking","workshop"].includes(kind)){
      assert.ok(await page.evaluate(()=>window.lab.inventory.every(item=>item.materials.length)));
      await page.waitForFunction(kind=>{
        const records=JSON.parse(document.querySelector("#flightLog").textContent);
        return records.filter(r=>r.kind===kind&&r.seed===window.lab.site.seed&&r.event==="scan").length>=6;
      },kind,{timeout:60000});
      const history=await events();
      const scans=history.filter(r=>r.kind===kind&&r.event==="scan").slice(0,6);
      assert.deepEqual(scans.map(r=>r.observed).sort((a,b)=>a-b),[45,90,114,135,153,198]);
      assert.ok(scans.every(r=>r.support?.materials?.length));
    }
    if(kind==="city"){
      await page.keyboard.press("Home");
      await page.waitForFunction(()=>lab.camMode==="overview"&&lab.camera.position.y>300);
      const {near,far}=await page.evaluate(()=>({near:lab.camera.near,far:lab.camera.far}));
      // At city scale, the depth buffer needs to distinguish 2 cm roof layers.
      assert.ok(360**2*(1/near-1/far)/2**24<.001);
      await page.mouse.move(670,400);
      await page.mouse.down();
      await page.mouse.move(670,355,{steps:5});
      await page.mouse.up();
      await page.waitForFunction(()=>lab.camMode==="orbit");
      const before=await page.evaluate(()=>lab.camera.position.z);
      await page.keyboard.down("w");
      await page.waitForFunction(z=>Math.abs(lab.camera.position.z-z)>1,before);
      await page.keyboard.up("w");
      assert.ok(await page.evaluate(()=>lab.camera.near>1));
      await screenshot("city-pan");
      await page.click("#fleetView");
    }
    if(kind==="canyon"){
      await page.keyboard.press("Home");
      await page.waitForFunction(()=>lab.camMode==="overview");
      await screenshot("canyon-overview");
      await page.click("#fleetView");
    }
    await screenshot(kind);
    console.log(kind,"surveyed",await page.evaluate(()=>window.lab.inventory.filter(r=>r.materials.length).length),"tagged");
  }
  await send("Springfield");
  await page.locator("#notice button").filter({hasText:"Illinois"}).click();
  await page.waitForFunction(()=>window.lab.site?.place==="Springfield, Illinois, US"&&document.querySelector("#notice").hidden&&!document.querySelector("#instruction").disabled);
  await send("unknown location xyzzy");
  await page.locator("#notice").filter({hasText:"couldn’t match"}).waitFor();
  await status("Surveying");
  assert.equal(await page.locator("#halt").textContent(),"Stop");
  await page.goto(origin+"?vehicle=rover&kind=racking&size=x9&siteSeed=11&look=1&rate=4");
  await page.waitForFunction(()=>document.querySelector("#title").textContent.includes("racking"));
  await page.click("#drive");
  await status("Centered on dock");
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(out,"fleet-verification.json"),JSON.stringify(history,null,2)+"\n");
  console.log(JSON.stringify({labels,first,second,home:history.at(-1),rover:await page.locator("#mission").innerText()}));
}

async function main(){
  const out=process.argv[2];
  if(!out)throw Error("Provide a local directory for the report and screenshots");
  await fs.mkdir(out,{recursive:true});
  const browser=await chromium.launch({channel:"chrome",headless:true,args:["--enable-unsafe-swiftshader"]});
  try{
    const page=await browser.newPage({viewport:{width:1360,height:800}});
    await verify(page,out);
  }finally{await browser.close();}
}

main().catch(error=>{console.error(error);process.exitCode=1;});
