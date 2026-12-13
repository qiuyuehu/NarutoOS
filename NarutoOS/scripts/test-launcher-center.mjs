import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import { createProfile } from '../tests/fixtures/native-core/login-slots.mjs';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { digest, launcherBuild } from './launcher-build.mjs';
import { launcherOptions, launcherProcesses } from './launcher-run.mjs';
const project=path.resolve(import.meta.dirname,'..');
const args=process.argv.slice(2);
const {mode:route,candidate,reuse,probe,matrixOnly,selected}=launcherOptions(args);
const observer=process.env.NARUTO_C_OBSERVER_ID;
const session=crypto.randomUUID(),frames=[];
const root=fixtureDirectory('native-core-launcher-');
const combinations=matrixOnly?selected:
 [{language:'zh-CN',theme:'light',small:false,name:'normal'}, {language:'zh-CN',theme:'dark',small:true,name:'small'}];
const started=Date.now();
const build=matrixOnly?launcherBuild(project).id:undefined;
const processes=launcherProcesses(project,root,route);
const limit=matrixOnly?setTimeout(()=>processes.abort(Error('矩阵总时限已到')),900_000):undefined;
fs.mkdirSync(path.join(root,'screenshots'),{recursive:true});
const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('NARUTO_C_')));
const env={...inherited,...(candidate?{NARUTO_C_CENTER_EXECUTABLE:'/usr/bin/false'}:{}),NARUTO_C_ROOT:root,NARUTO_C_PROJECT:project,NARUTO_C_ELECTRON:'/usr/bin/true',NARUTO_C_FIXTURE:'1',NARUTO_C_UI_CHECKS:'launcher'};
delete env.NARUTO_C_AUTO_PROFILES;
env.NARUTO_C_PREFERRED_LANGUAGES='["zh-CN"]';
const socket=`/tmp/naruto-c-${process.getuid()}-${crypto.createHash('sha256').update(root).digest('hex').slice(0,16)}.sock`;
for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>processes.abort(Error(signal)));
const results=[],completed=[];let core,center,mode,currentResult;
function matrixRecord(){
 return {build,candidate,route,args,session,observer,matrix:completed,frames,ms:Date.now()-started};
}
function diagnostics(){
 const read=name=>{try{return JSON.parse(fs.readFileSync(path.join(root,name)))}catch{return null}};
 const view=read('center-view.json'),ui=read(currentResult??'ui-check.json');
 return {mode,pid:center?.pid,exitCode:center?.exitCode,frame:view&&[view.pid,view.width,view.height],
  viewport:ui&&[ui.width,ui.height],progress:ui?.error??read('launcher-progress.json')};
}
const until=processes.until;
function request(command,payload={}){return new Promise((resolve,reject)=>{let data='';const token=JSON.parse(fs.readFileSync(path.join(root,'capabilities.json'))).center;const c=net.createConnection(socket);const timer=setTimeout(()=>{c.destroy();reject(Error('IPC timeout'))},3000);c.on('error',e=>{clearTimeout(timer);reject(e)});c.on('connect',()=>c.write(JSON.stringify({v:1,role:'center',token,command,payload})+'\n'));c.on('data',b=>{data+=b;if(!data.includes('\n'))return;clearTimeout(timer);c.end();const r=JSON.parse(data.split('\n')[0]);r.ok?resolve(r.value):reject(Object.assign(Error(r.message),{code:r.code}))})})}
function start(role,extra={}){
 const token=role==='center'?{NARUTO_C_TOKEN:JSON.parse(fs.readFileSync(path.join(root,'capabilities.json'))).center}:{};
 return processes.start(role,{...env,...token,...extra});
}
const stop=processes.stop;
function check(name,value){assert(value,name);results.push(name);console.log('PASS '+name)}
try{
 core=start('core');await until(()=>request('snapshot'));
 const patch=async(command,payload)=>{const state=await request('snapshot');return request(command,{requestId:crypto.randomUUID(),revision:state.revision,...payload})};
 await patch('preferences.patch',{key:'autoClose',value:false});await patch('preferences.patch',{key:'lobbyMotion',value:false});
 await patch('catalog.update',{id:'br-1',name:'首选甲',serverNote:''});const second=await createProfile(request,{revision:(await request('snapshot')).revision,requestId:crypto.randomUUID(),region:'br',name:'首选乙',serverNote:''});
 const secondCn=await createProfile(request,{revision:(await request('snapshot')).revision,requestId:crypto.randomUUID(),region:'cn',name:'国服候选乙',serverNote:''});
 for(let i=0;i<16;i++){
  const state=await request('snapshot');
  await createProfile(request,{revision:state.revision,requestId:crypto.randomUUID(),region:'br',name:`18人边界${String(i+1).padStart(2,'0')}`,serverNote:''});
 }
 const boundaryProfiles=(await request('snapshot')).profiles.filter(profile=>profile.region==='br');
 assert.equal(boundaryProfiles.length,18,'fixture must expose exactly eighteen selectable Brazil profiles');
 if(matrixOnly){
  const id=boundaryProfiles.at(-1).id;
  await patch('catalog.update',{id,name:'Muito longo · 长名字 · Account ABCDEFGHIJK',serverNote:'S12345 / 常用区服备注与长文本 0123456789'});
  await patch('catalog.select',{id});
 }
 const windowFile=path.join(root,'center-window.json');
 const offscreen={x:-100_000,y:-100_000};
 fs.writeFileSync(windowFile,JSON.stringify(offscreen));
 for(const [index,combination] of combinations.entries()){
  const {small,theme,language}=combination;
  mode=probe&&index>0&&combination===combinations[0]?'return-'+index+'-'+combination.name:combination.name;
  const cold=!center;
  const ticket=crypto.randomUUID();
  const sequence=reuse?index:0;
  const legacy=theme==='dark'?'#00ff66':null;
  // Keep the title sentinel independent of the home background and reuse it across the pair.
  const title=language==='en'?null:'#234567';
  if(!small)await patch('preferences.patch',{key:'titleBarColor',value:title});
  assert.equal((await request('snapshot')).preferences.titleBarColor,title,'title preference survived reopening');
  if(!matrixOnly||!small)await patch('preferences.patch',{key:'lobbyBackground',value:legacy});
  assert.equal((await request('snapshot')).preferences.lobbyBackground,legacy,'old background must survive reopening');
  await patch('preferences.patch',{key:'theme',value:theme});
  await patch('preferences.patch',{key:'language',value:language});
  currentResult=matrixOnly?ticket+'.json':'ui-check.json';
  const resultFile=path.join(root,currentResult);
  if(matrixOnly){
   launcherBuild(project,build);
   const step={session,ticket,sequence,...combination};
   const input=path.join(root,'matrix-'+sequence+'.json');
   fs.writeFileSync(input+'.tmp',JSON.stringify(step),{flag:'wx'});
   fs.renameSync(input+'.tmp',input);
  }else if(fs.existsSync(resultFile))fs.unlinkSync(resultFile);
  const previousBatchIds=new Set((await request('snapshot')).batches.map(batch=>batch.id));
  if(cold)center=start('center',{...(matrixOnly?{NARUTO_C_MATRIX_SESSION:session}:{}),NARUTO_C_LAUNCHER_SMALL:small?'1':'0',NARUTO_C_LAUNCHER_SCREENSHOT_ONLY:matrixOnly?'1':'0'});
  const ui=await until(()=>fs.existsSync(resultFile)&&JSON.parse(fs.readFileSync(resultFile)));
  check(mode+' WK launcher UI: '+(ui.error||'passed'),ui.ok);
  if(matrixOnly&&ui.resizeNotification)console.log('RESIZE '+mode+' viewport changed before WK resize delivery');
  const view=matrixOnly?ui.native:await until(()=>{
   const value=JSON.parse(fs.readFileSync(path.join(root,'center-view.json')));
   return value.pid===center.pid&&value;
  });
  if(matrixOnly){
   assert.equal(ui.ticket,ticket);
   assert.deepEqual([view.pid,view.session,view.sequence,view.ticket,view.name,view.mode,view.language],
    [center.pid,session,sequence,ticket,combination.name,route,language]);
   assert.equal(view.activationRequests,['reference','reuse'].includes(route)?1:0);
   if(route!=='hidden')assert(view.visible&&view.window>0);
   if(route.startsWith('behind'))assert(!view.key);
   if(!cold)assert.deepEqual([view.pid,view.window],[frames[0].pid,frames[0].window]);
   else assert(!frames.some(frame=>frame.pid===view.pid));
  }
  check(mode+' window keeps one title bar and all three traffic lights centered',
    view.integratedTitlebar&&view.trafficLightCenters.length===3&&view.trafficLightCenters.every(y=>Math.abs(y-21)<1));
  check(mode+' window frame matches the WK viewport',view.width===ui.width&&view.height===ui.height);
  if(small)check(mode+(cold?' position restore keeps the small fixture size':' resize keeps the small fixture size'),ui.width<=700&&ui.height<=490);
  if(!small&&cold){
   const position=JSON.parse(fs.readFileSync(windowFile));
   check('normal window restores an offscreen position to the display',
     Number.isFinite(position.x)&&Number.isFinite(position.y)&&position.x>offscreen.x&&position.y>offscreen.y);
  }
  if(!matrixOnly){
   await until(()=>fs.existsSync(path.join(root,'ui-center.png')));
   fs.renameSync(path.join(root,'ui-center.png'),path.join(root,mode+'.png'));
  }
  fs.writeFileSync(path.join(root,mode+'.json'),JSON.stringify(ui,null,2));
  fs.writeFileSync(path.join(root,mode+'-window.json'),JSON.stringify(view,null,2));
  for(const name of ui.screenshots||[]){
   const from=path.join(root,'screenshots',(matrixOnly?ticket+'-':'')+name+'.png');
   if(matrixOnly)assert.equal(digest(from),view.hashes[name],name+' screenshot mismatch');
   assert(fs.existsSync(from),name);fs.renameSync(from,path.join(root,'screenshots',mode+'-'+name+'.png'));
  }
  const state=await request('snapshot');
  check(mode+' leaves the retired title preference intact',state.preferences.titleBarColor===title);
  check(mode+' preserves the stored legacy color',state.preferences.lobbyBackground===legacy);
  if(matrixOnly){
   assert.equal(ui.language,language);
   assert.equal(ui.theme,theme);
   assert.equal(ui.screenshots.length,7);
   assert.deepEqual(ui.screenshots,['home','picker','settings-game','settings-appearance','settings-accounts','settings-cache','settings-about']);
   assert.deepEqual([ui.width,ui.height],small?[700,490]:[1000,700]);
  }
  if(!matrixOnly)check('first selected account persists after '+mode+' launch',state.selectedByRegion.br===ui.primary);
  if(matrixOnly){
   frames.push({name:mode,ticket,sequence,pid:view.pid,window:view.window,activationRequests:view.activationRequests});
   if(!reuse||index===combinations.length-1){await stop(center);center=undefined}
   processes.check();
   if(build)launcherBuild(project,build);
   completed.push(mode);continue;
  }
  const actual=state.batches.filter(batch=>!previousBatchIds.has(batch.id));
  const original=actual.filter(batch=>batch.id!==ui.rowBatch.id);
  check(mode+' DOM launch controls create five distinct batches including the 18-profile boundary',original.length===5&&
    ui.batches.length===5&&new Set(ui.batches.map(entry=>entry.id)).size===5&&ui.batches[3].expected.length===18);
  check(mode+' row open creates exactly one additional single-account batch',actual.length===6&&
    !ui.batches.some(entry=>entry.id===ui.rowBatch.id)&&ui.rowBatch.expected.length===1&&ui.rowBatch.expected[0]===ui.primary);
  for(const {id,expected} of [...ui.batches,ui.rowBatch]){
   const receipt=await request('batch.get',{id});
   assert(actual.some(batch=>batch.id===id)&&receipt.found&&receipt.batch.autoClose===false);
   assert.deepEqual(receipt.batch.profileIds,expected);
   assert.deepEqual(receipt.batch.items.map(item=>item.profileId),expected);
   // This fixture substitutes /usr/bin/true for the game host.
   assert(receipt.batch.items.every(item=>['pending','interrupted'].includes(item.status)),
     mode+' launch must create each task without any business refusal');
  }
  check(mode+' consecutive launches, picker and multi-selection keep their own click order',
    ui.batches[0].expected[0]!==ui.batches[1].expected[0]&&ui.batches[4].expected[0]===ui.primary);
  await stop(center);center=undefined;
  if(!small){
   fs.copyFileSync(windowFile,path.join(root,'normal-window-position.json'));
   if(fs.existsSync(path.join(root,'launcher-progress.json')))fs.renameSync(path.join(root,'launcher-progress.json'),path.join(root,'normal-progress.json'));
  }
 }
 if(matrixOnly){
  await processes.close();
  fs.writeFileSync(path.join(root,'results.json'),JSON.stringify({ok:true,...matrixRecord(),results},null,2));
 }else{
  const before=await request('snapshot'),batch=before.batches.at(-1);
  await patch('catalog.select',{id:'br-1'});await request('batch.start',{requestId:batch.id,profileIds:batch.profileIds});
  check('replaying an old batch does not overwrite newer account preference',(await request('snapshot')).selectedByRegion.br==='br-1');
  await patch('catalog.select',{id:second.id});await stop(core);core=start('core');
  await until(()=>request('snapshot'));
  check('retired title color survives unrelated changes and Core restart',(await request('snapshot')).preferences.titleBarColor==='#234567');
  check('primary account persists across core restart',(await request('snapshot')).selectedByRegion.br===second.id);
  await processes.close();
  fs.writeFileSync(path.join(root,'results.json'),JSON.stringify({ok:true,results},null,2));
 }
}catch(error){const detail=diagnostics();console.error(detail);fs.writeFileSync(path.join(root,'results.json'),JSON.stringify({ok:false,...(matrixOnly?matrixRecord():{}),results,detail,error:String(error)},null,2));console.error(error);process.exitCode=1}
finally{clearTimeout(limit);try{await processes.close()}catch(error){console.error(error);process.exitCode=1}console.log('启动中心检查：'+root)}
