void (async()=>{
 const $=id=>document.getElementById(id);
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 async function until(fn){
  for(let i=0;i<300;i++){if(await fn())return;await pause(80)}
  throw Error('edit guard timed out');
 }
 try{
  await until(()=>window.naruto&&!$('open-game').disabled);
  if(!(await window.naruto.state()).preferences.autoClose)throw Error('expected auto-close enabled');
  $('open-game').click();
  $('settings').click();
  await until(()=>!$('settings-panel').hidden);
  document.querySelector('[data-settings-page="accounts"]').click();
  const edit=document.querySelector('#profile-list [data-action="edit"]');
  edit.click();
  await until(()=>!$('dialog-backdrop').hidden);
  $('edit-server-note').value='unsaved fixture';
  await until(async()=>{
   const state=await window.naruto.state();
   return state.launch.phase==='accepted'&&state.profiles.find(profile=>profile.id===state.launch.selectedIds[0])?.runtimeStatus==='ready';
  });
  await pause(1500);
  if($('dialog-backdrop').hidden||$('edit-server-note').value!=='unsaved fixture'||document.hidden)throw Error('editor lost before cancellation');
  $('dialog-cancel').click();
  await pause(1200);
  if(!$('dialog-backdrop').hidden||$('settings-panel').hidden||document.hidden)throw Error('settings lost after cancelling edit');
  window.__uiTestOutcome={ok:true,id:(await window.naruto.state()).launch.requestId};
  await pause(1700);
  $('close-settings').click();
 }catch(error){window.__uiTestOutcome={ok:false,error:String(error)}}
})();
