import electron from 'electron';

const { contextBridge, ipcRenderer } = electron;

const api = {
  getCapabilities: () => ipcRenderer.invoke('app:capabilities'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
  pickSaveDir: () => ipcRenderer.invoke('dialog:pick-save-dir'),
  openSaveDir: () => ipcRenderer.invoke('shell:open-save-dir'),
  openPath: (p: string) => ipcRenderer.invoke('shell:open-path', p),
  windowAction: (a: 'minimize' | 'maximize' | 'close') => ipcRenderer.invoke('window:action', a),

  getSources: () => ipcRenderer.invoke('recorder:sources'),
  startSession: (payload: unknown) => ipcRenderer.invoke('recorder:start-session', payload),
  prepareCapture: (sourceId: string, systemAudio: boolean) => ipcRenderer.invoke('recorder:prepare-capture', sourceId, systemAudio),
  appendChunk: (sessionId: string, chunk: ArrayBuffer) => ipcRenderer.invoke('recorder:append', sessionId, chunk),
  saveThumbnail: (sessionId: string, dataUrl: string) => ipcRenderer.invoke('recorder:thumbnail', sessionId, dataUrl),
  finalizeSession: (payload: unknown) => ipcRenderer.invoke('recorder:finalize', payload),
  cancelSession: (sessionId: string) => ipcRenderer.invoke('recorder:cancel-session', sessionId),
  setStatus: (status: unknown) => ipcRenderer.invoke('recorder:status', status),

  // 区域框选
  selectRegion: (screenSourceId: string) => ipcRenderer.invoke('region:select', screenSourceId),
  getRegionInit: () => ipcRenderer.invoke('region:get-init'),
  submitRegion: (rect: unknown) => ipcRenderer.invoke('region:submit', rect),
  cancelRegion: () => ipcRenderer.invoke('region:cancel'),
  onRegionInit: (cb: (payload: unknown) => void) => {
    const h = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('region:init', h);
    return () => ipcRenderer.removeListener('region:init', h);
  },

  listRecordings: () => ipcRenderer.invoke('history:list'),
  openRecording: (id: string) => ipcRenderer.invoke('history:open', id),
  revealRecording: (id: string) => ipcRenderer.invoke('history:reveal', id),
  removeRecording: (id: string, deleteFile: boolean) => ipcRenderer.invoke('history:remove', id, deleteFile),

  overlayAction: (action: 'toggle' | 'pause' | 'stop' | 'show-window' | 'toggle-mic' | 'toggle-camera') => ipcRenderer.invoke('overlay:action', action),
  overlayDragBegin: () => ipcRenderer.invoke('overlay:drag-begin'),
  overlayDragMove: () => ipcRenderer.invoke('overlay:drag-move'),
  overlayDragEnd: () => ipcRenderer.invoke('overlay:drag-end'),
  quitReady: () => ipcRenderer.invoke('app:quit-ready'),

  onControl: (cb: (action: string) => void) => {
    const h = (_e: unknown, action: string) => cb(action);
    ipcRenderer.on('control-action', h);
    return () => ipcRenderer.removeListener('control-action', h);
  },
  onStatus: (cb: (status: unknown) => void) => {
    const h = (_e: unknown, status: unknown) => cb(status);
    ipcRenderer.on('status:update', h);
    return () => ipcRenderer.removeListener('status:update', h);
  },
  onOverlayState: (cb: (status: unknown) => void) => {
    const h = (_e: unknown, status: unknown) => cb(status);
    ipcRenderer.on('overlay:state', h);
    return () => ipcRenderer.removeListener('overlay:state', h);
  },
  onHotkeys: (cb: (state: unknown) => void) => {
    const h = (_e: unknown, state: unknown) => cb(state);
    ipcRenderer.on('hotkeys:changed', h);
    return () => ipcRenderer.removeListener('hotkeys:changed', h);
  },
  onQuitRequested: (cb: () => void) => {
    const h = () => cb();
    ipcRenderer.on('app:quit-requested', h);
    return () => ipcRenderer.removeListener('app:quit-requested', h);
  },
  log: (msg: string) => {
    console.log(msg);
  },
};

contextBridge.exposeInMainWorld('jiurec', api);

export type JiurecApi = typeof api;
