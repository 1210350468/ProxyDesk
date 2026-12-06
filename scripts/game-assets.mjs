import path from 'node:path';
import { createGameAssets } from '../src/game-assets.js';
const queue=createGameAssets(path.join(process.env.APPDATA,'proxydesk','game-assets'));
const [action,...args]=process.argv.slice(2);
const methods={
  create:()=>queue.create({name:args[0],prompt:args[1]}),
  list:()=>queue.list(),
  submit:()=>queue.submit(args[0]),
  adopt:()=>queue.adopt(args[0],args[1]),
  refresh:()=>queue.refresh(args[0]),
  download:()=>queue.download(args[0]),
  collect:()=>queue.collectDownload(args[0]),
  import:()=>queue.importDownload(args[0],args[1])
};
if(!Object.hasOwn(methods,action))throw new Error('用法：game-assets.mjs create|list|submit|adopt|refresh|download|collect|import');
console.log(JSON.stringify(await methods[action](),null,2));
