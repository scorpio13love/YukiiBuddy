const {fork}=require('node:child_process');
const {join}=require('node:path');

// Keep a single lease owner in Electron. Never pass provider or service credentials.
function launchControlNode({root,env,device,app}){
  const child=fork(join(root,'apps/execution-node/main.ts'),['--computer'],{
    execPath:app.isPackaged?join(process.resourcesPath,'node'):process.env.BUDDY_NODE,
    execArgv:[],stdio:['ignore','ignore','inherit','ipc'],
    env:{HOME:process.env.HOME,PATH:process.env.PATH,NODE_EXTRA_CA_CERTS:process.env.NODE_EXTRA_CA_CERTS,
      YUKII_NODE_PROFILE:process.env.YUKII_NODE_PROFILE,YUKII_NODE_READ_ROOT:process.env.YUKII_NODE_READ_ROOT,
      YUKII_DEVICE_BINARY:env.YUKII_DEVICE_BINARY,YUKII_DEVICE_LEASE:env.YUKII_DEVICE_LEASE}
  });
  let active;
  function send(msg){
    if(child.connected)child.send(msg,()=>{});
  }
  function release(){
    if(active)device({type:'device-end',command:active});
    active=undefined;
  }
  child.on('message',async msg=>{
    const command=msg?.command;
    if(msg?.type==='node-arm'){
      if(active||!child.connected)return send({type:'node-confirm',command,accepted:false});
      active=command;
      let accepted=false;
      try{accepted=(await device({type:'node-arm',command}))===true;}catch{release();}
      if(active===command&&!accepted)release();
      send({type:'node-confirm',command,accepted});
    }else if(active&&command===active){
      if(msg.type==='device-end')release();
      if(msg.type==='device-guide')device(msg);
    }
  });
  child.once('disconnect',release);
  child.once('exit',release);
  child.once('error',release);
  app.once('before-quit',()=>{release();if(child.connected)child.disconnect();});
  return msg=>{
    if(!active||active!==msg.command)return false;
    if(msg.action==='device-stop'){
      send({type:'device-stop',command:active});
      active=undefined;
    }
    return true;
  };
}
module.exports={launchControlNode};
