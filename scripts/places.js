// Local, accent-insensitive gazetteer. Explicit flight directives take priority.
const normalize=s=>s.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"")
  .replace(/[^\p{L}\p{N}]+/gu," ").trim();
const alias=new Map(Object.entries({
  "chicago loop":"chicago","downtown chicago":"chicago",nyc:"new york city", "new york":"new york city", "la":"los angeles", "sf":"san francisco",
  "saint louis":"st louis", kiev:"kyiv", "uk":"united kingdom", usa:"united states"
}));
const NAMESAKE=100000;
const COMPASS=new Set(["north","south","east","west","northern","southern","eastern","western","central","centre","far","upper","lower","middle","northeast","northwest","southeast","southwest","nord","sud","est","ouest"]);
const ORDINARY=new Set(["plateau","lakes","islands","oriental","unity","maritime","lac","mono","sal","bay","delta","littoral","plateaux"]);
const ADMIN=new Set(["province","district","region","governorate"]);
const generic=words=>words.every(word=>COMPASS.has(word)||ORDINARY.has(word));
const compassAdmin=words=>words.length>1&&ADMIN.has(words.at(-1))&&words.slice(0,-1).every(word=>COMPASS.has(word));
const alone=name=>generic(name.split(" "))||compassAdmin(name.split(" "));
const industrial=/^(factory|workshop|warehouse|office|offices|yard|storage|depot|city|suburb|village|town|desert|forest|spider|beach|canyon|valley|river|camp|lake synevyr|ukraine)$/;
export function placeIndex(data){
  const locations=new Map(),nations=new Map(),regionCodes=new Map(),largest=new Map();
  for(const [code,[name,capital]] of Object.entries(data.countries)){
    nations.set(normalize(name),[code,capital]);
  }
  for(const city of data.cities){
    for(const key of new Set([normalize(city[0]),normalize(city[1])])){
      if(!key)continue;
      if(!locations.has(key))locations.set(key,[]);
      locations.get(key).push(city);
    }
    if(!largest.has(city[2])||largest.get(city[2])[3]<city[3])largest.set(city[2],city);
  }
  for(const [code,name] of Object.entries(data.regions)){
    const key=normalize(name);
    if(!regionCodes.has(key))regionCodes.set(key,[]);
    regionCodes.get(key).push(code);
  }
  const label=city=>[city[0],data.regions[city[2]],city[2].split(".")[0]].filter(Boolean).join(", ");
  const demandOf=city=>city[3];
  const clear=rows=>rows.length<2||rows[0][3]>=rows[1][3]*4;
  function placeOf(city,country){
    const [name,,area,population,latitude,id]=city;
    const cc=area.split(".")[0], countryName=data.countries[cc][0];
    return {kind:"city",size:"small",seed:id,label:country?name+", "+countryName:label(city),population:demandOf(city),
      profile:{id,population,latitude,map:data.maps?.[id],continent:data.countries[cc][2],country:cc}};
  }
  function pick(rows,country){
    const choices=[...new Set(rows.map(label))];
    if(!country&&!clear(rows)&&choices.length>1)return {choices:choices.slice(0,5)};
    return placeOf(rows[0],country);
  }
  const regionRows=(key,keep=()=>true)=>(regionCodes.get(key)??[]).filter(keep).map(code=>largest.get(code)).filter(Boolean).sort((a,b)=>b[3]-a[3]);
  const inCountry=suffix=>code=>{
    const cc=code.split(".")[0];
    return [cc.toLowerCase(),normalize(data.countries[cc]?.[0]??"")].includes(alias.get(suffix)??suffix);
  };
  const isCapital=city=>normalize(data.countries[city[2].split(".")[0]]?.[1]??"")===normalize(city[0]);
  function byRegion(text){
    const rows=alone(text)?[]:regionRows(text);
    if(rows.length)return pick(rows);
    const words=text.split(" ");
    for(let n=words.length-1;n>0;n--){
      const within=regionRows(words.slice(0,n).join(" "),inCountry(words.slice(n).join(" ")));
      if(within.length)return pick(within);
    }
    return null;
  }
  function overRegion(key,suffix,matches){
    const town=matches[0];
    if(isCapital(town)||(!suffix&&alone(key)))return null;
    const within=suffix?inCountry(suffix):()=>true;
    const rows=regionRows(key,code=>within(code)&&matches.every(city=>city[2]!==code));
    if(!rows.length||rows[0][3]<=town[3])return null;
    if(rows[0][3]>=town[3]*4&&town[3]<NAMESAKE)return pick(rows);
    return {choices:[...new Set([rows[0],...matches].sort((a,b)=>b[3]-a[3]).map(label))].slice(0,5)};
  }
  function resolve(raw){
    let text=normalize(raw);
    if(/^(stop|resume|hold|go home|home|survey|patrol|inspect|find|search|monitor|move|return|check|look for)\b/.test(text))return null;
    text=text.replace(/^please /,"").replace(/^(?:(?:i want|i would like|i d like)(?: to see| to go to)?|take me to|generate|build|show me|load|render|create|make|visit|fly to|go to|switch to|change (?:the )?(?:world|scene|environment) to) /,"")
      .replace(/^(?:a |an |the )?(?:map of |model of |city of |scene of |world of )?/,"")
      .replace(/ (?:map|world|biome|environment|scene)$/,"");
    if(!text||industrial.test(text))return null;
    text=alias.get(text)??text;
    const country=nations.get(text);
    if(country&&country[1])text=normalize(country[1]);
    const words=text.split(" ");
    let matches=[],key=text,suffix="";
    for(let n=words.length;n>0;n--){
      key=words.slice(0,n).join(" ");
      const rows=locations.get(alias.get(key)??key);
      if(!rows)continue;
      suffix=words.slice(n).join(" ");
      matches=rows.filter(city=>{
        const [cc,state]=city[2].split(".");
        if(country)return cc===country[0];
        if(!suffix)return true;
        const region=normalize(data.regions[city[2]]??"");
        const nation=normalize(data.countries[cc][0]);
        return [cc.toLowerCase(),state.toLowerCase(),region,nation,region+" "+nation,region+" "+cc.toLowerCase()].includes(alias.get(suffix)??suffix);
      });
      if(matches.length)break;
    }
    if(!matches.length)return country?null:byRegion(text);
    return (country?null:overRegion(key,suffix,matches))??pick(matches,country);
  }
  function population(names,latitude){
    const rows=names.map(normalize).flatMap(key=>locations.get(alias.get(key)??key)??[])
      .filter(city=>Math.abs(city[4]-latitude)<=3).sort((a,b)=>b[3]-a[3]);
    return rows.length?demandOf(rows[0]):null;
  }
  return Object.assign(resolve,{population});
}
