const {attachTaskQueue,loadTaskQueue,loadHostModule:hostModule}=require('./helpers/host-task-queue.cjs');
const TaskQueue=loadTaskQueue();
const i18n=require('./helpers/i18n.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {createHostToolbar}=hostModule('host-toolbar');
const {createShutdown}=hostModule('shutdown');
const {PasswordSave}=hostModule('password-save');
const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
function hostFixture(confirmExit=()=>undefined){
 const wc={},calls=[];let fail=true;
 const ctx={loginPages:new Map(),win:{webContents:wc,isDestroyed:()=>false},fixture:true,currentTab:true,
  get shutting(){return ctx.hostShutdown.stopping},
  tasks:new Map([['q',{status:'queued'}]]),queue:[{}],recoveryQueue:['x'],
  core:async command=>calls.push(command),paint(){},report(){}};
 const queue=attachTaskQueue(ctx,TaskQueue);
 ctx.passwordSave=new PasswordSave({
  core:(...args)=>ctx.core(...args),isCurrent:()=>ctx.currentTab,
  paint:ctx.paint,report:(...args)=>ctx.report(...args)
 });
 ctx.hostShutdown=createShutdown({
  confirmExit,
  poll() {},
  stopPolling:()=>calls.push('stop-poll'),
  async prepareExit(){
   queue.cancelAll();ctx.passwordSave.dismiss();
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
function passwordFixture() {
 const f=hostFixture(),writes=[],reports=[];
 const expected={id:'test-record',version:'test-version',binding:'test-proof'};
 const input={operationId:'op',tabId:'page',origin:'https://naruto.oasgames.com',username:'synthetic',password:'synthetic-only'};
 const api={...f,writes,reports,expected,
  submit:(username=input.username)=>f.ctx.passwordSave.submit({...input,username}),
  save:()=>f.ctx.handler(f.event,{type:'save'}),
  dismiss:()=>f.ctx.handler(f.event,{type:'dismiss'}),
  async stage(){return {status:'saved'}},
  async offer(){return {needed:true,update:true,expected}},
 };
 f.ctx.report=message=>reports.push(i18n.messageCode(message));
 f.ctx.core=async(command,payload)=>{
  if(command==='credentials.needsSave')return api.offer(payload);
  assert.equal(command,'credentials.stageSave');
  writes.push(payload);
  return api.stage(payload);
 };
 return api;
}

test('the game prompt is hidden until the save check returns, and forwards the original proof',async()=>{
 const f=passwordFixture(),gate=defer();
 f.offer=()=>gate.promise;
 const check=f.submit();
 await f.save();
 assert.equal(f.ctx.passwordSave.prompt,undefined);
 assert.equal(f.writes.length,0);
 gate.resolve({needed:true,update:true,expected:f.expected});await check;
 assert.equal(f.ctx.passwordSave.prompt.update,true);
 await f.save();
 assert.equal(f.writes.length,1);
 assert.deepEqual(f.writes[0].expected,f.expected);
 assert.deepEqual(f.reports,['ui.password_saved']);
});
test('a dropped reply retains the proof and an unchanged retry completes without duplicate clicks',async()=>{
 const f=passwordFixture(),gate=defer();
 await f.submit();
 f.stage=()=>gate.promise;
 const save=f.save();await f.save();
 assert.equal(f.writes.length,1);
 gate.reject(Error('synthetic disconnect'));await save;
 assert.equal(f.ctx.passwordSave.prompt.saveFailed,true);
 f.stage=async()=>({status:'unchanged'});
 await f.save();
 assert.equal(f.writes.length,2);
 assert.deepEqual(f.writes[0],f.writes[1]);
 assert.equal(f.ctx.passwordSave.prompt,undefined);
 assert.deepEqual(f.reports,['ui.password_not_saved_retry_or_skip_for','ui.password_saved']);
});
test('a stale or unexpected save reply invalidates the old prompt without reporting success',async()=>{
 for(const status of ['stale','confirm-update',undefined]){
  const f=passwordFixture();f.stage=async()=>({status});
  await f.submit();await f.save();await f.save();
  assert.equal(f.writes.length,1);
  assert.equal(f.ctx.passwordSave.prompt,undefined);
  assert.deepEqual(f.reports,['ui.password_save_conflict']);
 }
});
test('old password completion cannot clear or resurrect another request',async()=>{
 for(const succeeds of [true,false]){
  const f=passwordFixture(),gate=defer();await f.submit();f.stage=()=>gate.promise;
  const save=f.save();await f.submit('next');
  succeeds?gate.resolve({status:'saved'}):gate.reject(Error('synthetic disconnect'));await save;
  assert.equal(f.ctx.passwordSave.prompt.username,'next');
  assert.deepEqual(f.reports,[]);
 }
 const f=passwordFixture(),gate=defer();await f.submit();f.stage=()=>gate.promise;
 const save=f.save();await f.dismiss();gate.reject(Error('synthetic disconnect'));await save;
 assert.equal(f.ctx.passwordSave.prompt,undefined);
 assert.deepEqual(f.reports,[]);
});
test('expired, dismissed and changed-page prompts cannot send a save request',async t=>{
 const clock=t.mock.method(Date,'now',()=>1_000);
 const f=passwordFixture();
 await f.submit();
 clock.mock.mockImplementation(()=>61_000);
 await f.save();assert.equal(f.ctx.passwordSave.prompt,undefined);
 await f.submit();await f.dismiss();await f.save();
 await f.submit();f.ctx.currentTab=false;await f.save();f.ctx.currentTab=true;await f.save();
 assert.equal(f.writes.length,0);
});
test('a failed or obsolete save check never exposes a new prompt',async()=>{
 const f=passwordFixture(),gate=defer();
 f.offer=()=>gate.promise;
 const late=f.submit();await f.dismiss();
 gate.resolve({needed:true,expected:f.expected});await late;
 assert.equal(f.ctx.passwordSave.prompt,undefined);
 f.offer=async()=>{throw Error('connection failed')};
 await assert.rejects(f.submit(),/connection failed/);
 await f.save();
 assert.equal(f.writes.length,0);
});

test('password editor keeps its opened version through the center bridge',async()=>{
 const requests=[],buttons=[],containers=new Map();
 let dialog;
 const item={id:'synthetic-record',origin:'https://huoying.qq.com',username:'synthetic',version:'opened-version',updatedAt:'2026-01-01T00:00:00.000Z'};
 const element=()=>({append(){},replaceChildren(){},setAttribute(){},classList:{add(){}},addEventListener(event,fn){buttons.push({label:this.textContent,fn})}});
 const window={addEventListener(){},webkit:{messageHandlers:{narutoCore:{postMessage({id,command,payload}){
  requests.push({command,payload});
  const value=command==='credentials.metadata'?{records:[{...item}]}:command==='credentials.reveal'?{password:'synthetic-old'}:{status:'saved'};
  window.__narutoResponse(id,{ok:true,value});
 }}}}};
 const document={createElement:element,querySelectorAll:()=>[],getElementById(id){
  if(!containers.has(id))containers.set(id,element());return containers.get(id);
 }};
 // Exercise the complete view and WK bridge, with only the DOM and native endpoint substituted.
 const bundle=require('esbuild').buildSync({stdin:{contents:
  "import './src/prototype/launcher/bridge';export {createCredentialsView} from './src/renderer/credentials-view';",
  resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false});
 const context=vm.createContext({window,document,URL,Element:class{},crypto:require('node:crypto'),setTimeout,clearTimeout});
 vm.runInContext(bundle.outputFiles[0].text,context);
 const view=context.ui.createCredentialsView({api:window.naruto,isSettingsOpen:()=>true,
  openDialog:async value=>{dialog=value},replaceDialogAction(){},toast:assert.fail});
 await view.load();
 buttons.find(b=>b.label==='修改').fn();await new Promise(resolve=>setImmediate(resolve));
 item.version='new-game-version';
 await dialog.action('synthetic','synthetic-old');
 const edits=requests.filter(r=>r.command==='credentials.edit');
 assert.equal(edits.length,1);assert.equal(edits[0].payload.expectedVersion,'opened-version');
 assert.equal(edits[0].payload.id,item.id);
});
