import {existsSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
export const isolatedNodeAvailable=()=>process.platform==='darwin'&&existsSync('/usr/bin/sandbox-exec');

export function isolatedNode(bytes:Buffer,cjs=false){
 if(!isolatedNodeAvailable())throw Error('SANDBOX_UNAVAILABLE');
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'buddy-node-'));
 try{
  const file=join(dir,cjs?'server.cjs':'server.mjs');
  writeFileSync(file,bytes,{mode:0o400,flag:'wx'});
  const node=realpathSync(process.execPath);
  // Node resolves its executable and entry through their parent directories.
  const parents=new Set<string>();
  for(let path of [node,dir])while(path!=='/'){path=dirname(path);parents.add(path);}
  const profile=`(version 1)
(deny default)
(allow process-exec (literal ${JSON.stringify(node)}))
(allow sysctl-read)
(allow file-read-metadata ${[...parents].map(p=>'(literal '+JSON.stringify(p)+')').join(' ')})
(allow file-read* (literal "/") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
 (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share")
 (literal ${JSON.stringify(node)}) (subpath ${JSON.stringify(dir)}))
(allow file-map-executable (subpath "/System") (subpath "/usr/lib") (literal ${JSON.stringify(node)}))
(deny network*)
(deny process-fork)
(deny process-info*)
`;
  const options={
   command:'/usr/bin/sandbox-exec',args:['-p',profile,node,'--no-addons','--max-old-space-size=128',file],cwd:dir,
   env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,USER:'mcp',LOGNAME:'mcp',SHELL:'/usr/bin/false',TERM:'dumb'},
  };
  return {options,cleanup:()=>rmSync(dir,{recursive:true,force:true})};
 }catch(e){rmSync(dir,{recursive:true,force:true});throw e;}
}
