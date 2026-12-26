/**
 * 录制页：屏幕 / 窗口 / 区域三种录制对象 → 画质、声音、画中画 → 倒计时或定时开始 → 录制。
 * 采集在渲染层完成：getDisplayMedia（主进程 handler 指定桌面源并回环系统声音）+ MediaRecorder 原生编码。
 * 区域录制与摄像头画中画通过隐藏 video → canvas 逐帧裁切 / 合成后送入编码器；普通屏幕 / 窗口直通原始视频轨，零额外开销。
 * 数据块按顺序流式写给主进程落盘，录制时长无上限；停止后零转码封装并写入素材库。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CameraPosition,
  CameraSize,
  Capabilities,
  HotkeyState,
  OutputFormat,
  RecorderStatus,
  RecordingItem,
  RegionSelection,
  Settings,
  SourceInfo,
  SourceType,
} from '../../shared/types';
import { IDLE_STATUS, QUALITY_PRESETS, presetOf } from '../../shared/types';
import { api, errorMessage } from '../lib/api';
import Button from '../components/Button';
import Switch from '../components/Switch';
import { toast } from '../components/Toast';
import {
  CameraIcon,
  CameraOffIcon,
  CheckIcon,
  ClockIcon,
  FailIcon,
  FolderIcon,
  MicIcon,
  MicOffIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  RecordIcon,
  RefreshIcon,
  RegionIcon,
  SearchIcon,
  SpeakerIcon,
  StopIcon,
  WarnIcon,
  WindowIcon,
} from '../lib/icons';
import { formatBytes, formatClock, formatFps } from '../lib/format';

type Phase = 'idle' | 'countdown' | 'starting' | 'recording' | 'paused' | 'finalizing';

const CAM_POSITIONS: Array<{ value: CameraPosition; label: string }> = [
  { value: 'bottom-right', label: '右下' },
  { value: 'bottom-left', label: '左下' },
  { value: 'top-right', label: '右上' },
  { value: 'top-left', label: '左上' },
];
const CAM_SIZES: Array<{ value: CameraSize; label: string }> = [
  { value: 's', label: '小' },
  { value: 'm', label: '中' },
  { value: 'l', label: '大' },
];

interface Engine {
  sessionId: string;
  recorder: MediaRecorder;
  displayStream: MediaStream;
  recordStream: MediaStream;
  micStream: MediaStream | null;
  micTrack: MediaStreamTrack | null;
  audioCtx: AudioContext | null;
  videoEl: HTMLVideoElement | null;
  cameraStream: MediaStream | null;
  cameraVideo: HTMLVideoElement | null;
  cameraTrack: MediaStreamTrack | null;
  thumbCanvas: HTMLCanvasElement | null;
  compTimer: number | null;
  startedAt: number;
  pausedAt: number | null;
  pausedTotal: number;
  pendingAppends: Promise<void>;
  appendError: unknown;
  timer: number | null;
  mimeType: string;
  sysAudioOn: boolean;
  micOn: boolean;
  micAvailable: boolean;
  cameraOn: boolean;
  cameraAvailable: boolean;
  sourceName: string;
  sourceType: SourceType;
  format: OutputFormat;
  width: number;
  height: number;
  fps: number;
  stopResolve: (() => void) | null;
  stopped: boolean;
}

interface LiveInfo {
  width: number;
  height: number;
  fps: number;
  micOn: boolean;
  micAvailable: boolean;
  sysOn: boolean;
  cameraOn: boolean;
  cameraAvailable: boolean;
  format: OutputFormat;
  mime: string;
  sourceName: string;
}

export interface RecordPageProps {
  settings: Settings;
  caps: Capabilities | null;
  hotkeys: HotkeyState | null;
  onPatch: (patch: Partial<Settings>) => void;
  onSaved: (record: RecordingItem) => void;
}

function statusOf(eng: Engine, phase: RecorderStatus['phase'], elapsedMs: number): RecorderStatus {
  return {
    phase,
    elapsedMs,
    sourceName: eng.sourceName,
    sourceType: eng.sourceType,
    width: eng.width,
    height: eng.height,
    fps: eng.fps,
    micOn: eng.micOn,
    micAvailable: eng.micAvailable,
    systemAudioOn: eng.sysAudioOn,
    cameraOn: eng.cameraOn,
    cameraAvailable: eng.cameraAvailable,
    format: eng.format,
  };
}

function elapsedOf(eng: Engine): number {
  const now = performance.now();
  return Math.max(0, Math.round((eng.pausedAt !== null ? eng.pausedAt : now) - eng.startedAt - eng.pausedTotal));
}

/** 按输出格式挑选可用的 MediaRecorder MIME，优先原生 H.264/AAC 的 MP4。 */
function pickMime(format: OutputFormat): string {
  const mp4 = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.4D401F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'];
  const webm = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const candidates = format === 'webm' ? [...webm, ...mp4] : [...mp4, ...webm];
  for (const m of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* 继续下一个候选 */
    }
  }
  return '';
}

type TestStream = MediaStream & { __testTimer?: number; __testAudioCtx?: AudioContext };

/** 停掉流及其附带的测试资源（定时绘制 / 合成音源上下文） */
function stopStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  const s = stream as TestStream;
  if (s.__testTimer !== undefined) {
    window.clearInterval(s.__testTimer);
    s.__testTimer = undefined;
  }
  if (s.__testAudioCtx) {
    void s.__testAudioCtx.close().catch(() => undefined);
    s.__testAudioCtx = undefined;
  }
  try {
    stream.getTracks().forEach((t) => t.stop());
  } catch {
    /* 忽略 */
  }
}

/** 仅端到端验收：没有真实麦克风硬件时，用柔和的 440Hz 正弦波充当麦克风轨（可正常静音 / 取消静音） */
function makeTestMicStream(): MediaStream {
  const ctx = new AudioContext({ sampleRate: 48000 });
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = 440;
  const gain = ctx.createGain();
  gain.gain.value = 0.06;
  const dest = ctx.createMediaStreamDestination();
  osc.connect(gain);
  gain.connect(dest);
  osc.start();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  const stream = dest.stream as TestStream;
  stream.__testAudioCtx = ctx;
  return stream;
}

