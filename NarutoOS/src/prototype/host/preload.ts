import type { ToolbarAPI } from './host-toolbar';
import { contextBridge, ipcRenderer } from 'electron';
const api: ToolbarAPI = {
  onFullscreen: (callback: (value: boolean) => void) => ipcRenderer.on('prototype:fullscreen', (_event, value) => callback(value)),
  command: (type: string, id?: string) => ipcRenderer.invoke('prototype:command', { type, id }),
  onState: callback => ipcRenderer.on('prototype:state', (_event, value) => callback(value))
};
contextBridge.exposeInMainWorld('prototypeHost', api);
