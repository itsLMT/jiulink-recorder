/**
 * 啾录屏 主进程：窗口 / 悬浮控制条 / 托盘 / 全局快捷键 / 桌面源枚举 / 区域框选 / 录制会话与素材库 IPC。
 * 画面与声音的采集在渲染层（getDisplayMedia + MediaRecorder 原生 H.264/AAC），
 * 主进程负责把数据块流式写入磁盘、停止后封装、维护素材库与托盘状态。
 */
import electron from 'electron';
import type { BrowserWindow as BrowserWindowT, Tray as TrayT } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {
  Capabilities,
  FinalizePayload,
  HotkeyState,
  OutputFormat,
  RecorderStatus,
  RecordingItem,
  RegionRect,
  RegionSelection,
  Settings,
  SourceInfo,
  SourceType,
  StartSessionPayload,
  StartSessionResult,
} from '../shared/types';
import { IDLE_STATUS } from '../shared/types';
import { loadSettings, saveSettings } from './settings';
import { getStoredRecording, listRecordings, removeRecording } from './history';
import { RecordingSessions } from './sessions';

const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  desktopCapturer,
  screen,
  session,
  globalShortcut,
  Tray,
  Menu,
  nativeImage,
  Notification,
  shell,
} = electron;

let mainWindow: BrowserWindowT | null = null;
let overlayWindow: BrowserWindowT | null = null;
let tray: TrayT | null = null;
let sessions: RecordingSessions | null = null;
let allowQuit = false;
let status: RecorderStatus = { ...IDLE_STATUS };
let hotkeyState: HotkeyState = {
  toggle: { accelerator: 'F9', registered: false },
  pause: { accelerator: 'F10', registered: false },
  mic: { accelerator: '', registered: false },
  camera: { accelerator: '', registered: false },
  registered: false,
};
let registeredAccels: string[] = [];
let pendingCapture: { sourceId: string; systemAudio: boolean } | null = null;
/** 悬浮条拖动会话：按下时的光标与窗口位置、最近一次落点、是否真的移动过 */
let overlayDrag: { cursor: { x: number; y: number }; pos: [number, number]; last: [number, number]; moved: boolean } | null = null;
const logs: string[] = [];

// ————————————————————————— 区域框选 —————————————————————————
interface RegionContext {
  sourceId: string;
  displayId: string;
  displayName: string;
  displayBounds: RegionRect;
  scaleFactor: number;
  preview: string;
  width: number;
  height: number;
}
let regionWindow: BrowserWindowT | null = null;
let regionContext: RegionContext | null = null;
let regionResolve: ((value: RegionSelection | null) => void) | null = null;

function log(msg: string): void {
  const line = `${new Date().toISOString()} ${msg}`;
  logs.push(line);
  if (logs.length > 800) logs.shift();
  if (!app.isPackaged) console.log(line);
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(path.join(app.getPath('userData'), 'jiulink-recorder.log'), logs.join('\n'), 'utf8');
  } catch {
    /* 日志写盘失败继续业务 */
  }
}

function resourcePath(...parts: string[]): string {
  if (app.isPackaged) return path.join(process.resourcesPath, ...parts);
  return path.join(app.getAppPath(), ...parts);
}

function appPath(...parts: string[]): string {
  return path.join(app.getAppPath(), ...parts);
}

function iconIco(): string {
  const candidates = [resourcePath('icon.ico'), resourcePath('icon.png'), appPath('assets', 'icon', 'app.ico'), appPath('assets', 'icon', 'app.png')];
  return candidates.find((p) => fs.existsSync(p)) ?? '';
}

function iconPng(): string {
  const candidates = [resourcePath('icon.png'), resourcePath('icon.ico'), appPath('assets', 'icon', 'app.png'), appPath('assets', 'icon', 'app.ico')];
  return candidates.find((p) => fs.existsSync(p)) ?? '';
}

