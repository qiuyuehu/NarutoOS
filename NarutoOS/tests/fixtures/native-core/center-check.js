void (async()=>{
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 async function until(fn){for(let i=0;i<100;i++){if(await fn())return;await pause(50)}throw Error('UI condition timeout')}
 const result={};
 try{
  await until(()=>window.naruto&&document.getElementById('lobby-current')&&!document.getElementById('lobby-current').disabled);
  result.art=!!document.getElementById('lobby-character').naturalWidth;
  await pause(800);
  result.canvasError=document.getElementById('lobby').dataset.canvasError||null;
  result.canvasPixels=['burst'].map(id=>{const c=document.getElementById(id);const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let count=0;for(let i=3;i<data.length;i+=4)if(data[i])count++;return count});
  result.background=result.canvasError===null&&result.canvasPixels.every(n=>n>100);
  if(!result.background)throw Error('主页网点／放射线未绘制：'+JSON.stringify({error:result.canvasError,pixels:result.canvasPixels}));
  document.getElementById('settings').click();await until(()=>!document.getElementById('settings-panel').hidden);
  result.settings=true;
  const visibleProfiles=()=>Array.from(document.querySelectorAll('#profile-list .profile-row[data-id]'),row=>row.dataset.id);
  const brazil=visibleProfiles();
  if(document.getElementById('center-auto-close').getAttribute('aria-checked')==='true'){document.getElementById('center-auto-close').click();await until(()=>document.getElementById('center-auto-close').getAttribute('aria-checked')==='false')}
  document.getElementById('close-settings').click();await until(()=>document.getElementById('settings-panel').hidden);
  document.getElementById('lobby-current').click();await until(()=>!document.getElementById('profile-deck').hidden);
  const capsuleY=document.querySelector('.lobby-capsule').getBoundingClientRect().top;
  const first=document.querySelector('#profile-deck .lobby-option');if(first.getAttribute('aria-selected')==='true')first.click();document.querySelector('#profile-deck .lobby-option').click();await until(()=>document.getElementById('open-game').getAttribute('aria-label').includes('1 个账号'));
  result.dockStable=Math.abs(document.querySelector('.lobby-capsule').getBoundingClientRect().top-capsuleY)<1;
  const start=document.getElementById('open-game');
  async function submit(previous){
   start.click();start.click();
   await until(async()=>{
    const {launch}=await window.naruto.state();
    return launch.requestId&&launch.requestId!==previous&&launch.phase==='accepted'&&!start.disabled;
   });
   return (await window.naruto.state()).launch.requestId;
  }
  result.firstBatch=await submit();
  document.getElementById('lobby-region').click();await until(()=>document.getElementById('current-region').dataset.region==='cn');
  document.getElementById('lobby-current').click();await until(()=>!document.getElementById('profile-deck').hidden);
  const china=visibleProfiles();
  result.profiles=new Set([...brazil,...china]).size;
  result.filtered=brazil.includes('br-1')&&!brazil.includes('cn-1')&&china.includes('cn-1')&&!china.includes('br-1');
  const options=document.querySelectorAll('#profile-deck .lobby-option');
  result.currentRegionOnly=options.length===1&&options[0].dataset.id==='cn-1'&&options[0].getAttribute('aria-selected')==='true'
   &&start.getAttribute('aria-label').includes('1 个账号')&&!document.getElementById('selection-summary').textContent.includes('巴西服');
  document.getElementById('lobby-current').click();
  result.secondBatch=await submit(result.firstBatch);
  result.quiet=!start.hasAttribute('title')&&['selection-summary','runtime-summary'].every(id=>getComputedStyle(document.getElementById(id)).display==='none');
  result.ok=result.quiet&&result.dockStable&&result.background&&result.art&&result.settings&&result.profiles>=2&&result.filtered&&
   !!result.firstBatch&&!!result.secondBatch&&result.firstBatch!==result.secondBatch&&result.currentRegionOnly;
 }catch(error){result.error=String(error);result.ok=false}
 window.__uiTestOutcome=result;
})();
