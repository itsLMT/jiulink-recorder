/**
 * 应用外壳：自绘标题栏 + 侧栏导航 + 四个常驻页面（录制 / 素材库 / 设置 / 关于）。
 * 录制逻辑常驻在录制页组件里，切换页面与隐藏窗口都不会打断录制。
 */
import { Component, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Capabilities, HotkeyState, RecorderStatus, RecordingItem, Settings } from '../shared/types';
import { DEFAULT_SETTINGS, IDLE_STATUS } from '../shared/types';
import { api, errorMessage, isBridgeReady } from './lib/api';
import Button from './components/Button';
import Titlebar from './components/Titlebar';
import type { WindowAction } from './components/Titlebar';
import { ToastHost, toast } from './components/Toast';
import { FailIcon, LibraryIcon, RecordIcon, SettingsIcon } from './lib/icons';
import RecordPage from './pages/RecordPage';
import LibraryPage from './pages/LibraryPage';
import SettingsPage from './pages/SettingsPage';
import ContactAuthor from './components/ContactAuthor';

type TabKey = 'record' | 'library' | 'settings';

const TABS: Array<{ key: TabKey; label: string; icon: ReactNode }> = [
  { key: 'record', label: '录制', icon: <RecordIcon /> },
  { key: 'library', label: '素材库', icon: <LibraryIcon /> },
  { key: 'settings', label: '设置', icon: <SettingsIcon /> },
];

interface BoundaryState {
  error: string | null;
}

class PaneBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(err: unknown): BoundaryState {
    return { error: errorMessage(err) };
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="crash" role="alert">
          <span className="crash-icon" aria-hidden="true">
            <FailIcon size={22} />
          </span>
          <div className="crash-title">这个页面渲染出错了</div>
          <div className="crash-text">{this.state.error}</div>
          <Button size="sm" variant="subtle" onClick={() => window.location.reload()}>
            重新加载界面
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('record');
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [hotkeys, setHotkeys] = useState<HotkeyState | null>(null);
  const [status, setStatus] = useState<RecorderStatus>({ ...IDLE_STATUS });
  const [lastSaved, setLastSaved] = useState<RecordingItem | null>(null);
  const [ready, setReady] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  /** 主题切换：浅色 / 深色，跟随设置即时生效 */
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme === 'dark' ? 'dark' : 'light';
  }, [settings.theme]);

  const loadCaps = useCallback(async () => {
    try {
      const next = await api.getCapabilities();
      setCaps(next);
      setHotkeys(next.hotkeys);
    } catch (e) {
      toast(`能力检测失败：${errorMessage(e)}`, 'error');
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const loaded = await api.getSettings();
        if (alive) setSettings({ ...DEFAULT_SETTINGS, ...loaded });
      } catch (e) {
        toast(`读取设置失败：${errorMessage(e)}`, 'error');
      }
      try {
        const next = await api.getCapabilities();
        if (alive) {
          setCaps(next);
          setHotkeys(next.hotkeys);
        }
      } catch (e) {
        toast(`能力检测失败：${errorMessage(e)}`, 'error');
      }
      if (alive) {
        const bridgeReady = isBridgeReady();
        setReady(bridgeReady);
        if (!bridgeReady) toast('IPC 通道未就绪：界面可用，但录制与保存会失败', 'error');
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const offStatus = api.onStatus((next) => {
      if (next && typeof next === 'object') setStatus(next);
    });
    const offHotkeys = api.onHotkeys((next) => {
      if (next) setHotkeys(next);
    });
    return () => {
      offStatus();
      offHotkeys();
    };
  }, []);

  const patchSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    void (async () => {
      try {
        const saved = await api.setSettings(patch);
        setSettings({ ...DEFAULT_SETTINGS, ...saved });
      } catch (e) {
        toast(`保存设置失败：${errorMessage(e)}`, 'error');
      }
    })();
  }, []);

  const onWindowAction = useCallback((action: WindowAction) => {
    void (async () => {
      try {
        await api.windowAction(action);
      } catch {
        /* 窗口已经销毁或通道未就绪 */
      }
    })();
  }, []);

  const onSaved = useCallback((record: RecordingItem) => {
    setLastSaved(record);
    if (settingsRef.current.openLibraryAfterStop) setTab('library');
  }, []);

  const busy = status.phase !== 'idle';

  return (
    <div className="app">
      <Titlebar onAction={onWindowAction} status={status} />

      <div className="shell">
        <nav className="nav" aria-label="主导航">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-item${tab === item.key ? ' is-on' : ''}${item.key === 'record' && busy ? ' is-live' : ''}`}
              aria-current={tab === item.key ? 'page' : undefined}
              title={
                item.key === 'record' && busy
                  ? `录制中 · ${status.phase === 'paused' ? '已暂停' : '正在录制'}`
                  : item.label
              }
              onClick={() => setTab(item.key)}
            >
              <span className="nav-icon">
                {item.icon}
                {item.key === 'record' && busy ? <span className="nav-live-dot" aria-hidden="true" /> : null}
              </span>
              <span className="nav-text">{item.label}</span>
            </button>
          ))}
          <ContactAuthor mode="nav" />
          <div className="nav-foot">
            <span className={`dot${ready ? ' is-ok' : ' is-bad'}`} title={ready ? 'IPC 正常' : 'IPC 未就绪'} />
          </div>
        </nav>

        <main className="content">
          <PaneBoundary>
            <div className="pane" data-active={tab === 'record'}>
              <RecordPage settings={settings} caps={caps} hotkeys={hotkeys} onPatch={patchSettings} onSaved={onSaved} />
            </div>
            <div className="pane" data-active={tab === 'library'}>
              <LibraryPage active={tab === 'library'} lastSaved={lastSaved} onNavigate={setTab} />
            </div>
            <div className="pane" data-active={tab === 'settings'}>
              <SettingsPage settings={settings} caps={caps} hotkeys={hotkeys} onPatch={patchSettings} onReloadCaps={() => void loadCaps()} />
            </div>
          </PaneBoundary>
        </main>
      </div>

      <ToastHost />
    </div>
  );
}
