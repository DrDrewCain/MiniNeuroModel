// @ts-check
import {serveLearner,indexedStore} from "./learner_service.js";

const serve=serveLearner({post:message=>self.postMessage(message),store:indexedStore(self.indexedDB)});
self.onmessage=({data})=>{serve(data);};
