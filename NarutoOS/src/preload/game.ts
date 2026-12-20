import { msg, resolveText, setLanguage, onLanguageChange, interfaceStrings } from '../shared/i18n';
import { installFlashQuality } from '../compat/flash-quality';
import { ipcRenderer, webFrame } from 'electron';
import { isBrazilLoginPage, LoginNetworkFailure } from '../shared/brazil-login';
import { installBrazilLoginCompatibility } from '../compat/brazil-login';

// This preload never exposes a bridge to the website. Only these narrowly scoped
// messages can cross into the main process; it validates the actual WebContents origin.
const brazilLogin = isBrazilLoginPage(location.href);
if (brazilLogin) {
  const blocked = (target: EventTarget | null, keyboard: boolean) => target instanceof Element &&
    (keyboard ? target.matches('input[name="oasun"],input[name="oaspd"]') : !!target.closest('.login_btn')) &&
    !['ready', 'server-error'].includes(document.documentElement?.getAttribute('data-naruto-login') ?? '');
  document.addEventListener('click', event => { if (blocked(event.target, false)) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Enter' && blocked(event.target, true)) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  ipcRenderer.on('game:login-network-error', (_event, detail: LoginNetworkFailure) => {
    // Only fixed, non-secret metadata flows from main to the page; there is no
    // website-to-main API, and the page cannot invoke this IPC receiver.
    if (!isBrazilLoginPage(location.href)) return;
    void webFrame.executeJavaScript(`window.dispatchEvent(new CustomEvent('naruto:login-network-error',{detail:${JSON.stringify(detail)}}))`).catch(() => {});
  });
}
const overlayCopy = new Map<Element, { value: string; attribute?: string }>();
function setCopy(node: HTMLElement, value: string, attribute?: string) {
  overlayCopy.set(node, { value, attribute });
  if(attribute) node.setAttribute(attribute, resolveText(value)); else node.textContent=resolveText(value);
}
ipcRenderer.on('game:language', (_event, value) => setLanguage(value));
void ipcRenderer.invoke('game:language').then(setLanguage).catch(() => {});
onLanguageChange(() => {
  if(brazilLogin)void webFrame.executeJavaScript(`window.dispatchEvent(new CustomEvent('naruto:interface-language',{detail:${JSON.stringify(interfaceStrings())}}))`).catch(()=>{});
  for(const [node, binding] of overlayCopy) {
    if(!node.isConnected) overlayCopy.delete(node);
    else if(binding.attribute) node.setAttribute(binding.attribute, resolveText(binding.value));
    else node.textContent=resolveText(binding.value);
  }
});
async function invoke(channel: string, data: unknown) {
  const response = await ipcRenderer.invoke(channel, data);
  if (!response?.ok) throw new Error(msg('error.requestIncomplete'));
  return response.value;
}
document.addEventListener('DOMContentLoaded', () => {
  if (brazilLogin) {
    // webContents.executeJavaScript waits for all resources in Electron 11.
    // Capture runs before the website's jQuery DOM-ready cookie restoration.
    // webFrame runs now, so a stalled social SDK cannot delay the login guard.
    void webFrame.executeJavaScript(`(${installBrazilLoginCompatibility.toString()})(${JSON.stringify(interfaceStrings())})`).catch(() => {
      const button = document.querySelector('.login_btn');
      button?.setAttribute('aria-disabled', 'true');
      const note = document.createElement('p'); note.setAttribute('role', 'status');
      setCopy(note, msg('error.loginComponent')); button?.parentElement?.append(note);
    });
    const style = document.createElement('style');
    style.textContent = '.login_btn[aria-disabled="true"]{opacity:.55;cursor:default}.login_btn[aria-disabled="true"] a{cursor:default}';
    document.head?.append(style);
  }
}, { capture: true });

function applyDefaultQuality(value: unknown) {
  if (value === 'low' || value === 'medium' || value === 'high') {
    void webFrame.executeJavaScript(`(${installFlashQuality.toString()})(${JSON.stringify(value)})`).catch(() => {});
  }
}
ipcRenderer.on('game:quality', (_event, value) => applyDefaultQuality(value));
void invoke('game:quality', {}).then(applyDefaultQuality).catch(() => {});
