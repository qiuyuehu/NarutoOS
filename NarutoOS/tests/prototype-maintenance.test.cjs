const {attachTaskQueue,loadTaskQueue,loadHostModule:hostModule}=require('./helpers/host-task-queue.cjs');
const TaskQueue=loadTaskQueue();
const i18n=require('./helpers/i18n.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
const {createHostToolbar}=hostModule('host-toolbar');
const {createShutdown}=hostModule('shutdown');
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
function hostFixture(confirmExit=()=>undefined){
 const wc={},calls=[];let fail=true;
 const ctx={loginPages:new Map(),win:{webContents:wc,isDestroyed:()=>false},fixture:true,currentTab:true,
  get shutting(){return ctx.hostShutdown.stopping},
  tasks:new Map([['q',{status:'queued'}]]),queue:[{}],recoveryQueue:['x'],
  core:async command=>calls.push(command),paint(){},report(){}};
 const queue=attachTaskQueue(ctx,TaskQueue);
 ctx.hostShutdown=createShutdown({
  confirmExit,
  poll() {},
  stopPolling:()=>calls.push('stop-poll'),
  async prepareExit(){
   queue.cancelAll();
   calls.push('close','destroy');await queue.idle;
  },
  async saveSessions(){calls.push('flush');if(fail)throw Error('synthetic write failure')},
  acknowledgeExit:()=>ctx.core('host.closed'),
  exit:()=>calls.push('exit'),
  paint:ctx.paint,
  showSaveFailure:ctx.report,
  sendUpdateHandoff:async state=>calls.push(state),
 });
 ctx.handler=createHostToolbar(ctx).handler;
 return {ctx,calls,shutdown:ctx.hostShutdown,event:{sender:wc},recover:()=>{fail=false}};
}
test('failed exit stays quiescent, rejects game commands and retries only saving',async()=>{
 const f=hostFixture();await f.shutdown.shutdown();
 assert.equal(f.shutdown.state,'save-failed');assert.equal(f.shutdown.stopping,true);
 assert.equal(f.ctx.queue.length,0);assert.equal(f.ctx.tasks.get('q').status,'cancelled');
 assert.equal(f.calls.includes('host.closed'),false);assert.equal(f.calls.includes('exit'),false);
 await f.ctx.handler(f.event,{type:'mute'});f.recover();
 await f.ctx.handler(f.event,{type:'retry-exit'});
 assert.equal(f.shutdown.state,'closed');
 assert.deepEqual(f.calls,['close','destroy','flush','flush','stop-poll','host.closed','exit']);
});
test('repeated exit while confirmation is open shares one attempt and cancel restores service',async()=>{
 const gate=defer();let dialogs=0;
 const f=hostFixture(()=>{dialogs++;return gate.promise});
 const a=f.shutdown.shutdown(),b=f.shutdown.shutdown();
 assert.equal(a,b);assert.equal(dialogs,1);gate.resolve(false);await a;
 assert.equal(f.shutdown.state,'running');assert.equal(f.shutdown.stopping,false);
 assert.equal(f.calls.includes('close'),false);assert.equal(f.calls.includes('stop-poll'),false);
});
