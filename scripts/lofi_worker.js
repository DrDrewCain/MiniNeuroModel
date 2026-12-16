// @ts-check
import {renderScore} from "./lofi_score.js";

for(const opening of [true,false]){
  const song=renderScore(opening);
  self.postMessage(song,{transfer:[song.left.buffer,song.right.buffer]});
}
