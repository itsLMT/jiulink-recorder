/** 设置页：画质与开始方式、声音与画中画、录制与保存、自定义快捷键、运行环境；改动即时写盘。 */
import { useCallback, useEffect, useState } from 'react';
import type { CameraPosition, CameraSize, Capabilities, HotkeyState, OutputFormat, QualityKey, Settings } from '../../shared/types';
import { QUALITY_PRESETS, presetOf } from '../../shared/types';
import { api, errorMessage } from '../lib/api';
import Button from '../components/Button';
import Panel from '../components/Panel';
import SegGroup from '../components/SegGroup';
import Switch from '../components/Switch';
import { toast } from '../components/Toast';
import ContactAuthor from '../components/ContactAuthor';

export interface SettingsPageProps {
  settings: Settings;
  caps: Capabilities | null;
  hotkeys: HotkeyState | null;
  onPatch: (patch: Partial<Settings>) => void;
  onReloadCaps: () => void;
}

type HotkeyAction = 'toggle' | 'pause' | 'mic' | 'camera';
const HOTKEY_FIELDS: Record<HotkeyAction, 'hotkeyToggle' | 'hotkeyPause' | 'hotkeyMic' | 'hotkeyCamera'> = {
  toggle: 'hotkeyToggle',
  pause: 'hotkeyPause',
  mic: 'hotkeyMic',
  camera: 'hotkeyCamera',
};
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
const NAMED_KEYS: Record<string, string> = {
  ' ': 'Space',
  Spacebar: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  PrintScreen: 'PrintScreen',
};

/** 把键盘事件转成 Electron accelerator；单字母 / 数字必须有修饰键，F1～F24 可单独使用 */
function accelFromEvent(e: KeyboardEvent): string {
  if (['Control', 'Alt', 'Shift', 'Meta', 'OS'].includes(e.key)) return '';
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  let key = '';
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) key = e.key;
  else if (e.key.length === 1 && /[a-zA-Z0-9]/.test(e.key)) key = e.key.toUpperCase();
  else if (NAMED_KEYS[e.key]) key = NAMED_KEYS[e.key];
  else return '';
  if (!mods.length && !/^F/.test(key)) return '';
  return [...mods, key].join('+');
}

function HotkeyInput({
  action,
  label,
  value,
  registered,
  enabled,
  optional,
  onSet,
  onClear,
}: {
  action: HotkeyAction;
  label: string;
  value: string;
  registered: boolean;
  enabled: boolean;
  optional: boolean;
  onSet: (accel: string) => void;
  onClear: () => void;
}) {
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    if (!recording) return undefined;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key === 'Escape') {
        setRecording(false);
        return;
      }
      const acc = accelFromEvent(e);
      if (!acc) return;
      setRecording(false);
      onSet(acc);
    };
    const onBlur = () => setRecording(false);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [recording, onSet]);

  const status = !enabled
    ? { text: '已关闭', cls: '' }
    : !value
      ? { text: '未设置', cls: '' }
      : registered
        ? { text: '已生效', cls: 'is-ok' }
        : { text: '未生效', cls: 'is-bad' };

  return (
    <div className={`hotkey-row${recording ? ' is-recording' : ''}`} data-hotkey={action}>
      <span className="hotkey-desc">{label}</span>
      <span className="hotkey-spacer" />
      {optional && value ? (
        <button type="button" className="hotkey-clear" onClick={onClear}>
          清除
        </button>
      ) : null}
      <button type="button" className={`hotkey-capture${recording ? ' is-recording' : ''}${value ? ' has-key' : ''}`} title="点击后按下新的快捷键" onClick={() => setRecording((v) => !v)}>
        {recording ? '请按新快捷键…' : value ? <kbd>{value}</kbd> : '点击设置'}
      </button>
      <span className={`status-pill ${status.cls}`}>{status.text}</span>
    </div>
  );
}

