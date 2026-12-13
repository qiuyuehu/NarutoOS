const {attachTaskQueue,loadTaskQueue,loadHostModule}=require('./helpers/host-task-queue.cjs');
const TaskQueue=loadTaskQueue();
const i18n=require('./helpers/i18n.cjs');
const {EventEmitter}=require('node:events');
const assert=require('node:assert/strict');
const life=new EventEmitter(),profile={id:'synthetic-cn',generation:1,region:'cn',slot:1,name:'synthetic'},task={operationId:'old',ownerOperationId:'old',profileId:profile.id,generation:1,profile,status:'queued'};
const logs=[],start=Date.now();
const ctx={Promise,Error,setTimeout:(fn,ms)=>{assert.ok(ms===30000||ms===5000,`unexpected timer: ${ms}`);if(ms===5000){const timer=setTimeout(fn,ms);timer.unref();return timer}return setTimeout(fn,60)},clearTimeout,console,fixture:false,shutting:false,executing:undefined,executingRecovery:false,recoveryAwait:false,recoveryQueue:[],queue:[task],tasks:new Map([['old',task]]),login:{busy:false},loginPages:new Map(),win:{isDestroyed:()=>false,show(){},focus(){}},noticeScope:'',noticeKind:'info',noticeTimer:undefined,notice:'',paint(){},persist(){},executeNext(){},core:async()=>({profiles:[profile]}),navigation:{selectGame(){}},games:{tabs:[],lifecycle:life,create(saved){const tab={...saved,state:'loading'};this.tabs.push(tab);ctx.runtimeChanged();return tab},close(id){this.tabs=this.tabs.filter(t=>t.id!==id);ctx.runtimeChanged();}}};
Object.assign(ctx,{
  speed:{applySpeed(){},toolbarState:()=>({available:false,rate:1,allowRaise:false})},
  hostEvent(){},passwordSave:{},prefs:{},hostShutdown:{state:'running',stopping:false}
});
ctx.win.webContents={send(){}};
ctx.login.hide=()=>{};
ctx.games.layout=()=>{};
attachTaskQueue(ctx,TaskQueue);
const clock={setTimeout:ctx.setTimeout};
const toolbar=loadHostModule('host-toolbar',{},clock).createHostToolbar(ctx);
Object.assign(ctx,{runtimeChanged:toolbar.runtimeChanged,report:toolbar.report,clearNotice:toolbar.clearNotice,paint:toolbar.paint});
Object.defineProperty(ctx,'notice',{get:()=>toolbar.notice});
const {GameSessions}=loadHostModule('../../main/game',{electron:{}},clock);
ctx.games.waitForReady=GameSessions.prototype.waitForReady;
function record(stage){const x={stage,elapsedMs:Date.now()-start,tasks:[...ctx.taskQueue.tasks.values()].map(t=>({id:t.operationId,status:t.status,tabId:t.tabId,owner:t.ownerOperationId})),pages:ctx.games.tabs.map(t=>({id:t.id,state:t.state})),notice:ctx.notice,executing:ctx.taskQueue.active?.operationId};logs.push(x);console.log(JSON.stringify(x));}
(async()=>{const work=ctx.taskQueue.runNext();await new Promise(r=>setTimeout(r,50));record('loading');await work;record('after accelerated 30000ms timeout catch/finally');
// Run the real task intake with a second launch request for the same account.
ctx.runtimeChanged();record('next poll runtimeChanged');
ctx.taskQueue.registerTasks([{operationId:'new',profileId:profile.id,generation:1,profile}]);await ctx.taskQueue.runNext();record('second startup received');
await new Promise(r=>setTimeout(r,1));const tab=ctx.games.tabs[0];tab.state='ready';life.emit('changed',{id:tab.id,state:'ready'});ctx.runtimeChanged();record('delayed synthetic ready');
assert.equal(logs[1].tasks[0].status,'failed');assert.match(i18n.resolveText(logs[1].notice,'zh-CN'),/加载超时/);assert.equal(logs[1].pages[0].state,'loading');assert.equal(logs[2].tasks[0].status,'loading');assert.equal(logs[3].pages.length,1);assert.equal(logs[3].tasks[1].owner,'old');assert.equal(ctx.notice,'');assert.ok([...ctx.taskQueue.tasks.values()].every(t=>t.status==='ready'));
for(const identity of [['startup',profile.id,1,'another-owner',tab.id],['startup',profile.id,1,'old','another-page'],['startup',profile.id,2,'old',tab.id],['unrelated-error']]){ctx.report('保留的错误','error',JSON.stringify(identity));ctx.runtimeChanged();assert.equal(ctx.notice,'保留的错误');}
tab.state='failed';ctx.report('实际页面失败','error',JSON.stringify(['startup',profile.id,1,'old',tab.id]));ctx.runtimeChanged();assert.equal(task.status,'failed');assert.equal(ctx.notice,'实际页面失败');
console.log('PASS: timeout recovery, shared replay, owner/page/generation isolation and persistent failure');
})().catch(e=>{console.error(e);process.exitCode=1});
