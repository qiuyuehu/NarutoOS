void (async()=>{
 const step=window.__matrixStep;
 if(step){
  if(window.__launcherUiCheckStarted!==step.sequence&&!(step.sequence===0&&!window.__launcherUiCheckStarted))return;
  window.__launcherUiCheckStarted=step.sequence+1;
  window.__launcherScreenshotRequest=window.__launcherScreenshotCaptured=window.__uiTestOutcome=null;
 }else{
  if(window.__launcherUiCheckStarted)return;
  window.__launcherUiCheckStarted=true;
 }
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 async function until(fn){for(let i=0;i<160;i++){if(await fn())return;await pause(50)}throw Error('launcher UI timeout ('+document.visibilityState+', focus='+document.hasFocus()+')')}
 const $=id=>document.getElementById(id),result={width:innerWidth,height:innerHeight,ticket:step?.ticket};
 const option=id=>document.querySelector(`#profile-deck .lobby-option[data-id="${id}"]`);
 function progress(last){window.__launcherProgress={last,width:innerWidth,height:innerHeight,visibility:document.visibilityState}}
 async function capture(name){
  const request=step?step.ticket+'-'+name:name;
  if(step){
   await document.fonts.ready;
   if(name==='home'||name==='picker')await $('lobby-character').decode();
   if(name==='settings-about')await document.querySelector('.version-icon').decode();
   document.documentElement.getBoundingClientRect();
  }
  window.__launcherScreenshotRequest=request;
  await until(()=>window.__launcherScreenshotCaptured===request);
  result.screenshots??=[];result.screenshots.push(name);
 }
 progress('loaded');
 function check(name,value){if(!value)throw Error(name);result[name]=true;progress(name)}
 try{
  await until(()=>window.naruto&&!$('lobby-current').disabled);
  await until(()=>$('lobby-character').naturalWidth>0);
  if(step){
   await until(async()=>{
    const {preferences:p}=await window.naruto.state();
    return p.language===step.language&&p.theme===step.theme&&document.documentElement.lang===step.language&&
     document.documentElement.dataset.theme===step.theme&&innerWidth===(step.small?700:1000)&&innerHeight===(step.small?490:700);
   });
   result.width=innerWidth;result.height=innerHeight;
   const fitted=()=>{
    const box=$('launcher').getBoundingClientRect();
    return document.documentElement.classList.contains('compact')===step.small&&
     Math.abs(box.width-innerWidth)<1&&Math.abs(box.height-innerHeight)<1&&Math.abs(box.left)<1&&Math.abs(box.top)<1;
   };
   // A covered WK view can defer resize delivery even after its real viewport has changed.
   // Notify the existing fit handler only for a reused window. Never set layout properties here.
   result.resizeNotification=step.sequence>0&&!fitted();
   if(result.resizeNotification)window.dispatchEvent(new Event('resize'));
   await until(fitted);
   check('rendered cover fits the actual viewport',fitted());
   const state=await window.naruto.state();
   check('matrix preferences and selection agree with Core',state.preferences.titleBarColor===(step.language==='en'?null:'#234567')&&
    state.preferences.lobbyBackground===(step.theme==='dark'?'#00ff66':null)&&state.launch.selectedIds.length===1&&
    state.launch.selectedIds[0]===state.selectedProfileId&&!state.launch.blocked);
   check('matrix starts at the cover',$('settings-panel').hidden&&$('profile-deck').hidden&&$('dialog-backdrop').hidden);
  }
  await capture('home');
  await pause(400);
  const initial=await window.naruto.state(),selected=initial.profiles.find(p=>p.id===initial.selectedProfileId);
  const titleBar=document.querySelector('.chrome');
  function themeOnly(dark){
   return document.documentElement.dataset.dark===String(dark)&&document.documentElement.dataset.theme===(dark?'dark':'light')&&
    !titleBar.hasAttribute('data-custom')&&!Array.from(titleBar.style).some(key=>key.startsWith('--bar-'))&&
    getComputedStyle(titleBar).getPropertyValue('--bar-bg').trim()==='transparent'&&
    getComputedStyle($('theme-toggle')).color===getComputedStyle($('launcher')).color;
  }
  check('no custom title controls or choice bindings',!document.querySelector('#title-mode,#title-color,.title-options,[data-for="title-mode"],[name="book-title-mode"]'));
  check('reopened title bar uses the theme only',themeOnly(initial.preferences.theme==='dark'));
  check('defaultAccount',$('lobby-account-name').textContent===selected.name&&!$('open-game').disabled);
  check('departure action stays labeled and enabled',$('open-game').textContent.trim().length>0&&!$('open-game').disabled);
  check('old background does not tint the paper',getComputedStyle($('launcher')).backgroundColor!=='rgb(0, 255, 102)'&&!$('lobby-bg-mode')&&document.documentElement.dataset.motion==='off');
  if(window.__launcherScreenshotOnly){
   const fits=node=>{
    const r=node.getBoundingClientRect();
    return r.width>0&&r.left>=-1&&r.right<=innerWidth+1;
   };
   check('long name and launch button stay in the window',fits($('lobby-current'))&&fits($('open-game'))&&$('lobby-account-name').scrollWidth>$('lobby-account-name').clientWidth);
   result.theme=initial.preferences.theme;result.language=initial.preferences.language;
   check('theme renders in the requested mode',document.documentElement.dataset.dark===String(initial.preferences.theme==='dark'));
   await $('lobby-current').click();await until(()=>$('profile-deck').hidden===false);await capture('picker');
   $('lobby-current').click();await until(()=>$('profile-deck').hidden);
   $('settings').click();await until(()=>$('settings-panel').hidden===false);
   check('all settings tabs visible',Array.from(document.querySelectorAll('[data-settings-page]')).every(node=>fits(node)&&node.getBoundingClientRect().bottom<=innerHeight));
   const done=$('close-settings'),bounds=done.getBoundingClientRect(),caption=document.createRange();
   caption.selectNodeContents(done);
   const textBounds=caption.getBoundingClientRect();
   check('Done fits its native hit area',bounds.left>=innerWidth-190&&bounds.right<=innerWidth&&
     textBounds.left>=bounds.left&&textBounds.right<=bounds.right&&textBounds.height<=bounds.height);
   if(step)check('game page opens first',!document.querySelector('[data-settings-content="game"]').hidden&&$('settings-main').scrollTop===0);
   await capture('settings-game');
   for(const page of ['appearance','accounts','cache','about']){
    document.querySelector(`[data-settings-page="${page}"]`).click();
    await until(()=>!document.querySelector(`[data-settings-content="${page}"]`).hidden);
    const content=document.querySelector(`[data-settings-content="${page}"]`);
    check(page+' fits horizontally',content.scrollWidth<=content.clientWidth+1);
    if(page==='accounts'){
     const picked=$('profile-list').querySelector('.profile-flag:not([hidden])')?.parentElement;
     const name=picked?.querySelector('.profile-name');
     check('selected long name retains space beside localized actions',name?.textContent===selected.name&&
      name.clientWidth>=Math.min(100,picked.clientWidth-1)&&picked.scrollWidth<=picked.clientWidth+1);
    }
    if(page==='about')await until(()=>document.querySelector('.version-icon').naturalWidth>0);
    await until(()=>!$('settings-panel').dataset.reaction);
    await capture('settings-'+page);
   }
   if(step){
    document.querySelector('[data-settings-page="game"]').click();
    $('close-settings').click();
    await until(()=>$('settings-panel').hidden&&!$('settings-panel').dataset.reaction);
    document.activeElement?.blur();
    check('cover restored after collection',$('profile-deck').hidden&&$('settings-main').scrollTop===0&&
     !$('lobby').inert&&document.activeElement===document.body);
   }
   result.ok=true;window.__uiTestOutcome=result;return;
  }
  $('theme-toggle').click();
  await until(async()=> (await window.naruto.state()).preferences.theme!==initial.preferences.theme);
  check('quick theme toggle updates radio and surface',document.querySelector('input[name="book-theme-select"]:checked').value===document.documentElement.dataset.theme);
  $('theme-toggle').click();
  await until(async()=> (await window.naruto.state()).preferences.theme===initial.preferences.theme);
  const alternative=initial.profiles.find(p=>p.region==='br'&&p.id!==selected.id);
  const picker=$('profile-picker-backdrop'),pickerList=$('profile-picker-list');
  const pickerRow=()=>pickerList.querySelector(`[data-id="${alternative.id}"]`);
  const press=(key,shiftKey=false)=>document.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,cancelable:true}));
  await window.naruto.command({type:'profiles-picker'});
  await until(()=>!picker.hidden&&pickerRow());
  await capture('account-picker');
  const firstPickerButton=pickerList.querySelector('button');
  check('profile picker lists only current region and focuses first action',
    pickerList.querySelectorAll('.profile-option').length===initial.profiles.filter(p=>p.region===initial.preferences.region).length&&document.activeElement===firstPickerButton);
  press('Tab',true);check('profile picker wraps focus backward',document.activeElement===$('profile-picker-cancel'));
  press('Tab');check('profile picker wraps focus forward',document.activeElement===firstPickerButton);
  $('profile-picker-create').click();await until(()=>$('dialog-backdrop').hidden===false);
  press('Escape');await until(()=>$('dialog-backdrop').hidden);
  check('profile picker create uses the shared dialog with Escape priority',!picker.hidden);
  pickerRow().querySelector('button.quiet').click();
  await until(()=>picker.hidden&&$('lobby-account-name').textContent===alternative.name);
  await capture('home-selected');
  check('profile picker selection updates the default',(await window.naruto.state()).selectedProfileId===alternative.id);
  await window.naruto.command({type:'new'});await until(()=>!picker.hidden&&pickerRow());
  check('open intent offers only the open action',pickerRow().querySelectorAll('button').length===1&&!!pickerRow().querySelector('button.primary'));
  press('Escape');await until(()=>picker.hidden);
  check('Escape closes the profile picker',picker.hidden);
  await window.naruto.command({type:'profile-select',id:alternative.id});
  await until(()=>$('lobby-account-name').textContent===alternative.name);
  check('defaultSettingSync',(await window.naruto.state()).selectedProfileId===alternative.id);
  await window.naruto.command({type:'profile-select',id:selected.id});
  await until(()=>$('lobby-account-name').textContent===selected.name);
  document.querySelector('[data-region="cn"]').click();await until(async()=> (await window.naruto.state()).preferences.region==='cn');
  await until(()=>!$('open-game').disabled);
  const cnSelected=(await window.naruto.state()).selectedProfileId;
  check('regionDefault',cnSelected===initial.profiles.find(p=>p.region==='cn'&&p.id!=='cn-1')?.id);
  $('lobby-region').click();await until(async()=> (await window.naruto.state()).preferences.region==='br');
  check('switching back to Brazil restores its independent selection',(await window.naruto.state()).selectedProfileId===selected.id);

  document.querySelector('[data-region="cn"]').click();await until(async()=> (await window.naruto.state()).preferences.region==='cn');
  $('lobby-current').click();await until(()=>$('profile-deck').hidden===false);
  const cnProfiles=initial.profiles.filter(p=>p.region==='cn');
  for(const profile of cnProfiles){if(!(await window.naruto.state()).launch.selectedIds.includes(profile.id))option(profile.id).click()}
  await until(async()=> (await window.naruto.state()).launch.selectedIds.length===2);
  const countVisible=count=>{
   const label=$('open-game').querySelector('.go-label');
   return label.textContent.endsWith(' × '+count)&&label.getClientRects().length>0&&
    $('open-game').getAttribute('aria-label').includes(String(count));
  };
  check('China selection summary shows the count and both server notes',
   $('lobby-account-name').textContent.includes('2')&&cnProfiles.every(profile=>$('profile-choice-note').textContent.includes(profile.name)));
  $('lobby-current').click();await until(()=>$('profile-deck').hidden);check('collapsed selection and launch both show two',countVisible(2)&&$('lobby-account-name').textContent.includes('2'));await capture('home-cn-two');
  $('lobby-region').click();await until(async()=> (await window.naruto.state()).preferences.region==='br');
  check('Brazil still has its own single selected profile',(await window.naruto.state()).launch.selectedIds.join(',')===selected.id);
  $('lobby-current').click();await until(()=>$('profile-deck').hidden===false);
  if ($('profiles-clear').hidden) { $('profiles-all').click(); await until(()=>!$('profiles-clear').hidden); }
  $('profiles-clear').click();await until(async()=> (await window.naruto.state()).launch.selectedIds.length===0);
  document.querySelector('[data-region="cn"]').click();await until(async()=> (await window.naruto.state()).preferences.region==='cn');
  check('switching to China preserves both selected profiles after Brazil clear',(await window.naruto.state()).launch.selectedIds.length===2);
  $('lobby-region').click();await until(async()=> (await window.naruto.state()).preferences.region==='br');
  check('Brazil clear remains empty after switching across regions',(await window.naruto.state()).launch.selectedIds.length===0);
  option(selected.id).click();await until(async()=> (await window.naruto.state()).launch.selectedIds.join(',')===selected.id);
  $('lobby-current').click();await until(()=>$('profile-deck').hidden);

  const start=$('open-game');
  result.batches=[];
  async function launchTwice(button,expected,byKeyboard=false){
   const old=(await window.naruto.state()).launch.requestId;
   if(byKeyboard)button.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
   else button.click();
   check('busy launch blocks the other entry '+result.batches.length,start.disabled&&
    (picker.hidden||Array.from(pickerList.querySelectorAll('button.primary')).every(b=>b.disabled)));
   button.click();
   if(result.batches.length===0)await capture('departure');
   await until(async()=>{
    const {launch}=await window.naruto.state();
    return launch.requestId&&launch.requestId!==old&&!launch.blocked&&!launch.pendingIds.length;
   });
   result.batches.push({id:(await window.naruto.state()).launch.requestId,expected});
  }
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',repeat:true,cancelable:true}));
  check('repeat Enter cannot submit',!(await window.naruto.state()).launch.requestId);
  await launchTwice(start,[selected.id]);
  $('lobby-current').click();
  const deck=$('profile-deck');
  press('Escape');
  check('Escape returns to selection without arming departure',document.activeElement===$('lobby-current')&&deck.hidden);
  $('lobby-current').click();
  const toggleActive=()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  toggleActive();
  check('keyboard deselects the first account',start.disabled);
  deck.querySelector(`[data-id="${alternative.id}"]`).click();
  $('lobby-current').click();
  await launchTwice(start,[alternative.id]);
  await window.naruto.command({type:'profiles-picker'});
  await until(()=>!picker.hidden);
  await launchTwice(pickerRow().querySelector('button.primary'),[alternative.id]);
  press('Escape');await until(()=>picker.hidden);
  await window.naruto.command({type:'profile-select',id:selected.id});

  check('noDivider',getComputedStyle(document.querySelector('.chrome')).borderBottomWidth==='0px');
  const dock=$('lobby-dock'),rect=dock.getBoundingClientRect();
  check('lobby dock stays within the viewport',rect.left>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight);
  $('lobby-current').click();await until(()=>!$('profile-deck').hidden);
  const before=dock.getBoundingClientRect().bottom;
  option(selected.id).click();
  await pause(600);check('emptySelectionStaysEmpty',$('open-game').disabled);
  const first=initial.profiles.find(p=>p.region==='br'&&p.id!==selected.id);
  option(first.id).click();option(selected.id).click();
  await until(async()=>{
   const ids=(await window.naruto.state()).launch.selectedIds;
   return ids.length===2&&ids.includes(first.id)&&ids.includes(selected.id);
  });
  check('multi-select summary uses a count and lists every selected server note',
   (await window.naruto.state()).launch.selectedIds.length===2&&$('lobby-account-name').textContent.includes('2')&&
   $('profile-choice-note').textContent.includes(first.name)&&$('profile-choice-note').textContent.includes(selected.name)&&
   option(first.id).querySelector('.avatar').textContent===[...first.name][0]);
  check('expanded selection exposes the launch count',countVisible(2));
  check('multiSelect',Array.from($('profile-deck').querySelectorAll('[aria-selected="true"]')).length===2);
  check('dockStable',Math.abs(dock.getBoundingClientRect().bottom-before)<1);
  const menu=$('profile-deck').getBoundingClientRect();check('menuFits',menu.top>=0&&menu.right<=innerWidth);
  await capture('picker');
  if ($('profiles-clear').hidden) { $('profiles-all').click(); await until(()=>!$('profiles-clear').hidden); }
  $('profiles-clear').click();await until(()=>$('open-game').disabled);
  check('explicit clear remains empty while the roster is open',Array.from($('profile-deck').querySelectorAll('.lobby-option[aria-selected="true"]')).length===0);
  $('profiles-all').click();await until(()=>Array.from($('profile-deck').querySelectorAll('.lobby-option[aria-selected="true"]')).length===initial.profiles.filter(p=>p.region==='br'&&!p.cleanupStatus).length);
  check('select all selects every eligible profile from the current region only',Array.from($('profile-deck').querySelectorAll('.lobby-option[aria-selected="true"]')).every(row=>initial.profiles.find(p=>p.id===row.dataset.id)?.region==='br'));
  check('eighteen-profile fixture stays inside the single-batch limit',Array.from($('profile-deck').querySelectorAll('.lobby-option[aria-selected="true"]')).length===18);
  const allBrazilIds=Array.from($('profile-deck').querySelectorAll('.lobby-option[aria-selected="true"]')).map(row=>row.dataset.id);
  $('lobby-current').click();await until(()=>$('profile-deck').hidden);
  check('collapsed departure retains all eighteen accounts',countVisible(18));
  await launchTwice(start,allBrazilIds);
  $('lobby-current').click();await until(()=>$('profile-deck').hidden===false);
  if ($('profiles-clear').hidden) { $('profiles-all').click(); await until(()=>!$('profiles-clear').hidden); }
  $('profiles-clear').click();await until(()=>$('open-game').disabled);
  check('empty selection remains empty after another render',(await window.naruto.state()).launch.selectedIds.length===0);
  option(first.id).click();option(selected.id).click();await until(()=>!$('open-game').disabled);
  $('lobby-current').click();
  await testRejectionFeedback(first,selected,option);
  await unknownReceipt();
  $('lobby-current').click();$('done').click();
  check('fold restores focus to departure',document.activeElement===start);
  await launchTwice(start,[first.id,selected.id],true);
  result.primary=first.id;
  $('settings').click();await until(()=>!$('settings-panel').hidden);
  check('settings slides over a non-interactive cover',$('lobby').inert&&!$('lobby').hidden);
  const firstChapter=document.querySelector('[data-settings-page="game"]');
  firstChapter.focus();
  const repeatEnter=()=>new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true});
  check('settings consumes repeated Enter',!firstChapter.dispatchEvent(repeatEnter()));
  const settingsTab=shiftKey=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey,bubbles:true,cancelable:true}));
  settingsTab(true);
  check('settings wraps backward to an enabled control',document.activeElement!==firstChapter&&$('settings-panel').contains(document.activeElement));
  settingsTab(false);
  check('settings wraps forward to the first chapter',document.activeElement===firstChapter);
  await capture('settings');
  await about();
  const accountLists=[$('profile-list'),$('credentials')], qualityControl=$('quality-select'),originalQuality=qualityControl.value;
  document.querySelector('[data-settings-page="appearance"]').click();await until(()=>!document.querySelector('[data-settings-content="appearance"]').hidden);

  const originalAppearance=(await window.naruto.state()).preferences;
  const setAppearance=(id,value,event='change')=>{
   const control=$(id);control.value=value;control.dispatchEvent(new Event(event,{bubbles:true}));
  };
  const preference=async key=>(await window.naruto.state()).preferences[key];
  const explicitTheme=originalAppearance.theme==='dark'?'light':'dark';
  setAppearance('theme-select',explicitTheme);
  await until(async()=>await preference('theme')===explicitTheme);
  // WebKit may retain old computed colors under display:none. Check the actual cover between changes.
  async function verifyCoverTheme(name,dark){
   $('close-settings').click();
   await until(()=>$('settings-panel').hidden&&$('theme-toggle').getClientRects().length>0);
   check(name,themeOnly(dark));
   $('settings').click();await until(()=>!$('settings-panel').hidden);
   document.querySelector('[data-settings-page="appearance"]').click();
   await until(()=>!document.querySelector('[data-settings-content="appearance"]').hidden);
  }
  await verifyCoverTheme('explicit theme updates the Center and its title tools',explicitTheme==='dark');
  document.querySelector('input[name="book-theme-select"][value="system"]').click();
  await until(async()=>await preference('theme')==='system');
  check('system theme follows WebKit',document.documentElement.dataset.dark===String(matchMedia('(prefers-color-scheme: dark)').matches));

  await verifyCoverTheme('system theme updates the visible title tools',matchMedia('(prefers-color-scheme: dark)').matches);
  check('system theme does not rewrite legacy title color',await preference('titleBarColor')===initial.preferences.titleBarColor);

  await window.naruto.command({type:'theme',value:originalAppearance.theme});

  document.querySelector('[data-settings-page="accounts"]').click();await until(()=>!document.querySelector('[data-settings-content="accounts"]').hidden);
  check('settings categories reuse live account lists',accountLists[0]===$('profile-list')&&accountLists[1]===$('credentials'));
  document.querySelector('[data-settings-page="game"]').click();await until(()=>!document.querySelector('[data-settings-content="game"]').hidden);
  check('settings category switch preserves controls and input state',qualityControl===$('quality-select')&&qualityControl.value===originalQuality);
  document.querySelector('[data-settings-page="accounts"]').click();await until(()=>!document.querySelector('[data-settings-content="accounts"]').hidden);
  await capture('accounts');
  const previousRequest=(await window.naruto.state()).launch.requestId;
  const openRow=document.querySelector('#profile-list [data-id="'+first.id+'"] [data-action="open"]');
  openRow.click();
  check('row open immediately locks against duplicate launches',openRow.disabled);
  await until(async()=>{
   const {launch}=await window.naruto.state();
   return launch.requestId&&launch.requestId!==previousRequest&&!launch.blocked&&!launch.pendingIds.length;
  });
  result.rowBatch={id:(await window.naruto.state()).launch.requestId,expected:[first.id]};
  const profileCount=()=>document.querySelectorAll('#profile-list .profile-row[data-id]').length;
  const originalProfileCount=profileCount();
  const profileLabel='隔离档案检查'+Date.now(),updatedProfileLabel=profileLabel+'已编辑';
  $('profile-create').click();await until(()=>$('dialog-backdrop').hidden===false);
  check('new profile focuses name',document.activeElement===$('edit-name'));await capture('profile-create');
  const savedCommand=window.naruto.command;
  let finishCreate,createCalls=0;
  window.naruto.command=async input=>{
   if(input.type==='profile-create'){createCalls++;await new Promise(resolve=>{finishCreate=resolve})}
   return savedCommand(input);
  };
  $('edit-name').value=profileLabel;$('edit-server-note').value='UI验证';$('dialog-save').click();
  await until(()=>!!finishCreate);
  press('Escape');$('dialog-cancel').click();$('dialog-save').click();press('Tab');
  check('pending profile save owns focus and cannot be dismissed or duplicated',createCalls===1&&!$('dialog-backdrop').hidden&&document.activeElement===$('edit-form'));
  window.naruto.command=savedCommand;finishCreate();
  await until(()=>profileCount()===originalProfileCount+1&&Array.from(document.querySelectorAll('#profile-list .profile-row')).some(row=>row.textContent.includes(profileLabel)));
  const createdProfile=Array.from(document.querySelectorAll('#profile-list .profile-row')).find(row=>row.textContent.includes(profileLabel));
  await until(()=>$('dialog-backdrop').hidden&&document.activeElement===createdProfile.querySelector('.profile-body'));
  check('saved profile returns focus to the row',createdProfile.dataset.saved==='true');
  createdProfile.querySelector('.profile-body').click();await until(()=>$('dialog-backdrop').hidden===false);
  check('profile body edits the selected server note',document.activeElement===$('edit-server-note')&&$('edit-server-note').selectionEnd===$('edit-server-note').value.length);
  await capture('profile-edit');
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true}));
  check('IME Escape leaves profile editing active',!$('dialog-backdrop').hidden);
  $('edit-server-note').value='未保存';press('Escape');await until(()=>$('dialog-backdrop').hidden);
  await until(()=>document.activeElement===createdProfile.querySelector('.profile-body'));
  check('cancelled edit preserves stored note',(await window.naruto.state()).profiles.find(p=>p.id===createdProfile.dataset.id).serverNote==='UI验证');
  createdProfile.querySelector('[data-action="edit"]').click();await until(()=>!$('dialog-backdrop').hidden);
  $('edit-name').value=updatedProfileLabel;$('edit-server-note').value='已保存备注';$('dialog-save').click();
  await until(()=>Array.from(document.querySelectorAll('#profile-list .profile-row')).some(row=>row.textContent.includes(updatedProfileLabel)));
  const editedProfile=Array.from(document.querySelectorAll('#profile-list .profile-row')).find(row=>row.textContent.includes(updatedProfileLabel));
  check('edited profile note is reflected by the live management snapshot',
    (await window.naruto.state()).profiles.find(profile=>profile.id===createdProfile.dataset.id)?.serverNote==='已保存备注');
  editedProfile.querySelector('[data-action="select"]').click();
  await until(async()=>(await window.naruto.state()).launch.selectedIds[0]===createdProfile.dataset.id);
  $('close-settings').click();await until(()=>$('settings-panel').hidden);
  check('profile selection replaces the current region selection with one account',
    (await window.naruto.state()).launch.selectedIds.length===1&&!$('open-game').classList.contains('multi'));
  check('closing settings releases the cover',!$('lobby').inert);
  await until(()=>$('lobby-account-name').textContent===updatedProfileLabel&&$('profile-choice-note').textContent==='已保存备注');
  check('saving a profile note returns it to the home summary',(await window.naruto.state()).selectedProfileId===createdProfile.dataset.id);
  await capture('home-saved-note');
  const beforeSwitch=(await window.naruto.state()).preferences.region;
  await Promise.all(['cn','br','cn',beforeSwitch].map(value=>window.naruto.command({type:'region',value})));
  check('rapid region changes retain saved selection',(await window.naruto.state()).launch.selectedIds[0]===createdProfile.dataset.id);
  $('settings').click();await until(()=>$('settings-panel').hidden===false);
  document.querySelector('[data-settings-page="accounts"]').click();await until(()=>!document.querySelector('[data-settings-content="accounts"]').hidden);
  const selectedRow=Array.from(document.querySelectorAll('#profile-list .profile-row')).find(row=>row.dataset.id===createdProfile.dataset.id);
  const actions=Array.from(selectedRow.querySelectorAll('.profile-actions button'));
  const selectAction=selectedRow.querySelector('[data-action="select"]');
  check('profile actions stay distinct with one selected marker',actions.map(button=>button.dataset.action).join(',')==='select,open,edit,delete'&&
   actions.every(button=>button.querySelector('svg')&&button.getBoundingClientRect().height>=32)&&
   new Set(actions.map(button=>getComputedStyle(button).fontSize)).size===1&&
   selectAction.getAttribute('aria-pressed')==='true'&&!selectedRow.querySelector('.profile-flag').hidden&&
   !getComputedStyle(selectAction).textDecorationLine.includes('underline'));
  selectedRow.querySelector('[data-action="delete"]').click();await until(()=>$('dialog-backdrop').hidden===false);await capture('profile-delete');$('dialog-save').click();
  await until(()=>{const row=Array.from(document.querySelectorAll('#profile-list .profile-row[data-id]')).find(item=>item.textContent.includes(updatedProfileLabel));return !row||['deleting','pending'].includes(row.dataset.cleanup)});
  check('dynamic profile add edit and delete update the live list',profileCount()===originalProfileCount||!!document.querySelector('#profile-list .profile-row[data-cleanup]'));
  await window.naruto.command({type:'profile-select',id:first.id});await until(async()=>(await window.naruto.state()).selectedProfileId===first.id);
  $('credential-create').click();await until(()=>$('dialog-backdrop').hidden===false);
  check('credential sites are readable and localized',Array.from($('credential-site').options).map(o=>o.textContent).join(',')==='巴西服,国服');
  check('editor consumes repeated Enter',!$('edit-name').dispatchEvent(repeatEnter()));
  await capture('credential-new');
  const addCredential=window.naruto.addCredential;
  try {
   window.naruto.addCredential=async()=>({status:'confirm-update',id:'conflict',version:'fixture'});
   $('edit-name').value='ui-check-account';$('edit-password').value='ui-check-secret';$('dialog-save').click();
   await until(()=>$('edit-password').hidden&&!$('dialog-description').hidden&&!$('dialog-cancel').disabled);
   check('conflicting credentials clear the secret field before confirmation',$('edit-password').value===''&&$('dialog-description').textContent.includes('ui-check-account'));
   await capture('credential-conflict');
   $('dialog-cancel').click();await until(()=>$('dialog-backdrop').hidden);
  } finally {window.naruto.addCredential=addCredential}
  $('credential-create').click();await until(()=>!$('dialog-backdrop').hidden);
  $('edit-name').value='ui-check-account';$('edit-password').value='ui-check-secret';$('dialog-save').click();
  await until(()=>document.querySelector('#credentials .credential .credential-name')?.textContent==='ui-check-account');
  let credentialRow=document.querySelector('#credentials .credential');
  credentialRow.scrollIntoView({block:'center'});await capture('credential-masked');
  const revealButton=credentialRow.querySelector('.credential-actions button');revealButton.click();
  await until(()=>credentialRow.querySelector('.credential-password')?.textContent==='ui-check-secret');
  revealButton.click();await until(()=>!credentialRow.querySelector('.credential-password'));
  check('credential password reveal and hide work',true);
{
  check('eye keeps translated title and graphic after renders',revealButton.title==='查看密码'&&!!revealButton.querySelector('svg'));
  revealButton.click();await until(()=>credentialRow.querySelector('.credential-password'));
  window.dispatchEvent(new Event('blur'));
  check('blur conceals a revealed password',!credentialRow.querySelector('.credential-password'));
  window.dispatchEvent(new Event('focus'));
  const originalReveal=window.naruto.reveal;
  window.naruto.reveal=async()=>{throw Error('已取消授权')};
  revealButton.click();await until(()=>!revealButton.disabled&&$('toast').textContent==='已取消授权');
  check('authorization cancellation leaves no secret or editor',!credentialRow.querySelector('.credential-password')&&$('dialog-backdrop').hidden);
  let endBlur;
  window.naruto.reveal=()=>new Promise(resolve=>{endBlur=resolve});
  revealButton.click();await until(()=>!!endBlur);
  window.dispatchEvent(new Event('blur'));endBlur('synthetic');await until(()=>!revealButton.disabled);
  check('authorization returning while blurred leaves credentials concealed',!credentialRow.querySelector('.credential-password'));
  window.dispatchEvent(new Event('focus'));
  window.naruto.reveal=originalReveal;
  const originalCredentials=window.naruto.credentials;
  const accountPage=document.querySelector('[data-settings-page="accounts"]');
  const gamePage=document.querySelector('[data-settings-page="game"]');
  let releaseReveal;
  window.naruto.reveal=()=>new Promise(resolve=>{releaseReveal=resolve;});
  credentialRow.querySelector('.credential-actions button').click();
  await until(()=>typeof releaseReveal==='function');
  gamePage.click();await until(()=>!document.querySelector('[data-settings-content="game"]').hidden);
  releaseReveal('stale-secret');
  await pause(80);
  check('credential reveal authorization cannot render after leaving accounts',
    document.querySelectorAll('.credential-password').length===0&&credentialRow.closest('#credentials')===null);
  accountPage.click();await until(()=>!document.querySelector('[data-settings-content="accounts"]').hidden);
  await until(()=>!!document.querySelector('#credentials .credential'));
  credentialRow=document.querySelector('#credentials .credential');

  // Force the 20-second hide callback without waiting twenty seconds.
  window.naruto.reveal=originalReveal;
  const originalSetTimeout=window.setTimeout;
  let expireCredential;
  window.setTimeout=(callback,delay,...args)=>delay===20000?(expireCredential=callback,0):originalSetTimeout(callback,delay,...args);
  credentialRow.querySelector('.credential-actions button').click();
  await until(()=>credentialRow.querySelector('.credential-password')?.textContent==='ui-check-secret');
  expireCredential();
  check('credential reveal expires at twenty seconds',!credentialRow.querySelector('.credential-password'));
  window.setTimeout=originalSetTimeout;

  // Editing also needs a fresh authorization; leaving during it must not open a password dialog.
  let releaseEditReveal;
  window.naruto.reveal=()=>new Promise(resolve=>{releaseEditReveal=resolve;});
  credentialRow.querySelectorAll('.credential-actions button')[1].click();
  await until(()=>typeof releaseEditReveal==='function');
  gamePage.click();await until(()=>!document.querySelector('[data-settings-content="game"]').hidden);
  releaseEditReveal('late-edit-secret');
  await pause(80);
  check('credential edit authorization cannot open after leaving accounts',
    $('dialog-backdrop').hidden&&$('edit-password').value==='');
  accountPage.click();await until(()=>!document.querySelector('[data-settings-content="accounts"]').hidden);
  await until(()=>!!document.querySelector('#credentials .credential'));
  credentialRow=document.querySelector('#credentials .credential');
  window.naruto.reveal=originalReveal;

  // A confirmed edit followed by a failed list read closes as saved and never repeats the write.
  const originalEdit=window.naruto.edit;
  let editWrites=0,failCredentialRead=true;
  window.naruto.edit=async(...args)=>{editWrites++;return originalEdit(...args);};
  window.naruto.credentials=async()=>{if(failCredentialRead){failCredentialRead=false;throw Error('synthetic refresh failure');}return originalCredentials();};
  credentialRow.querySelectorAll('.credential-actions button')[1].click();
  await until(()=>$('dialog-backdrop').hidden===false);
  $('edit-name').value='ui-check-account';$('edit-password').value='ui-check-secret-after-save';$('dialog-save').click();
  await until(()=>$('dialog-backdrop').hidden&&$('toast').textContent.length>0);
  check('confirmed credential edit does not repeat after refresh failure',editWrites===1&&!!document.querySelector('#credentials .vault-empty.error'));
  $('reload-credentials').click();
  await until(()=>!!document.querySelector('#credentials .credential'));
  credentialRow=document.querySelector('#credentials .credential');
  window.naruto.edit=originalEdit;window.naruto.credentials=originalCredentials;
}

  credentialRow.querySelectorAll('.credential-actions button')[1].click();await until(()=>$('dialog-backdrop').hidden===false);
  check('new credential editor dismisses the previous operation notice',$('toast').hidden);
  await capture('credential-edit');
  $('edit-name').value='   ';$('dialog-save').click();
  await until(()=>$('dialog-error').textContent&&!$('dialog-save').disabled);
  await capture('credential-error');
  check('credential save failure keeps the editor and its original row',!$('dialog-backdrop').hidden&&credentialRow.querySelector('.credential-name').textContent==='ui-check-account');
  $('dialog-cancel').click();await until(()=>$('dialog-backdrop').hidden);
  check('cancelling a failed credential edit clears the secret without saving',$('edit-password').value===''&&credentialRow.querySelector('.credential-name').textContent==='ui-check-account');
  credentialRow.querySelectorAll('.credential-actions button')[1].click();await until(()=>$('dialog-backdrop').hidden===false);
  const longAccount='ui-check-account  edited'+'a'.repeat(140);
  $('edit-name').value=longAccount;$('edit-password').value='ui-check-secret-updated';$('dialog-save').click();
  await until(()=>document.querySelector('#credentials .credential .credential-name')?.textContent===longAccount);
  credentialRow=document.querySelector('#credentials .credential');credentialRow.querySelector('.credential-actions button').click();
  await until(()=>credentialRow.querySelector('.credential-password')?.textContent==='ui-check-secret-updated');
  check('credential edit retains password display behavior',true);
  const removePassword=credentialRow.querySelectorAll('.credential-actions button')[2];
  removePassword.click();await until(()=>!$('dialog-backdrop').hidden);
  check('remove confirmation does not show an earlier success',$('toast').hidden);
  const removeCopy=$('dialog-description'),site=document.querySelector('.credential-site-heading').textContent;
  check('password removal identifies the whole account and site before the consequence',
   $('dialog-title').textContent==='删除已保存的密码？'&&removeCopy.textContent==='账号：'+longAccount+'\n网站：'+site+'\n下次登录时需重新输入密码。'&&
   getComputedStyle(removeCopy).whiteSpace==='pre-wrap'&&removeCopy.scrollWidth<=removeCopy.clientWidth+1&&
   $('edit-form').scrollHeight<=$('edit-form').clientHeight+1&&$('dialog-save').getBoundingClientRect().bottom<=innerHeight);
  await capture('credential-remove');
  $('dialog-cancel').click();await until(()=>$('dialog-backdrop').hidden);
  check('cancel leaves the saved password record available',credentialRow.isConnected&&!removePassword.disabled);
  removePassword.click();await until(()=>!$('dialog-backdrop').hidden);$('dialog-save').click();
  await until(()=>!document.querySelector('#credentials .credential'));
  check('credential list deletion works',true);
  document.querySelector('[data-settings-page="game"]').click();qualityControl.value=originalQuality==='low'?'medium':'low';
  qualityControl.dispatchEvent(new Event('change',{bubbles:true}));
  await until(async()=>(await window.naruto.state()).preferences.quality===qualityControl.value);
  check('existing setting save handler survives category navigation',true);
  qualityControl.value=originalQuality;qualityControl.dispatchEvent(new Event('change',{bubbles:true}));
  await until(async()=>(await window.naruto.state()).preferences.quality===originalQuality);
  const toggle=$('settings-localization'),original=toggle.getAttribute('aria-checked');toggle.click();await until(()=>toggle.getAttribute('aria-checked')!==original);
  check('partial Brazil translation is described separately',$('localization-label').textContent==='巴西服汉化'&&
    $(toggle.getAttribute('aria-describedby')).textContent==='仅翻译部分内容');
  const next=$('game-next-heading'),immediate=$('game-options-heading');
  check('radio labels omit redundant timing hints',
    !$('game-settings-note')&&immediate.closest('section').contains($('settings-mute'))&&next.closest('section').contains(toggle)&&
    next.getBoundingClientRect().top>immediate.getBoundingClientRect().bottom&&next.scrollWidth<=next.clientWidth+1&&
    ['游戏画质','国服入口','Flash 版本'].every((text,i)=>
     $(['quality','cn-entry','flash'][i]+'-select-label').textContent===text));
  toggle.click();await until(()=>toggle.getAttribute('aria-checked')===original);
  check('no host means no restart notice', !$('game-restart-note').textContent&&$('game-speed-detail').textContent==='仅支持 Flash 34');
  for(const control of ['settings-assists','settings-game-speed']){
   const button=$(control),before=button.getAttribute('aria-checked');
   button.click();await until(()=>button.getAttribute('aria-checked')!==before);
   check(control+' without a game window keeps only the Flash restriction',!$('game-restart-note').textContent&&$('game-speed-detail').textContent==='仅支持 Flash 34');
   button.click();await until(()=>button.getAttribute('aria-checked')===before);
  }
  const liveSettings=window.__narutoSnapshot,base=window.__narutoInitialState;
  const prefs={...base.preferences,localization:false,assistsEnabled:false,gameSpeed:false,flash:'34'};
  const runtime={cacheOnly:false,preferences:prefs,localizationActive:false,assistsActive:false,speedActive:false,flash:'34'};
  const entry=$('cn-entry-select'),entryNote=$('cn-entry-note'),oldEntry=entry.value;
  const group=document.querySelector('[data-for="cn-entry-select"]');
  const choice=group.querySelector('input:not(:checked)');
  choice.focus();
  const top=choice.getBoundingClientRect().top;
  choice.click();
  await until(()=>entryNote.textContent==='新开的国服游戏页将使用此入口');
  check('entry feedback keeps focus and a stable group name',document.activeElement===choice&&
   Math.abs(choice.getBoundingClientRect().top-top)<2&&group.getAttribute('aria-labelledby')==='cn-entry-title'&&entryNote.getAttribute('role')==='status');
  await capture('entry-saved');
  const hint=$('game-restart-note'),marked=()=>Array.from(document.querySelectorAll('.needs-restart'),node=>node.id).join(',');
  const active={...prefs,localization:true,assistsEnabled:true,flash:'31',cnEntry:entry.value};
  const publish=(preferences,host=runtime)=>liveSettings({...base,hostPID:42,runtime:host,preferences});
  window.__narutoSnapshot=()=>{};
  try{
   for(const language of ['zh-CN','en','pt-BR']){
    publish({...active,language});
    const page=document.querySelector('[data-settings-content="game"]');
    check(language+' restart and entry fit alongside the controls',page.scrollWidth<=page.clientWidth+1&&
     hint.scrollWidth<=hint.clientWidth+1&&entryNote.getBoundingClientRect().right<=group.getBoundingClientRect().left&&
     group.getBoundingClientRect().right<=innerWidth&&entryNote.textContent.length>0);
    if(language==='zh-CN')check('one visible restart message with three marked settings',
     hint.firstElementChild.textContent==='重开游戏窗口后生效'&&hint.getAttribute('role')==='status'&&
     marked()==='localization-label,assists-label,flash-label');
    await capture('restart-'+language);
   }
   publish({...active,localization:false});
   check('reverting one setting preserves the others',marked()==='assists-label,flash-label');
   publish(active,{...runtime,preferences:active,flash:'31',localizationActive:true,assistsActive:true,assists:{bridge:true,modules:[{state:'ready'}]}});
   check('reopening with the saved settings clears the markers',!hint.textContent&&!marked());
   publish(prefs);
   check('restoring settings removes the notice',!hint.textContent&&!marked());
  }finally{window.__narutoSnapshot=liveSettings}
  await until(()=>!entryNote.textContent);
  await window.naruto.command({type:'profiles-retry'});
  check('entry acknowledgement expires without changing the saved value',entry.value!==oldEntry);
  await capture('entry-expired');
  await window.naruto.command({type:'cn-entry',value:oldEntry});
  const theme=$('theme-select'),invalid=document.createElement('option');invalid.value='invalid-theme';theme.append(invalid);theme.value='invalid-theme';theme.dispatchEvent(new Event('change',{bubbles:true}));
  await until(()=>!$('toast').hidden);check('errorFeedbackVisible',getComputedStyle($('toast')).display!=='none'&&$('toast').textContent.length>0);
  await until(()=>$('toast').hidden);invalid.remove();
  $('close-settings').click();await until(()=>$('settings-panel').hidden);
  // Cache UI uses synthetic per-profile snapshots so this native WK test never
  // touches a real Electron session or changes the fixture's saved profiles.
  await testGameCacheUI();
  $('close-settings').click();await until(()=>$('settings-panel').hidden);
  const live=window.__narutoSnapshot;
  const empty={...window.__narutoInitialState,profiles:[],selectedByRegion:{},gameCache:[],canCreateProfile:true};
  window.__narutoSnapshot=()=>live(empty);
  window.__narutoSnapshot(empty);
  check('empty catalog offers creation without submitting',$('open-game').disabled&&!$('lobby-create-profile').hidden&&$('lobby-current').disabled);
  await capture('empty');
  result.ok=true;
 }catch(error){result.ok=false;result.error=String(error)}
 window.__uiTestOutcome=result;
 async function testRejectionFeedback(first,second,option){
  const handler=window.webkit.messageHandlers.narutoCore,post=handler.postMessage;
  const sent=[];let rejectAll=false;
  let releaseFirst;
  handler.postMessage=message=>{
   if(message.command!=='batch.start')return post.call(handler,message);
   const {requestId,profileIds}=message.payload;
   sent.push(profileIds);
   const items=profileIds.map(profileId=>(rejectAll||profileId===second.id)?
    {profileId,status:'rejected',accepted:false,reason:'模拟缓存清理'}:{profileId,status:'ready',accepted:true});
   const respond=()=>window.__narutoResponse(message.id,{ok:true,value:{id:requestId,profileIds,items}});
   if(sent.length===1)releaseFirst=respond;else respond();
  };
  try{
   const start=$('open-game'),feedback=$('profile-launch-status');
   start.click();
   $('settings').click();await until(()=>!$('settings-panel').hidden);
   $('close-settings').click();await until(()=>$('settings-panel').hidden);
   start.click();
   check('hiding and restoring the lobby preserves the in-flight lock',start.disabled&&sent.length===1);
   releaseFirst();
   await until(()=>!start.disabled&&!feedback.hidden&&feedback.textContent.includes('模拟缓存清理'));
   check('partial refusal names the account and leaves only the rejected choice',
    feedback.textContent.includes(second.name)&&start.getAttribute('aria-label').includes('1 个账号'));
   await capture('partial-refusal');
   $('settings').click();
   check('settings omit the partial receipt',$('settings-feedback').hidden&&!$('settings-feedback').querySelector('span').textContent);
   $('close-settings').click();
   check('returning restores the unresolved refusal',feedback.textContent.includes(second.name)&&feedback.textContent.includes('模拟缓存清理'));
   start.click();
   await until(()=>!start.disabled&&sent.length===2);
   check('retry excludes the accepted account and keeps the full refusal visible',
    sent[1].join(',')===second.id&&!feedback.hidden&&feedback.textContent.includes('模拟缓存清理'));
   rejectAll=true;start.click();
   await until(()=>!start.disabled&&sent.length===3);
   check('a fully rejected batch keeps its reason visible',feedback.textContent.includes(second.name)&&feedback.textContent.includes('模拟缓存清理'));
   await capture('rejected');
   $('lobby-current').click();
   option(second.id).click();option(first.id).click();option(second.id).click();
   $('lobby-current').click();
  }finally{handler.postMessage=post}
 }
 async function unknownReceipt(){
  const handler=window.webkit.messageHandlers.narutoCore,post=handler.postMessage;
  const requests=[];let lookups=0;
  handler.postMessage=message=>{
   if(message.command==='batch.start'){
    requests.push(message.payload.requestId);
    if(requests.length===1)return window.__narutoResponse(message.id,{ok:false,message:'fixture offline'});
    const {profileIds,requestId}=message.payload;
    return window.__narutoResponse(message.id,{ok:true,value:{id:requestId,profileIds,items:profileIds.map(profileId=>({profileId,status:'ready',accepted:true}))}});
   }
   if(message.command==='batch.get'&&message.payload.id===requests[0]){
    lookups++;
    return window.__narutoResponse(message.id,{ok:true,value:{found:false}});
   }
   return post.call(handler,message);
  };
  try{
   $('open-game').click();
   await until(async()=> (await window.naruto.state()).launch.phase==='unknown');
   check('unknown receipt keeps original request and feedback',(await window.naruto.state()).launch.requestId===requests[0]&&!$('profile-launch-status').hidden);
   await capture('unknown');
   $('open-game').click();
   await until(async()=> (await window.naruto.state()).launch.phase==='accepted');
   check('unknown retry queries receipt and uses original ID',lookups===2&&requests.length===2&&requests[0]===requests[1]);
   const feedback=$('profile-launch-status');
   check('full success is acknowledged once',feedback.textContent==='已启动 2 个账号');
   await capture('multi-success');
   $('settings').click();
   check('success stays out of settings',$('settings-feedback').hidden);
   $('close-settings').click();
   check('going home does not replay success',feedback.hidden);
   await window.naruto.command({type:'profile-open',id:(await window.naruto.state()).launch.selectedIds[0]});
   check('one successful launch is silent',feedback.hidden&&!feedback.textContent);
   await capture('single-success');
  }finally{handler.postMessage=post}
 }
 async function about(){
  const handler=window.webkit.messageHandlers.narutoCore,post=handler.postMessage,seen=[];
  handler.postMessage=message=>{
   if(['about.open','update.check'].includes(message.command)){
    seen.push(message.command);
    return window.__narutoResponse(message.id,{ok:false,message:'fixture unavailable'});
   }
   return post.call(handler,message);
  };
  try{
   document.querySelector('[data-settings-page="about"]').click();
   for(const id of ['about-github','about-check-update']){
    $('toast').hidden=true;$(id).click();
    await until(()=>!$('toast').hidden&&$('toast').textContent.includes('fixture unavailable'));
   }
   check('about uses the native commands with isolated feedback',seen.join(',')==='about.open,update.check'&&/\d+\.\d+/.test($('about-version').textContent));
  }finally{handler.postMessage=post}
 }
