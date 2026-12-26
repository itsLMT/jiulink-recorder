/**
 * 录制会话管理：临时文件流式落盘 → 停止后零转码封装（或转码兜底）→ 写入素材库。
 * 纯 Node 实现，ffmpeg 只用于 faststart 重封装与兜底转码，主链路由 Chromium 原生
 * MediaRecorder（H.264 + AAC 的 MP4，或 VP9 + Opus 的 WebM）直接产出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type {
  FinalizePayload,
  FinalizeResult,
  OutputFormat,
  SourceType,
  StartSessionPayload,
  StartSessionResult,
} from '../shared/types';
import { addRecording, writeThumbnail, type StoredRecording } from './history';

export interface SessionDeps {
  userDataDir: string;
  getSettings: () => { saveDir: string | null; filePrefix: string };
  defaultSaveDir: () => string;
  getFfmpeg: () => string | null;
  log?: (message: string) => void;
}

interface SessionState extends StartSessionPayload {
  id: string;
  tempPath: string;
  saveDir: string;
  createdAt: number;
  bytes: number;
  title: string;
  thumbFile: string | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function stampOf(d: Date): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function uniquePath(dir: string, base: string, ext: string): string {
  for (let n = 0; ; n += 1) {
    const candidate = path.join(dir, `${base}${n === 0 ? '' : ` (${n})`}.${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

function runFfmpeg(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    child.stderr?.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-3000);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg 退出码 ${code}：${stderr.slice(-300)}`));
    });
  });
}

export class RecordingSessions {
  private readonly sessions = new Map<string, SessionState>();
  private readonly deps: SessionDeps;

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  start(payload: StartSessionPayload): StartSessionResult {
    const settings = this.deps.getSettings();
    const saveDir = settings.saveDir || this.deps.defaultSaveDir();
    fs.mkdirSync(saveDir, { recursive: true });
    const id = `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const tempPath = path.join(saveDir, `.jiulink-rec-${id}.tmp`);
    fs.writeFileSync(tempPath, Buffer.alloc(0));
    const createdAt = Date.now();
    const prefix = (settings.filePrefix || '录屏').replace(/[\\/:*?"<>|]/g, ' ').trim() || '录屏';
    const state: SessionState = {
      ...payload,
      id,
      tempPath,
      saveDir,
      createdAt,
      bytes: 0,
      title: `${prefix}_${stampOf(new Date(createdAt))}`,
      thumbFile: null,
    };
    this.sessions.set(id, state);
    this.deps.log?.(`[session] start ${id} → ${tempPath} (${payload.format}/${payload.mimeType})`);
    return { sessionId: id, saveDir };
  }

  /** 写入一个 MediaRecorder 数据块（顺序由渲染层保证） */
  append(id: string, chunk: unknown): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    let buf: Buffer;
    if (Buffer.isBuffer(chunk)) buf = chunk;
    else if (chunk instanceof ArrayBuffer) buf = Buffer.from(chunk);
    else if (ArrayBuffer.isView(chunk)) buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    else return false;
    if (buf.length === 0) return true;
    fs.appendFileSync(session.tempPath, buf);
    session.bytes += buf.length;
    return true;
  }

  writeThumb(id: string, dataUrl: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    const fileName = writeThumbnail(id, dataUrl);
    if (!fileName) return false;
    session.thumbFile = fileName;
    return true;
  }

  cancel(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    try {
      fs.rmSync(session.tempPath, { force: true });
    } catch {
      /* 忽略 */
    }
    return true;
  }

  async finalize(payload: FinalizePayload): Promise<FinalizeResult> {
    const session = this.sessions.get(payload.sessionId);
    if (!session) return { ok: false, error: '录制会话已失效，请重新录制' };
    const temp = session.tempPath;
    const mime = (payload.mimeType || session.mimeType || '').toLowerCase();
    const nativeMp4 = mime.includes('mp4');
    const ffmpeg = this.deps.getFfmpeg();
    let format: OutputFormat = session.format;
    let finalPath = uniquePath(session.saveDir, session.title, format);
    let warning: string | undefined;

    const moveTemp = (dest: string): void => {
      fs.renameSync(temp, dest);
    };

    try {
      if (!fs.existsSync(temp)) throw new Error('临时录制文件缺失');
      if (session.bytes <= 0 && fs.statSync(temp).size === 0) throw new Error('本次录制没有产生数据');

      if (format === 'mp4' && nativeMp4) {
        // 原生 MP4（H.264 + AAC）：零转码，仅重封装加 faststart 让文件秒开；缺少 ffmpeg 时直接改名
        let fastStarted = false;
        if (ffmpeg) {
          try {
            await runFfmpeg(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', temp, '-c', 'copy', '-movflags', '+faststart', finalPath]);
            fastStarted = fs.existsSync(finalPath) && fs.statSync(finalPath).size > 0;
          } catch (e) {
            this.deps.log?.(`[finalize] faststart 失败，回退直接保存：${e instanceof Error ? e.message : String(e)}`);
            fs.rmSync(finalPath, { force: true });
          }
        }
        if (fastStarted) fs.rmSync(temp, { force: true });
        else moveTemp(finalPath);
      } else if (format === 'mp4' && !nativeMp4) {
        // 录成了 WebM 却选了 MP4：转码为通用的 H.264 + AAC
        let converted = false;
        if (ffmpeg) {
          try {
            await runFfmpeg(ffmpeg, [
              '-y', '-hide_banner', '-loglevel', 'error', '-i', temp,
              '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
              '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalPath,
            ]);
            converted = fs.existsSync(finalPath) && fs.statSync(finalPath).size > 0;
          } catch (e) {
            this.deps.log?.(`[finalize] WebM→MP4 转码失败：${e instanceof Error ? e.message : String(e)}`);
            fs.rmSync(finalPath, { force: true });
          }
        }
        if (converted) fs.rmSync(temp, { force: true });
        else {
          format = 'webm';
          finalPath = uniquePath(session.saveDir, session.title, 'webm');
          moveTemp(finalPath);
          warning = 'MP4 转码失败，已保留 WebM 原文件';
        }
      } else if (mime.includes('webm')) {
        // MediaRecorder 产出的 WebM 头部缺少 Duration：用 ffmpeg -c copy 重封装一次（零转码、很快），
        // 把时长元数据写进头部，播放器就能直接显示总时长并拖动进度。
        let remuxed = false;
        if (ffmpeg) {
          try {
            await runFfmpeg(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', temp, '-c', 'copy', finalPath]);
            remuxed = fs.existsSync(finalPath) && fs.statSync(finalPath).size > 0;
          } catch (e) {
            this.deps.log?.(`[finalize] WebM 重封装失败，回退原始文件：${e instanceof Error ? e.message : String(e)}`);
            fs.rmSync(finalPath, { force: true });
          }
        }
        if (remuxed) fs.rmSync(temp, { force: true });
        else moveTemp(finalPath);
      } else {
        // 选了 WebM 却录成 MP4：兜底转成 VP9 + Opus
        let converted = false;
        if (ffmpeg) {
          try {
            await runFfmpeg(ffmpeg, [
              '-y', '-hide_banner', '-loglevel', 'error', '-i', temp,
              '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '4', '-row-mt', '1',
              '-c:a', 'libopus', '-b:a', '160k', finalPath,
            ]);
            converted = fs.existsSync(finalPath) && fs.statSync(finalPath).size > 0;
          } catch (e) {
            this.deps.log?.(`[finalize] MP4→WebM 转码失败：${e instanceof Error ? e.message : String(e)}`);
            fs.rmSync(finalPath, { force: true });
          }
        }
        if (converted) fs.rmSync(temp, { force: true });
        else {
          format = 'mp4';
          finalPath = uniquePath(session.saveDir, session.title, 'mp4');
          moveTemp(finalPath);
          warning = 'WebM 转码失败，已保留 MP4 原文件';
        }
      }

      const stat = fs.statSync(finalPath);
      const stored: StoredRecording = {
        id: session.id,
        title: session.title,
        fileName: path.basename(finalPath),
        filePath: finalPath,
        size: stat.size,
        durationSec: Math.max(0, Math.round(payload.elapsedMs)) / 1000,
        width: Math.max(0, Math.round(payload.width)),
        height: Math.max(0, Math.round(payload.height)),
        fps: Math.max(0, Math.round(payload.fps * 100) / 100),
        format,
        sourceName: session.sourceName,
        sourceType: session.sourceType as SourceType,
        systemAudio: payload.systemAudioActive === true,
        mic: payload.micActive === true,
        createdAt: session.createdAt,
        thumbFile: session.thumbFile,
      };
      const record = addRecording(stored);
      this.sessions.delete(session.id);
      this.deps.log?.(`[finalize] ok ${path.basename(finalPath)} ${stat.size}B ${stored.durationSec}s`);
      return { ok: true, record, warning };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.deps.log?.(`[finalize] fail ${msg}`);
      return { ok: false, error: msg };
    }
  }
}
