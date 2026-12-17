const $=id=>document.getElementById(id);

export function viewNear(clearance,verticalFov,aspect){
  const slope=Math.tan(verticalFov*Math.PI/360);
  const corner=Math.hypot(1,slope,aspect*slope);
  return Math.max(.05,.65*clearance/corner);
}

export function showView(name){
  for(const b of document.querySelectorAll("[data-view]")){
    b.setAttribute("aria-pressed",String(name===b.dataset.view));
  }
  $("record").hidden=name!=="record";
  $("diagnostics").hidden=name!=="diagnostics";
  $("observatory").hidden=name!=="observatory";
  $("inspection").hidden=true;
}

export function setupViews(){
  for(const button of document.querySelectorAll("[data-view]")){
    button.onclick=()=>showView(button.dataset.view);
  }
  $("dismiss").onclick=()=>{$("inspection").hidden=true;};
  $("raw").onclick=()=>{
    const json=$("flightLog").hidden;
    $("flightLog").hidden=!json;
    $("events").hidden=json;
    $("raw").setAttribute("aria-pressed",String(json));
    $("raw").textContent=json?"Timeline":"JSON";
  };
}

const afterVisit={
  survey:()=>", back to survey",
  search:row=>", back to the search for the "+row.place,
  home:()=>", heading home with the fleet",
  place:row=>", rejoining the fleet at "+row.place,
  hold:()=>", holding with the fleet"
};

export function describeEvent(row){
  const d="D"+row.drone,who=row.vehicle??d;
  switch(row.event){
    case "ready":return row.place+" · "+row.fleet+" drones";
    case "assignment":return row.objective+" · Pass "+row.pass;
    case "hold":return "Holding position";
    case "scan":return d+" · "+(row.observed?"Read label "+row.observed:"No readable label");
    case "lost":return d+" · Lost label "+row.expected;
    case "confirmed":return d+" · Confirmed "+row.command;
    case "arrived":return "Arrived · "+row.command;
    case "unrecognized":case "rejected":return row.message;
    case "queued":return "Queued · "+row.command;
    case "command":return "Order · "+row.command;
    case "resumed":return "Resumed · "+row.command;
    case "redirect":return "Changing course · "+row.command;
    case "route":return "Course set · "+row.command;
    case "charge":return d+" at "+row.charge+"%, heading to charge"+(row.queued?", waiting beside full charger "+row.charger:"")+(row.covering?"; D"+row.covering+" covering":"");
    case "bay":return d+" at "+row.charge+"%, a bay is free at "+row.charger+", landing";
    case "charged":return d+" charged to "+row.charge+"%"+(row.waiting?", waiting at the charger with "+row.waiting+" until the wind allows":", back to work");
    case "dispatch":return (row.vehicle??d)+" sent · "+row.command+(row.passed?.length?" · "+row.passed[0]:"");
    case "order":return "New order · "+(row.tier==="standard"?"standard · ":"")+row.command+" from "+row.from;
    case "pickup":return who+" collected · "+row.command+" from "+row.from;
    case "delivered":return who+" delivered · "+row.command+" in "+Math.round(row.seconds)+" s, "+Math.round(row.distance)+" m, "+row.energy.toFixed(1)+"% charge";
    case "failed":return who+" could not finish · "+row.command+" · "+row.reason;
    case "waiting":return row.command+" waits · "+row.message;
    case "retrying":return (row.drone?d+" has no safe route there yet":"No safe route for that change yet")+", trying again · "+row.message;
    case "released":return (row.vehicle?row.reason:row.reason?d+" "+row.reason:d+" had not reached the pickup after "+Math.round(row.waited)+" s")+" · "+row.command+" offered to another machine";
    case "finished":return d+" done at "+row.command+(afterVisit[row.then]?.(row)??"");
    case "cancelled":return "Called off · "+row.command+" · "+row.reason;
    case "superseded":return "Replaced · "+row.command+" by "+row.by+(row.drone?" · "+d+" freed":"");
    default:return row.event;
  }
}

export function showEvent(row,records){
  const li=document.createElement("li"),time=document.createElement("time");
  time.dateTime=row.time;
  time.textContent=new Date(row.time).toTimeString().slice(0,8);
  li.append(time,document.createTextNode(describeEvent(row)));
  const list=$("events");
  list.prepend(li);
  if(list.children.length>120)list.lastElementChild.remove();
  $("flightLog").textContent=JSON.stringify(records,null,2);
}

export function badges(element,values){
  element.replaceChildren(...values.map(value=>{
    const tag=document.createElement("span");
    tag.textContent=value;
    return tag;
  }));
}

export function inventorySummary(items){
  const counts=new Map();
  for(const item of items)for(const tag of item.materials)counts.set(tag,(counts.get(tag)??0)+1);
  const ordered=[...counts].sort((a,b)=>b[1]-a[1]);
  badges($("inventory"),ordered.map(([label,n])=>label+" · "+n));
}
