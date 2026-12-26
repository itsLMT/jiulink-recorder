/** 展示层格式化工具 */

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const text = value >= 100 ? value.toFixed(0) : value.toFixed(digits);
  return `${text.replace(/\.0+$/, '')} ${units[i]}`;
}

/** 秒 → 00:12 / 1:02:03 */
export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '00:00';
  return formatClock(seconds * 1000);
}

/** 毫秒 → 00:12 / 1:02:03 */
export function formatClock(ms: number | null | undefined): string {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDateTime(ts: number): string {
  try {
    const d = new Date(ts);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return '';
  }
}

export function formatFps(fps: number | null | undefined): string {
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) return '—';
  return `${fps >= 59.5 ? Math.round(fps) : Math.round(fps * 10) / 10} fps`;
}

export function basename(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i >= 0 ? p.slice(i + 1) : p;
}
