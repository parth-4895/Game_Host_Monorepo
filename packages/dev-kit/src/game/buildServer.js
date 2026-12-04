import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

// Shared by release bundling and local development. Never run developer build scripts.
export async function buildServer({gameDir,outDir}) {
  const options={entryPoints:[path.join(gameDir,'server/index.js')],bundle:true,platform:'neutral',target:'es2022',metafile:true,write:false};
  const esm=await build({...options,format:'esm'});
  const context=await build({...options,format:'iife',globalName:'ConsoleGame'});
  for(const result of [esm,context])if(Object.values(result.metafile.outputs).some(o=>o.imports.length))throw new Error('Server bundle must be self-contained, without dynamic or external imports');
  await fs.mkdir(outDir,{recursive:true});
  await fs.writeFile(path.join(outDir,'index.js'),esm.outputFiles[0].contents);
  await fs.writeFile(path.join(outDir,'context.js'),context.outputFiles[0].contents);
}
