import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";

export const manifest=JSON.parse(readFileSync(new URL("../../assets/models/manifest.json",import.meta.url)));
export const roverSource=JSON.parse(readFileSync(new URL("../../assets/models/delivery_rover.json",import.meta.url))).source;
export const chicago=JSON.parse(gunzipSync(readFileSync(new URL("../../assets/cities/chicago-downtown.json.gz",import.meta.url))));
export const chicagoPlace={lat:41.88,lon:-87.63};