/** 仅端到端验收：没有真实摄像头硬件时，用动态测试画面充当摄像头轨 */
function makeTestCameraStream(): MediaStream {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 360;
  const x = c.getContext('2d');
  let phase = 0;
  const draw = (): void => {
    if (!x) return;
    phase += 0.06;
    const g = x.createLinearGradient(0, 0, 640, 360);
    g.addColorStop(0, '#1e3a8a');
    g.addColorStop(1, '#0f766e');
    x.fillStyle = g;
    x.fillRect(0, 0, 640, 360);
    x.fillStyle = '#f59e0b';
    x.beginPath();
    x.arc(110 + Math.sin(phase) * 46, 250 + Math.cos(phase * 0.8) * 26, 46, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = 'rgba(255, 255, 255, 0.94)';
    x.textAlign = 'center';
    x.font = 'bold 42px "Microsoft YaHei UI", "Segoe UI", sans-serif';
    x.fillText('测试摄像头', 320, 138);
    x.font = '24px "Microsoft YaHei UI", "Segoe UI", sans-serif';
    x.fillStyle = 'rgba(255, 255, 255, 0.78)';
    x.fillText('啾录屏 · 摄像头画中画', 320, 184);
  };
  draw();
  const timer = window.setInterval(draw, 33);
  const stream = (c as HTMLCanvasElement & { captureStream(fps?: number): MediaStream }).captureStream(30) as TestStream;
  stream.__testTimer = timer;
  return stream;
}

function destroyEngine(eng: Engine): void {
  if (eng.timer !== null) {
    window.clearInterval(eng.timer);
    eng.timer = null;
  }
  if (eng.compTimer !== null) {
    window.clearInterval(eng.compTimer);
    eng.compTimer = null;
  }
  for (const stream of [eng.recordStream, eng.displayStream, eng.cameraStream, eng.micStream]) stopStream(stream);
  try {
    void eng.audioCtx?.close();
  } catch {
    /* 忽略 */
  }
  for (const el of [eng.videoEl, eng.cameraVideo]) {
    if (!el) continue;
    try {
      el.srcObject = null;
      el.remove();
    } catch {
      /* 忽略 */
    }
  }
  eng.videoEl = null;
  eng.cameraVideo = null;
  eng.thumbCanvas = null;
}

/** 把媒体流挂到隐藏 video 上并等到首帧（用于取尺寸、缩略图与 canvas 合成） */
async function loadVideoElement(stream: MediaStream): Promise<HTMLVideoElement> {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  v.srcObject = stream;
  v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1;';
  document.body.appendChild(v);
  const waitFrame = async (ms: number): Promise<void> => {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      if (v.videoWidth > 0 && v.readyState >= 2) return;
      await new Promise<void>((r) => window.setTimeout(r, 40));
    }
  };
  try {
    await v.play().catch(() => undefined);
    await waitFrame(3000);
    if (!v.videoWidth) {
      v.style.display = 'inline-block';
      await v.play().catch(() => undefined);
      await waitFrame(1500);
    }
    if (!v.videoWidth || !v.videoHeight) throw new Error('画面源没有返回可用帧');
    return v;
  } catch (e) {
    try {
      v.srcObject = null;
      v.remove();
    } catch {
      /* 忽略 */
    }
    throw e;
  }
}

/** 在画布右下 / 左下 / 右上 / 左上叠加圆角摄像头小窗（带细描边与轻投影） */
function drawPip(
  ctx: CanvasRenderingContext2D,
  cam: HTMLVideoElement,
  cw: number,
  ch: number,
  opt: { position: CameraPosition; size: CameraSize; mirror: boolean },
): void {
  if (!cam.videoWidth || !cam.videoHeight) return;
  const factor = opt.size === 's' ? 0.18 : opt.size === 'l' ? 0.32 : 0.24;
  const pw = Math.max(2, Math.round(cw * factor));
  const aspect = cam.videoHeight / cam.videoWidth;
  let ph = Math.max(2, Math.round(pw * aspect));
  if (ph > ch * 0.85) {
    ph = Math.round(ch * 0.85);
  }
  const margin = Math.round(Math.min(cw, ch) * 0.028);
  const x = opt.position.includes('left') ? margin : cw - pw - margin;
  const y = opt.position.includes('top') ? margin : ch - ph - margin;
  const radius = Math.round(Math.min(pw, ph) * 0.085);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const px = clamp(x, 0, Math.max(0, cw - pw));
  const py = clamp(y, 0, Math.max(0, ch - ph));

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
  ctx.shadowBlur = Math.max(8, cw * 0.01);
  ctx.shadowOffsetY = Math.max(3, cw * 0.004);
  ctx.fillStyle = '#1a1d24';
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, radius);
  ctx.clip();
  const camAspect = cam.videoWidth / cam.videoHeight;
  const boxAspect = pw / ph;
  let scw = cam.videoWidth;
  let sch = cam.videoHeight;
  let scx = 0;
  let scy = 0;
  if (camAspect > boxAspect) {
    scw = cam.videoHeight * boxAspect;
    scx = (cam.videoWidth - scw) / 2;
  } else {
    sch = cam.videoWidth / boxAspect;
    scy = (cam.videoHeight - sch) / 2;
  }
  if (opt.mirror) {
    ctx.translate(px + pw, py);
    ctx.scale(-1, 1);
    ctx.drawImage(cam, scx, scy, scw, sch, 0, 0, pw, ph);
  } else {
    ctx.drawImage(cam, scx, scy, scw, sch, px, py, pw, ph);
  }
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, radius);
  ctx.lineWidth = Math.max(2, Math.round(cw * 0.0016));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.stroke();
  ctx.restore();
}

/** 从区域截图里裁出选区，生成界面预览小图 */
function buildRegionPreview(sel: RegionSelection): Promise<string> {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const kx = img.naturalWidth / Math.max(1, sel.displayBounds.width);
          const ky = img.naturalHeight / Math.max(1, sel.displayBounds.height);
          const sx = Math.round(sel.rect.x * kx);
          const sy = Math.round(sel.rect.y * ky);
          const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(sel.rect.width * kx)));
          const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(sel.rect.height * ky)));
          const maxW = 720;
          const scale = Math.min(1, maxW / sw);
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(sw * scale));
          c.height = Math.max(1, Math.round(sh * scale));
          const ctx = c.getContext('2d');
          if (!ctx) return resolve(sel.preview);
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.86));
        } catch {
          resolve(sel.preview);
        }
      };
      img.onerror = () => resolve(sel.preview);
      img.src = sel.preview;
    } catch {
      resolve(sel.preview);
    }
  });
}

/** 下一次到达 HH:mm:ss 的时间戳（今天该时刻已过则排到明天） */
function nextScheduleTs(at: string): number {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(at || '');
  const target = new Date();
  if (m) target.setHours(Number(m[1]), Number(m[2]), Number(m[3] ?? 0), 0);
  else target.setHours(9, 0, 0, 0);
  if (target.getTime() <= Date.now() + 400) target.setDate(target.getDate() + 1);
  return target.getTime();
}

function timeText(ts: number): string {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':');
}

/** 从采集画面 / 合成画布抓一帧做素材库缩略图（失败时最多重试两次，不影响录制） */
async function grabThumb(eng: Engine, videoEl: HTMLVideoElement | null, attempt = 1): Promise<void> {
  if (eng.stopped) return;
  try {
    const source: HTMLCanvasElement | HTMLVideoElement | null = eng.thumbCanvas ?? (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 ? videoEl : null);
    if (source) {
      const sw = source instanceof HTMLCanvasElement ? source.width : source.videoWidth;
      const sh = source instanceof HTMLCanvasElement ? source.height : source.videoHeight;
      if (sw > 0 && sh > 0) {
        const tw = Math.min(480, sw);
        const th = Math.max(1, Math.round((sh / sw) * tw));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(source, 0, 0, tw, th);
          await api.saveThumbnail(eng.sessionId, canvas.toDataURL('image/jpeg', 0.82));
          return;
        }
      }
    }
  } catch {
    /* 走重试 */
  }
  if (attempt < 3 && !eng.stopped) {
    window.setTimeout(() => void grabThumb(eng, videoEl, attempt + 1), 800);
  }
}

