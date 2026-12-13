const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('fs'),path=require('path'),assert=require('assert').strict;
const root=process.env.NARUTO_I18N_TEST_ROOT,{msg}=require(path.join(root,'i18n-runtime.cjs'));
app.setPath('userData',path.join(root,'toolbar-user-data'));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<150;i++){if(await fn())return;await pause(20)}throw Error('toolbar timeout')}
const results=[];
app.whenReady().then(async()=>{
 const win=new BrowserWindow({width:800,height:560,show:false,titleBarStyle:'hidden',webPreferences:{offscreen:true,backgroundThrottling:false,preload:path.resolve('dist/prototype/host-preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 ipcMain.handle('prototype:command',()=>{});
 try{
  await win.loadFile(path.resolve('dist/prototype/toolbar.html'));
  const ui=code=>win.webContents.executeJavaScript(code),username='<img src=x> Very long synthetic account';
  for(const language of ['en','pt-BR','zh-CN','en']){
   const state={preferences:{language,theme:'light',titleBarColor:null},refresh:{enabled:true,label:msg('ui.re_enter_game')},muted:false,notice:msg('ui.password_not_saved_retry_or_skip_for'),noticeKind:'error',stopping:false,exitState:'running',savePrompt:{username,update:true,failed:true},recovery:{candidateId:'new'},failedPage:{state:'failed',region:'br'},tabs:[{id:'A',profileId:'br-1',profile:{region:'br',name:username},status:'ready',active:true,suffix:msg('ui.original_game')},{id:'B',profileId:'cn-1',profile:{region:'cn',name:'Synthetic CN'},status:'login-required'}]};
   const dark=language==='pt-BR';
   state.preferences.theme=dark?'dark':'light';
   state.muted=true;
   state.speed={available:true,rate:dark?10:2};
   state.preferences.titleBarColor=language==='en'?null:'#234567';
   win.webContents.send('prototype:state',state);
   await until(()=>ui(`document.documentElement.lang===${JSON.stringify(language)}`));
   const visible=await ui(`({ready:!document.documentElement.classList.contains('interface-pending'),settings:document.getElementById('settings').getAttribute('aria-label'),save:document.getElementById('save-text').textContent,title:document.getElementById('save-text').title,notice:document.getElementById('notice').textContent,noticeTitle:document.getElementById('notice').title,noticeLabel:document.getElementById('notice').getAttribute('aria-label'),complete:document.getElementById('complete').textContent,noImage:!document.querySelector('#tabs img'),fits:document.querySelector('.tabline').scrollWidth<=document.querySelector('.tabline').clientWidth+1})`);
   const paint=await ui(`(()=>{
    const style=(selector,pseudo)=>getComputedStyle(document.querySelector(selector),pseudo);
    return {
     bg:style('.chrome').backgroundColor,bar:style('.chrome').backgroundImage,
     tools:style('.tools','::before').backgroundImage,mask:style('.tools','::after').webkitMaskImage,
     tab:style('.tab','::after').backgroundColor,shadow:style('.tab','::before').backgroundColor,
     speed:style('#speed').backgroundColor,mute:style('#mute').backgroundColor,
     drag:document.querySelector('.drag-space').offsetWidth,tabWidth:document.querySelector('.tab').offsetWidth,
     top:document.querySelector('#save-prompt').getBoundingClientRect().bottom,
     hits:['#save','#dismiss','#complete','#cancel-recovery','#speed','#mute','.tab-close'].every(selector=>{
      const button=document.querySelector(selector),rect=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
     })
    };
   })()`);
   assert.equal(paint.bg,dark?'rgb(36, 35, 38)':'rgb(255, 253, 246)');
   assert(paint.bar.includes(paint.bg)&&paint.tools.includes(dark?'108deg':'106deg'));
   assert(paint.tools.includes(dark?'rgb(233, 145, 67)':'rgb(255, 182, 55)'));
   assert(paint.mask.includes('linear-gradient'));
   assert.equal(paint.tab,dark?'rgb(255, 249, 233)':'rgb(25, 24, 27)');
   assert.equal(paint.shadow,'rgb(255, 188, 54)');
   assert.equal(paint.speed,dark?'rgb(35, 27, 27)':'rgb(32, 29, 27)');
   assert.equal(paint.mute,paint.speed);
   assert(paint.drag>=10&&paint.hits&&paint.tabWidth===130&&paint.top===86,JSON.stringify(paint));
   assert(visible.ready);assert.equal(visible.settings,({'zh-CN':'设置',en:'Settings','pt-BR':'Ajustes'})[language]);assert(visible.save.includes(username));assert.equal(visible.save,visible.title);assert(visible.noImage);assert.equal(visible.notice,visible.noticeTitle);assert.equal(visible.notice,visible.noticeLabel);assert(visible.fits,'toolbar controls overflow in '+language);assert(!/[\uE000\uE001]/.test(JSON.stringify(visible)));
   results.push(language+': retained notices, password, recovery, tabs, safe text, 800px layout');
   await pause(150);
   const image=await win.webContents.capturePage({x:0,y:0,width:800,height:160});fs.writeFileSync(path.join(root,`toolbar-${language}.png`),image.toPNG());
  }
  win.setContentSize(801,560);
  await until(()=>ui('innerWidth===801'));
  assert.equal(await ui("document.querySelector('.tab').offsetWidth"),148);
  const tabs=Array.from({length:8},(_,i)=>({id:String(i),profileId:'br-'+i,profile:{region:'br',name:username+i},status:i===7?'failed':'ready',active:i===7}));
  const next={tabs,preferences:{theme:'dark',language:'pt-BR'},refresh:{enabled:true,label:'Refresh'},speed:{available:false}};
  win.webContents.send('prototype:state',next);
  await until(()=>ui("document.querySelectorAll('.tab').length===8"));
  assert(await ui(`(()=>{
   const row=document.querySelector('.tab[aria-selected=true]'),strip=document.querySelector('#tabs');
   const box=row.getBoundingClientRect(),port=strip.getBoundingClientRect();
   return box.left>=port.left&&box.right<=port.right&&!row.querySelector('.tab-retry').hidden&&
    document.querySelector('.tools').offsetWidth===132&&document.querySelector('#save-prompt').hidden;
  })()`));
  results.push('801px: selected failed tab visible, speed removed without gap');
  fs.writeFileSync(path.join(root,'toolbar-results.json'),JSON.stringify({ok:true,results},null,2));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(root,'toolbar-results.json'),JSON.stringify({ok:false,results,error:String(error)},null,2));console.error(error);app.exit(1)}
});
