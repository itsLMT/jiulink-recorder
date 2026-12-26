/** 自绘标题栏：品牌 + 录制状态胶囊 + 最小化 / 最大化 / 关闭。 */
import type { RecorderStatus } from '../../shared/types';
import { formatClock } from '../lib/format';
import { APP_VERSION } from '../lib/version';

export type WindowAction = 'minimize' | 'maximize' | 'close';

export interface TitlebarProps {
  onAction: (action: WindowAction) => void;
  status: RecorderStatus;
}

export default function Titlebar({ onAction, status }: TitlebarProps) {
  const busy = status.phase !== 'idle';
  const label = status.phase === 'paused' ? '已暂停' : status.phase === 'finalizing' ? '正在保存' : '录制中';
  return (
    <header className="titlebar" onDoubleClick={() => onAction('maximize')}>
      <div className="tb-brand">
        <span className="tb-logo" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="15" height="15">
            <circle cx="12" cy="12" r="8" fill="none" stroke="#ffffff" strokeWidth="2.6" />
            <circle cx="12" cy="12" r="3.6" fill="#ffffff" />
          </svg>
        </span>
        <span className="tb-name">啾录屏</span>
        <span className="tb-ver">v{APP_VERSION}</span>
      </div>

      {busy ? (
        <div className={`tb-rec tb-rec-${status.phase}`} role="status" aria-live="polite">
          <span className="tb-rec-dot" aria-hidden="true" />
          <span>{label}</span>
          <span className="num">{formatClock(status.elapsedMs)}</span>
        </div>
      ) : null}

      <div className="tb-drag" />

      <div className="tb-actions" onDoubleClick={(event) => event.stopPropagation()}>
        <button type="button" className="tb-btn" aria-label="最小化" title="最小化" onClick={() => onAction('minimize')}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
            <path d="M2 6h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
        <button type="button" className="tb-btn" aria-label="最大化" title="最大化 / 还原" onClick={() => onAction('maximize')}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
            <rect x="2.4" y="2.4" width="7.2" height="7.2" fill="none" stroke="currentColor" strokeWidth="1.2" rx="1" />
          </svg>
        </button>
        <button type="button" className="tb-btn tb-close" aria-label="关闭" title="关闭" onClick={() => onAction('close')}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
            <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </header>
  );
}
