/**
 * 主进程 / 渲染进程共享契约。
 */

export type OutputFormat = 'mp4' | 'webm';
export type QualityKey = '720p30' | '1080p30' | '1080p60' | '1440p60' | '2160p60' | 'native30';
export type SourceType = 'screen' | 'window' | 'region';
export type CameraPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
export type CameraSize = 's' | 'm' | 'l';

export interface QualityPreset {
  key: QualityKey;
  label: string;
  short: string;
  desc: string;
  /** 最长边约束（按 16:9 的宽高上限） */
  width?: number;
  height?: number;
  fps: number;
  bitrate: number;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  { key: '720p30', label: '流畅 720P', short: '720P', desc: '1280 × 720 · 30 帧 · 6 Mbps', width: 1280, height: 720, fps: 30, bitrate: 6_000_000 },
  { key: '1080p30', label: '高清 1080P', short: '1080P', desc: '1920 × 1080 · 30 帧 · 12 Mbps', width: 1920, height: 1080, fps: 30, bitrate: 12_000_000 },
  { key: '1080p60', label: '高清 1080P60', short: '1080P60', desc: '1920 × 1080 · 60 帧 · 24 Mbps', width: 1920, height: 1080, fps: 60, bitrate: 24_000_000 },
  { key: '1440p60', label: '超清 2K60', short: '2K60', desc: '2560 × 1440 · 60 帧 · 40 Mbps', width: 2560, height: 1440, fps: 60, bitrate: 40_000_000 },
  { key: '2160p60', label: '超清 4K60', short: '4K60', desc: '3840 × 2160 · 60 帧 · 60 Mbps', width: 3840, height: 2160, fps: 60, bitrate: 60_000_000 },
  { key: 'native30', label: '原生画质', short: '原生', desc: '跟随屏幕 / 窗口原始分辨率 · 30 帧 · 24 Mbps', fps: 30, bitrate: 24_000_000 },
];

export function presetOf(key: string): QualityPreset {
  return QUALITY_PRESETS.find((p) => p.key === key) ?? QUALITY_PRESETS[2];
}

export interface Settings {
  /** 界面主题：浅色 / 深色 */
  theme: 'light' | 'dark';
  saveDir: string | null;
  format: OutputFormat;
  quality: QualityKey;
  /** 开始前倒计时秒数：0 立即，1～3600 自定义 */
  countdown: number;
  /** 定时开始（按本地时钟） */
  scheduleEnabled: boolean;
  /** HH:mm:ss */
  scheduleAt: string;
  filePrefix: string;
  systemAudio: boolean;
  micEnabled: boolean;
  micDeviceId: string;
  /** 摄像头画中画 */
  cameraEnabled: boolean;
  cameraDeviceId: string;
  cameraPosition: CameraPosition;
  cameraSize: CameraSize;
  cameraMirror: boolean;
  showCursor: boolean;
  showOverlay: boolean;
  minimizeMainOnRecord: boolean;
  openLibraryAfterStop: boolean;
  hotkeysEnabled: boolean;
  hotkeyToggle: string;
  hotkeyPause: string;
  hotkeyMic: string;
  hotkeyCamera: string;
  /** 悬浮控制条上次放置的位置（屏幕 DIP 坐标）；null 表示默认底部居中 */
  overlayX: number | null;
  overlayY: number | null;
  notifyOnDone: boolean;
  minimizeToTray: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'light',
  saveDir: null,
  format: 'mp4',
  quality: '1080p60',
  countdown: 3,
  scheduleEnabled: false,
  scheduleAt: '09:00:00',
  filePrefix: '录屏',
  systemAudio: true,
  micEnabled: false,
  micDeviceId: '',
  cameraEnabled: false,
  cameraDeviceId: '',
  cameraPosition: 'bottom-right',
  cameraSize: 'm',
  cameraMirror: true,
  showCursor: true,
  showOverlay: true,
  minimizeMainOnRecord: true,
  openLibraryAfterStop: true,
  hotkeysEnabled: true,
  hotkeyToggle: 'F9',
  hotkeyPause: 'F10',
  hotkeyMic: '',
  hotkeyCamera: '',
  overlayX: null,
  overlayY: null,
  notifyOnDone: true,
  minimizeToTray: false,
};

export interface Capabilities {
  version: string;
  platform: string;
  ffmpeg: string | null;
  userDataDir: string;
  defaultSaveDir: string;
  hotkeys: HotkeyState;
  /** 仅端到端验收环境为 true：用内置测试音源 / 测试画面代替真实麦克风与摄像头 */
  testMedia: boolean;
}

export interface SourceInfo {
  id: string;
  name: string;
  type: SourceType;
  displayId: string;
  thumbnail: string;
  appIcon: string | null;
}

export interface RegionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 区域框选结果：rect 为相对显示器左上角的 DIP 坐标 */
export interface RegionSelection {
  sourceId: string;
  displayId: string;
  displayName: string;
  rect: RegionRect;
  displayBounds: RegionRect;
  scaleFactor: number;
  preview: string;
}

export type RecordPhase = 'idle' | 'recording' | 'paused' | 'finalizing';

export interface RecorderStatus {
  phase: RecordPhase;
  elapsedMs: number;
  sourceName: string;
  sourceType: SourceType;
  width: number;
  height: number;
  fps: number;
  micOn: boolean;
  micAvailable: boolean;
  systemAudioOn: boolean;
  cameraOn: boolean;
  cameraAvailable: boolean;
  format: OutputFormat;
}

export const IDLE_STATUS: RecorderStatus = {
  phase: 'idle',
  elapsedMs: 0,
  sourceName: '',
  sourceType: 'screen',
  width: 0,
  height: 0,
  fps: 0,
  micOn: false,
  micAvailable: false,
  systemAudioOn: false,
  cameraOn: false,
  cameraAvailable: false,
  format: 'mp4',
};

export interface StartSessionPayload {
  sourceId: string;
  sourceName: string;
  sourceType: SourceType;
  format: OutputFormat;
  mimeType: string;
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  systemAudio: boolean;
  mic: boolean;
}

export interface StartSessionResult {
  sessionId: string;
  saveDir: string;
}

export interface FinalizePayload {
  sessionId: string;
  /** 实际录制时长（毫秒，已扣除暂停） */
  elapsedMs: number;
  width: number;
  height: number;
  fps: number;
  mimeType: string;
  micActive: boolean;
  systemAudioActive: boolean;
}

export interface RecordingItem {
  id: string;
  title: string;
  fileName: string;
  filePath: string;
  size: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  format: OutputFormat;
  sourceName: string;
  sourceType: SourceType;
  systemAudio: boolean;
  mic: boolean;
  createdAt: number;
  /** data URL，列表接口临时拼上，用于卡片缩略图 */
  thumb: string | null;
  fileExists: boolean;
}

export interface FinalizeResult {
  ok: boolean;
  record?: RecordingItem;
  error?: string;
  warning?: string;
}

export interface HotkeyBinding {
  accelerator: string;
  registered: boolean;
}

export interface HotkeyState {
  toggle: HotkeyBinding;
  pause: HotkeyBinding;
  mic: HotkeyBinding;
  camera: HotkeyBinding;
  /** 主快捷键（开始 / 停止与暂停 / 继续）均已生效 */
  registered: boolean;
}
