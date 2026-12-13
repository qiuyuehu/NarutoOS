// Real Electron toolbar + BrowserViews + embedded WK recovery, synthetic website only.
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('fs'),path=require('path'),{createServer}=require('http');
const {GameSessions}=require('../dist/web-login-test/main/game.js');
const {WebLogin}=require('../dist/web-login-test/main/web-login.js');
const {Navigation}=require('../dist/web-login-test/main/navigation.js');
const {LoginSessions}=require('../dist/web-login-test/main/login-sessions.js');
const {attachTaskQueue}=require('./helpers/host-task-queue.cjs');
const {TaskQueue}=require('../dist/web-login-test/prototype/host/task-queue.js');
const {createHostToolbar}=require('../dist/web-login-test/prototype/host/host-toolbar.js');
const {registerGameIPC}=require('../dist/web-login-test/prototype/host/game-credentials.js');
const {createSpeedCoordinator,SPEED_RETRY_MS}=require('../dist/web-login-test/prototype/host/speed-coordinator.js');
app.setPath('userData',process.env.NARUTO_REFRESH_CHECK_ROOT);
app.on('window-all-closed',()=>{});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){if(await fn())return;await pause(50)}throw Error('timeout')}
let win,games,login,server;const results=[];
function check(name,value){results.push({name,ok:!!value});if(!value)throw Error(name);console.log('PASS '+name)}
app.whenReady().then(async()=>{
 const watchdog=setTimeout(()=>app.exit(1),60000);
 try{
  server=createServer((req,res)=>{res.setHeader('Content-Type','text/html');if(req.url==='/'){res.end('<script>location.href="/pt/serverlist/s776"</script>')}else if(req.url==='/pt/serverlist/s776'){res.end('<iframe src="/game"></iframe>')}else if(req.url==='/disconnect'){res.writeHead(302,{Location:'/forbidden'});res.end()}else if(req.url==='/forbidden'){res.statusCode=403;res.end('Forbidden')}else res.end('<title>Synthetic game</title><a id="disconnect" href="/disconnect">disconnect</a>')});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const fixture=`http://127.0.0.1:${server.address().port}/`;
  win=new BrowserWindow({show:false,width:1100,height:760,webPreferences:{preload:path.resolve('dist/prototype/host-preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  const ctx={loginPages:new Map(),win,hostShutdown:{stopping:false,state:'running'},fixture:false,prefs:{},tasks:new Map(),
    recoveryQueue:[],passwordSave:{get prompt(){return ctx.pendingSave}}};
  attachTaskQueue(ctx,TaskQueue);
  const {runtimeChanged,handler,paint,report}=createHostToolbar(ctx);
  Object.assign(ctx,{runtimeChanged,handler,paint,report});
  const sessions=new LoginSessions(async action=>action==='read'?'[]':'',()=>{});
  games=new GameSessions(win,()=>ctx.runtimeChanged(),ctx.report,undefined,false,sessions);
  const navigation=new Navigation(games);ctx.games=games;ctx.navigation=navigation;
  let speedTime=SPEED_RETRY_MS,verifiedContents,menu;
  const speedSaves=[],speedPushes=[];
  ctx.speed=createSpeedCoordinator({
    enabled:true,rememberedRate:1,getTabs:()=>games.tabs,
    trackedStatus:contents=>contents===verifiedContents?'verified':'pending',
    isShuttingDown:()=>ctx.hostShutdown.stopping,now:()=>speedTime,
    pushSpeed:rate=>{speedPushes.push(rate);return 1},saveRate:async rate=>{speedSaves.push(rate)},
    report:ctx.report,paint:ctx.paint,hostEvent(){},
  });
  ctx.Menu={buildFromTemplate(items){menu=items;return {popup(){}}}};
  login=new WebLogin(win,games,sessions,navigation,path.resolve('dist/native/embedded-login.node'),ctx.report,{fixture,visible:false},()=>ctx.runtimeChanged());ctx.login=login;
  ipcMain.handle('prototype:command',ctx.handler);
  registerGameIPC({ipcMain,games,tasks:ctx.tasks,passwordSave:ctx.passwordSave,stopping:false,
    prefs:{quality:'high',language:'zh-CN'},core:async()=>{throw Error('Unexpected credential request')}});
  await win.loadFile(path.resolve('dist/prototype/toolbar.html'));
  const profile=sessions.acquireSlot('br',1);await profile.ready;
  const original=games.create({id:'original',region:'br',name:'synthetic',profileId:'br-1'},fixture+'game',profile);
  ctx.tasks.set('op',{operationId:'op',profileId:'br-1',profile:{id:'br-1',name:'Synthetic',region:'br',slot:1},status:'loading',tabId:original.id});
  navigation.selectGame(original.id);await games.waitForReady(original.id);ctx.runtimeChanged();
  const ui=code=>win.webContents.executeJavaScript(code);
  await until(async()=>await ui('document.querySelectorAll(".tab").length===1'));
  // Drive the real toolbar handler with a synthetic save failure. The BrowserView must
  // still receive its first content row at the bottom of the expanded chrome.
  const checkTop=async(top,label)=>{
    await until(()=>ui(`document.getElementById('save-prompt').hidden===${top===42}`));
    const bounds=original.view.getBounds();
    check(label,bounds.x===0&&bounds.y===top&&bounds.height+top===win.getContentSize()[1]&&
      await ui(`document.querySelector('${top===42?'.chrome':'#save-prompt'}').getBoundingClientRect().bottom===${top}`));
  };
  await checkTop(42,'game starts at the title bar edge');
  ctx.pendingSave={username:'synthetic',tabId:original.id};
  let attempts=0;
  ctx.passwordSave.save=async()=>{
    if(++attempts===1)ctx.pendingSave.saveFailed=true;
    else ctx.pendingSave=undefined;
    ctx.paint();
  };
  ctx.paint();
  await checkTop(86,'save prompt moves the visible game down by 44px');
  await ui("document.getElementById('save').click()");
  await until(()=>ui("document.getElementById('save').textContent.includes('重试')"));
  await checkTop(86,'failed save preserves the game edge');
  await ui("document.getElementById('save').click()");
  await checkTop(42,'successful retry restores the visible game without a gap');
  check('both save clicks reach the host',attempts===2);
  const speedLabel=()=>ui('document.getElementById("speed").textContent');
  const openSpeedMenu=async()=>{
    menu=undefined;
    await ui('document.getElementById("speed").click()');
    await until(()=>menu);
  };
  ctx.fixture=true;
  verifiedContents=original.view.webContents;
  await openSpeedMenu();
  check('verified page enables all ten rates in the host menu',menu.length===10&&menu.every(item=>item.enabled));
  menu[4].click();
  await until(async()=>await speedLabel()==='5×');

  const refreshAtFive=async()=>{
    verifiedContents=undefined;
    await ui('document.getElementById("refresh").click()');
    await until(async()=>await speedLabel()==='1×');
    await openSpeedMenu();
    check('refresh falls back to 1× and disables all higher rates in the host menu',
      menu[0].checked&&menu[0].enabled&&menu.slice(1).every(item=>!item.enabled)&&speedPushes[speedPushes.length - 1]===1);
  };
  const verifyRefreshedPage=async()=>{
    await games.waitForReady(original.id);
    speedTime+=SPEED_RETRY_MS;
    verifiedContents=original.view.webContents;
    ctx.runtimeChanged();
  };
  await refreshAtFive();
  await verifyRefreshedPage();
  await until(async()=>await speedLabel()==='5×');
  check('verified refresh restores 5× without another Core write',speedPushes[speedPushes.length - 1]===5&&speedSaves.join(',')==='5');

  await refreshAtFive();
  menu[0].click();
  await verifyRefreshedPage();
  check('choosing displayed 1× during refresh cancels restore through the host menu',
    await speedLabel()==='1×'&&speedPushes[speedPushes.length - 1]===1&&speedSaves.join(',')==='5');
  ctx.fixture=false;
  await original.view.webContents.executeJavaScript('document.getElementById("disconnect").click()');
  await until(()=>original.state==='failed');
  await until(async()=>await ui('!document.getElementById("placeholder").hidden'));
  check('website disconnect redirect exposes old-style failure and recovery controls',await ui('document.getElementById("placeholder-title").textContent==="游戏页面加载失败"&&!document.getElementById("placeholder-recover").disabled'));
  await ui('document.getElementById("placeholder-recover").click()');
  await until(()=>login.operation?.stage==='confirming');const firstCandidate=login.operation.candidateId;
  await until(async()=>await ui('document.querySelectorAll(".tab").length===2'));
  check('recovery creates distinct original A and candidate B toolbar tabs',await ui('Array.from(document.querySelectorAll(".tab-name")).some(n=>n.textContent.includes("原游戏"))&&Array.from(document.querySelectorAll(".tab-name")).some(n=>n.textContent.includes("新游戏"))'));
  await ui(`document.querySelector('[data-tab-id="original"] .tab-select').click()`);
  await until(()=>games.activeId==='original');
  check('selecting original A really focuses A and hides candidate confirmation',await ui('document.getElementById("complete").hidden'));
  await ui(`document.querySelector('[data-tab-id="${firstCandidate}"] .tab-select').click()`);
  await until(()=>games.activeId===firstCandidate);
  check('selecting B exposes its confirmation and hides failure surface',await ui('!document.getElementById("complete").hidden&&document.getElementById("placeholder").hidden'));
  await ui(`document.querySelector('[data-tab-id="${firstCandidate}"] .tab-close').click()`);
  await until(()=>!login.busy&&games.tabs.length===1);
  check('closing candidate B restores original A without closing its account',games.tabs[0].id==='original'&&games.activeId==='original');
  await until(async()=>await ui('!document.getElementById("placeholder").hidden'));
  await ui('document.getElementById("placeholder-recover").click()');
  await until(()=>login.operation?.stage==='confirming');const secondCandidate=login.operation.candidateId;
  await until(async()=>await ui('!document.getElementById("complete").hidden'));
  await ui('document.getElementById("complete").click()');
  await until(()=>!login.busy&&games.tabs.length===1);
  check('completing switch removes only A and retains B',games.tabs[0].id===secondCandidate&&games.activeId===secondCandidate);
  await until(async()=>await ui('document.querySelectorAll(".tab").length===1'));
  check('recovery queue drains after cancellation and completion',ctx.taskQueue.active===undefined&&ctx.recoveryQueue.length===0);
  await ui('document.getElementById("refresh").click()');
  await until(()=>login.operation?.stage==='confirming');const thirdCandidate=login.operation.candidateId;
  await until(async()=>await ui('document.querySelectorAll(".tab").length===2'));
  await ui(`document.querySelector('[data-tab-id="${secondCandidate}"] .tab-select').click()`);
  await until(()=>games.activeId===secondCandidate);
  await ui(`document.querySelector('[data-tab-id="${secondCandidate}"] .tab-close').click()`);
  await until(()=>!login.busy&&games.tabs.length===1);
  check('closing original A during confirmation preserves and selects B',games.tabs[0].id===thirdCandidate&&games.activeId===thirdCandidate);
  await until(async()=>await ui('document.querySelectorAll(".tab").length===1'));
  const surviving=games.tabs[0];
  await surviving.view.webContents.loadURL(fixture+'forbidden').catch(()=>{});
  await until(()=>surviving.state==='failed');
  await until(async()=>await ui('!document.getElementById("placeholder").hidden'));
  await ui('document.querySelector(".tab-retry").click()');
  await until(()=>login.operation?.stage==='confirming');const failing=games.tabs.find(tab=>tab.id===login.operation.candidateId);
  await failing.view.webContents.loadURL(fixture+'forbidden').catch(()=>{});
  await until(()=>!login.busy&&games.tabs.length===1);
  check('candidate failure restores original and presents usable recovery again',games.activeId===surviving.id);
  await until(async()=>await ui('!document.getElementById("placeholder").hidden&&!document.getElementById("placeholder-recover").disabled'));

  ctx.pendingSave={username:'synthetic',expires:Date.now()+60000,tabId:games.activeId};ctx.runtimeChanged();
  await until(async()=>await ui('!document.getElementById("save-prompt").hidden'));
  check('password prompt keeps account tabs visible and reserves its own row',await ui('getComputedStyle(document.getElementById("tabs")).display!=="none"')&&games.top===86);
  win.setContentSize(800,600);ctx.report('合成错误：可以重试','error');
  await until(async()=>await ui('document.getElementById("notice").textContent.includes("合成错误")'));
  check('narrow game window retains actionable error notice',await ui('getComputedStyle(document.getElementById("notice")).display!=="none"&&!document.getElementById("notice").disabled'));
  ctx.pendingSave=undefined;ctx.runtimeChanged();check('dismissing password prompt restores game height',games.top===42);
  await login.close();
  await surviving.view.webContents.loadURL(fixture+'game');
  await games.waitForReady(surviving.id);
  verifiedContents=surviving.view.webContents;
  await openSpeedMenu();menu[4].click();
  await until(async()=>await speedLabel()==='5×');
  games.destroy();
  await until(async()=>await speedLabel()==='1×');
  check('closing the last tab resets the toolbar and delivers 1× without saving',
    speedPushes[speedPushes.length - 1]===1&&speedSaves.join(',')==='5,5');
  win.destroy();server.close();clearTimeout(watchdog);
  fs.writeFileSync(path.join(process.env.NARUTO_REFRESH_CHECK_ROOT,'results.json'),JSON.stringify({ok:true,results},null,2));app.exit(0);
 }catch(error){console.error(error.stack);fs.writeFileSync(path.join(process.env.NARUTO_REFRESH_CHECK_ROOT,'results.json'),JSON.stringify({ok:false,results,error:error.message},null,2));app.exit(1)}
});
