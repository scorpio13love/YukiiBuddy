import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {isolatedNode,isolatedNodeAvailable} from '../../builtin-tools/src/isolated-node.ts';
import {ToolError} from '../../harness/src/index.ts';
import {readBundle,type LocalService} from './config.ts';

export const stdioAvailable=isolatedNodeAvailable;

export function localTransport(service:LocalService){
 if(!stdioAvailable())throw new ToolError('MCP_SANDBOX_UNAVAILABLE');
 const {bytes,digest}=readBundle(service.entry);
 if(digest!==service.digest)throw new ToolError('MCP_CONNECTION_REVOKED');
 const {options,cleanup}=isolatedNode(bytes,service.entry.endsWith('.cjs'));
 try{
  const transport=new StdioClientTransport({...options,stderr:'ignore',maxBufferSize:1024*1024});
  return {transport,cleanup};
 }catch(e){cleanup();throw e;}
}
