// @ts-check
import {loadMiniMac,brainReader} from "./minimac_web.js";
import {serveModel} from "./model_service.js";

const serve=serveModel({read:brainReader((url,options)=>fetch(url,options)),load:loadMiniMac,post:message=>self.postMessage(message)});
self.onmessage=({data})=>{serve(data);};
