/**
 * 素材库历史：userData/recordings.json + userData/thumbs/<id>.jpg。
 * 只保存本机路径与元数据；列表接口会把缩略图读成 data URL 供渲染层直接显示。
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { FinalizePayload, OutputFormat, RecordingItem, SourceType } from '../shared/types';

export interface StoredRecording {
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
  thumbFile?: string | null;
}

const MAX_RECORDS = 300;
let items: StoredRecording[] | null = null;

function historyFile(): string {
  return path.join(app.getPath('userData'), 'recordings.json');
}

export function thumbsDirectory(): string {
  return path.join(app.getPath('userData'), 'thumbs');
}

function load(): StoredRecording[] {
  if (items) return items;
  try {
    const raw = JSON.parse(fs.readFileSync(historyFile(), 'utf8')) as { recordings?: unknown };
    items = Array.isArray(raw.recordings) ? (raw.recordings as StoredRecording[]).filter((r) => r && typeof r.id === 'string' && typeof r.filePath === 'string') : [];
  } catch {
    items = [];
  }
  return items;
}

function persist(): void {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(historyFile(), JSON.stringify({ version: 1, savedAt: Date.now(), recordings: load() }, null, 2), 'utf8');
  } catch {
    /* 历史写盘失败时保留内存数据 */
  }
}

function readThumb(fileName?: string | null): string | null {
  if (!fileName) return null;
  try {
    const buf = fs.readFileSync(path.join(thumbsDirectory(), path.basename(fileName)));
    if (buf.length === 0) return null;
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export function toView(stored: StoredRecording): RecordingItem {
  return {
    id: stored.id,
    title: stored.title,
    fileName: stored.fileName,
    filePath: stored.filePath,
    size: stored.size,
    durationSec: stored.durationSec,
    width: stored.width,
    height: stored.height,
    fps: stored.fps,
    format: stored.format,
    sourceName: stored.sourceName,
    sourceType: stored.sourceType,
    systemAudio: stored.systemAudio,
    mic: stored.mic,
    createdAt: stored.createdAt,
    thumb: readThumb(stored.thumbFile),
    fileExists: fs.existsSync(stored.filePath),
  };
}

export function listRecordings(): RecordingItem[] {
  return load()
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toView);
}

export function getStoredRecording(id: string): StoredRecording | undefined {
  return load().find((r) => r.id === id);
}

export function writeThumbnail(sessionId: string, dataUrl: string): string | null {
  const m = /^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) return null;
  try {
    fs.mkdirSync(thumbsDirectory(), { recursive: true });
    const fileName = `${sessionId}.jpg`;
    fs.writeFileSync(path.join(thumbsDirectory(), fileName), Buffer.from(m[2], 'base64'));
    return fileName;
  } catch {
    return null;
  }
}

export function deleteThumbnail(fileName?: string | null): void {
  if (!fileName) return;
  try {
    fs.rmSync(path.join(thumbsDirectory(), path.basename(fileName)), { force: true });
  } catch {
    /* 忽略 */
  }
}

export function addRecording(rec: StoredRecording): RecordingItem {
  const list = load();
  list.unshift(rec);
  while (list.length > MAX_RECORDS) {
    const dropped = list.pop();
    if (dropped) deleteThumbnail(dropped.thumbFile);
  }
  persist();
  return toView(rec);
}

export function removeRecording(id: string): StoredRecording | null {
  const list = load();
  const at = list.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const [removed] = list.splice(at, 1);
  deleteThumbnail(removed?.thumbFile);
  persist();
  return removed ?? null;
}