async function testGameCacheUI(){
  const settings=$('settings-panel'),cacheButton=$('game-cache'),panel=$('game-cache-panel');
  if(settings.hidden){$('settings').click();await until(()=>!settings.hidden)}
  document.querySelector('[data-settings-page="accounts"]').click();
  await until(()=>!document.querySelector('[data-settings-content="accounts"]').hidden);
  const previousPage=document.querySelector('[data-settings-page="accounts"]');
  const settingsWasVisible=!settings.hidden;
  check('settings keeps its main Done action',!!$('close-settings')&&!$('close-settings').hidden);
  check('cache settings entry is a localized sidebar button with arrow and label',
    cacheButton.type==='button'&&cacheButton.dataset.settingsPage==='cache'&&
    cacheButton.getAttribute('aria-label')==='管理游戏缓存'&&cacheButton.querySelector('.book-arrow')&&cacheButton.querySelector('span')&&!document.querySelector('.book-icon,.section-head h2 svg,.cache-head h2')&&panel.getAttribute('aria-label')==='游戏缓存'&&$('game-cache-refresh').title==='刷新缓存大小');

  const raw=JSON.parse(JSON.stringify(window.__narutoInitialState));
  const baseProfiles=raw.profiles.slice(0,2);
  if(baseProfiles.length<2)throw Error('cache UI fixture requires two profiles');
  const busyId=baseProfiles[0].id,eligibleId=baseProfiles[1].id,emptyId='cache-empty-fixture';
  const emptyProfile={...baseProfiles[0],id:emptyId,name:'空缓存测试',cleanupStatus:null,cleanupStage:'',deleteBlockedReason:'',deleting:false,cacheBusy:false};
  const cacheRows=[
   {profileId:busyId,status:'ready',bytes:8*1048576},
   {profileId:eligibleId,status:'ready',bytes:4*1048576},
   {profileId:emptyId,status:'ready',bytes:0},
  ];
  const syntheticProfiles=baseProfiles.map(profile=>({...profile,cacheBusy:profile.id===busyId}));
  syntheticProfiles.push(emptyProfile);
  let testSnapshot={...raw,profiles:syntheticProfiles,gameCache:cacheRows.map(row=>({...row}))};
  const applySnapshot=window.__narutoSnapshot;
  const publish=()=>window.__narutoSnapshot(JSON.parse(JSON.stringify(testSnapshot)));
  window.__narutoSnapshot=incoming=>{
   const value=JSON.parse(JSON.stringify(incoming));
   value.profiles=syntheticProfiles.map(profile=>({...profile}));
   value.gameCache=testSnapshot.gameCache.map(row=>({...row}));
   return applySnapshot(value);
  };
  const originalRegion=(await window.naruto.state()).preferences.region;
  const cacheCalls=[];let clearAttempt=0,finishClear,failQuery=false;
  const handler=window.webkit.messageHandlers.narutoCore,postMessage=handler.postMessage;
  handler.postMessage=message=>{
   if(message.command==='preferences.patch'&&message.payload.key==='region'){
    testSnapshot.preferences={...testSnapshot.preferences,region:message.payload.value};
    window.__narutoResponse(message.id,{ok:true,value:JSON.parse(JSON.stringify(testSnapshot))});return;
   }
   if(['cache.query','cache.clear','snapshot'].includes(message.command)){
    if(message.command==='cache.query'){
     cacheCalls.push({type:'query'});publish();
     if(failQuery){window.__narutoResponse(message.id,{ok:false,message:'模拟查询失败'});return}
     window.__narutoResponse(message.id,{ok:true,value:JSON.parse(JSON.stringify(testSnapshot))});return;
    }
    if(message.command==='snapshot'){
     window.__narutoResponse(message.id,{ok:true,value:JSON.parse(JSON.stringify(testSnapshot))});return;
    }
    cacheCalls.push({type:'clear',id:message.payload.id,requestId:message.payload.requestId,revision:message.payload.revision});clearAttempt++;
    if(clearAttempt===4){window.__narutoResponse(message.id,{ok:false,message:'请求被拒，档案正在使用'});return}
    if(clearAttempt===2){
     testSnapshot.gameCache=testSnapshot.gameCache.map(row=>row.profileId===eligibleId?{profileId:eligibleId,status:'error',error:'模拟清理失败',errorAction:'clear'}:row);
     publish();window.__narutoResponse(message.id,{ok:false,message:'模拟清理失败'});return;
    }
    testSnapshot.gameCache=testSnapshot.gameCache.map(row=>row.profileId===message.payload.id?{...row,status:'clearing'}:row);publish();
    if(clearAttempt===5){window.__narutoResponse(message.id,{ok:true,value:JSON.parse(JSON.stringify(testSnapshot))});return}
    void (async()=>{
     if(clearAttempt===1)await new Promise(resolve=>{finishClear=resolve});
     testSnapshot.gameCache=testSnapshot.gameCache.map(row=>row.profileId===message.payload.id?{profileId:message.payload.id,status:'ready',bytes:0}:row);
     publish();window.__narutoResponse(message.id,{ok:true,value:JSON.parse(JSON.stringify(testSnapshot))});
    })();
    return;
   }
   return postMessage.call(handler,message);
  };
  try{
   check('account settings remain open before entering cache',settingsWasVisible&&!document.querySelector('[data-settings-content="accounts"]').hidden);
   cacheButton.click();
   await until(()=>!panel.hidden&&cacheCalls.filter(call=>call.type==='query').length===1);
   await until(()=>document.querySelectorAll('#game-cache-list .cache-row').length===syntheticProfiles.length);
   check('cache is a settings subpage and stays inside the settings window',
    !settings.hidden&&panel.dataset.settingsContent==='cache'&&cacheButton.getAttribute('aria-current')==='page'&&
    cacheButton.getAttribute('aria-expanded')==='true'&&panel.tabIndex===-1&&!document.documentElement.classList.contains('cache-open'));
   check('cache page takes focus and removes the duplicate close control',
    document.activeElement===panel&&!$('game-cache-close'));
   check('cache panel receives rows by descending MiB',
    Array.from(document.querySelectorAll('#game-cache-list .cache-row')).map(row=>row.dataset.profileId).join(',')===[busyId,eligibleId,emptyId].join(',')&&
    document.querySelectorAll('#game-cache-list .cache-row-size')[0].textContent==='8.0 MiB'&&
    document.querySelectorAll('#game-cache-list .cache-row-size')[1].textContent==='4.0 MiB');
   const rowFor=id=>document.querySelector(`#game-cache-list [data-profile-id="${id}"]`);
   const busyRow=rowFor(busyId),eligibleRow=rowFor(eligibleId),emptyRow=rowFor(emptyId);
   check('busy cache row explains blocker and disables clear while zero-byte row is empty and disabled',
    busyRow.textContent.includes('该档案有游戏、登录或排队任务')&&busyRow.querySelector('[data-cache-action="clear"]').disabled&&
    emptyRow.textContent.split('无缓存').length===2&&!emptyRow.textContent.includes('MiB')&&emptyRow.querySelector('[data-cache-action="clear"]').disabled);
   const cacheTab=region=>document.querySelector('[data-cache-region="'+region+'"]');
   cacheTab(baseProfiles[1].region).click();
   check('cache and accounts share the current region',(await window.naruto.state()).preferences.region===baseProfiles[1].region);
   check('cache filters do not mix the two regions',!rowFor(eligibleId).hidden&&rowFor(busyId).hidden===(baseProfiles[0].region!==baseProfiles[1].region));
   await capture('cache-ready');
   const firstPanel=cacheTab('cn'),clear=rowFor(eligibleId).querySelector('[data-cache-action="clear"]');
   const pressKey=(key,shiftKey=false)=>document.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
   pressKey('Tab',true);check('initial cache focus wraps backward',document.activeElement===clear);
   panel.focus();pressKey('Tab');check('initial cache focus moves forward',document.activeElement===firstPanel);
   pressKey('Tab',true);check('cache subpage wraps Shift+Tab to its last enabled action',document.activeElement===clear);
   pressKey('Tab');check('cache subpage wraps Tab to its first action',document.activeElement===firstPanel);
   clear.focus();clear.click();await until(()=>$('dialog-backdrop').hidden===false);
   const save=$('dialog-save'),cancel=$('dialog-cancel');
   check('clear confirmation names the target profile and explains redownload',
    $('dialog-description').textContent.includes('重新下载部分资源')&&$('dialog-description').textContent.includes('已保存的账号和密码')&&$('dialog-description').textContent.includes(eligibleRow.querySelector('.cache-region').textContent+' · '+eligibleRow.querySelector('.cache-profile-name').textContent));
   await capture('cache-confirm');
   pressKey('Tab',true);check('clear confirmation traps backward focus',document.activeElement===save);
   pressKey('Tab');check('clear confirmation traps forward focus',document.activeElement===cancel);
   pressKey('Escape');await until(()=>$('dialog-backdrop').hidden);
   check('Escape cancels confirmation, restores row focus and sends no clear command',
    document.activeElement===clear&&cacheCalls.filter(call=>call.type==='clear').length===0);
   clear.click();await until(()=>$('dialog-backdrop').hidden===false);cancel.click();await until(()=>$('dialog-backdrop').hidden);
   check('explicit modal cancel leaves cache calls unchanged and restores focus',
    cacheCalls.filter(call=>call.type==='clear').length===0&&document.activeElement===clear);
   clear.click();await until(()=>$('dialog-backdrop').hidden===false);
   const pressButtonEnter=button=>{const event=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});button.dispatchEvent(event);if(!event.defaultPrevented)button.click()};
   save.focus();pressButtonEnter(save);
   await until(()=>finishClear&&save.disabled);
   check('only the dialog announces clearing while it owns the operation',save.textContent==='清理中…'&&
    save.getAttribute('aria-live')==='polite'&&!rowFor(eligibleId).textContent.includes('清理中…'));
   await capture('cache-clearing');finishClear();
   const firstClearCall=cacheCalls.find(call=>call.type==='clear');
   check('confirmed clear reports busy lifecycle and uses the bridge mutation envelope',
    rowFor(eligibleId).querySelector('[data-cache-action="clear"]').disabled&&cacheCalls.filter(call=>call.type==='clear').length===1&&
    firstClearCall.id===eligibleId&&typeof firstClearCall.requestId==='string'&&typeof firstClearCall.revision==='number');
   await until(()=>rowFor(eligibleId).querySelector('.cache-row-size')?.textContent==='无缓存'&&
    rowFor(eligibleId).querySelector('[data-cache-action=clear]').disabled&&$('dialog-backdrop').hidden);
   check('successful clear refreshes actual size and marks the cache empty',true);
   await capture('cache-empty');
   testSnapshot.gameCache.find(row=>row.profileId===eligibleId).bytes=1;publish();
   check('one byte remains clearable',rowFor(eligibleId).querySelector('.cache-row-size').textContent==='< 0.1 MiB'&&
     !rowFor(eligibleId).querySelector('[data-cache-action=clear]').disabled);
   testSnapshot.gameCache=testSnapshot.gameCache.map(row=>row.profileId===eligibleId?{profileId:eligibleId,status:'ready',bytes:4*1048576}:row);publish();
   const failingClear=rowFor(eligibleId).querySelector('[data-cache-action="clear"]');
   panel.focus();failingClear.click();await until(()=>$('dialog-backdrop').hidden===false);$('dialog-save').click();
   await until(()=>$('dialog-error').textContent==='模拟清理失败'&&!$('dialog-save').disabled);
   check('dual report keeps the refusal in the open dialog without a toast',
    !$('dialog-backdrop').hidden&&$('dialog-error').getAttribute('role')==='alert'&&$('toast').hidden);
   $('dialog-cancel').click();await until(()=>$('dialog-backdrop').hidden);
   await capture('cache-failure');
   const retry=document.querySelector(`#game-cache-list [data-profile-id="${eligibleId}"] [data-cache-action="retry"]`);
   check('closing failed confirmation restores focus to the row retry action',document.activeElement===retry&&$('toast').hidden&&rowFor(eligibleId).textContent.split('模拟清理失败').length===2);
   retry.focus();retry.click();await until(()=>$('dialog-backdrop').hidden===false);$('dialog-save').click();
   await until(()=>rowFor(eligibleId).querySelector('.cache-row-size')?.textContent==='无缓存'&&$('dialog-backdrop').hidden);
   check('row-level retry confirms and completes a failed clear',cacheCalls.filter(call=>call.type==='clear').length===3);
   testSnapshot.gameCache.find(row=>row.profileId===eligibleId).bytes=1048576;publish();
   const currentAction=()=>rowFor(eligibleId).querySelector('[data-cache-action]');
   panel.focus();currentAction().click();await until(()=>!$('dialog-backdrop').hidden);save.click();
   await until(()=>$('dialog-error').textContent==='请求被拒，档案正在使用'&&!save.disabled);
   check('request refusal alone remains actionable without a changed row',
    !cancel.disabled&&!$('dialog-backdrop').hidden&&$('toast').hidden&&currentAction().dataset.cacheAction==='clear'&&
    rowFor(eligibleId).querySelector('.cache-row-size').textContent==='1.0 MiB');
   await capture('cache-refused');
   save.click();await until(()=>$('dialog-backdrop').hidden);
   check('accepted retry closes and returns focus to an enabled action',clearAttempt===5&&
    document.activeElement===$('game-cache-refresh')&&rowFor(eligibleId).textContent.includes('清理中'));
   testSnapshot.gameCache=testSnapshot.gameCache.map(row=>row.profileId===eligibleId?
    {profileId:eligibleId,status:'error',error:'后台清理失败',errorAction:'clear'}:row);publish();
   check('late clear failure stays on the profile without a toast',rowFor(eligibleId).textContent.includes('后台清理失败')&&
    $('toast').hidden&&currentAction().dataset.cacheAction==='retry');
   await capture('cache-background-failure');
   panel.focus();currentAction().click();await until(()=>!$('dialog-backdrop').hidden);
   check('background retry requires confirmation',clearAttempt===5);
   cancel.click();await until(()=>$('dialog-backdrop').hidden);
   check('cancel restores the background retry without sending',document.activeElement===currentAction()&&clearAttempt===5);
   currentAction().click();await until(()=>!$('dialog-backdrop').hidden);save.click();
   await until(()=>$('dialog-backdrop').hidden&&rowFor(eligibleId).textContent.includes('无缓存'));
   check('confirmed background retry succeeds',clearAttempt===6);
   pressKey('Escape');
   await until(()=>panel.hidden&& !document.querySelector('[data-settings-content="accounts"]').hidden);
   check('Escape returns to the previous settings page and focuses the cache sidebar button',
    document.activeElement===cacheButton&&cacheButton.getAttribute('aria-expanded')==='false'&&
    !cacheButton.hasAttribute('aria-current')&&previousPage.getAttribute('aria-current')==='page'&&settingsWasVisible&&
    !document.documentElement.classList.contains('cache-open'));
   const cleanupProfile=syntheticProfiles.find(p=>p.id===eligibleId);
   Object.assign(cleanupProfile,{cleanupStatus:'pending',deleteBlockedReason:'',deleting:true});publish();
   const profileRow=()=>$('profile-list').querySelector('[data-id="'+eligibleId+'"]');
   const cleanupButton=()=>profileRow().querySelector('[data-action=retry-delete]');
   check('pending profile has one status and a separate enabled action',
    profileRow().querySelector('.profile-detail').textContent==='清理未完成'&&cleanupButton().textContent==='重试清理'&&!cleanupButton().disabled);
   await capture('profile-cleanup-pending');
   cleanupProfile.deleteBlockedReason='请先关闭游戏';publish();
   check('busy profile keeps the reason on disabled retry',cleanupButton().disabled&&cleanupButton().title==='请先关闭游戏');
   await capture('profile-cleanup-blocked');
   cleanupProfile.cleanupStatus='deleting';cleanupProfile.cleanupStage='正在清理网站数据';publish();
   check('in-progress cleanup keeps the stage and prevents a second attempt',
    cleanupButton().disabled&&cleanupButton().textContent==='清理中…'&&profileRow().textContent.includes('正在清理网站数据'));
   Object.assign(cleanupProfile,{cleanupStatus:null,cleanupStage:'',deleteBlockedReason:'',deleting:false});publish();
   cacheButton.click();await until(()=>!panel.hidden&&cacheCalls.filter(call=>call.type==='query').length===2);
   await until(()=>document.activeElement===panel);
   check('reopening cache refreshes per-profile state and focuses the page',true);
   const extraProfiles=Array.from({length:12},(_,index)=>({...emptyProfile,id:`cache-extra-${index}`,name:`更多档案 ${index+1}`}));
   syntheticProfiles.push(...extraProfiles);
   testSnapshot.gameCache.push(...extraProfiles.map(profile=>({profileId:profile.id,status:'ready',bytes:0})));
   publish();
   cacheTab(emptyProfile.region).click();
   const scrollArea=$('game-cache-list');scrollArea.scrollTop=0;
   const panelBounds=panel.getBoundingClientRect();
   check('a long cache list keeps its heading visible and scrolls inside the list',
    scrollArea.scrollHeight>scrollArea.clientHeight&&panel.querySelector('.cache-head').getBoundingClientRect().top>=panelBounds.top);
   scrollArea.scrollTop=scrollArea.scrollHeight;
   check('a long cache list scrolls to its last profile without leaving the cache panel',
    rowFor(extraProfiles.at(-1).id).getBoundingClientRect().bottom<=scrollArea.getBoundingClientRect().bottom+1&&panel.contains(rowFor(extraProfiles.at(-1).id)));
   syntheticProfiles.splice(-extraProfiles.length);testSnapshot.gameCache.splice(-extraProfiles.length);publish();scrollArea.scrollTop=0;
   $('toast').hidden=true;
   await capture('cache-busy');
   cacheTab(baseProfiles[1].region).click();
   const readyRows=testSnapshot.gameCache;
   testSnapshot.gameCache=[{profileId:eligibleId,status:'clearing',bytes:42}];publish();
   check('background clear has one readable status',rowFor(eligibleId).textContent.split('清理中…').length===2&&
     rowFor(eligibleId).querySelector('[role=status]').textContent==='清理中…');
   testSnapshot.gameCache=[];publish();failQuery=true;$('game-cache-refresh').click();
   await until(()=>$('game-cache-status').classList.contains('error'));
   check('failed first query stops reading',!rowFor(eligibleId).textContent.includes('正在读取'));failQuery=false;
   $('game-cache-refresh').click();await until(()=>!$('game-cache-refresh').disabled);
   testSnapshot.gameCache=[{profileId:eligibleId,status:'loading'}];publish();
   await until(()=>rowFor(eligibleId)?.querySelector('.cache-row-size')?.textContent==='—');
   check('pending capacity never offers clear',!rowFor(eligibleId).querySelector('[data-cache-action]'));
   await capture('cache-loading');
   testSnapshot.gameCache=[{profileId:eligibleId,status:'error',error:'容量暂不可用'}];publish();
   await until(()=>rowFor(eligibleId)?.querySelector('[data-cache-action="retry"]'));
   check('unavailable capacity is distinct from zero',rowFor(eligibleId).querySelector('.cache-row-size').textContent==='—');
   await capture('cache-unavailable');
   const beforeQueryRetry=cacheCalls.length;
   currentAction().click();await until(()=>!$('game-cache-refresh').disabled);
   check('capacity retry only refreshes sizes',cacheCalls.length===beforeQueryRetry+1&&cacheCalls.at(-1).type==='query'&&$('dialog-backdrop').hidden);
   const previousProfiles=syntheticProfiles.splice(0);testSnapshot.gameCache=[];publish();
   await until(()=>!$('game-cache-list').children.length&&$('game-cache-status').textContent.length>0);
   await capture('cache-no-profiles');
   failQuery=true;$('game-cache-refresh').click();
   await until(()=>$('game-cache-status').classList.contains('error'));
   check('empty catalog preserves query failure',$('game-cache-status').textContent==='模拟查询失败'&&$('toast').hidden);
   failQuery=false;$('game-cache-refresh').click();
   await until(()=>$('game-cache-status').textContent==='还没有登录档案');
   syntheticProfiles.push(...previousProfiles);testSnapshot.gameCache=readyRows;publish();
   const svg=cacheButton.querySelector('svg'),svgRect=svg.getBoundingClientRect();
   result.cacheVisual={panelRect:(()=>{const r=panel.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}})(),
    iconRect:{x:svgRect.x,y:svgRect.y,width:svgRect.width,height:svgRect.height},theme:document.documentElement.dataset.dark||'light',settingsWasVisible};
  }catch(error){
   result.cacheDebug={panelHidden:panel.hidden,cacheCalls,cacheRowCount:document.querySelectorAll('#game-cache-list .cache-row').length,
    activeElement:document.activeElement?.id,settingsHidden:settings.hidden,
    rows:Array.from(document.querySelectorAll('#game-cache-list .cache-row')).map(row=>({id:row.dataset.profileId,
     size:row.querySelector('.cache-row-size')?.textContent,status:row.querySelector('.cache-row-status')?.textContent}))};
   throw error;
  }finally{
   try{await window.naruto.command({type:'region',value:originalRegion})}
   finally{handler.postMessage=postMessage;window.__narutoSnapshot=applySnapshot}
  }
 }

})();