export default function SettingsPage({ settings, caps, hotkeys, onPatch, onReloadCaps }: SettingsPageProps) {
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [rechecking, setRechecking] = useState(false);
  const [customCount, setCustomCount] = useState(String(settings.countdown));

  useEffect(() => {
    setCustomCount(String(settings.countdown));
  }, [settings.countdown]);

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

  const pickDir = useCallback(async () => {
    try {
      const dir = await api.pickSaveDir();
      if (dir) onPatch({ saveDir: dir });
    } catch (e) {
      toast(`选择目录失败：${errorMessage(e)}`, 'error');
    }
  }, [onPatch]);

  const openDir = useCallback(async () => {
    try {
      const r = await api.openSaveDir();
      if (typeof r === 'string' && r.trim()) toast(`打开目录失败：${r}`, 'error');
    } catch (e) {
      toast(`打开目录失败：${errorMessage(e)}`, 'error');
    }
  }, []);

  const hot = hotkeys ?? caps?.hotkeys ?? null;
  const preset = presetOf(settings.quality);
  const saveDirText = settings.saveDir ?? caps?.defaultSaveDir ?? '视频\\啾录屏';

  const applyCustomCount = () => {
    const n = Math.round(Number(customCount));
    if (!Number.isFinite(n) || n < 1 || n > 3600) {
      toast('自定义倒计时请填 1～3600 之间的秒数', 'error');
      return;
    }
    onPatch({ countdown: n });
  };

  const setHotkey = (action: HotkeyAction, accel: string) => {
    const current: Record<HotkeyAction, string> = {
      toggle: settings.hotkeyToggle,
      pause: settings.hotkeyPause,
      mic: settings.hotkeyMic,
      camera: settings.hotkeyCamera,
    };
    const dup = (Object.keys(current) as HotkeyAction[]).find((k) => k !== action && current[k] && current[k].toUpperCase() === accel.toUpperCase());
    if (dup) {
      toast('这个快捷键已经分配给其他动作了', 'error');
      return;
    }
    onPatch({ [HOTKEY_FIELDS[action]]: accel } as Partial<Settings>);
  };

  const clearHotkey = (action: HotkeyAction) => {
    onPatch({ [HOTKEY_FIELDS[action]]: '' } as Partial<Settings>);
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div className="page-head-text">
          <h1 className="page-title">设置</h1>
          <p className="page-sub">改动自动保存，立即生效</p>
        </div>
      </header>

      <div className="page-scroll">
        <div className="settings-grid">
          <Panel title="外观" className="span-2" extra={<span className="panel-sub">即时生效</span>}>
            <div className="theme-picker" role="radiogroup" aria-label="界面主题">
              {([
                { key: 'light' as const, name: '浅色', desc: '明亮清爽，适合白天使用' },
                { key: 'dark' as const, name: '深色', desc: '深色底，夜间更护眼' },
              ]).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={settings.theme === opt.key}
                  className={`theme-option${settings.theme === opt.key ? ' is-on' : ''}`}
                  onClick={() => {
                    onPatch({ theme: opt.key });
                    toast(`已切换为${opt.name}主题`, 'success');
                  }}
                >
                  <span className={`theme-preview ${opt.key}`} aria-hidden="true">
                    <i className="theme-preview-side" />
                    <i className="theme-preview-bar" />
                    <i className="theme-preview-line" />
                    <i className="theme-preview-line short" />
                  </span>
                  <span className="theme-option-text">
                    <b>{opt.name}</b>
                    <small>{opt.desc}</small>
                  </span>
                </button>
              ))}
            </div>
            <div className="field-hint">主题立即生效并保存到本地设置，下次打开继续沿用。</div>
          </Panel>

          <Panel title="画质与开始" extra={<span className="panel-sub num">{preset.desc}</span>}>
            <div className="field">
              <span className="field-label">画质预设</span>
              <SegGroup
                label="画质预设"
                options={QUALITY_PRESETS.map((p) => ({ value: p.key, label: p.short }))}
                value={settings.quality}
                onChange={(v) => onPatch({ quality: v as QualityKey })}
              />
              <div className="field-hint">码率更高、画面更清晰；4K60 需要显示器和电脑支持，按实际输出能力生效。</div>
            </div>

            <div className="field">
              <div className="field-head">
                <span className="field-label">开始前倒计时</span>
                <span className="field-value num">{settings.countdown > 0 ? `${settings.countdown} 秒` : '立即开始'}</span>
              </div>
              <SegGroup
                label="倒计时"
                options={[
                  { value: 0, label: '立即' },
                  { value: 3, label: '3 秒' },
                  { value: 5, label: '5 秒' },
                  { value: 10, label: '10 秒' },
                ]}
                value={[0, 3, 5, 10].includes(settings.countdown) ? settings.countdown : -1}
                onChange={(v) => onPatch({ countdown: Number(v) })}
              />
              <div className="row settings-custom-row">
                <input
                  className="input settings-count-input num"
                  type="number"
                  min={1}
                  max={3600}
                  value={customCount}
                  aria-label="自定义倒计时秒数"
                  onChange={(event) => setCustomCount(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyCustomCount();
                  }}
                />
                <span className="field-hint">自定义秒数（1～3600）</span>
                <Button size="sm" variant="subtle" onClick={applyCustomCount}>
                  应用
                </Button>
              </div>
            </div>

            <Switch
              label="定时开始"
              desc={settings.scheduleEnabled ? '点开始后等到设定时刻自动开录；今天已过则排到明天' : '按自己设定的时刻自动开录'}
              checked={settings.scheduleEnabled}
              onChange={(next) => onPatch({ scheduleEnabled: next })}
            />
            {settings.scheduleEnabled ? (
              <div className="row settings-time-row">
                <span className="field-label">开始时间</span>
                <input
                  className="input settings-time num"
                  type="time"
                  step={1}
                  aria-label="定时开始时间"
                  value={settings.scheduleAt}
                  onChange={(event) => {
                    const v = event.target.value;
                    if (v) onPatch({ scheduleAt: v.length === 5 ? `${v}:00` : v });
                  }}
                />
                <span className="field-hint">24 小时制，可精确到秒</span>
              </div>
            ) : null}

            <Switch label="录制鼠标光标" desc="画面中保留鼠标指针" checked={settings.showCursor} onChange={(next) => onPatch({ showCursor: next })} />
          </Panel>

          <Panel title="声音与画中画">
            <Switch label="系统声音" desc="录制电脑里播放的声音（Windows 回环）" checked={settings.systemAudio} onChange={(next) => onPatch({ systemAudio: next })} />
            <Switch label="麦克风" desc="开启后录制时自动开麦；录制中可在悬浮条上随时开关" checked={settings.micEnabled} onChange={(next) => onPatch({ micEnabled: next })} />
            {settings.micEnabled ? (
              <select className="input" aria-label="麦克风设备" value={settings.micDeviceId} onChange={(event) => onPatch({ micDeviceId: event.target.value })}>
                <option value="">系统默认麦克风</option>
                {micDevices.map((d, i) => (
                  <option key={d.deviceId || `mic-${i}`} value={d.deviceId}>
                    {d.label || `麦克风 ${i + 1}`}
                  </option>
                ))}
              </select>
            ) : null}
            {settings.micEnabled && micDevices.length === 0 ? <div className="field-hint">当前没有检测到麦克风设备；录制时会再次尝试，没有设备时自动只用系统声音。</div> : null}

            <div className="rec-divider" />

            <Switch label="摄像头画中画" desc="把摄像头小窗叠在录像的角落，录制中可在悬浮条上显示 / 隐藏" checked={settings.cameraEnabled} onChange={(next) => onPatch({ cameraEnabled: next })} />
            {settings.cameraEnabled ? (
              <div className="rec-cam-opts">
                <select className="input" aria-label="摄像头设备" value={settings.cameraDeviceId} onChange={(event) => onPatch({ cameraDeviceId: event.target.value })}>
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
                {cameraDevices.length === 0 ? <div className="field-hint">当前没有检测到摄像头；录制时会再次尝试，没有设备时照常录制画面。</div> : null}
              </div>
            ) : null}
          </Panel>

          <Panel title="录制与保存">
            <div className="field">
              <div className="field-head">
                <span className="field-label">保存目录</span>
                <span className="field-value">{settings.saveDir ? '自定义目录' : '默认（视频\\啾录屏）'}</span>
              </div>
              <div className="path-box" title={saveDirText}>
                <span className="path-text num">{saveDirText}</span>
              </div>
              <div className="row">
                <Button size="sm" variant="subtle" onClick={() => void pickDir()}>
                  选择目录
                </Button>
                <Button size="sm" variant="ghost" disabled={!settings.saveDir} onClick={() => onPatch({ saveDir: null })}>
                  恢复默认
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void openDir()}>
                  打开目录
                </Button>
              </div>
            </div>

            <div className="field">
              <div className="field-head">
                <span className="field-label">文件名前缀</span>
                <span className="field-value num">{settings.filePrefix.trim() || '录屏'}_20261226_183000.{settings.format}</span>
              </div>
              <input className="input" value={settings.filePrefix} spellCheck={false} maxLength={40} placeholder="录屏" onChange={(event) => onPatch({ filePrefix: event.target.value })} />
            </div>

            <div className="field">
              <div className="field-head">
                <span className="field-label">输出格式</span>
                <span className="field-value">{settings.format === 'mp4' ? 'H.264 + AAC · 最通用' : 'VP9 + Opus · 体积小'}</span>
              </div>
              <SegGroup
                label="输出格式"
                options={[
                  { value: 'mp4', label: 'MP4（推荐）' },
                  { value: 'webm', label: 'WebM' },
                ]}
                value={settings.format}
                onChange={(v) => onPatch({ format: v as OutputFormat })}
              />
            </div>

            <Switch label="录制时收起主窗口，只留悬浮控制条" desc="开始后主窗口隐藏到托盘，屏幕底部出现一条控制条；关闭它也仍可最小化主窗口继续录" checked={settings.minimizeMainOnRecord} onChange={(next) => onPatch({ minimizeMainOnRecord: next })} />
            <Switch label="显示悬浮控制条" desc="控制条不进入录像画面；关闭后可用快捷键或托盘控制" checked={settings.showOverlay} onChange={(next) => onPatch({ showOverlay: next })} />
            <Switch label="保存后打开素材库" desc="停止并保存后自动跳到素材库" checked={settings.openLibraryAfterStop} onChange={(next) => onPatch({ openLibraryAfterStop: next })} />
            <Switch label="保存完成通知" desc="保存好后弹出一条系统通知" checked={settings.notifyOnDone} onChange={(next) => onPatch({ notifyOnDone: next })} />
            <Switch label="最小化到托盘" desc="点关闭按钮时隐藏到托盘；录制过程中关闭窗口总是只隐藏、继续录制" checked={settings.minimizeToTray} onChange={(next) => onPatch({ minimizeToTray: next })} />
          </Panel>

          <Panel
            title="全局快捷键"
            extra={
              <button type="button" className="link" onClick={() => onPatch({ hotkeyToggle: 'F9', hotkeyPause: 'F10', hotkeyMic: '', hotkeyCamera: '' })}>
                恢复默认
              </button>
            }
          >
            <Switch label="启用全局快捷键" desc="在其他应用里也能控制录制" checked={settings.hotkeysEnabled} onChange={(next) => onPatch({ hotkeysEnabled: next })} />
            <div className="hotkey-list">
              <HotkeyInput action="toggle" label="开始 / 停止" value={settings.hotkeyToggle} registered={hot?.toggle.registered === true} enabled={settings.hotkeysEnabled} optional={false} onSet={(a) => setHotkey('toggle', a)} onClear={() => clearHotkey('toggle')} />
              <HotkeyInput action="pause" label="暂停 / 继续" value={settings.hotkeyPause} registered={hot?.pause.registered === true} enabled={settings.hotkeysEnabled} optional={false} onSet={(a) => setHotkey('pause', a)} onClear={() => clearHotkey('pause')} />
              <HotkeyInput action="mic" label="麦克风开关" value={settings.hotkeyMic} registered={hot?.mic.registered === true} enabled={settings.hotkeysEnabled} optional onSet={(a) => setHotkey('mic', a)} onClear={() => clearHotkey('mic')} />
              <HotkeyInput action="camera" label="画中画开关" value={settings.hotkeyCamera} registered={hot?.camera.registered === true} enabled={settings.hotkeysEnabled} optional onSet={(a) => setHotkey('camera', a)} onClear={() => clearHotkey('camera')} />
            </div>
            <div className="field-hint">点右侧按钮后直接按新快捷键，需要带 Ctrl / Alt / Shift，或使用 F1～F12；按 Esc 取消。显示「未生效」表示该组合被其他程序占用或格式系统不接受。</div>
          </Panel>

          <Panel
            title="运行环境"
            className="span-2"
            extra={
              <Button
                size="sm"
                variant="ghost"
                loading={rechecking}
                onClick={() => {
                  setRechecking(true);
                  onReloadCaps();
                  void refreshDevices();
                  window.setTimeout(() => {
                    setRechecking(false);
                    toast('已重新检测', 'success');
                  }, 350);
                }}
              >
                重新检测
              </Button>
            }
          >
            {caps === null ? (
              <div className="field-hint">检测中…</div>
            ) : (
              <div className="env-grid">
                <div className="env-item">
                  <span className="env-k">版本</span>
                  <span className="env-v num">v{caps.version}</span>
                </div>
                <div className="env-item">
                  <span className="env-k">编码</span>
                  <span className="env-v">H.264 + AAC / VP9 + Opus</span>
                </div>
                <div className="env-item">
                  <span className="env-k">ffmpeg</span>
                  <span className="env-v">
                    <span className={`status-pill ${caps.ffmpeg ? 'is-ok' : 'is-bad'}`}>{caps.ffmpeg ? '可用' : '缺失'}</span>
                  </span>
                </div>
                <div className="env-item">
                  <span className="env-k">系统</span>
                  <span className="env-v num">{caps.platform}</span>
                </div>
                <div className="env-item env-wide">
                  <span className="env-k">默认保存目录</span>
                  <span className="env-v num env-path" title={caps.defaultSaveDir}>
                    {caps.defaultSaveDir}
                  </span>
                </div>
                <div className="env-item env-wide">
                  <span className="env-k">配置目录</span>
                  <span className="env-v num env-path" title={caps.userDataDir}>
                    {caps.userDataDir}
                  </span>
                </div>
              </div>
            )}
          </Panel>

          <Panel title="开发者" className="span-2">
            <div className="developer-row">
              <div className="developer-info">
                <div className="developer-name">广西啾啾科技团队</div>
                <div className="field-hint">开发者声明：本软件由广西啾啾科技团队开发。遇到问题、反馈建议或合作交流，欢迎联系作者。</div>
              </div>
              <ContactAuthor />
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
