import { BriefNotice } from './brief-notice';
import { LaunchRequests } from './launch';
import { applyLanguage } from '../../renderer/i18n-dom';
import { msg, messageCode, setLanguage } from '../../shared/i18n';
import type { AppState, Preferences, RestartSetting } from '../../shared/model';
import { isObject, isPreferences } from '../../shared/contracts/common';
import { isCenterCommand, isSnapshot, validReply, type CenterMethod, type CenterResult, type Mutations,
  type NoPayload, type Payload, type Snapshot } from '../../shared/contracts/center';
// The browser receives fixed business commands only; role credentials remain native.
declare global { interface Window {
  webkit: { messageHandlers: { narutoCore: { postMessage(message: object): void } } };
  __narutoInitialState?: unknown;
  __narutoSnapshot(value: unknown): boolean;
  __narutoResponse(id: string, result: unknown): void;
} }
const browser = window;
const pending = new Map<string, { resolve: (value:unknown)=>void; reject:(reason:Error)=>void; timer:ReturnType<typeof setTimeout> }>();
// Earlier Monterey WebKit versions expose getRandomValues but lack randomUUID.
function requestUUID(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
function request<K extends NoPayload>(command: K): Promise<CenterResult<K>>;
function request<K extends keyof Mutations>(command: K, payload: Mutations[K] & { requestId: string; revision: number }): Promise<CenterResult<K>>;
function request<K extends Exclude<CenterMethod, keyof Mutations>>(command: K, payload: Payload<K>): Promise<CenterResult<K>>;
function request<K extends CenterMethod>(command: K, payload: unknown = {}): Promise<CenterResult<K>> {
  return new Promise((resolve, reject) => {
    const id = requestUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(msg('ui.no_response_yet_please_try_again_later')));
    }, 5000);
    pending.set(id, {
      resolve(value) {
        if (validReply(command, value)) resolve(value);
        else reject(new Error(msg('ui.operation_incomplete')));
      }, reject, timer
    });
    browser.webkit.messageHandlers.narutoCore.postMessage({ id, command, payload });
  });
}
browser.__narutoResponse = (id, result) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  if (isObject(result) && result.ok === true) return p.resolve(result.value);
  const reason = isObject(result) && (result.messageRef || result.message);
  p.reject(new Error(typeof reason === 'string' ? reason : msg('ui.operation_incomplete')));
};
let snapshot: Snapshot;
let refreshPending = false, selectionLimit = false, snapshotInvalid = false;
let autoCloseError = '';
const entryNotice = new BriefNotice(emit);
let entrySequence = 0;
let settingsOpen=false,profilePickerOpen=false,selectedRegion:'br'|'cn'='br',lastRegion:string|undefined;
let pickerIntent:'open'|'select'='select';
let lastCenterIntent:string|undefined;
const checkedByRegion:Record<'br'|'cn',Set<string>>={br:new Set(),cn:new Set()};
const initializedRegions=new Set<'br'|'cn'>();
const selectionRevision:Record<'br'|'cn',number>={br:0,cn:0};
const listeners=new Set<(state:AppState)=>void>();
function checked(){return checkedByRegion[selectedRegion]}
function selectableInRegion(id: string, region: 'br'|'cn') {
  return snapshot?.profiles.some(p =>
    p.id === id && p.region === region && !p.deleting && !p.cleanupStatus &&
    !snapshot.gameCache?.some(cache => cache.profileId === id && cache.status === 'clearing'));
}
function selectable(id: string) { return selectableInRegion(id,selectedRegion); }
const launchesByRegion:Record<'br'|'cn',LaunchRequests>=Object.fromEntries((['br','cn'] as const).map(region=>[region,new LaunchRequests({
  request, requestUUID, emit,
  profileName: id => snapshot.profiles.find(p => p.id === id)?.name || id,
  removeFromSelection(ids) {
    for (const id of ids) { if(checkedByRegion[region].delete(id))selectionRevision[region]++; }
  }
})])) as Record<'br'|'cn',LaunchRequests>;
function launchState() {
  return launchesByRegion[selectedRegion].view([...checked()].filter(selectable), !!snapshot?.reconciling, snapshot?.profiles || []);
}
// Compare persisted preferences with the launch snapshot. A missing component
// and a preference changed after launch both look inactive in the live flags.
function gameFeedback(): AppState['gameFeedback'] {
  const { hostPID, preferences: saved, reconciling } = snapshot;
  const runtime: unknown = snapshot.runtime;
  if (!hostPID || reconciling || refreshPending || !isObject(runtime) || runtime.cacheOnly !== false ||
      ('hostStopping' in snapshot && snapshot.hostStopping) || !isPreferences(runtime.preferences) ||
      (runtime.flash !== '34' && runtime.flash !== '31')) return;
  const start = runtime.preferences;
  const issues: string[] = [];
  const restart: RestartSetting[] = [];
  function compare(wanted: boolean, requested: boolean, active: unknown, key: RestartSetting, name: string) {
    if (typeof active !== 'boolean' || wanted === active) return;
    if (requested !== wanted) restart.push(key);
    else if (wanted) issues.push(msg('settings.unavailable', { name }));
  }
  compare(saved.localization, start.localization, runtime.localizationActive, 'localization', msg('ui.chinese_game_translation'));
  // A shared bridge may carry only speed patches or localization. Conversely,
  // localization can serve accepted resources if the assist bridge failed.
  const status = runtime.assists;
  const ready = isObject(status) && (status.bridge === true || runtime.localizationActive === true);
  const extras = isObject(status) && Array.isArray(status.extraResources) ? status.extraResources : [];
  const modules = isObject(status) && Array.isArray(status.modules) ? status.modules : [];
  const assists = ready && (modules.some(item => isObject(item) && item.state === 'ready') ||
    extras.some(item => isObject(item) && item.state === 'accepted' &&
      (item.variant === 'assist' || item.variant === 'localized-assist')));
  compare(saved.assistsEnabled, start.assistsEnabled, runtime.assistsActive && assists, 'assistsEnabled', msg('ui.assist_scripts'));
  if (saved.flash === '34' && runtime.flash === '34') {
    const speed = ready && extras.some(item => isObject(item) &&
      item.moduleId === 'game-speed-v1' && item.state === 'accepted');
    compare(saved.gameSpeed, start.gameSpeed, runtime.speedActive && speed, 'gameSpeed', msg('ui.game_speed'));
  }
  if (saved.flash !== runtime.flash) restart.push('flash');
  return { restart, unavailable: issues.join(' ') };
}
function state():AppState {
  const preferences={...snapshot.preferences,region:selectedRegion} as Preferences;
  const profiles=snapshot.profiles.map(p => ({ ...p, serverNote: p.serverNote ?? '' }));
  const runtime=snapshot?.runtime||{};
  const launch = launchState();
  const notice = refreshPending ? msg('ui.saved_refresh_pending') :
    snapshotInvalid ? msg('ui.operation_incomplete') :
    settingsOpen ? autoCloseError : selectionLimit ? msg('ui.launch_selection_limit_reached') : '';
  return {preferences,launch,refreshPending,entryNotice:entryNotice.phase,gameFeedback:gameFeedback(),tabs:[],activeId:null,settingsOpen,prompt:null,recovery:null,refresh:{enabled:false,label:msg('ui.refresh')},flash:{version:snapshot?.hostPID?(runtime.flash||preferences.flash):preferences.flash,available:true},localizationActive:!!runtime.localizationActive,assistsActive:!!runtime.assistsActive,speedActive:!!runtime.speedActive,notice,
    profiles,gameCache:snapshot.gameCache,selectedProfileId:launch.selectedIds[0]||snapshot.selectedByRegion[selectedRegion]||null,profileDiscovery:snapshot?'ready':'loading',profileError:'',canCreateProfile:snapshot.canCreateProfile,profilePickerOpen,profilePickerIntent:pickerIntent};
}
function emit() {
  if (!snapshot) return;
  if (settingsOpen) {
    for (const launches of Object.values(launchesByRegion)) launches.dismissSuccess();
  } else entryNotice.clear();
  document.documentElement.dataset.centerSettings = String(settingsOpen);
  for (const fn of listeners) fn(state());
  updateAutoCloseControl();
}
browser.__narutoSnapshot=value=>{
  if (!isSnapshot(value)) {
    snapshotInvalid = true;
    emit();
    return false;
  }
  snapshotInvalid = false;
  snapshot=value;setLanguage(value.preferences?.language);applyLanguage();
  if(value.centerIntent?.id && value.centerIntent.id!==lastCenterIntent){lastCenterIntent=value.centerIntent.id;if(value.centerIntent.page==='settings')settingsOpen=true;}
  if(lastRegion===undefined)selectedRegion=value.preferences.region||'br';lastRegion=selectedRegion;
  for(const region of ['br','cn'] as const){
    for(const id of checkedByRegion[region])if(!value.profiles.some(p=>p.id===id&&p.region===region&&!p.deleting&&!p.cleanupStatus))checkedByRegion[region].delete(id);
    if(!initializedRegions.has(region)){const id=value.selectedByRegion[region];if(id&&value.profiles.some(p=>p.id===id&&p.region===region&&!p.deleting&&!p.cleanupStatus))checkedByRegion[region].add(id);initializedRegions.add(region);}
  }
  for(const launches of Object.values(launchesByRegion))launches.observe(value.batches || []);
  emit();
  // Native may skip identical polls only after a live renderer has consumed
  // this state. Missing historical receipts depend on observe running again.
  return listeners.size > 0 && !refreshPending && !pending.size &&
    Object.values(launchesByRegion).every(launches => !launches.needsObservation);
};
if(browser.__narutoInitialState)browser.__narutoSnapshot(browser.__narutoInitialState);
const mutationIds=new Map<string,{requestId:string;revision:number;confirmed?:unknown}>();
async function sync(){const refreshed=await request('snapshot');if(refreshPending){refreshPending=false;for(const [key,identity] of mutationIds)if(identity.confirmed!==undefined)mutationIds.delete(key);}browser.__narutoSnapshot(refreshed);return state();}
async function mutate<K extends keyof Mutations>(command: K, payload: Mutations[K]) {
  const key = JSON.stringify([command, payload]);
  let identity = mutationIds.get(key);
  if (!identity) {
    identity = { requestId: requestUUID(), revision: snapshot.revision };
    mutationIds.set(key, identity);
  }
  if(identity.confirmed!==undefined){try{await sync();}catch{refreshPending=true;emit();}return identity.confirmed as CenterResult<K>;}
  try {
    // Retry only an explicit pre-write refusal. Keep the original revision
    // so another creation during authorisation still produces a conflict.
    for (let attempt = 0; ; attempt++) {
      let result;
      try { result = await request(command, { ...identity, ...payload }); }
      catch (error) {
        if (command !== 'catalog.create' || messageCode(error) !== 'error.slotsPending' || attempt >= 12) throw error;
        await new Promise(resolve => setTimeout(resolve, 150));
        continue;
      }
      // Remember the receipt until refresh succeeds. A retry with the same
      // payload then only rereads the snapshot and cannot write twice.
      identity.confirmed=result;
      try { await sync();mutationIds.delete(key); }
      catch { refreshPending=true;emit(); }
      return result;
    }
  } catch (error) {
    await sync().catch(() => {});
    if (['error.preferenceConflict', 'error.profileConflict', 'error.slotsPending', 'error.slotsUnavailable'].includes(messageCode(error))) mutationIds.delete(key);
    throw error;
  }
}
let regionWriteQueue:Promise<void>=Promise.resolve();
let regionWriteSequence=0;
function launch(profileId?: string) {
  selectionLimit = false;
  const region=selectedRegion;
  const controller=launchesByRegion[region];
  const ids = profileId === undefined ? controller.view([...checkedByRegion[region]].filter(id=>selectableInRegion(id,region)), !!snapshot?.reconciling, snapshot?.profiles||[]).selectedIds : [profileId];
  return controller.submit(ids, () => {
    const current = launchState();
    return selectedRegion===region && !snapshot?.reconciling && ids.every(id => selectableInRegion(id,region) && !current.pendingIds.includes(id)) &&
      (profileId !== undefined || (ids.length === current.selectedIds.length && ids.every((id, i) => id === current.selectedIds[i])));
  });
}
async function command(input:unknown):Promise<void|boolean>{
  if (!isCenterCommand(input)) throw new Error(msg('ui.command_or_role_is_not_available'));
  switch(input.type){
    case 'settings':settingsOpen=!settingsOpen;emit();return;
    case 'home':settingsOpen=false;profilePickerOpen=false;emit();return;
    case 'region':{
      selectionLimit=false;
      selectedRegion=input.value;const sequence=++regionWriteSequence;emit();
      regionWriteQueue=regionWriteQueue.catch(()=>{}).then(async()=>{
        if(sequence!==regionWriteSequence)return;
        try { await mutate('preferences.patch',{key:'region',value:input.value}); }
        catch(error) { if(sequence===regionWriteSequence){selectedRegion=snapshot.preferences.region||'br';emit();} throw error; }
      });
      return regionWriteQueue;
    }
    case 'profile-start':return launch();
    case 'profile-open':return launch(input.id);
    case 'profile-select':{
      const profile=snapshot.profiles.find(p=>p.id===input.id);const region=selectedRegion;
      if(profile?.region!==region||!selectable(input.id))return;
      const revision=selectionRevision[region];
      await mutate('catalog.select',{id:input.id});
      if(selectionRevision[region]===revision&&snapshot.profiles.some(p=>p.id===input.id&&p.region===region&&!p.deleting&&!p.cleanupStatus)){
        checkedByRegion[region].clear();checkedByRegion[region].add(input.id);selectionRevision[region]++;if(selectedRegion===region)profilePickerOpen=false;selectionLimit=false;emit();
      }
      return;
    }
    case 'profile-toggle':if(selectable(input.id)){const selection=checked();if(selection.has(input.id)){selection.delete(input.id);selectionLimit=false;}else if(selection.size<20){selection.add(input.id);selectionLimit=false;}else selectionLimit=true;selectionRevision[selectedRegion]++;emit();}return;
    case 'profiles-all':{const available=snapshot.profiles.filter(p=>selectable(p.id));if(available.length>20){selectionLimit=true;emit();return;}checked().clear();for(const profile of available)checked().add(profile.id);selectionRevision[selectedRegion]++;selectionLimit=false;emit();return;}
    case 'profiles-clear':checked().clear();selectionRevision[selectedRegion]++;selectionLimit=false;emit();return;
    case 'profile-create':await mutate('catalog.create',{region:selectedRegion,name:input.name,serverNote:input.serverNote});return;
    case 'profile-update':await mutate('catalog.update',input);return;
    case 'profile-delete':await mutate('catalog.delete',{id:input.id});return;
    case 'cache-query':snapshot=await request('cache.query');emit();return;
    case 'cache-clear':await mutate('cache.clear',{id:input.id});return;
    case 'profiles-picker':case 'new':pickerIntent=input.type==='new'?'open':'select';profilePickerOpen=true;emit();return;
    case 'profiles-close-picker':profilePickerOpen=false;emit();return;
    case 'profiles-retry':await sync();return;
    case 'overlay':return;
    case 'open-github':await request('about.open');return;
    case 'check-update':await request('update.check');return;
    case 'language':await mutate('preferences.patch',{key:'language',value:input.value});return;
    case 'quality':await mutate('preferences.patch',{key:'quality',value:input.value});return;
    case 'localization':await mutate('preferences.patch',{key:'localization',value:input.value});return;
    case 'assists':await mutate('preferences.patch',{key:'assistsEnabled',value:input.value});return;
    case 'game-speed':await mutate('preferences.patch',{key:'gameSpeed',value:input.value});return;
    case 'theme':await mutate('preferences.patch',{key:'theme',value:input.value});return;
    case 'cn-entry': {
      const sequence = ++entrySequence;
      const changed = snapshot.preferences.cnEntry !== input.value;
      entryNotice.clear();
      emit();
      const saved = await mutate('preferences.patch', { key: 'cnEntry', value: input.value });
      if (sequence === entrySequence && changed && settingsOpen && !refreshPending &&
          saved.preferences.cnEntry === input.value && snapshot.preferences.cnEntry === input.value) {
        entryNotice.show();
        emit();
      }
      return;
    }
    case 'flash':await mutate('preferences.patch',{key:'flash',value:input.version});return;
    case 'mute':await mutate('preferences.patch',{key:'muted',value:!snapshot.preferences.muted});return;
    case 'lobby-motion':await mutate('preferences.patch',{key:'lobbyMotion',value:input.value});return;
    default:input satisfies never;throw new Error(msg('ui.command_or_role_is_not_available'));
  }
}
// Existing renderer app.ts consumes the same small UI interface used by Electron.
browser.naruto={state:async()=>snapshot?state():sync(),command,onState:fn=>{listeners.add(fn);return()=>listeners.delete(fn)},
  credentials:async()=>(await request('credentials.metadata')).records,
  credentialSites:async()=>[{id:'br',label:msg('region.br')},{id:'cn',label:msg('region.cn')}],
  addCredential:(siteId,username,password,expected)=>request('credentials.addManual',{siteId,username,password,expected}),
  reveal:async(id:string)=>(await request('credentials.reveal',{id})).password,
  edit:async(id:string,username:string,password:string,expectedVersion?:string)=>{const r=(await request('credentials.metadata')).records.find(r=>r.id===id);if(!r)throw new Error(msg('ui.record_no_longer_exists'));await request('credentials.edit',{id,origin:r.origin,username,password,expectedVersion});},
  remove:async id=>{await request('credentials.remove',{id})}};
function updateAutoCloseControl(){
  const auto=document.getElementById('center-auto-close');if(auto)auto.setAttribute('aria-checked',String(snapshot?.preferences.autoClose!==false));
}
window.addEventListener('DOMContentLoaded',()=>{
  document.getElementById('center-auto-close')!.onclick = async () => {
    try {
      await mutate('preferences.patch', { key: 'autoClose', value: !snapshot.preferences.autoClose });
      autoCloseError = '';
    } catch (error) {
      autoCloseError = error instanceof Error ? error.message : msg('ui.operation_incomplete');
    }
    emit();
  };
  const dialog=document.getElementById('dialog-backdrop')!,settingsPanel=document.getElementById('settings-panel')!;
  const observer=new MutationObserver(()=>{
    const dirty=!dialog.hidden;
    browser.webkit.messageHandlers.narutoCore.postMessage({command:'ui.state',payload:{dirty,settingsOpen:!settingsPanel.hidden}});
  });observer.observe(dialog,{attributes:true,attributeFilter:['hidden']});observer.observe(settingsPanel,{attributes:true,attributeFilter:['hidden']});
  updateAutoCloseControl();
});
