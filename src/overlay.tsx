/**
 * 录屏时的一条悬浮控制条：浅色胶囊。
 * - 按住条身任意空白处即可拖动，位置由主进程保存，下次录制/重启回到原处；
 * - 闲置 4 秒自动淡化，点击条身任意位置（含按钮）立即恢复不透明并重新计时；
 * - 计时、暂停 / 继续、停止、麦克风与摄像头随时开关。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { RecorderStatus } from '../shared/types';
import { IDLE_STATUS } from '../shared/types';
import { api } from './lib/api';
import { formatClock } from './lib/format';
import { CameraIcon, CameraOffIcon, ExpandIcon, MicIcon, MicOffIcon, PauseIcon, PlayIcon, StopIcon } from './lib/icons';
import './overlay.css';

const FADE_DELAY_MS = 4000;

function Overlay() {
  const [status, setStatus] = useState<RecorderStatus>({ ...IDLE_STATUS, phase: 'recording' });
  const [faded, setFaded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const rafRef = useRef(0);

  useEffect(() => {
    const off = api.onOverlayState((next) => {
      if (next && typeof next === 'object') setStatus(next);
    });
    return off;
  }, []);

  const clearFadeTimer = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  /** 每次操作后重新开始 4 秒闲置倒计时 */
  const armFadeTimer = useCallback(() => {
    clearFadeTimer();
    fadeTimerRef.current = window.setTimeout(() => {
      fadeTimerRef.current = null;
      if (!draggingRef.current) setFaded(true);
    }, FADE_DELAY_MS);
  }, [clearFadeTimer]);

  /** 点击 / 操作：立刻恢复不透明并重新计时 */
  const wake = useCallback(() => {
    setFaded(false);
    armFadeTimer();
  }, [armFadeTimer]);

  const phase = status.phase;
  useEffect(() => {
    if (phase === 'recording' || phase === 'paused') {
      wake();
    } else {
      // 保存中、空闲时保持不透明
      clearFadeTimer();
      setFaded(false);
    }
    return () => clearFadeTimer();
  }, [phase, wake, clearFadeTimer]);

  useEffect(
    () => () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      clearFadeTimer();
    },
    [clearFadeTimer],
  );

  // ————— 拖动条身：渲染层只负责发指令，主进程按系统光标位移移动窗口并限制在屏幕内 —————
  const onBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    wake();
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    draggingRef.current = true;
    setDragging(true);
    clearFadeTimer();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 指针捕获失败时下面的 move 仍可在窗口内工作 */
    }
    void api.overlayDragBegin().catch(() => undefined);
  };

  const onBarPointerMove = () => {
    if (!draggingRef.current || rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      if (draggingRef.current) void api.overlayDragMove().catch(() => undefined);
    });
  };

  const finishDrag = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    try {
      if (e && e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* 忽略 */
    }
    void api.overlayDragEnd().catch(() => undefined);
    wake();
  };

  const paused = status.phase === 'paused';
  const saving = status.phase === 'finalizing';
  const label = saving ? '正在保存…' : paused ? '已暂停' : '正在录制';
  const active = !saving;

  return (
    <div className="ov-wrap">
      <div
        className={`ov-bar${paused ? ' is-paused' : ''}${saving ? ' is-saving' : ''}${faded ? ' is-faded' : ''}${dragging ? ' is-dragging' : ''}`}
        title="按住空白处拖动可移动位置 · 闲置几秒自动变淡，点一下恢复"
        onPointerDown={onBarPointerDown}
        onPointerMove={onBarPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={() => finishDrag()}
      >
        <span className="ov-dot" aria-hidden="true" />
        <div className="ov-text">
          <span className="ov-time num">{formatClock(status.elapsedMs)}</span>
          <span className="ov-sub">{label}</span>
        </div>
        <div className="ov-spacer" />
        <div className="ov-actions">
          {active ? (
            <button
              type="button"
              className={`ov-btn ov-util${status.micOn ? ' is-on' : ''}`}
              disabled={!status.micAvailable}
              title={!status.micAvailable ? '没有可用的麦克风' : status.micOn ? '关闭麦克风' : '打开麦克风'}
              aria-label={status.micOn ? '关闭麦克风' : '打开麦克风'}
              aria-pressed={status.micOn}
              onClick={() => void api.overlayAction('toggle-mic')}
            >
              {status.micOn ? <MicIcon size={15} /> : <MicOffIcon size={15} />}
            </button>
          ) : null}
          {active ? (
            <button
              type="button"
              className={`ov-btn ov-util${status.cameraOn ? ' is-on' : ''}`}
              disabled={!status.cameraAvailable}
              title={!status.cameraAvailable ? '摄像头画中画未开启' : status.cameraOn ? '隐藏摄像头画中画' : '显示摄像头画中画'}
              aria-label={status.cameraOn ? '隐藏摄像头画中画' : '显示摄像头画中画'}
              aria-pressed={status.cameraOn}
              onClick={() => void api.overlayAction('toggle-camera')}
            >
              {status.cameraOn ? <CameraIcon size={16} /> : <CameraOffIcon size={16} />}
            </button>
          ) : null}
          {!saving ? (
            <button
              type="button"
              className="ov-btn"
              title={paused ? '继续录制' : '暂停录制'}
              aria-label={paused ? '继续录制' : '暂停录制'}
              onClick={() => void api.overlayAction('pause')}
            >
              {paused ? <PlayIcon size={15} /> : <PauseIcon size={15} />}
            </button>
          ) : null}
          {!saving ? (
            <button
              type="button"
              className="ov-btn ov-stop"
              title="停止并保存"
              aria-label="停止并保存"
              onClick={() => void api.overlayAction('stop')}
            >
              <StopIcon size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className="ov-btn ov-ghost"
            title="打开主窗口"
            aria-label="显示主窗口"
            onClick={() => void api.overlayAction('show-window')}
          >
            <ExpandIcon size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('overlay-root') as HTMLElement).render(<Overlay />);