export default function RecordPage({ settings, caps, hotkeys, onPatch, onSaved }: RecordPageProps) {
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [sourceKind, setSourceKind] = useState<SourceType>('screen');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);

  const [region, setRegion] = useState<RegionSelection | null>(null);
  const [regionPreview, setRegionPreview] = useState('');
  const [regionScreenId, setRegionScreenId] = useState<string | null>(null);
  const [regionBusy, setRegionBusy] = useState(false);

  const [phase, setPhaseState] = useState<Phase>('idle');
  const [countdown, setCountdown] = useState(0);
  const [scheduleMode, setScheduleMode] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [live, setLive] = useState<LiveInfo | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const phaseRef = useRef<Phase>('idle');
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const testMediaRef = useRef(false);
  testMediaRef.current = caps?.testMedia === true;
  const kindRef = useRef<SourceType>(sourceKind);
  kindRef.current = sourceKind;
  const regionRef = useRef<RegionSelection | null>(region);
  regionRef.current = region;
  const selectedRef = useRef<SourceInfo | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const countdownValueRef = useRef(0);
  const scheduleTargetRef = useRef<number | null>(null);
  const stopPromiseRef = useRef<Promise<void> | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const handlersRef = useRef({
    startFlow: () => undefined as void,
    stopFlow: async (): Promise<void> => undefined,
    togglePause: () => undefined as void,
    toggleMic: () => undefined as void,
    toggleCamera: () => undefined as void,
    cancelCountdown: () => undefined as void,
  });

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const pushStatus = useCallback((next: RecorderStatus) => {
    void api.setStatus(next).catch(() => undefined);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setMicDevices(all.filter((d) => d.kind === 'audioinput'));
      setCameraDevices(all.filter((d) => d.kind === 'videoinput'));
    } catch {
      setMicDevices([]);
      setCameraDevices([]);
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return undefined;
    md.addEventListener('devicechange', refreshDevices);
    return () => md.removeEventListener('devicechange', refreshDevices);
  }, [refreshDevices]);

  const loadSources = useCallback(async (silent = false): Promise<void> => {
    if (!silent) setSourcesLoading(true);
    try {
      const list = await api.getSources();
      setSources(list);
      setSourcesError(null);
      const primary = list.find((s) => s.type === 'screen') ?? list[0];
      setSelectedId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        return primary?.id ?? null;
      });
      setRegionScreenId((prev) => {
        if (prev && list.some((s) => s.type === 'screen' && s.id === prev)) return prev;
        return list.find((s) => s.type === 'screen')?.id ?? null;
      });
    } catch (e) {
      setSourcesError(errorMessage(e));
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const screens = useMemo(() => sources.filter((s) => s.type === 'screen'), [sources]);
  const allWindows = useMemo(() => sources.filter((s) => s.type === 'window'), [sources]);
  const windows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? allWindows.filter((s) => s.name.toLowerCase().includes(q)) : allWindows;
  }, [allWindows, search]);
  const visibleSources = sourceKind === 'screen' ? screens : windows;
  const selected = useMemo(() => sources.find((s) => s.id === selectedId) ?? null, [sources, selectedId]);
  const regionValid = !!region && screens.some((s) => s.id === region.sourceId);
  const effectiveSource: SourceInfo | null =
    sourceKind === 'region'
      ? regionValid && region
        ? {
            id: region.sourceId,
            name: `${region.displayName} · ${region.rect.width}×${region.rect.height}`,
            type: 'region',
            displayId: region.displayId,
            thumbnail: regionPreview,
            appIcon: null,
          }
        : null
      : selected;
  selectedRef.current = effectiveSource;

  const switchKind = useCallback(
    (kind: SourceType) => {
      setSourceKind(kind);
      if (kind === 'region') {
        setRegionScreenId((prev) => (prev && sources.some((s) => s.id === prev && s.type === 'screen') ? prev : sources.find((s) => s.type === 'screen')?.id ?? null));
        return;
      }
      const list = sources.filter((s) => s.type === kind);
      if (!list.some((s) => s.id === selectedRef.current?.id)) {
        setSelectedId(list[0]?.id ?? null);
      }
    },
    [sources],
  );

  const selectRegionNow = async (): Promise<void> => {
    if (regionBusy) return;
    const sid = regionScreenId ?? screens[0]?.id;
    if (!sid) {
      toast('没有检测到可用屏幕', 'error');
      return;
    }
    setRegionBusy(true);
    try {
      const sel = (await api.selectRegion(sid)) as RegionSelection | null;
      if (sel) {
        setRegion(sel);
        setRegionPreview(sel.preview);
        setRegionScreenId(sel.sourceId);
        void buildRegionPreview(sel).then((url) => setRegionPreview(url));
        toast(`已选中区域 ${sel.rect.width} × ${sel.rect.height}`, 'success');
      }
    } catch (e) {
      toast(`打开区域选择失败：${errorMessage(e)}`, 'error');
    } finally {
      setRegionBusy(false);
    }
  };

  const clearCountdown = useCallback((): void => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const cancelCountdown = useCallback((): void => {
    clearCountdown();
    countdownValueRef.current = 0;
    scheduleTargetRef.current = null;
    setScheduleMode(false);
    setCountdown(0);
    setPhase('idle');
  }, [clearCountdown, setPhase]);

  // ————————————————————— 开始采集 —————————————————————
  const runCapture = useCallback(async (): Promise<void> => {
    const cfg = settingsRef.current;
    const src = selectedRef.current;
    if (!src) {
      setPhase('idle');
      toast('先选择一个录制对象', 'error');
      return;
    }
    const preset = presetOf(cfg.quality);
    const regionSel = src.type === 'region' ? regionRef.current : null;
    setErrorText(null);
    setPhase('starting');
    let session: { sessionId: string; saveDir: string } | null = null;
    let displayStream: MediaStream | null = null;
    let micStream: MediaStream | null = null;
    let cameraStream: MediaStream | null = null;
    let audioCtx: AudioContext | null = null;
    let videoEl: HTMLVideoElement | null = null;
    let cameraVideo: HTMLVideoElement | null = null;
    let compTimer: number | null = null;
    let recordStream: MediaStream | null = null;

    try {
      const mime = pickMime(cfg.format);
      if (!mime) throw new Error('当前环境没有可用的录制编码器');
      session = await api.startSession({
        sourceId: src.id,
        sourceName: src.name,
        sourceType: src.type,
        format: cfg.format,
        mimeType: mime,
        width: 0,
        height: 0,
        fps: preset.fps,
        bitrate: preset.bitrate,
        systemAudio: cfg.systemAudio,
        mic: cfg.micEnabled,
      });

      // 1) 画面 + 系统声音：区域录制 / 合成需要原始分辨率，先不缩放，由画布统一裁切与限幅
      const needsCompositorEarly = src.type === 'region' || cfg.cameraEnabled;
      const videoConstraints: Record<string, unknown> = { frameRate: { ideal: preset.fps, max: preset.fps }, cursor: cfg.showCursor ? 'always' : 'never' };
      if (src.type !== 'region' && !needsCompositorEarly) {
        if (preset.width) videoConstraints.width = { ideal: preset.width, max: preset.width };
        if (preset.height) videoConstraints.height = { ideal: preset.height, max: preset.height };
      } else if (src.type !== 'region') {
        // 带画中画的整屏 / 窗口录制：仍按预设上限缩放，画布只负责叠画中画
        if (preset.width) videoConstraints.width = { ideal: preset.width, max: preset.width };
        if (preset.height) videoConstraints.height = { ideal: preset.height, max: preset.height };
      }
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints as MediaTrackConstraints, audio: cfg.systemAudio });
      } catch (firstErr) {
        if (!cfg.systemAudio) throw firstErr;
        await api.prepareCapture(src.id, false);
        displayStream = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints as MediaTrackConstraints, audio: false });
        toast('系统声音采集失败，已改为仅画面录制', 'error');
      }
      const sysTrack = displayStream.getAudioTracks()[0] ?? null;
      const sysOn = !!sysTrack;
      const liveVideoTrack = displayStream.getVideoTracks()[0];
      if (!liveVideoTrack) throw new Error('没有拿到画面轨道');
      videoEl = await loadVideoElement(displayStream);

      // 2) 麦克风：先静音取流，悬浮条上随时可开关；开启失败时按需提示并降级为系统声音
      let micTrack: MediaStreamTrack | null = null;
      let micOn = false;
      let micAvailable = false;
      try {
        const base: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
        const mc: MediaTrackConstraints = cfg.micDeviceId ? { ...base, deviceId: { ideal: cfg.micDeviceId } } : base;
        if (testMediaRef.current) {
          micStream = makeTestMicStream();
        } else {
          try {
            micStream = await navigator.mediaDevices.getUserMedia({ audio: mc });
          } catch (e1) {
            if (!cfg.micDeviceId) throw e1;
            micStream = await navigator.mediaDevices.getUserMedia({ audio: base });
          }
        }
        micTrack = micStream.getAudioTracks()[0] ?? null;
        micAvailable = !!micTrack;
        if (micTrack) {
          micOn = cfg.micEnabled;
          micTrack.enabled = micOn;
        }
      } catch (micErr) {
        micStream?.getTracks().forEach((t) => t.stop());
        micStream = null;
        micTrack = null;
        micAvailable = false;
        micOn = false;
        if (cfg.micEnabled) toast(`麦克风开启失败，本次录制${sysOn ? '仅使用系统声音' : '仅保留画面'}：${errorMessage(micErr)}`, 'error');
      }
      void refreshDevices();

      // 3) 摄像头画中画：按需取流并等待首帧
      let cameraTrack: MediaStreamTrack | null = null;
      let cameraOn = false;
      let cameraAvailable = false;
      if (cfg.cameraEnabled) {
        try {
          const vc: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
          if (cfg.cameraDeviceId) vc.deviceId = { ideal: cfg.cameraDeviceId };
          cameraStream = testMediaRef.current ? makeTestCameraStream() : await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
          cameraTrack = cameraStream.getVideoTracks()[0] ?? null;
          if (!cameraTrack) throw new Error('没有拿到摄像头画面');
          cameraVideo = await loadVideoElement(cameraStream);
          cameraAvailable = true;
          cameraOn = true;
        } catch (camErr) {
          cameraStream?.getTracks().forEach((t) => t.stop());
          cameraStream = null;
          cameraTrack = null;
          cameraAvailable = false;
          cameraOn = false;
          cameraVideo = null;
          toast(`摄像头开启失败，本次继续仅录画面：${errorMessage(camErr)}`, 'error');
        }
        void refreshDevices();
      }

      // 4) 混音：系统声音与麦克风汇入同一路输出；麦克风轨静音时自动为静音
      const outTracks: MediaStreamTrack[] = [];
      if (sysTrack || micTrack) {
        audioCtx = new AudioContext({ sampleRate: 48000 });
        if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => undefined);
        const dest = audioCtx.createMediaStreamDestination();
        if (sysTrack) audioCtx.createMediaStreamSource(new MediaStream([sysTrack])).connect(dest);
        if (micTrack) audioCtx.createMediaStreamSource(new MediaStream([micTrack])).connect(dest);
        outTracks.push(...dest.stream.getAudioTracks());
      }

      // 5) 视频管线：普通录制直通；区域裁切 / 画中画叠加走画布合成
      const needsCompositor = !!cameraVideo || !!regionSel;
      let outputTrack: MediaStreamTrack = liveVideoTrack;
      let canvas: HTMLCanvasElement | null = null;
      let c2d: CanvasRenderingContext2D | null = null;
      let outW: number;
      let outH: number;
      let outFps: number;
      let sx = 0;
      let sy = 0;
      let sw = 0;
      let sh = 0;
      if (needsCompositor) {
        const dw = videoEl.videoWidth;
        const dh = videoEl.videoHeight;
        if (regionSel) {
          const scale = dw / Math.max(1, regionSel.displayBounds.width);
          sx = Math.max(0, Math.min(dw - 2, Math.round(regionSel.rect.x * scale)));
          sy = Math.max(0, Math.min(dh - 2, Math.round(regionSel.rect.y * scale)));
          sw = Math.max(2, Math.min(dw - sx, Math.round(regionSel.rect.width * scale)));
          sh = Math.max(2, Math.min(dh - sy, Math.round(regionSel.rect.height * scale)));
          outW = sw;
          outH = sh;
          if (preset.width && preset.height) {
            const cap = Math.min(1, preset.width / outW, preset.height / outH);
            if (cap < 1) {
              outW = Math.round(outW * cap);
              outH = Math.round(outH * cap);
            }
          }
        } else {
          sx = 0;
          sy = 0;
          sw = dw;
          sh = dh;
          outW = dw;
          outH = dh;
        }
        outW = Math.max(2, outW - (outW % 2));
        outH = Math.max(2, outH - (outH % 2));
        outFps = preset.fps;
        canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        c2d = canvas.getContext('2d', { alpha: false });
        if (!c2d) throw new Error('画面合成器初始化失败');
        const canvasStream = canvas.captureStream(preset.fps);
        outputTrack = canvasStream.getVideoTracks()[0];
        if (!outputTrack) throw new Error('画面合成器没有产生视频轨');
      } else {
        const st = liveVideoTrack.getSettings();
        outW = Number(st.width) || videoEl.videoWidth;
        outH = Number(st.height) || videoEl.videoHeight;
        outFps = Number(st.frameRate) || preset.fps;
      }
      recordStream = new MediaStream([outputTrack, ...outTracks]);

      const eng: Engine = {
        sessionId: session.sessionId,
        recorder: null as unknown as MediaRecorder,
        displayStream,
        recordStream,
        micStream,
        micTrack,
        audioCtx,
        videoEl,
        cameraStream,
        cameraVideo,
        cameraTrack,
        thumbCanvas: canvas,
        compTimer: null,
        startedAt: 0,
        pausedAt: null,
        pausedTotal: 0,
        pendingAppends: Promise.resolve(),
        appendError: null,
        timer: null,
        mimeType: mime,
        sysAudioOn: sysOn,
        micOn,
        micAvailable,
        cameraOn,
        cameraAvailable,
        sourceName: src.name,
        sourceType: src.type,
        format: cfg.format,
        width: outW,
        height: outH,
        fps: outFps,
        stopResolve: null,
        stopped: false,
      };
      const engObj = eng;

      const recorder = new MediaRecorder(recordStream, {
        mimeType: mime,
        videoBitsPerSecond: preset.bitrate,
        audioBitsPerSecond: 192_000,
      });
      engObj.recorder = recorder;
      recorder.ondataavailable = (ev: BlobEvent) => {
        if (!ev.data || ev.data.size === 0) return;
        const sid = engObj.sessionId;
        const append = ev.data
          .arrayBuffer()
          .then((buf) => api.appendChunk(sid, buf))
          .then(() => undefined)
          .catch((err) => {
            engObj.appendError = err;
          });
        engObj.pendingAppends = engObj.pendingAppends.then(() => append);
      };
      recorder.onerror = (ev: Event) => {
        const err = (ev as unknown as { error?: { message?: string } }).error;
        toast(`录制器错误：${err?.message ?? '未知错误'}`, 'error');
      };
      recorder.onstop = () => {
        try {
          engObj.stopResolve?.();
        } catch {
          /* 忽略 */
        }
      };

      if (needsCompositor && canvas && c2d) {
        const camCfg = { position: cfg.cameraPosition, size: cfg.cameraSize, mirror: cfg.cameraMirror };
        const ctx = c2d;
        const drawFrame = (): void => {
          if (engObj.stopped) return;
          try {
            if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
              ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, outW, outH);
              if (cameraVideo && engObj.cameraOn && cameraVideo.readyState >= 2 && cameraVideo.videoWidth > 0) {
                drawPip(ctx, cameraVideo, outW, outH, camCfg);
              }
            }
          } catch {
            /* 偶发帧错误忽略，下一帧继续 */
          }
        };
        // 先画一帧再开始取样，避免首帧黑屏；之后用定时器驱动（窗口隐藏到托盘时也持续运行）
        drawFrame();
        engObj.compTimer = window.setInterval(drawFrame, Math.max(8, Math.floor(1000 / preset.fps)));
        compTimer = engObj.compTimer;
      }

      recorder.start(1000);
      engObj.startedAt = performance.now();
      engineRef.current = engObj;

      setLive({
        width: outW,
        height: outH,
        fps: outFps,
        micOn: engObj.micOn,
        micAvailable: engObj.micAvailable,
        sysOn: engObj.sysAudioOn,
        cameraOn: engObj.cameraOn,
        cameraAvailable: engObj.cameraAvailable,
        format: cfg.format,
        mime: recorder.mimeType || mime,
        sourceName: src.name,
      });
      setElapsedMs(0);
      setPhase('recording');
      pushStatus(statusOf(engObj, 'recording', 0));

      engObj.timer = window.setInterval(() => {
        const cur = engineRef.current;
        if (!cur || cur.stopped) return;
        const ms = elapsedOf(cur);
        setElapsedMs(ms);
        pushStatus(statusOf(cur, cur.recorder.state === 'paused' ? 'paused' : 'recording', ms));
      }, 500);

      window.setTimeout(() => void grabThumb(engObj, videoEl, 1), 900);
    } catch (e) {
      const msg = errorMessage(e);
      setErrorText(msg);
      toast(`开始录制失败：${msg}`, 'error');
      if (compTimer !== null) window.clearInterval(compTimer);
      for (const stream of [recordStream, displayStream, micStream, cameraStream]) stopStream(stream);
      try {
        await audioCtx?.close();
      } catch {
        /* 忽略 */
      }
      for (const el of [videoEl, cameraVideo]) {
        if (!el) continue;
        try {
          el.srcObject = null;
          el.remove();
        } catch {
          /* 忽略 */
        }
      }
      if (session) {
        try {
          await api.cancelSession(session.sessionId);
        } catch {
          /* 忽略 */
        }
      }
      engineRef.current = null;
      setLive(null);
      setPhase('idle');
      pushStatus({ ...IDLE_STATUS });
    }
  }, [pushStatus, refreshDevices, setPhase]);

  // ————————————————————— 录制中：暂停 / 麦克风 / 摄像头 —————————————————————
  const togglePause = useCallback((): void => {
    const eng = engineRef.current;
    if (!eng || eng.stopped) return;
    const now = performance.now();
    const cur = phaseRef.current;
    if (cur === 'recording' && eng.recorder.state === 'recording') {
      try {
        eng.recorder.pause();
      } catch (e) {
        toast(`暂停失败：${errorMessage(e)}`, 'error');
        return;
      }
      eng.pausedAt = now;
      const ms = elapsedOf(eng);
      setElapsedMs(ms);
      setPhase('paused');
      pushStatus(statusOf(eng, 'paused', ms));
    } else if (cur === 'paused' && eng.recorder.state === 'paused') {
      try {
        eng.recorder.resume();
      } catch (e) {
        toast(`继续录制失败：${errorMessage(e)}`, 'error');
        return;
      }
      if (eng.pausedAt !== null) {
        eng.pausedTotal += now - eng.pausedAt;
        eng.pausedAt = null;
      }
      setPhase('recording');
      pushStatus(statusOf(eng, 'recording', elapsedOf(eng)));
    }
  }, [pushStatus, setPhase]);

  const toggleMic = useCallback((): void => {
    const eng = engineRef.current;
    if (!eng || eng.stopped || !eng.micTrack) return;
    eng.micTrack.enabled = !eng.micTrack.enabled;
    eng.micOn = eng.micTrack.enabled;
    const micOn = eng.micOn;
    setLive((prev) => (prev ? { ...prev, micOn, micAvailable: eng.micAvailable } : prev));
    pushStatus(statusOf(eng, eng.recorder.state === 'paused' ? 'paused' : 'recording', elapsedOf(eng)));
  }, [pushStatus]);

  const toggleCamera = useCallback((): void => {
    const eng = engineRef.current;
    if (!eng || eng.stopped || !eng.cameraTrack) return;
    eng.cameraOn = !eng.cameraOn;
    eng.cameraTrack.enabled = eng.cameraOn;
    if (eng.cameraOn) void eng.cameraVideo?.play().catch(() => undefined);
    const cameraOn = eng.cameraOn;
    setLive((prev) => (prev ? { ...prev, cameraOn, cameraAvailable: eng.cameraAvailable } : prev));
    pushStatus(statusOf(eng, eng.recorder.state === 'paused' ? 'paused' : 'recording', elapsedOf(eng)));
  }, [pushStatus]);

  // ————————————————————— 停止并保存 —————————————————————
  const stopFlow = useCallback(async (): Promise<void> => {
    if (stopPromiseRef.current) {
      await stopPromiseRef.current;
      return;
    }
    const eng = engineRef.current;
    if (!eng) return;
    const cur = phaseRef.current;
    if (cur !== 'recording' && cur !== 'paused') return;

    const promise = (async () => {
      eng.stopped = true;
      if (eng.timer !== null) {
        window.clearInterval(eng.timer);
        eng.timer = null;
      }
      setPhase('finalizing');
      const elapsedMsValue = elapsedOf(eng);
      setElapsedMs(elapsedMsValue);
      pushStatus(statusOf(eng, 'finalizing', elapsedMsValue));

      const stopped = new Promise<void>((resolve) => {
        eng.stopResolve = resolve;
      });
      try {
        if (eng.recorder.state !== 'inactive') eng.recorder.stop();
        else eng.stopResolve?.();
      } catch {
        eng.stopResolve?.();
      }
      await Promise.race([stopped, new Promise<void>((resolve) => window.setTimeout(resolve, 8000))]);
      try {
        await eng.pendingAppends;
      } catch {
        /* 忽略，由 appendError 汇报 */
      }
      const mime = eng.recorder.mimeType || eng.mimeType;
      const appendError = eng.appendError;
      const micActive = eng.micOn && eng.micAvailable;
      const sysActive = eng.sysAudioOn;
      destroyEngine(eng);
      engineRef.current = null;
      if (appendError) toast(`写入数据时出现异常：${errorMessage(appendError)}`, 'error');

      try {
        const res = await api.finalizeSession({
          sessionId: eng.sessionId,
          elapsedMs: elapsedMsValue,
          width: eng.width,
          height: eng.height,
          fps: eng.fps,
          mimeType: mime,
          micActive,
          systemAudioActive: sysActive,
        });
        if (res.ok && res.record) {
          const rec = res.record;
          toast(res.warning ? res.warning : `录屏已保存 · ${formatClock(rec.durationSec * 1000)} · ${formatBytes(rec.size)}`, res.warning ? 'info' : 'success');
          onSavedRef.current(rec);
        } else {
          toast(`保存失败：${res.error ?? '未知错误'}`, 'error');
        }
      } catch (e) {
        toast(`保存失败：${errorMessage(e)}`, 'error');
      }

      setLive(null);
      setElapsedMs(0);
      setPhase('idle');
      pushStatus({ ...IDLE_STATUS });
      void loadSources(true);
    })();

    stopPromiseRef.current = promise;
    try {
      await promise;
    } finally {
      stopPromiseRef.current = null;
    }
  }, [loadSources, pushStatus, setPhase]);

  // ————————————————————— 开始流程（倒计时 / 定时开始） —————————————————————
  const startFlow = useCallback((): void => {
    if (phaseRef.current !== 'idle') return;
    if (!selectedRef.current) {
      if (kindRef.current === 'region') toast('先在左侧框选要录制的区域', 'info');
      else {
        toast('正在刷新设备列表，请稍候再试', 'info');
        void loadSources();
      }
      return;
    }
    setErrorText(null);
    const cfg = settingsRef.current;
    clearCountdown();
    if (cfg.scheduleEnabled) {
      const target = nextScheduleTs(cfg.scheduleAt);
      scheduleTargetRef.current = target;
      setScheduleMode(true);
      setCountdown(Math.max(1, Math.ceil((target - Date.now()) / 1000)));
      setPhase('countdown');
      countdownTimerRef.current = window.setInterval(() => {
        const left = target - Date.now();
        if (left <= 0) {
          clearCountdown();
          scheduleTargetRef.current = null;
          void runCapture().finally(() => setScheduleMode(false));
        } else {
          setCountdown(Math.ceil(left / 1000));
        }
      }, 250);
      return;
    }
    const seconds = Math.max(0, Math.min(3600, Math.round(Number(cfg.countdown) || 0)));
    if (seconds <= 0) {
      void runCapture();
      return;
    }
    setScheduleMode(false);
    countdownValueRef.current = seconds;
    setCountdown(seconds);
    setPhase('countdown');
    countdownTimerRef.current = window.setInterval(() => {
      countdownValueRef.current -= 1;
      setCountdown(countdownValueRef.current);
      if (countdownValueRef.current <= 0) {
        clearCountdown();
        void runCapture();
      }
    }, 1000);
  }, [clearCountdown, loadSources, runCapture, setPhase]);

  handlersRef.current = { startFlow, stopFlow, togglePause, toggleMic, toggleCamera, cancelCountdown };

  // Esc 取消倒计时 / 定时等待
  useEffect(() => {
    if (phase !== 'countdown') return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handlersRef.current.cancelCountdown();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase]);

  // 全局快捷键 / 悬浮条 / 托盘 → 控制指令
  useEffect(() => {
    const offControl = api.onControl((action) => {
      const cur = phaseRef.current;
      const h = handlersRef.current;
      if (action === 'toggle') {
        if (cur === 'idle') h.startFlow();
        else if (cur === 'countdown') h.cancelCountdown();
        else if (cur === 'recording' || cur === 'paused') void h.stopFlow();
      } else if (action === 'pause') {
        if (cur === 'recording' || cur === 'paused') h.togglePause();
      } else if (action === 'stop') {
        if (cur === 'recording' || cur === 'paused') void h.stopFlow();
        else if (cur === 'countdown') h.cancelCountdown();
      } else if (action === 'toggle-mic') {
        if (cur === 'recording' || cur === 'paused') h.toggleMic();
      } else if (action === 'toggle-camera') {
        if (cur === 'recording' || cur === 'paused') h.toggleCamera();
      }
    });
    const offQuit = api.onQuitRequested(() => {
      void (async () => {
        try {
          const cur = phaseRef.current;
          const h = handlersRef.current;
          if (cur === 'recording' || cur === 'paused') await h.stopFlow();
          else if (cur === 'countdown') h.cancelCountdown();
          if (stopPromiseRef.current) await stopPromiseRef.current;
        } catch {
          /* 退出流程尽力而为 */
        } finally {
          void api.quitReady().catch(() => undefined);
        }
      })();
    });
    return () => {
      offControl();
      offQuit();
    };
  }, []);

  // ————————————————————— 界面辅助 —————————————————————
  const chooseSaveDir = useCallback(async () => {
    try {
      const dir = await api.pickSaveDir();
      if (dir) onPatch({ saveDir: dir });
    } catch (e) {
      toast(`选择保存目录失败：${errorMessage(e)}`, 'error');
    }
  }, [onPatch]);

  const hkOn = settings.hotkeysEnabled && hotkeys !== null;
  const toggleKey = hkOn && hotkeys ? hotkeys.toggle.accelerator : '';
  const pauseKey = hkOn && hotkeys ? hotkeys.pause.accelerator : '';
  const hotkeyItems = hkOn && hotkeys
    ? [
        { key: 'toggle', accel: hotkeys.toggle.accelerator, label: '开始 / 停止', ok: hotkeys.toggle.registered },
        { key: 'pause', accel: hotkeys.pause.accelerator, label: '暂停 / 继续', ok: hotkeys.pause.registered },
        ...(hotkeys.mic.accelerator ? [{ key: 'mic', accel: hotkeys.mic.accelerator, label: '麦克风', ok: hotkeys.mic.registered }] : []),
        ...(hotkeys.camera.accelerator ? [{ key: 'camera', accel: hotkeys.camera.accelerator, label: '摄像头', ok: hotkeys.camera.registered }] : []),
      ]
    : [];
  const preset = presetOf(settings.quality);
  const saveDirLabel = settings.saveDir ?? (caps?.defaultSaveDir ?? '视频\\啾录屏');
  const delayLabel = settings.scheduleEnabled ? `定时 ${settings.scheduleAt.slice(0, 5)}` : settings.countdown > 0 ? `${settings.countdown} 秒倒计时` : '立即开始';
  const summaryBits: string[] = [settings.format === 'mp4' ? 'MP4' : 'WebM', preset.short, delayLabel];
  if (settings.systemAudio) summaryBits.push('系统声音');
  if (settings.micEnabled) summaryBits.push('麦克风');
  if (settings.cameraEnabled) summaryBits.push('画中画');
  const countNum = scheduleMode || countdown > 99 ? formatClock(countdown * 1000) : String(countdown);
  const scheduleTargetLabel = scheduleTargetRef.current ? timeText(scheduleTargetRef.current) : settings.scheduleAt;

  if (phase !== 'idle') {
    return (
      <div className="page rec-page">
        <header className="page-head">
          <div className="page-head-text">
            <h1 className="page-title">录制</h1>
            <p className="page-sub">开始后主窗口收起，只在屏幕底部留下一条控制条</p>
          </div>
          <div className="page-actions">
            <span className={`pill pill-rec${phase === 'paused' ? ' is-paused' : ''}`}>
              <span className="pill-rec-dot" />
              {phase === 'countdown' ? (scheduleMode ? '等待定时' : '准备中') : phase === 'starting' ? '准备画面' : phase === 'paused' ? '已暂停' : phase === 'finalizing' ? '保存中' : '录制中'}
            </span>
          </div>
        </header>

        <div className="page-scroll">
          {phase === 'countdown' ? (
            <section className="rec-stage rec-stage-countdown" aria-live="polite">
              <span className="rec-stage-kicker">{scheduleMode ? '定时录制' : '准备录制'}</span>
              <div className={`rec-count${scheduleMode || countdown > 99 ? ' rec-count-long' : ''}`} key={scheduleMode ? 'scheduled' : countdown}>
                {countNum}
              </div>
              <div className="rec-stage-title">{effectiveSource?.name ?? '录制对象'}</div>
              <div className="rec-stage-sub">{scheduleMode ? `将于 ${scheduleTargetLabel} 自动开始 · ${summaryBits.join(' · ')}` : summaryBits.join(' · ')}</div>
              <div className="rec-stage-actions">
                <Button variant="subtle" size="sm" onClick={cancelCountdown}>
                  取消
                </Button>
              </div>
              <div className="rec-stage-hint">{scheduleMode ? '到点自动开始录制；' : '倒计时结束后自动开始；'}按 Esc{toggleKey ? ` 或 ${toggleKey}` : ''} 可取消</div>
            </section>
          ) : null}

          {phase === 'starting' ? (
            <section className="rec-stage" aria-live="polite">
              <span className="spinner spinner-lg" aria-hidden="true" />
              <div className="rec-stage-title">正在准备画面…</div>
              <div className="rec-stage-sub">{effectiveSource?.name}</div>
            </section>
          ) : null}

          {phase === 'recording' || phase === 'paused' ? (
            <section className={`rec-stage rec-stage-live${phase === 'paused' ? ' is-paused' : ''}`} aria-live="polite">
              <div className="rec-live-top">
                <span className="rec-live-pill">
                  <span className="rec-live-dot" />
                  {phase === 'paused' ? '已暂停' : '正在录制'}
                </span>
                <span className="rec-live-source">{live?.sourceName ?? effectiveSource?.name}</span>
              </div>
              <div className="rec-big-timer num">{formatClock(elapsedMs)}</div>
              <div className="rec-live-meta">
                {live ? (
                  <>
                    <span className="pill num">
                      {live.width}×{live.height}
                    </span>
                    <span className="pill num">{formatFps(live.fps)}</span>
                    <span className="pill">{live.format.toUpperCase()}</span>
                    <button
                      type="button"
                      className={`pill pill-toggle${live.micOn ? ' is-on' : ''}`}
                      disabled={!live.micAvailable}
                      title={live.micAvailable ? (live.micOn ? '关闭麦克风' : '打开麦克风') : '没有可用的麦克风'}
                      onClick={toggleMic}
                    >
                      {live.micOn ? <MicIcon size={12} /> : <MicOffIcon size={12} />}
                      {live.micAvailable ? (live.micOn ? '麦克风 开' : '麦克风 关') : '无麦克风'}
                    </button>
                    {live.cameraAvailable ? (
                      <button
                        type="button"
                        className={`pill pill-toggle${live.cameraOn ? ' is-on' : ''}`}
                        title={live.cameraOn ? '隐藏摄像头画中画' : '显示摄像头画中画'}
                        onClick={toggleCamera}
                      >
                        {live.cameraOn ? <CameraIcon size={13} /> : <CameraOffIcon size={13} />}
                        画中画 {live.cameraOn ? '开' : '关'}
                      </button>
                    ) : null}
                    <span className={`pill${live.sysOn ? ' is-on' : ''}`}>
                      <SpeakerIcon size={12} /> {live.sysOn ? '系统声音' : '无系统声音'}
                    </span>
                  </>
                ) : null}
              </div>
              <div className="rec-live-actions">
                <Button variant="subtle" icon={phase === 'paused' ? <PlayIcon size={15} /> : <PauseIcon size={15} />} onClick={togglePause}>
                  {phase === 'paused' ? '继续录制' : '暂停录制'}
                  {pauseKey ? <kbd>{pauseKey}</kbd> : null}
                </Button>
                <Button variant="danger" icon={<StopIcon size={14} />} onClick={() => void stopFlow()}>
                  停止并保存
                  {toggleKey ? <kbd>{toggleKey}</kbd> : null}
                </Button>
              </div>
              <div className="rec-stage-hint">悬浮条上可随时暂停、开关麦克风与画中画；一直录到你停止为止。</div>
            </section>
          ) : null}

          {phase === 'finalizing' ? (
            <section className="rec-stage" aria-live="polite">
              <span className="spinner spinner-lg" aria-hidden="true" />
              <div className="rec-stage-title">正在保存录制…</div>
              <div className="rec-stage-sub">正在封装为 {live?.format === 'webm' ? 'WebM' : 'MP4'}</div>
            </section>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="page rec-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">录制</h1>
          <p className="page-sub">选好要录的屏幕、窗口或区域，点一下就开始</p>
        </div>
        <div className="page-actions">
          {hotkeyItems.map((it) => (
            <span key={it.key} className={`rec-hotkey-chip${it.ok ? '' : ' is-off'}`} title={it.ok ? '全局快捷键已生效' : '该快捷键被占用或注册失败，可在设置中改键'}>
              <kbd>{it.accel}</kbd> {it.label}
            </span>
          ))}
        </div>
      </header>

      <div className="page-scroll">
        {errorText ? (
          <div className="rec-error" role="alert">
            <FailIcon size={16} />
            <span>上次尝试失败：{errorText}</span>
            <button type="button" className="link" onClick={() => setErrorText(null)}>
              知道了
            </button>
          </div>
        ) : null}

        <div className="rec-layout">
          <section className="rec-sources" aria-label="录制对象">
            <div className="rec-sources-head">
              <div className="rec-kind-tabs" role="tablist" aria-label="录制对象类型">
                <button type="button" role="tab" aria-selected={sourceKind === 'screen'} className={`rec-kind-tab${sourceKind === 'screen' ? ' is-on' : ''}`} onClick={() => switchKind('screen')}>
                  <MonitorIcon size={15} />
                  <span>屏幕</span>
                </button>
                <button type="button" role="tab" aria-selected={sourceKind === 'window'} className={`rec-kind-tab${sourceKind === 'window' ? ' is-on' : ''}`} onClick={() => switchKind('window')}>
                  <WindowIcon size={15} />
                  <span>窗口</span>
                </button>
                <button type="button" role="tab" aria-selected={sourceKind === 'region'} className={`rec-kind-tab${sourceKind === 'region' ? ' is-on' : ''}`} onClick={() => switchKind('region')}>
                  <RegionIcon size={15} />
                  <span>区域</span>
                </button>
              </div>
              {sourceKind !== 'region' ? (
                <div className="rec-sources-tools">
                  {sourceKind === 'window' ? (
                    <label className="rec-search">
                      <SearchIcon size={14} />
                      <input value={search} placeholder="搜索窗口" spellCheck={false} onChange={(event) => setSearch(event.target.value)} />
                    </label>
                  ) : null}
                  <button type="button" className="rec-icon-btn" title="刷新列表" aria-label="刷新列表" onClick={() => void loadSources()}>
                    <RefreshIcon size={15} className={sourcesLoading ? 'is-spin' : ''} />
                  </button>
                </div>
              ) : null}
            </div>

            {sourceKind === 'region' ? (
              <div className="rec-region">
                {screens.length > 1 ? (
                  <div className="rec-opt-chips" role="radiogroup" aria-label="选择显示器">
                    {screens.map((s, i) => (
                      <button
                        key={s.id}
                        type="button"
                        role="radio"
                        aria-checked={regionScreenId === s.id}
                        className={`rec-opt-chip${regionScreenId === s.id ? ' is-on' : ''}`}
                        onClick={() => {
                          setRegionScreenId(s.id);
                          if (region && region.sourceId !== s.id) {
                            setRegion(null);
                            setRegionPreview('');
                          }
                        }}
                      >
                        {s.name || `屏幕 ${i + 1}`}
                      </button>
                    ))}
                  </div>
                ) : null}
                {regionValid && region ? (
                  <div className="rec-region-done">
                    <div className="rec-region-preview">
                      {regionPreview ? <img src={regionPreview} alt="所选区域预览" draggable={false} /> : null}
                    </div>
                    <div className="rec-region-info">
                      <span className="rec-region-size num">{region.rect.width} × {region.rect.height}</span>
                      <span className="rec-region-name">{region.displayName}</span>
                    </div>
                    <Button variant="subtle" icon={<RegionIcon size={15} />} onClick={() => void selectRegionNow()} loading={regionBusy}>
                      重新框选
                    </Button>
                  </div>
                ) : (
                  <div className="rec-region-empty">
                    <span className="rec-region-icon">
                      <RegionIcon size={26} />
                    </span>
                    <div className="rec-region-title">框选屏幕上的任意区域</div>
                    <div className="rec-region-text">按住鼠标拖一下，松开就选好了，只录这一块。</div>
                    <Button variant="primary" icon={<RegionIcon size={15} />} onClick={() => void selectRegionNow()} loading={regionBusy}>
                      框选区域
                    </Button>
                  </div>
                )}
              </div>
            ) : sourcesError ? (
              <div className="rec-sources-error">
                <FailIcon size={16} />
                <span>读取列表失败：{sourcesError}</span>
                <Button size="sm" variant="subtle" onClick={() => void loadSources()}>
                  重试
                </Button>
              </div>
            ) : sourcesLoading && sources.length === 0 ? (
              <div className="rec-source-grid rec-source-grid-skeleton" aria-hidden="true">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="rec-source-skeleton">
                    <div className="sk-thumb" />
                    <div className="sk-line" />
                  </div>
                ))}
              </div>
            ) : visibleSources.length === 0 ? (
              <div className="rec-sources-empty">
                <span className="rec-sources-empty-icon">{sourceKind === 'window' ? <WindowIcon size={24} /> : <MonitorIcon size={24} />}</span>
                <div className="rec-sources-empty-title">{sourceKind === 'window' ? '没有找到匹配的窗口' : '没有检测到屏幕'}</div>
                <div className="rec-sources-empty-text">{sourceKind === 'window' ? '打开应用窗口后点刷新试试。' : '确认显示器连接正常后点刷新重试。'}</div>
              </div>
            ) : (
              <div className={`rec-source-grid${sourceKind === 'screen' ? ' is-screen' : ''}`} role="radiogroup" aria-label={sourceKind === 'screen' ? '选择屏幕' : '选择窗口'}>
                {visibleSources.map((src) => {
                  const on = src.id === selectedId;
                  return (
                    <button key={src.id} type="button" role="radio" aria-checked={on} className={`rec-source${on ? ' is-on' : ''}`} title={src.name} onClick={() => setSelectedId(src.id)}>
                      <span className="rec-source-thumb">
                        {src.thumbnail ? <img src={src.thumbnail} alt="" draggable={false} /> : <span className="rec-source-noimg"><MonitorIcon size={24} /></span>}
                        <span className="rec-check" aria-hidden="true">{on ? <CheckIcon size={12} /> : null}</span>
                      </span>
                      <span className="rec-source-meta">
                        {src.appIcon ? <img className="rec-source-appicon" src={src.appIcon} alt="" draggable={false} /> : src.type === 'screen' ? <MonitorIcon size={14} /> : <WindowIcon size={14} />}
                        <span className="rec-source-name">{src.name}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {sourceKind === 'window' ? (
              <div className="rec-source-foot">
                <WarnIcon size={13} />
                <span>窗口最小化后画面会停住，全屏应用建议选「屏幕」。</span>
              </div>
            ) : null}
          </section>

          <aside className="rec-side">
            <section className="rec-panel" aria-label="画质">
              <div className="rec-panel-head">
                <h3 className="rec-panel-title">画质</h3>
                <span className="rec-panel-note num">{preset.bitrate / 1_000_000} Mbps</span>
              </div>
              <div className="rec-q-grid" role="radiogroup" aria-label="画质预设">
                {QUALITY_PRESETS.map((p) => {
                  const on = settings.quality === p.key;
                  return (
                    <button key={p.key} type="button" role="radio" aria-checked={on} className={`rec-q${on ? ' is-on' : ''}`} title={p.desc} onClick={() => onPatch({ quality: p.key })}>
                      <span className="rec-q-label">{p.short}</span>
                      <span className="rec-q-desc num">{p.width ? `${p.width}×${p.height} · ${p.fps}帧 · ${p.bitrate / 1_000_000}M` : `原始分辨率 · ${p.fps}帧 · ${p.bitrate / 1_000_000}M`}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="rec-panel" aria-label="声音与画中画">
              <Switch label="系统声音" desc="电脑里播放的声音" checked={settings.systemAudio} onChange={(next) => onPatch({ systemAudio: next })} />
              <Switch label="麦克风" desc={settings.micEnabled ? '已开启，录制中可在悬浮条上随时开关' : '录制中可在悬浮条上随时打开'} checked={settings.micEnabled} onChange={(next) => onPatch({ micEnabled: next })} />
              {settings.micEnabled ? (
                <select className="input rec-select" aria-label="麦克风设备" value={settings.micDeviceId} onChange={(event) => onPatch({ micDeviceId: event.target.value })}>
                  <option value="">系统默认麦克风</option>
                  {micDevices.map((d, i) => (
                    <option key={d.deviceId || `mic-${i}`} value={d.deviceId}>
                      {d.label || `麦克风 ${i + 1}`}
                    </option>
                  ))}
                </select>
              ) : null}
              <div className="rec-divider" />
              <Switch label="摄像头画中画" desc="把摄像头小窗叠在录像的角落" checked={settings.cameraEnabled} onChange={(next) => onPatch({ cameraEnabled: next })} />
              {settings.cameraEnabled ? (
                <div className="rec-cam-opts">
                  <select className="input rec-select" aria-label="摄像头设备" value={settings.cameraDeviceId} onChange={(event) => onPatch({ cameraDeviceId: event.target.value })}>
                    <option value="">系统默认摄像头</option>
                    {cameraDevices.map((d, i) => (
                      <option key={d.deviceId || `cam-${i}`} value={d.deviceId}>
                        {d.label || `摄像头 ${i + 1}`}
                      </option>
                    ))}
                  </select>
                  <div className="rec-opt-row">
                    <span className="rec-opt-label">位置</span>
                    <div className="rec-opt-chips" role="radiogroup" aria-label="画中画位置">
                      {CAM_POSITIONS.map((p) => (
                        <button key={p.value} type="button" role="radio" aria-checked={settings.cameraPosition === p.value} className={`rec-opt-chip${settings.cameraPosition === p.value ? ' is-on' : ''}`} onClick={() => onPatch({ cameraPosition: p.value })}>
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="rec-opt-row">
                    <span className="rec-opt-label">大小</span>
                    <div className="rec-opt-chips" role="radiogroup" aria-label="画中画大小">
                      {CAM_SIZES.map((s) => (
                        <button key={s.value} type="button" role="radio" aria-checked={settings.cameraSize === s.value} className={`rec-opt-chip${settings.cameraSize === s.value ? ' is-on' : ''}`} onClick={() => onPatch({ cameraSize: s.value })}>
                          {s.label}
                        </button>
                      ))}
                    </div>
                    <label className="rec-opt-check">
                      <input type="checkbox" checked={settings.cameraMirror} onChange={(event) => onPatch({ cameraMirror: event.target.checked })} />
                      镜像
                    </label>
                  </div>
                  {cameraDevices.length === 0 ? <div className="rec-mic-warn">暂未检测到摄像头，开始录制时会再次尝试。</div> : null}
                </div>
              ) : null}
            </section>

            <section className="rec-panel rec-launch" aria-label="开始录制">
              <div className="rec-summary">
                <div className="rec-summary-row">
                  <span className="rec-summary-k">录制对象</span>
                  <span className="rec-summary-v">{effectiveSource ? effectiveSource.name : sourceKind === 'region' ? '尚未框选区域' : '尚未选择'}</span>
                </div>
                <div className="rec-summary-row">
                  <span className="rec-summary-k">保存到</span>
                  <button type="button" className="rec-dest" title={saveDirLabel} onClick={() => void chooseSaveDir()}>
                    <FolderIcon size={13} />
                    <span className="rec-dest-text num">{saveDirLabel}</span>
                    <span className="rec-dest-edit">更改</span>
                  </button>
                </div>
              </div>
              <button type="button" className="rec-start" onClick={startFlow} disabled={!effectiveSource}>
                <span className="rec-start-icon" aria-hidden="true">
                  <RecordIcon size={22} />
                </span>
                <span className="rec-start-text">开始录制</span>
                {toggleKey ? <kbd>{toggleKey}</kbd> : null}
              </button>
              <div className="rec-launch-foot">
                <ClockIcon size={13} />
                <span>{summaryBits.join(' · ')}</span>
              </div>
              {hkOn && hotkeys && (!hotkeys.toggle.registered || !hotkeys.pause.registered) ? (
                <div className="rec-launch-warn">
                  <WarnIcon size={13} />
                  <span>快捷键被占用，可在设置里改键，或用悬浮条控制。</span>
                </div>
              ) : null}
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
