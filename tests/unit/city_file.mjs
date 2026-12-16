import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {mergePieces} from "../../scripts/city_layer.js";

const folder=new URL("../../assets/cities/",import.meta.url);
const unpack=slug=>JSON.parse(gunzipSync(readFileSync(new URL(slug+".json.gz",folder))));

export function readCity(slug){
  const base=unpack(slug);
  return Array.isArray(base.pieces)?mergePieces(base,base.pieces.map(unpack)):base;
}
