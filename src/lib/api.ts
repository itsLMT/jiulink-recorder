/**
 * IPC 出口：把 preload 暴露的 window.jiurec 收成强类型对象。
 * 用 Proxy 每次现取，避免 preload 与渲染脚本加载顺序造成的早期空引用。
 */
import type {
  Capabilities,
  FinalizePayload,
  FinalizeResult,
  HotkeyState,
  RecorderStatus,
  RecordingItem,
  RegionRect,
  RegionSelection,
  Settings,
  SourceInfo,
  StartSessionPayload,
  StartSessionResult,
} from '../../shared/types';

export interface RemoveResult {
  ok: boolean;
  error?: string;
  fileTrashed?: boolean;
}

export interface JiurecBridge {
  getCapabilities(): Promise<Capabilities>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  pickSaveDir(): Promise<string | null>;
  openSaveDir(): Promise<string | void>;
  openPath(p: string): Promise<string | void>;
  windowAction(a: 'minimize' | 'maximize' | 'close'): Promise<void>;

  getSources(): Promise<SourceInfo[]>;
  startSession(payload: StartSessionPayload): Promise<StartSessionResult>;
  prepareCapture(sourceId: string, systemAudio: boolean): Promise<boolean>;
  appendChunk(sessionId: string, chunk: ArrayBuffer): Promise<boolean>;
  saveThumbnail(sessionId: string, dataUrl: string): Promise<boolean>;
  finalizeSession(payload: FinalizePayload): Promise<FinalizeResult>;
  cancelSession(sessionId: string): Promise<boolean>;
  setStatus(status: RecorderStatus): Promise<boolean>;

  selectRegion(screenSourceId: string): Promise<RegionSelection | null>;
  getRegionInit(): Promise<{ preview: string; width: number; height: number; displayName: string } | null>;
  submitRegion(rect: RegionRect): Promise<boolean>;
  cancelRegion(): Promise<boolean>;
  onRegionInit(cb: (payload: unknown) => void): () => void;

  listRecordings(): Promise<RecordingItem[]>;
  openRecording(id: string): Promise<string | void>;
  revealRecording(id: string): Promise<boolean>;
  removeRecording(id: string, deleteFile: boolean): Promise<RemoveResult>;

  overlayAction(action: 'toggle' | 'pause' | 'stop' | 'show-window' | 'toggle-mic' | 'toggle-camera'): Promise<boolean>;
  overlayDragBegin(): Promise<{ x: number; y: number } | null>;
  overlayDragMove(): Promise<boolean>;
  overlayDragEnd(): Promise<[number, number] | null>;
  quitReady(): Promise<boolean>;

  onControl(cb: (action: string) => void): () => void;
  onStatus(cb: (status: RecorderStatus) => void): () => void;
  onOverlayState(cb: (status: RecorderStatus) => void): () => void;
  onHotkeys(cb: (state: HotkeyState) => void): () => void;
  onQuitRequested(cb: () => void): () => void;
}

declare global {
  interface Window {
    jiurec?: JiurecBridge;
  }
}

const SUBSCRIPTIONS = new Set(['onControl', 'onStatus', 'onOverlayState', 'onHotkeys', 'onQuitRequested', 'onRegionInit']);

export const BRIDGE_MISSING = 'IPC 通道未就绪（preload 没有加载成功）';

function currentBridge(): JiurecBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.jiurec;
}

export function isBridgeReady(): boolean {
  return currentBridge() !== undefined;
}

const noop = (): void => undefined;

export const api: JiurecBridge = new Proxy<JiurecBridge>({} as JiurecBridge, {
  get(_target, prop) {
    const bridge = currentBridge();
    if (!bridge) {
      if (typeof prop === 'string' && SUBSCRIPTIONS.has(prop)) return () => noop;
      return () => Promise.reject(new Error(BRIDGE_MISSING));
    }
    const member: unknown = Reflect.get(bridge, prop);
    if (typeof member === 'function') return (member as (...args: unknown[]) => unknown).bind(bridge);
    return member;
  },
});

function stripIpcPrefix(raw: string): string {
  const index = raw.indexOf('Error: ');
  const text = index >= 0 ? raw.slice(index + 7) : raw;
  return text.split('\n')[0].trim() || '未知错误';
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const message = err.message.trim();
    return message ? stripIpcPrefix(message) : '未知错误';
  }
  if (typeof err === 'string') return stripIpcPrefix(err.trim()) || '未知错误';
  if (err && typeof err === 'object') {
    const maybe = err as { message?: unknown };
    if (typeof maybe.message === 'string' && maybe.message.trim()) return stripIpcPrefix(maybe.message.trim());
  }
  return '未知错误';
}
