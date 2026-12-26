/**
 * 设置持久化：userData/settings.json。写入经过白名单与数值范围收敛。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, QUALITY_PRESETS, type CameraPosition, type CameraSize, type Settings } from '../shared/types';

let cache: Settings | null = null;

const BOOL_KEYS = [
  'systemAudio',
  'micEnabled',
  'cameraEnabled',
  'cameraMirror',
  'showCursor',
  'showOverlay',
  'minimizeMainOnRecord',
  'openLibraryAfterStop',
  'hotkeysEnabled',
  'scheduleEnabled',
  'notifyOnDone',
  'minimizeToTray',
] as const;

const CAMERA_POSITIONS: CameraPosition[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
const CAMERA_SIZES: CameraSize[] = ['s', 'm', 'l'];
const HOTKEY_RE = /^[A-Za-z0-9+ ]{1,64}$/;

function cleanAccelerator(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim().replace(/\s+/g, ' ').slice(0, 64);
  if (!v) return fallback;
  if (!HOTKEY_RE.test(v)) return fallback;
  return v;
}

export function patchSettings(base: Settings, raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') return base;
  const p = raw as Record<string, unknown>;
  const next: Settings = { ...base };

  if (p.theme === 'light' || p.theme === 'dark') next.theme = p.theme;
  if ('saveDir' in p) next.saveDir = typeof p.saveDir === 'string' && p.saveDir.trim() ? p.saveDir.trim().slice(0, 1024) : null;
  if (p.format === 'mp4' || p.format === 'webm') next.format = p.format;
  if (typeof p.quality === 'string' && QUALITY_PRESETS.some((q) => q.key === p.quality)) next.quality = p.quality as Settings['quality'];
  if ('countdown' in p) {
    const n = Math.round(Number(p.countdown));
    if (Number.isFinite(n) && n >= 0 && n <= 3600) next.countdown = n;
  }
  if (typeof p.scheduleEnabled === 'boolean') next.scheduleEnabled = p.scheduleEnabled;
  if (typeof p.scheduleAt === 'string') {
    const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(p.scheduleAt.trim());
    if (m) next.scheduleAt = `${m[1]}:${m[2]}:${m[3] ?? '00'}`;
  }
  if (typeof p.filePrefix === 'string') {
    const cleaned = p.filePrefix.replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    next.filePrefix = cleaned || DEFAULT_SETTINGS.filePrefix;
  }
  if (typeof p.micDeviceId === 'string') next.micDeviceId = p.micDeviceId.slice(0, 256);
  if (typeof p.cameraDeviceId === 'string') next.cameraDeviceId = p.cameraDeviceId.slice(0, 256);
  if (typeof p.cameraPosition === 'string' && CAMERA_POSITIONS.includes(p.cameraPosition as CameraPosition)) next.cameraPosition = p.cameraPosition as CameraPosition;
  if (typeof p.cameraSize === 'string' && CAMERA_SIZES.includes(p.cameraSize as CameraSize)) next.cameraSize = p.cameraSize as CameraSize;
  // 主快捷键允许随时改键；清空时回落到原有值，保证至少有一个可用绑定
  if ('hotkeyToggle' in p) next.hotkeyToggle = cleanAccelerator(p.hotkeyToggle, base.hotkeyToggle || DEFAULT_SETTINGS.hotkeyToggle);
  if ('hotkeyPause' in p) next.hotkeyPause = cleanAccelerator(p.hotkeyPause, base.hotkeyPause || DEFAULT_SETTINGS.hotkeyPause);
  if ('hotkeyMic' in p) next.hotkeyMic = cleanAccelerator(p.hotkeyMic, '');
  if ('hotkeyCamera' in p) next.hotkeyCamera = cleanAccelerator(p.hotkeyCamera, '');
  if ('overlayX' in p) {
    const n = Number(p.overlayX);
    next.overlayX = p.overlayX === null || (typeof p.overlayX !== 'number' && typeof p.overlayX !== 'string') || !Number.isFinite(n) ? null : Math.round(n);
  }
  if ('overlayY' in p) {
    const n = Number(p.overlayY);
    next.overlayY = p.overlayY === null || (typeof p.overlayY !== 'number' && typeof p.overlayY !== 'string') || !Number.isFinite(n) ? null : Math.round(n);
  }
  for (const key of BOOL_KEYS) {
    if (typeof p[key] === 'boolean') next[key] = p[key] as boolean;
  }
  return next;
}

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

export function loadSettings(): Settings {
  if (cache) return cache;
  try {
    cache = patchSettings({ ...DEFAULT_SETTINGS }, JSON.parse(fs.readFileSync(settingsFile(), 'utf8')));
  } catch {
    cache = { ...DEFAULT_SETTINGS };
  }
  return cache;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = patchSettings(loadSettings(), patch);
  cache = next;
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    /* 写盘失败时保留内存中的本次设置 */
  }
  return next;
}

export function resetSettingsCache(): void {
  cache = null;
}