function resolveFfmpeg(): string | null {
  const candidates = [
    app.isPackaged ? path.join(process.resourcesPath, 'bin', 'ffmpeg.exe') : '',
    appPath('assets', 'bin', 'ffmpeg.exe'),
    path.join(process.cwd(), 'assets', 'bin', 'ffmpeg.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function defaultSaveDir(): string {
  try {
    return path.join(app.getPath('videos'), '啾录屏');
  } catch {
    return path.join(app.getPath('downloads'), '啾录屏');
  }
}

function send(win: BrowserWindowT | null, channel: string, payload?: unknown): void {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send(channel, payload);
  } catch {
    /* 页面正在切换 */
  }
}

function isBusy(): boolean {
  return status.phase !== 'idle';
}

function fmtClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function notify(title: string, body: string, onClick?: () => void): void {
  if (!Notification.isSupported()) return;
  try {
    const n = new Notification({ title, body, icon: iconPng() || undefined, silent: false });
    if (onClick) n.on('click', onClick);
    n.show();
  } catch {
    /* 系统通知服务缺席 */
  }
}

/** 只允许打开保存目录、默认视频目录、配置目录以及素材库中记录的目录 */
function isAllowedLocalPath(target: string): boolean {
  if (typeof target !== 'string' || !target.trim()) return false;
  const roots = [loadSettings().saveDir, defaultSaveDir(), app.getPath('videos'), app.getPath('userData')].filter(
    (x): x is string => typeof x === 'string' && x.length > 0,
  );
  for (const item of listRecordings()) roots.push(path.dirname(item.filePath));
  const resolved = path.resolve(target);
  return roots.some((root) => {
    const rel = path.relative(path.resolve(root), resolved);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

// ————————————————————————— 窗口 —————————————————————————
function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 980,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#F5F6F8',
    title: '啾录屏',
    icon: iconIco() || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('close', (e) => {
    if (allowQuit) return;
    if (isBusy() || loadSettings().minimizeToTray) {
      e.preventDefault();
      mainWindow?.hide();
      return;
    }
    allowQuit = true;
    app.quit();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const devUrl = process.env.JIULINK_REC_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    mainWindow.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file://')) event.preventDefault();
    });
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
}

function positionOverlay(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  try {
    const [w, h] = overlayWindow.getSize();
    const saved = loadSettings();
    if (typeof saved.overlayX === 'number' && Number.isFinite(saved.overlayX) && typeof saved.overlayY === 'number' && Number.isFinite(saved.overlayY)) {
      // 恢复上次拖动后的位置；显示器布局或分辨率变化后自动收回可见区域
      const point = { x: Math.round(saved.overlayX + w / 2), y: Math.round(saved.overlayY + h / 2) };
      const area = screen.getDisplayNearestPoint(point).workArea;
      const x = Math.max(area.x, Math.min(area.x + area.width - w, Math.round(saved.overlayX)));
      const y = Math.max(area.y, Math.min(area.y + area.height - h, Math.round(saved.overlayY)));
      overlayWindow.setPosition(x, y);
      return;
    }
    const area = screen.getPrimaryDisplay().workArea;
    overlayWindow.setPosition(area.x + Math.round((area.width - w) / 2), area.y + area.height - h - 26);
  } catch {
    /* 忽略定位失败 */
  }
}

/** 让悬浮条对屏幕采集隐身（Windows WDA_EXCLUDEFROMCAPTURE）；窗口显示后再应用一次更稳妥 */
function protectOverlay(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  try {
    overlayWindow.setContentProtection(true);
  } catch (e) {
    log(`[overlay] content protection failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function createOverlayWindow(): void {
  overlayWindow = new BrowserWindow({
    width: 396,
    height: 60,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    title: '啾录屏 · 悬浮控制条',
    icon: iconIco() || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  // 让控制条对屏幕采集隐身：录整屏或含底部区域的选区时，成片里不会出现控制条本身
  protectOverlay();
  overlayWindow.on('show', () => protectOverlay());
  try {
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    /* 旧系统忽略 */
  }
  positionOverlay();
  void overlayWindow.loadFile(path.join(__dirname, '..', 'dist', 'overlay.html'));
  overlayWindow.on('close', (e) => {
    if (!allowQuit) {
      e.preventDefault();
      overlayWindow?.hide();
    }
  });
  overlayWindow.on('closed', () => {
    overlayWindow = null;
  });
}

/** 把悬浮条移动到「起始位置 + 系统光标位移」，并夹在当前光标所在显示器的工作区内 */
function dragOverlayToCursor(): [number, number] | null {
  if (!overlayDrag || !overlayWindow || overlayWindow.isDestroyed()) return null;
  try {
    const cursor = screen.getCursorScreenPoint();
    const [w, h] = overlayWindow.getSize();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    let x = overlayDrag.pos[0] + (cursor.x - overlayDrag.cursor.x);
    let y = overlayDrag.pos[1] + (cursor.y - overlayDrag.cursor.y);
    x = Math.max(area.x, Math.min(area.x + area.width - w, x));
    y = Math.max(area.y, Math.min(area.y + area.height - h, y));
    const nx = Math.round(x);
    const ny = Math.round(y);
    if (nx !== overlayDrag.last[0] || ny !== overlayDrag.last[1]) {
      overlayWindow.setPosition(nx, ny, false);
      overlayDrag.last = [nx, ny];
      if (nx !== overlayDrag.pos[0] || ny !== overlayDrag.pos[1]) overlayDrag.moved = true;
    }
    return overlayDrag.last;
  } catch {
    return null;
  }
}

function showOverlayBar(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (!loadSettings().showOverlay) return;
  overlayDrag = null;
  positionOverlay();
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.showInactive();
  protectOverlay();
  setTimeout(() => protectOverlay(), 120);
}

// ————————————————————————— 区域框选 —————————————————————————
async function openRegionSelector(screenSourceId: string): Promise<RegionSelection | null> {
  if (regionWindow) {
    regionWindow.focus();
    return null;
  }
  try {
    const displays = screen.getAllDisplays();
    const quick = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
    const chosen = quick.find((s) => s.id === screenSourceId) ?? quick[0];
    if (!chosen) return null;
    const display = displays.find((d) => String(d.id) === String(chosen.display_id)) ?? displays[0] ?? screen.getPrimaryDisplay();
    const snapW = Math.max(1, Math.round(display.bounds.width * display.scaleFactor));
    const snapH = Math.max(1, Math.round(display.bounds.height * display.scaleFactor));
    const shots = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: snapW, height: snapH } });
    const shot = shots.find((s) => s.id === chosen.id) ?? shots.find((s) => s.display_id === chosen.display_id) ?? shots[0];
    if (!shot || shot.thumbnail.isEmpty()) return null;
    const preview = `data:image/jpeg;base64,${shot.thumbnail.toJPEG(93).toString('base64')}`;
    const displayIndex = Math.max(0, displays.findIndex((d) => d.id === display.id));
    const ctx: RegionContext = {
      sourceId: shot.id,
      displayId: String(display.id),
      displayName: display.label || (displayIndex === 0 ? '主屏幕' : `屏幕 ${displayIndex + 1}`),
      displayBounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height },
      scaleFactor: display.scaleFactor || 1,
      preview,
      width: display.bounds.width,
      height: display.bounds.height,
    };

    return await new Promise<RegionSelection | null>((resolve) => {
      regionContext = ctx;
      regionResolve = resolve;
      const win = new BrowserWindow({
        x: display.bounds.x,
        y: display.bounds.y,
        width: display.bounds.width,
        height: display.bounds.height,
        frame: false,
        resizable: true,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: true,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        backgroundColor: '#0B0D12',
        title: '选择录制区域',
        icon: iconIco() || undefined,
        webPreferences: {
          preload: path.join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          backgroundThrottling: false,
        },
      });
      regionWindow = win;
      win.setAlwaysOnTop(true, 'screen-saver');
      try {
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      } catch {
        /* 旧系统忽略 */
      }
      win.on('closed', () => {
        if (regionWindow === win) regionWindow = null;
        regionContext = null;
        const pending = regionResolve;
        regionResolve = null;
        if (pending) pending(null);
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) mainWindow.focus();
      });
      win.once('ready-to-show', () => {
        if (win.isDestroyed()) return;
        win.show();
        // 以全屏方式盖住整块显示器（包括任务栏区域），保证视口坐标与显示器 DIP 坐标一一对应
        win.setFullScreen(true);
        win.focus();
      });
      win.webContents.once('did-finish-load', () => {
        if (win.isDestroyed()) return;
        win.webContents.send('region:init', { preview: ctx.preview, width: ctx.width, height: ctx.height, displayName: ctx.displayName });
      });
      void win.loadFile(path.join(__dirname, '..', 'dist', 'region.html'));
    });
  } catch (e) {
    log(`[region] open failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

function submitRegion(raw: unknown): boolean {
  const win = regionWindow;
  const ctx = regionContext;
  const resolve = regionResolve;
  if (!win || !ctx || !resolve) return false;
  const r = (raw ?? {}) as Record<string, unknown>;
  const x = Math.max(0, Math.min(ctx.width, Math.round(Number(r.x) || 0)));
  const y = Math.max(0, Math.min(ctx.height, Math.round(Number(r.y) || 0)));
  const width = Math.max(0, Math.min(ctx.width - x, Math.round(Number(r.width) || 0)));
  const height = Math.max(0, Math.min(ctx.height - y, Math.round(Number(r.height) || 0)));
  if (width < 8 || height < 8) return false;
  const selection: RegionSelection = {
    sourceId: ctx.sourceId,
    displayId: ctx.displayId,
    displayName: ctx.displayName,
    rect: { x, y, width, height },
    displayBounds: ctx.displayBounds,
    scaleFactor: ctx.scaleFactor,
    preview: ctx.preview,
  };
  regionResolve = null;
  regionContext = null;
  resolve(selection);
  if (!win.isDestroyed()) win.close();
  return true;
}

// ————————————————————————— 托盘 —————————————————————————
function rebuildTrayMenu(): void {
  if (!tray) return;
  const busy = isBusy();
  const label =
    status.phase === 'recording'
      ? `● 录制中  ${fmtClock(status.elapsedMs)}`
      : status.phase === 'paused'
        ? `⏸ 已暂停  ${fmtClock(status.elapsedMs)}`
        : status.phase === 'finalizing'
          ? '正在保存录制…'
          : '当前未在录制';
  const menu = Menu.buildFromTemplate([
    { label: '显示啾录屏', click: () => showMainWindow() },
    { type: 'separator' },
    { label, enabled: false },
    {
      label: '停止录制',
      enabled: busy && status.phase !== 'finalizing',
      click: () => forwardControl('stop'),
    },
    {
      label: status.phase === 'paused' ? '继续录制' : '暂停录制',
      enabled: status.phase === 'recording' || status.phase === 'paused',
      click: () => forwardControl('pause'),
    },
    {
      label: status.micOn ? '关闭麦克风' : '打开麦克风',
      enabled: busy && status.micAvailable && status.phase !== 'finalizing',
      click: () => forwardControl('toggle-mic'),
    },
    {
      label: status.cameraOn ? '隐藏摄像头画中画' : '显示摄像头画中画',
      enabled: busy && status.cameraAvailable && status.phase !== 'finalizing',
      click: () => forwardControl('toggle-camera'),
    },
    { type: 'separator' },
    {
      label: '打开保存目录',
      click: () => {
        const dir = loadSettings().saveDir || defaultSaveDir();
        fs.mkdirSync(dir, { recursive: true });
        void shell.openPath(dir);
      },
    },
    { type: 'separator' },
    {
      label: '退出啾录屏',
      click: () => {
        if (isBusy()) send(mainWindow, 'app:quit-requested');
        else {
          allowQuit = true;
          app.quit();
        }
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(busy ? `啾录屏 · ${status.phase === 'paused' ? '已暂停' : status.phase === 'finalizing' ? '保存中' : '录制中'} ${fmtClock(status.elapsedMs)}` : '啾录屏 · 随时开录');
}

function createTray(): void {
  const p = iconPng();
  if (!p) return;
  const image = nativeImage.createFromPath(p);
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip('啾录屏 · 随时开录');
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  rebuildTrayMenu();
}

// ————————————————————————— 状态与快捷键 —————————————————————————
function setStatus(raw: RecorderStatus): void {
  const prev = status;
  const rawType = raw?.sourceType;
  status = {
    phase: ['idle', 'recording', 'paused', 'finalizing'].includes(raw?.phase) ? raw.phase : 'idle',
    elapsedMs: Math.max(0, Number(raw?.elapsedMs) || 0),
    sourceName: String(raw?.sourceName ?? '').slice(0, 200),
    sourceType: rawType === 'window' || rawType === 'region' ? rawType : 'screen',
    width: Math.max(0, Math.round(Number(raw?.width) || 0)),
    height: Math.max(0, Math.round(Number(raw?.height) || 0)),
    fps: Math.max(0, Math.round((Number(raw?.fps) || 0) * 100) / 100),
    micOn: raw?.micOn === true,
    micAvailable: raw?.micAvailable === true,
    systemAudioOn: raw?.systemAudioOn === true,
    cameraOn: raw?.cameraOn === true,
    cameraAvailable: raw?.cameraAvailable === true,
    format: raw?.format === 'webm' ? 'webm' : 'mp4',
  };
  send(mainWindow, 'status:update', status);
  send(overlayWindow, 'overlay:state', status);
  const busy = status.phase !== 'idle';
  if (busy) {
    // 仅在悬浮条尚未显示时定位并展示；录制中每 500ms 的状态刷新不再重置位置，避免打断用户拖动
    if (!overlayWindow?.isVisible()) showOverlayBar();
    if (prev.phase === 'idle' && loadSettings().minimizeMainOnRecord) mainWindow?.hide();
  } else {
    overlayDrag = null;
    overlayWindow?.hide();
    if (prev.phase !== 'idle') showMainWindow();
  }
  rebuildTrayMenu();
}

function forwardControl(action: string): void {
  if (action === 'show-window') {
    showMainWindow();
    return;
  }
  // 区域框选进行中，忽略录制指令，避免把选择器录进去
  if (regionWindow) return;
  if (action === 'toggle' || action === 'pause' || action === 'stop' || action === 'toggle-mic' || action === 'toggle-camera') {
    send(mainWindow, 'control-action', action);
  }
}

function registerOneHotkey(acc: string, action: string): boolean {
  if (!acc) return false;
  try {
    const ok = globalShortcut.register(acc, () => forwardControl(action));
    if (ok) registeredAccels.push(acc);
    return ok;
  } catch {
    return false;
  }
}

function registerHotkeys(): void {
  for (const acc of registeredAccels) {
    try {
      globalShortcut.unregister(acc);
    } catch {
      /* 忽略 */
    }
  }
  registeredAccels = [];
  const s = loadSettings();
  const toggleAcc = s.hotkeyToggle || 'F9';
  const pauseAcc = s.hotkeyPause || 'F10';
  if (!s.hotkeysEnabled) {
    hotkeyState = {
      toggle: { accelerator: toggleAcc, registered: false },
      pause: { accelerator: pauseAcc, registered: false },
      mic: { accelerator: s.hotkeyMic, registered: false },
      camera: { accelerator: s.hotkeyCamera, registered: false },
      registered: false,
    };
    log('[hotkeys] disabled');
    send(mainWindow, 'hotkeys:changed', hotkeyState);
    return;
  }
  const okToggle = registerOneHotkey(toggleAcc, 'toggle');
  const okPause = registerOneHotkey(pauseAcc, 'pause');
  const okMic = registerOneHotkey(s.hotkeyMic, 'toggle-mic');
  const okCam = registerOneHotkey(s.hotkeyCamera, 'toggle-camera');
  hotkeyState = {
    toggle: { accelerator: toggleAcc, registered: okToggle },
    pause: { accelerator: pauseAcc, registered: okPause },
    mic: { accelerator: s.hotkeyMic, registered: okMic },
    camera: { accelerator: s.hotkeyCamera, registered: okCam },
    registered: okToggle && okPause,
  };
  log(`[hotkeys] toggle=${toggleAcc}:${okToggle} pause=${pauseAcc}:${okPause} mic=${s.hotkeyMic || '-'}:${okMic} camera=${s.hotkeyCamera || '-'}:${okCam}`);
  send(mainWindow, 'hotkeys:changed', hotkeyState);
}

function syncOverlayVisibility(): void {
  if (isBusy() && loadSettings().showOverlay) showOverlayBar();
  else overlayWindow?.hide();
}

// ————————————————————————— 桌面采集 —————————————————————————
function setupDisplayCapture(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = ['media', 'display-capture', 'audioCapture', 'videoCapture', 'mediaKeySystem', 'clipboard-read', 'clipboard-sanitized-write'];
    callback(allowed.includes(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => ['media', 'display-capture', 'audioCapture', 'videoCapture', 'mediaKeySystem'].includes(permission));
  ses.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      const pending = pendingCapture;
      pendingCapture = null;
      if (!pending) {
        callback({});
        return;
      }
      try {
        const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
        const source = list.find((s) => s.id === pending.sourceId);
        if (!source) {
          log(`[capture] source not found: ${pending.sourceId}`);
          callback({});
          return;
        }
        if (pending.systemAudio) callback({ video: source, audio: 'loopback' });
        else callback({ video: source });
      } catch (e) {
        log(`[capture] handler failed: ${e instanceof Error ? e.message : String(e)}`);
        callback({});
      }
    },
    { useSystemPicker: false },
  );
}

// ————————————————————————— IPC —————————————————————————
function registerIpc(): void {
  ipcMain.handle('app:capabilities', async (): Promise<Capabilities> => ({
    version: app.getVersion(),
    platform: `${process.platform} ${process.arch}`,
    ffmpeg: resolveFfmpeg(),
    userDataDir: app.getPath('userData'),
    defaultSaveDir: defaultSaveDir(),
    hotkeys: hotkeyState,
    testMedia: process.env.JIUREC_E2E_FAKE_MEDIA === '1',
  }));

  ipcMain.handle('recorder:sources', async (): Promise<SourceInfo[]> => {
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 480, height: 270 }, fetchWindowIcons: true });
    return list
      .filter((s) => !(s.id.startsWith('window:') && /^啾录屏( ·|$)/.test(s.name || '')))
      .map((s) => ({
        id: s.id,
        name: s.name || '未命名窗口',
        type: (s.id.startsWith('screen') ? 'screen' : 'window') as SourceType,
        displayId: s.display_id || '',
        thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
        appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
      }));
  });

  ipcMain.handle('recorder:start-session', async (_e, payload: StartSessionPayload): Promise<StartSessionResult> => {
    if (!sessions) throw new Error('录制服务尚未就绪');
    const rawType = payload?.sourceType;
    const safe: StartSessionPayload = {
      sourceId: String(payload?.sourceId ?? ''),
      sourceName: String(payload?.sourceName ?? '').slice(0, 200),
      sourceType: rawType === 'window' || rawType === 'region' ? rawType : 'screen',
      format: (payload?.format === 'webm' ? 'webm' : 'mp4') as OutputFormat,
      mimeType: String(payload?.mimeType ?? '').slice(0, 120),
      width: Math.max(0, Math.round(Number(payload?.width) || 0)),
      height: Math.max(0, Math.round(Number(payload?.height) || 0)),
      fps: Math.max(0, Number(payload?.fps) || 0),
      bitrate: Math.max(0, Number(payload?.bitrate) || 0),
      systemAudio: payload?.systemAudio === true,
      mic: payload?.mic === true,
    };
    pendingCapture = { sourceId: safe.sourceId, systemAudio: safe.systemAudio };
    return sessions.start(safe);
  });

  ipcMain.handle('recorder:prepare-capture', async (_e, sourceId: string, systemAudio: boolean) => {
    pendingCapture = { sourceId: String(sourceId ?? ''), systemAudio: systemAudio === true };
    return true;
  });

  ipcMain.handle('recorder:append', async (_e, id: string, chunk: ArrayBuffer) => sessions?.append(String(id), chunk) ?? false);
  ipcMain.handle('recorder:thumbnail', async (_e, id: string, dataUrl: string) => sessions?.writeThumb(String(id), String(dataUrl)) ?? false);
  ipcMain.handle('recorder:cancel-session', async (_e, id: string) => {
    pendingCapture = null;
    return sessions?.cancel(String(id)) ?? false;
  });

  ipcMain.handle('recorder:finalize', async (_e, payload: FinalizePayload) => {
    if (!sessions) return { ok: false, error: '录制服务尚未就绪' };
    const res = await sessions.finalize(payload);
    if (res.ok && res.record) {
      if (loadSettings().notifyOnDone) {
        notify('录屏已保存', `${res.record.fileName} · ${fmtClock(res.record.durationSec * 1000)} · ${fmtBytes(res.record.size)}`, () => showMainWindow());
      }
    }
    return res;
  });

  ipcMain.handle('recorder:status', async (_e, next: RecorderStatus) => {
    setStatus(next);
    return true;
  });

  // 区域框选
  ipcMain.handle('region:select', async (_e, screenSourceId: string) => openRegionSelector(String(screenSourceId ?? '')));
  ipcMain.handle('region:get-init', async () =>
    regionContext
      ? { preview: regionContext.preview, width: regionContext.width, height: regionContext.height, displayName: regionContext.displayName }
      : null,
  );
  ipcMain.handle('region:submit', async (e, rect: RegionRect) => {
    if (!regionWindow || e.sender !== regionWindow.webContents) return false;
    return submitRegion(rect);
  });
  ipcMain.handle('region:cancel', async (e) => {
    if (regionWindow && e.sender === regionWindow.webContents && !regionWindow.isDestroyed()) regionWindow.close();
    return true;
  });

  ipcMain.handle('settings:get', async () => loadSettings());
  ipcMain.handle('settings:set', async (_e, patch: Partial<Settings>) => {
    const next = saveSettings(patch ?? {});
    const p = (patch ?? {}) as Record<string, unknown>;
    if ('hotkeysEnabled' in p || 'hotkeyToggle' in p || 'hotkeyPause' in p || 'hotkeyMic' in p || 'hotkeyCamera' in p) registerHotkeys();
    if ('showOverlay' in p) syncOverlayVisibility();
    return next;
  });

  ipcMain.handle('dialog:pick-save-dir', async () => {
    const options: Electron.OpenDialogOptions = { title: '选择录屏保存目录', properties: ['openDirectory', 'createDirectory'] };
    const r = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (r.canceled || !r.filePaths[0]) return null;
    saveSettings({ saveDir: r.filePaths[0] });
    return r.filePaths[0];
  });

  ipcMain.handle('shell:open-save-dir', async () => {
    const dir = loadSettings().saveDir || defaultSaveDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  ipcMain.handle('shell:open-path', async (_e, p: string) => {
    if (!isAllowedLocalPath(String(p ?? ''))) return '路径不在允许打开的目录内';
    return shell.openPath(p);
  });

  ipcMain.handle('history:list', async (): Promise<RecordingItem[]> => listRecordings());

  ipcMain.handle('history:open', async (_e, id: string) => {
    const rec = getStoredRecording(String(id ?? ''));
    if (!rec) return '录制记录不存在';
    if (!fs.existsSync(rec.filePath)) return '文件已被移动或删除';
    return shell.openPath(rec.filePath);
  });

  ipcMain.handle('history:reveal', async (_e, id: string) => {
    const rec = getStoredRecording(String(id ?? ''));
    if (!rec) return false;
    if (fs.existsSync(rec.filePath)) {
      shell.showItemInFolder(rec.filePath);
      return true;
    }
    const dir = path.dirname(rec.filePath);
    if (fs.existsSync(dir)) {
      void shell.openPath(dir);
      return true;
    }
    return false;
  });

  ipcMain.handle('history:remove', async (_e, id: string, deleteFile: boolean) => {
    const stored = getStoredRecording(String(id ?? ''));
    if (!stored) return { ok: false, error: '录制记录不存在' };
    removeRecording(stored.id);
    let fileTrashed = false;
    if (deleteFile) {
      try {
        if (fs.existsSync(stored.filePath)) {
          await shell.trashItem(stored.filePath);
          fileTrashed = true;
        } else {
          fileTrashed = true;
        }
      } catch (e) {
        log(`[history] trash failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { ok: true, fileTrashed };
  });

  ipcMain.handle('overlay:action', async (_e, action: string) => {
    forwardControl(action);
    return true;
  });

  // 悬浮条拖动：光标按在条身上开始，主进程按系统光标位移移动窗口并限制在屏幕工作区内
  ipcMain.handle('overlay:drag-begin', async () => {
    if (!overlayWindow || overlayWindow.isDestroyed() || !overlayWindow.isVisible()) return null;
    const cursor = screen.getCursorScreenPoint();
    const pos = overlayWindow.getPosition();
    overlayDrag = { cursor: { x: cursor.x, y: cursor.y }, pos: [pos[0], pos[1]], last: [pos[0], pos[1]], moved: false };
    return { x: pos[0], y: pos[1] };
  });
  ipcMain.handle('overlay:drag-move', async () => dragOverlayToCursor());
  ipcMain.handle('overlay:drag-end', async () => {
    if (!overlayDrag) return null;
    dragOverlayToCursor();
    const finalPos: [number, number] = overlayDrag ? overlayDrag.last : [0, 0];
    const moved = overlayDrag ? overlayDrag.moved : false;
    overlayDrag = null;
    if (moved && overlayWindow && !overlayWindow.isDestroyed()) {
      saveSettings({ overlayX: finalPos[0], overlayY: finalPos[1] });
      log(`[overlay] moved to ${finalPos[0]},${finalPos[1]}`);
    }
    return finalPos;
  });

  ipcMain.handle('app:quit-ready', async () => {
    allowQuit = true;
    app.quit();
    return true;
  });

  ipcMain.handle('window:action', async (_e, action: 'minimize' | 'maximize' | 'close') => {
    if (!mainWindow) return false;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else mainWindow.close();
    return true;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  // 让 AudioContext 在无手势（全局快捷键 / 托盘）触发时也能立即运行，用于系统声音与麦克风混音
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.whenReady().then(() => {
    sessions = new RecordingSessions({
      userDataDir: app.getPath('userData'),
      getSettings: () => {
        const s = loadSettings();
        return { saveDir: s.saveDir, filePrefix: s.filePrefix };
      },
      defaultSaveDir: () => defaultSaveDir(),
      getFfmpeg: () => resolveFfmpeg(),
      log,
    });
    Menu.setApplicationMenu(null);
    registerIpc();
    setupDisplayCapture();
    createOverlayWindow();
    createMainWindow();
    createTray();
    registerHotkeys();
    log(`[boot] app=${app.getVersion()} os=${os.platform()} ${os.arch()} ffmpeg=${resolveFfmpeg() ? 'ok' : 'missing'}`);
  });

  app.on('before-quit', (e) => {
    if (allowQuit) {
      return;
    }
    if (isBusy()) {
      e.preventDefault();
      send(mainWindow, 'app:quit-requested');
      return;
    }
    allowQuit = true;
  });

  app.on('will-quit', () => {
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* 忽略 */
    }
  });

  app.on('window-all-closed', () => {
    if (allowQuit) app.quit();
  });
}
