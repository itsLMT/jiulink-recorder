/** 区域框选层：盖住目标显示器，显示定格截图；按住鼠标拖拽，松开即返回所选矩形（DIP）。 */
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './lib/api';
import './region.css';

interface InitPayload {
  preview: string;
  width: number;
  height: number;
  displayName: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function normalize(ax: number, ay: number, bx: number, by: number): Rect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x1 = Math.max(0, Math.min(vw, Math.round(Math.min(ax, bx))));
  const y1 = Math.max(0, Math.min(vh, Math.round(Math.min(ay, by))));
  const x2 = Math.max(0, Math.min(vw, Math.round(Math.max(ax, bx))));
  const y2 = Math.max(0, Math.min(vh, Math.round(Math.max(ay, by))));
  return { x: x1, y: y1, width: Math.max(0, x2 - x1), height: Math.max(0, y2 - y1) };
}

function RegionPicker() {
  const [init, setInit] = useState<InitPayload | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const submittedRef = useRef(false);
  const rectRef = useRef<Rect | null>(null);
  rectRef.current = rect;

  useEffect(() => {
    let alive = true;
    // 主动拉一次初始画面：避免主进程的 region:init 在 React 挂载完成前就发出
    void api
      .getRegionInit()
      .then((payload) => {
        if (alive && payload && typeof payload === 'object') setInit(payload as InitPayload);
      })
      .catch(() => undefined);
    const off = api.onRegionInit((payload) => {
      if (payload && typeof payload === 'object') setInit(payload as InitPayload);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void api.cancelRegion();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const s = startRef.current;
      if (!s) return;
      setRect(normalize(s.x, s.y, e.clientX, e.clientY));
    };
    const onUp = (e: MouseEvent) => {
      const s = startRef.current;
      startRef.current = null;
      setDragging(false);
      if (!s) return;
      const r = normalize(s.x, s.y, e.clientX, e.clientY);
      setRect(r);
      if (r.width >= 16 && r.height >= 16 && !submittedRef.current) {
        submittedRef.current = true;
        void api.submitRegion({ x: r.x, y: r.y, width: r.width, height: r.height });
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging]);

  const onDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.rg-cancel')) return;
    e.preventDefault();
    submittedRef.current = false;
    startRef.current = { x: e.clientX, y: e.clientY };
    setRect({ x: Math.round(e.clientX), y: Math.round(e.clientY), width: 0, height: 0 });
    setDragging(true);
  };

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1920;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 1080;
  const showRect = rect && rect.width > 0 && rect.height > 0 ? rect : null;
  const sizeLeft = showRect ? Math.max(8, Math.min(vw - 128, showRect.x)) : 0;
  const sizeTop = showRect ? (showRect.y > 42 ? showRect.y - 34 : showRect.y + 10) : 0;

  return (
    <div className="rg-root" onMouseDown={onDown} onContextMenu={(e) => { e.preventDefault(); void api.cancelRegion(); }}>
      {init ? <img className="rg-img" src={init.preview} alt="" draggable={false} /> : null}
      {showRect ? (
        <svg className="rg-mask" width={vw} height={vh} aria-hidden="true">
          <path
            d={`M0 0 H${vw} V${vh} H0 Z M${showRect.x} ${showRect.y} V${showRect.y + showRect.height} H${showRect.x + showRect.width} V${showRect.y} Z`}
            fill="rgba(8, 10, 16, 0.56)"
            fillRule="evenodd"
          />
        </svg>
      ) : (
        <div className="rg-dim" />
      )}
      {showRect ? (
        <>
          <div className="rg-rect" style={{ left: showRect.x, top: showRect.y, width: showRect.width, height: showRect.height }}>
            <i className="rg-corner rg-tl" />
            <i className="rg-corner rg-tr" />
            <i className="rg-corner rg-bl" />
            <i className="rg-corner rg-br" />
          </div>
          <div className="rg-size num" style={{ left: sizeLeft, top: sizeTop }}>
            {showRect.width} × {showRect.height}
          </div>
        </>
      ) : null}
      <div className="rg-hint">
        <span className="rg-hint-dot" />
        <span>按住鼠标左键，拖拽框选要录制的区域</span>
        <span className="rg-hint-sep" />
        <span>松开即完成 · <kbd>Esc</kbd> 取消</span>
      </div>
      <button type="button" className="rg-cancel" onClick={() => void api.cancelRegion()}>
        取消
      </button>
    </div>
  );
}

createRoot(document.getElementById('region-root') as HTMLElement).render(<RegionPicker />);
