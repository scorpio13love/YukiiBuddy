import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

export async function bundle() {
  const result = await build({
    entryPoints:[fileURLToPath(new URL('./src/controller.ts',import.meta.url))],
    bundle:true, write:false, minify:true, format:'esm', target:'es2022',
    define:{'process.env.NODE_ENV':'"production"'}
  });
  return result.outputFiles[0].contents;
}
