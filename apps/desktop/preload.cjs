const {contextBridge,ipcRenderer}=require('electron');
ipcRenderer.on('computer-ended',()=>window.dispatchEvent(new Event('computer-ended')));
contextBridge.exposeInMainWorld('buddyDesktop',{
 ...(process.platform==='darwin' ? {onDictation:callback=>{
   const receive=(_,data)=>callback(data);
   ipcRenderer.on('dictation',receive);
   return ()=>ipcRenderer.removeListener('dictation',receive);
 }} : {}),
 gatewayOrigin:()=>ipcRenderer.invoke('gateway-origin'),
 gateway:(port,token)=>ipcRenderer.invoke('gateway',port,token),
 copyText:text=>ipcRenderer.invoke('copy-text',text),
 theme:value=>ipcRenderer.invoke('theme',value),
 models:(action,id,value)=>ipcRenderer.invoke('models',action,id,value),
 computer:(action,sid,command)=>ipcRenderer.invoke('computer',action,sid,command),
 devices:(action,sid,device)=>ipcRenderer.invoke('devices',action,sid,device),
 open:(sid,revision,path)=>ipcRenderer.invoke('local-open',sid,revision,path),
 browser:sid=>ipcRenderer.invoke('browser',sid),
 settings:target=>ipcRenderer.invoke('settings',target)
});
