/**
 * 啾录屏 v1.1.0 端到端验收（真实 Electron 窗口 + Chromium 虚拟麦克风/摄像头）。
 * 覆盖：浅色界面、1080P60 H.264+AAC + 摄像头画中画合成 + 悬浮条开麦/开关画中画/暂停继续/停止、
 * 区域框选与区域裁切录制、设置页自定义快捷键与冲突拦截、自定义倒计时、定时开始自动触发、
 * 最小化主窗口继续录制、删除与重启后素材库持久化。
 *
 * 前置：node scripts/build-all.mjs；assets/bin 下需有 ffmpeg.exe 与 ffprobe.exe（校验用，不打包 ffprobe）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const FFMPEG = path.join(ROOT, 'assets', 'bin', 'ffmpeg.exe');
const FFPROBE = path.join(ROOT, 'assets', 'bin', 'ffprobe.exe');
const E2E_DIR = process.env.JIUREC_E2E_DIR || path.join(os.tmpdir(), 'jiurec-e2e');
const OUT_DIR = path.join(E2E_DIR, 'out');
const PROFILE = path.join(E2E_DIR, 'profile');
const SHOTS = path.join(E2E_DIR, 'shots');
const APPDATA_DIR = path.join(E2E_DIR, 'appdata');
const LOCALAPPDATA_DIR = path.join(E2E_DIR, 'localappdata');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

function openCDP(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: ok, reject: fail } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) fail(new Error(msg.error.message));
        else ok(msg.result);
      }
    });
    ws.addEventListener('open', () => {
      const send = (method, params = {}) =>
        new Promise((ok, fail) => {
          const id = ++seq;
          pending.set(id, { resolve: ok, reject: fail });
          ws.send(JSON.stringify({ id, method, params }));
        });
      resolve({ ws, send });
    });
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')));
  });
}

async function connectPage(cdpPort, matcher, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const target = list.find((t) => t.type === 'page' && String(t.url).includes(matcher));
      if (target && target.webSocketDebuggerUrl) {
        const client = await openCDP(target.webSocketDebuggerUrl);
        await client.send('Page.enable').catch(() => undefined);
        await client.send('Runtime.enable').catch(() => undefined);
        return client;
      }
    } catch {
      /* 应用还在启动 */
    }
    if (Date.now() > deadline) throw new Error(`等待页面超时：${matcher}`);
    await sleep(220);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

let child = null;
let main = null;
let overlay = null;
let region = null;
let cdpPort = 0;
const logs = [];

function launch(port) {
  const env = { ...process.env, APPDATA: APPDATA_DIR, LOCALAPPDATA: LOCALAPPDATA_DIR, JIUREC_E2E_FAKE_MEDIA: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = spawn(ELECTRON, [`--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`, ROOT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  const onData = (c) => {
    logs.push(String(c));
    if (logs.join('').length > 30000) logs.splice(0, logs.length - 30);
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  return proc;
}

async function shutdownApp() {
  for (const c of [main, overlay, region]) {
    if (!c) continue;
    try {
      c.ws.close();
    } catch {
      /* 忽略 */
    }
  }
  main = null;
  overlay = null;
  region = null;
  await sleep(200);
  if (child && child.exitCode === null) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  child = null;
  await sleep(900);
}

async function launchFresh() {
  child = launch(cdpPort);
  main = await connectPage(cdpPort, 'index.html');
  await waitFor(async () => (await evalIn(main, `document.querySelector('.pane[data-active="true"] .page-title')?.textContent || ''`)) === '录制', 25000, '主界面加载');
}

const evalIn = async (client, expression) => {
  const r = await client.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('页面脚本异常：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result?.value;
};
const text = async (client, selector) => (await evalIn(client, `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim() ?? ''`)) || '';
const count = async (client, selector) => evalIn(client, `document.querySelectorAll(${JSON.stringify(selector)}).length`);
const waitFor = async (fn, timeout, label) => {
  const started = Date.now();
  let lastErr = null;
  for (;;) {
    try {
      if (await fn()) return;
    } catch (e) {
      lastErr = e;
    }
    if (Date.now() - started > timeout) throw new Error(`等待超时（${label}）${lastErr ? '：' + lastErr.message : ''}`);
    await sleep(80);
  }
};

const clickText = (client, selector, needle, exact = false) =>
  evalIn(
    client,
    `(() => {
      const list = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const hit = list.find((b) => { const t = (b.textContent || '').trim(); return ${exact ? `t === ${JSON.stringify(needle)}` : `t.includes(${JSON.stringify(needle)})`}; });
      if (!hit) return 'missing:' + list.map((x) => (x.textContent || '').trim().slice(0, 18)).join('|');
      hit.click();
      return 'clicked';
    })()`,
  );

const clickNav = (label) =>
  evalIn(
    main,
    `(() => {
      const b = Array.from(document.querySelectorAll('.nav-item')).find((x) => (x.querySelector('.nav-text')?.textContent || '').trim() === ${JSON.stringify(label)});
      if (!b) return 'missing';
      b.click();
      return 'ok';
    })()`,
  );

let shotSeq = 0;
const shots = [];
async function shot(client, name) {
  const r = await client.send('Page.captureScreenshot', { format: 'png' });
  shotSeq += 1;
  const file = path.join(SHOTS, `${String(shotSeq).padStart(2, '0')}-${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  shots.push(file);
  log(`  📸 ${path.basename(file)}`);
}

function probe(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.status !== 0) throw new Error('ffprobe 失败：' + String(r.stderr).slice(0, 300));
  const j = JSON.parse(r.stdout.toString());
  const v = (j.streams || []).find((s) => s.codec_type === 'video') || {};
  return {
    format: String(j.format?.format_name || ''),
    duration: Number(j.format?.duration || 0),
    size: Number(j.format?.size || 0),
    rate: String(v.r_frame_rate || v.avg_frame_rate || ''),
    fpsNum: Number(String(v.avg_frame_rate || '0/1').split('/')[0]) / Math.max(1, Number(String(v.avg_frame_rate || '0/1').split('/')[1] || 1)),
    streams: (j.streams || []).map((s) => ({ type: s.codec_type, codec: s.codec_name, width: s.width, height: s.height })),
  };
}
function extractFrame(file, atSec, name) {
  const out = path.join(SHOTS, name);
  const r = spawnSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(atSec), '-i', file, '-frames:v', '1', out]);
  if (r.status !== 0) throw new Error('抽帧失败：' + String(r.stderr).slice(0, 300));
  return out;
}

const historyFile = path.join(PROFILE, 'recordings.json');
function readHistory() {
  return JSON.parse(fs.readFileSync(historyFile, 'utf8')).recordings;
}

async function ensureOverlay() {
  if (!overlay) overlay = await connectPage(cdpPort, 'overlay.html', 8000);
  return overlay;
}

/** 写入设置并重载界面（重载后回到录制页，等待屏幕源就绪） */
async function applySettings(patch, waitReady = true) {
  await evalIn(main, `window.jiurec.setSettings(${JSON.stringify(patch)})`);
  await main.send('Page.reload');
  await sleep(1100);
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '录制', 15000, '重载后录制页');
  if (waitReady) await waitFor(async () => (await count(main, '.rec-source.is-on')) === 1, 9000, '屏幕源就绪');
}

async function main1() {
  fs.rmSync(E2E_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(APPDATA_DIR, { recursive: true });
  fs.mkdirSync(LOCALAPPDATA_DIR, { recursive: true });
  cdpPort = await freePort();
  log(`[e2e] CDP ${cdpPort} · 隔离目录 ${E2E_DIR}`);
  assert.ok(fs.existsSync(FFMPEG), '缺少 assets/bin/ffmpeg.exe');
  assert.ok(fs.existsSync(FFPROBE), '缺少 assets/bin/ffprobe.exe（校验用）');

  await launchFresh();
  log('✓ 应用启动，录制页加载');

  const caps = await evalIn(main, 'window.jiurec.getCapabilities()');
  log('  capabilities:', JSON.stringify({ version: caps.version, hotkeys: caps.hotkeys, ffmpeg: !!caps.ffmpeg }));
  assert.equal(caps.version, '1.1.2');
  assert.equal(caps.hotkeys.toggle.accelerator, 'F9');
  assert.equal(caps.hotkeys.pause.accelerator, 'F10');
  assert.ok(caps.hotkeys.toggle.registered && caps.hotkeys.pause.registered, 'F9/F10 应已注册');
  assert.ok(String(caps.userDataDir).toLowerCase().includes('jiurec-e2e'), 'userDataDir 应隔离：' + caps.userDataDir);

  // ————— 1. 屏幕 1080P60 + 系统声音 + 摄像头画中画 + 悬浮条开麦 / 开关画中画 / 暂停继续 —————
  await applySettings({
    saveDir: OUT_DIR,
    countdown: 0,
    scheduleEnabled: false,
    format: 'mp4',
    quality: '1080p60',
    systemAudio: true,
    micEnabled: false,
    cameraEnabled: true,
    cameraDeviceId: '',
    cameraPosition: 'bottom-right',
    cameraSize: 'm',
    cameraMirror: true,
    notifyOnDone: false,
    openLibraryAfterStop: true,
    minimizeMainOnRecord: true,
    showOverlay: true,
    hotkeysEnabled: true,
    hotkeyToggle: 'F9',
    hotkeyPause: 'F10',
    hotkeyMic: '',
    hotkeyCamera: '',
  });
  await waitFor(async () => (await count(main, '.rec-source')) >= 1, 9000, '屏幕源枚举');
  const activeQ = await text(main, '.rec-q.is-on');
  log('  默认画质:', activeQ.replace(/\s+/g, ' '));
  assert.ok(activeQ.includes('1080P60'), '默认画质应为 1080P 60 帧');
  const homeText = await text(main, '.rec-side');
  assert.ok(homeText.includes('摄像头画中画'), '右侧应有摄像头画中画开关');
  assert.ok(homeText.includes('系统声音') && homeText.includes('麦克风'));
  await waitFor(async () => (await evalIn(main, `document.querySelectorAll('.rec-cam-opts select option').length`)) >= 1, 5000, '摄像头设备枚举');
  await shot(main, 'record-home-light');

  const t0 = Date.now();
  await evalIn(main, `document.querySelector('.rec-start').click()`);
  await waitFor(async () => (await count(main, '.rec-stage-live')) === 1, 14000, '进入录制中状态');
  await ensureOverlay();
  await waitFor(async () => (await text(overlay, '.ov-sub')) === '正在录制', 6000, '悬浮条显示正在录制');
  log('✓ 1080P60 屏幕录制开始（带摄像头画中画），悬浮条进入录制状态');

  // 悬浮条：开麦 / 关 / 再开
  const micInit = await evalIn(overlay, `(() => { const b = document.querySelector('.ov-util[aria-label="打开麦克风"]'); return b ? { disabled: b.disabled, title: b.title } : null; })()`);
  log('  悬浮条麦克风按钮初始:', JSON.stringify(micInit));
  assert.ok(micInit && micInit.disabled === false, '虚拟麦克风应可用，悬浮条麦克风按钮可点击');
  assert.equal(await evalIn(main, `document.querySelectorAll('.rec-live-meta .pill-toggle.disabled').length`), 0);
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="打开麦克风"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await evalIn(overlay, `!!document.querySelector('.ov-btn[aria-label="关闭麦克风"].is-on')`)) === true, 4000, '悬浮条麦克风已打开');
  await waitFor(async () => (await text(main, '.rec-live-meta')).includes('麦克风 开'), 4000, '主界面麦克风开');
  log('✓ 悬浮条一键打开麦克风：按钮点亮，录制中实时生效');

  // 悬浮条：隐藏 / 再显示摄像头画中画
  await waitFor(async () => (await evalIn(overlay, `!!document.querySelector('.ov-btn[aria-label="隐藏摄像头画中画"].is-on')`)) === true, 4000, '悬浮条画中画初始开启');
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="隐藏摄像头画中画"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await evalIn(overlay, `!!document.querySelector('.ov-btn[aria-label="显示摄像头画中画"]:not(.is-on)')`)) === true, 4000, '悬浮条隐藏画中画');
  await sleep(450);
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="显示摄像头画中画"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await evalIn(overlay, `!!document.querySelector('.ov-btn[aria-label="隐藏摄像头画中画"].is-on')`)) === true, 4000, '悬浮条重新显示画中画');
  log('✓ 悬浮条一键隐藏 / 恢复摄像头画中画');

  await waitFor(async () => (await text(overlay, '.ov-time')) !== '00:00', 6000, '悬浮条计时');
  await sleep(700);
  await shot(overlay, 'overlay-light-recording');
  await shot(main, 'recording-stage-light');

  // 暂停 / 继续
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="暂停录制"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await text(overlay, '.ov-sub')) === '已暂停', 4000, '悬浮条暂停');
  await waitFor(async () => (await count(main, '.rec-stage-live.is-paused')) === 1, 4000, '主界面暂停态');
  const frozen1 = await text(overlay, '.ov-time');
  await sleep(1400);
  assert.equal(await text(overlay, '.ov-time'), frozen1, '暂停期间计时应冻结');
  await shot(overlay, 'overlay-light-paused');
  const beforePause = Date.now();
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="继续录制"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await text(overlay, '.ov-sub')) === '正在录制', 4000, '悬浮条继续');
  // 闲置约 4 秒 → 自动淡化
  await waitFor(async () => (await evalIn(overlay, `!!document.querySelector('.ov-bar.is-faded')`)) === true, 7000, '悬浮条闲置后淡化');
  await waitFor(async () => Number(await evalIn(overlay, `getComputedStyle(document.querySelector('.ov-bar')).opacity`)) <= 0.3, 4000, '淡化过渡完成');
  const fadedOpacity = Number(await evalIn(overlay, `getComputedStyle(document.querySelector('.ov-bar')).opacity`));
  log(`✓ 悬浮条闲置自动淡化：opacity=${fadedOpacity}`);
  assert.ok(fadedOpacity <= 0.35, '淡化后的透明度应明显降低：' + fadedOpacity);
  await shot(overlay, 'overlay-light-faded');
  // 点击条身空白处 → 立刻恢复不透明
  for (const ev of [
    { type: 'mousePressed', x: 170, y: 28, button: 'left', buttons: 1, clickCount: 1 },
    { type: 'mouseReleased', x: 170, y: 28, button: 'left', buttons: 0, clickCount: 1 },
  ]) {
    await overlay.send('Input.dispatchMouseEvent', ev);
    await sleep(70);
  }
  await waitFor(async () => (await evalIn(overlay, `!document.querySelector('.ov-bar').classList.contains('is-faded')`)) === true, 3000, '点击后恢复不透明');
  await sleep(600);
  const awakeOpacity = Number(await evalIn(overlay, `getComputedStyle(document.querySelector('.ov-bar')).opacity`));
  log(`✓ 点击悬浮条后恢复不透明：opacity=${awakeOpacity}`);
  assert.ok(awakeOpacity >= 0.95, '点击后应恢复不透明：' + awakeOpacity);
  await shot(overlay, 'overlay-light-awake');
  await sleep(700);
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="停止并保存"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '素材库', 25000, '保存后跳到素材库');
  await waitFor(async () => (await count(main, '.lib-card')) === 1, 8000, '素材库第一条');
  const wallMs = Date.now() - t0;
  await sleep(350);
  const card1 = (await text(main, '.lib-card.is-new')).replace(/\s+/g, ' ');
  log('  第一条素材:', card1.slice(0, 190));
  assert.ok(card1.includes('1920×1080'));
  assert.ok(card1.includes('MP4'));
  assert.ok(card1.includes('系统声音'));
  assert.ok(card1.includes('麦克风'), '卡片应带麦克风标记（悬浮条中途开麦）');
  assert.equal(await count(main, '.lib-thumb img'), 1);
  await shot(main, 'library-first-light');

  const h1 = readHistory();
  assert.equal(h1.length, 1);
  const rec1 = h1[0];
  assert.equal(rec1.format, 'mp4');
  assert.equal(rec1.sourceType, 'screen');
  assert.equal(rec1.mic, true, '悬浮条中途开麦后记录 mic=true');
  assert.equal(rec1.systemAudio, true);
  assert.equal(rec1.width, 1920);
  assert.equal(rec1.height, 1080);
  assert.ok(fs.existsSync(rec1.filePath));
  assert.equal(fs.readdirSync(OUT_DIR).filter((n) => n.startsWith('.jiulink-rec-')).length, 0);
  const p1 = probe(rec1.filePath);
  log('  MP4 ffprobe:', JSON.stringify(p1), 'record.fps=', rec1.fps, 'duration=', rec1.durationSec, 'wall=', (wallMs / 1000).toFixed(1));
  assert.equal(p1.streams.find((s) => s.type === 'video')?.codec, 'h264');
  assert.equal(p1.streams.find((s) => s.type === 'audio')?.codec, 'aac');
  assert.equal(p1.streams.find((s) => s.type === 'video')?.width, 1920);
  assert.equal(p1.streams.find((s) => s.type === 'video')?.height, 1080);
  assert.ok(p1.duration > 2.6, '时长过短：' + p1.duration);
  assert.ok(Math.abs(p1.duration - rec1.durationSec) < 1.0, `ffprobe 时长 ${p1.duration} 与记录 ${rec1.durationSec} 应接近`);
  assert.ok(rec1.durationSec < wallMs / 1000 - 0.9, `暂停时长应扣除：record ${rec1.durationSec}s / wall ${(wallMs / 1000).toFixed(1)}s`);
  assert.ok(p1.fpsNum >= 24, '视频帧率应正常：' + p1.rate);
  if (rec1.fps === 60) log(`✓ 1080P60 屏幕录制：h264+aac，${p1.rate} fps，平均 ${p1.fpsNum.toFixed(1)} 帧/秒，时长 ${p1.duration.toFixed(2)}s，悬浮条开麦生效`);
  else log(`✓ 1080P 屏幕录制：h264+aac，${p1.rate} fps，record.fps=${rec1.fps}，时长 ${p1.duration.toFixed(2)}s，悬浮条开麦生效`);
  const frame1 = extractFrame(rec1.filePath, 1.1, 'frame-screen-pip.png');
  log('  抽帧（检查画中画与悬浮条是否入镜）:', frame1);

  // ————— 2. 区域录制 —————
  await applySettings({ saveDir: OUT_DIR, cameraEnabled: false, micEnabled: false, format: 'mp4', quality: '1080p30', countdown: 0, scheduleEnabled: false, systemAudio: true, openLibraryAfterStop: true, minimizeMainOnRecord: true, notifyOnDone: false, hotkeyToggle: 'F9', hotkeyPause: 'F10' });
  await waitFor(async () => (await count(main, '.rec-source')) >= 1, 9000, '源就绪');
  assert.equal(await clickText(main, '.rec-kind-tab', '区域'), 'clicked');
  await waitFor(async () => (await count(main, '.rec-region-empty')) === 1, 3000, '区域空态');
  assert.equal(await evalIn(main, `document.querySelector('.rec-start').disabled`), true, '尚未框选时开始按钮应禁用');
  await shot(main, 'region-empty-light');
  assert.equal(await clickText(main, '.rec-region-empty .btn', '框选区域'), 'clicked');
  region = await connectPage(cdpPort, 'region.html', 8000);
  await waitFor(async () => (await evalIn(region, `!!document.querySelector('.rg-img') && document.querySelector('.rg-img').naturalWidth > 0`)) === true, 6000, '区域框选层与底图');
  await sleep(300);
  await shot(region, 'region-picker');
  for (const ev of [
    { type: 'mouseMoved', x: 320, y: 200 },
    { type: 'mousePressed', x: 320, y: 200, button: 'left', buttons: 1, clickCount: 1 },
    { type: 'mouseMoved', x: 620, y: 420, button: 'left', buttons: 1 },
    { type: 'mouseMoved', x: 920, y: 650, button: 'left', buttons: 1 },
    { type: 'mouseReleased', x: 920, y: 650, button: 'left', buttons: 0, clickCount: 1 },
  ]) {
    await region.send('Input.dispatchMouseEvent', ev);
    await sleep(90);
  }
  await waitFor(async () => (await count(main, '.rec-region-done')) === 1, 8000, '区域选择结果回填');
  const regionSize = await text(main, '.rec-region-size');
  log('  已选区域:', regionSize, '|', await text(main, '.rec-region-name'));
  assert.equal(regionSize.replace(/\s+/g, ' '), '600 × 450');
  const regionSummary = await text(main, '.rec-summary');
  assert.ok(regionSummary.includes('600×450'), '录制对象摘要应显示区域尺寸：' + regionSummary);
  assert.equal(await evalIn(main, `document.querySelector('.rec-start').disabled`), false);
  await sleep(500);
  await waitFor(async () => (await evalIn(main, `(() => { const im = document.querySelector('.rec-region-preview img'); return !!im && im.complete && im.naturalWidth > 0 && im.naturalWidth <= 720; })()`)) === true, 5000, '区域裁切预览');
  await shot(main, 'region-selected-light');

  const tR = Date.now();
  await evalIn(main, `document.querySelector('.rec-start').click()`);
  await waitFor(async () => (await count(main, '.rec-stage-live')) === 1, 14000, '区域录制开始');
  await waitFor(async () => (await text(overlay, '.ov-sub')) === '正在录制', 6000, '悬浮条区域录制');
  await sleep(2200);
  const liveRegion = (await text(main, '.rec-live-meta')).replace(/\s+/g, ' ');
  assert.ok(liveRegion.includes('600×450'), '实时信息应显示 600×450：' + liveRegion);
  assert.equal(await clickText(main, '.rec-live-actions .btn-danger', '停止并保存'), 'clicked');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '素材库', 25000, '区域录制保存');
  await waitFor(async () => (await count(main, '.lib-card')) === 2, 8000, '素材库两条');
  const recR = readHistory()[0];
  log('  区域录制记录:', JSON.stringify({ title: recR.title, sourceType: recR.sourceType, sourceName: recR.sourceName, width: recR.width, height: recR.height, durationSec: recR.durationSec }));
  assert.equal(recR.sourceType, 'region');
  assert.equal(recR.width, 600);
  assert.equal(recR.height, 450);
  const pR = probe(recR.filePath);
  log('  区域 MP4 ffprobe:', JSON.stringify(pR));
  assert.equal(pR.streams.find((s) => s.type === 'video')?.codec, 'h264');
  assert.equal(pR.streams.find((s) => s.type === 'video')?.width, 600);
  assert.equal(pR.streams.find((s) => s.type === 'video')?.height, 450);
  assert.equal(pR.streams.find((s) => s.type === 'audio')?.codec, 'aac');
  assert.ok(pR.duration > 1.2 && pR.duration < (Date.now() - tR) / 1000 + 1.2);
  const cardR = (await text(main, '.lib-card')).replace(/\s+/g, ' ');
  assert.ok(cardR.includes('区域'), '素材卡片应标记区域来源');
  assert.ok(cardR.includes('600×450'), '素材卡片应显示 600×450');
  assert.equal(await evalIn(main, `(() => { const im = document.querySelector('.lib-card .lib-thumb img'); return !!im && im.naturalWidth > 0; })()`), true, '区域录制应有缩略图');
  await sleep(300);
  await shot(main, 'library-region-light');
  const frameR = extractFrame(recR.filePath, 0.9, 'frame-region.png');
  log('✓ 区域录制：框选 600×450 → 成片 600×450 h264+aac，缩略图与素材标记正常；抽帧:', frameR);

  // ————— 3. 设置页：自定义快捷键（真实按键捕获）、冲突拦截、自定义倒计时 —————
  assert.equal(await clickNav('设置'), 'ok');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '设置', 5000, '设置页');
  await sleep(350);
  await shot(main, 'settings-light-top');

  const pressHotkey = async (key, code, vk, modifiers) => {
    await main.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(60);
    await main.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  // 开始 / 停止 → Ctrl+Shift+F9
  assert.equal(await evalIn(main, `(() => { const b = document.querySelector('.hotkey-row[data-hotkey="toggle"] .hotkey-capture'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await text(main, '.hotkey-row[data-hotkey="toggle"] .hotkey-capture')).includes('请按新快捷键'), 2500, '进入快捷键录制态');
  await pressHotkey('F9', 'F9', 120, 10);
  await waitFor(async () => (await evalIn(main, `window.jiurec.getSettings().then((s) => s.hotkeyToggle)`)) === 'Ctrl+Shift+F9', 4000, '开始/停止改键为 Ctrl+Shift+F9');
  await waitFor(async () => (await evalIn(main, `window.jiurec.getCapabilities().then((c) => c.hotkeys.toggle.registered && c.hotkeys.toggle.accelerator === 'Ctrl+Shift+F9')`)) === true, 4000, '新快捷键注册生效');
  // 冲突：把 暂停/继续 也按 Ctrl+Shift+F9 → 应提示并保持 F10
  assert.equal(await evalIn(main, `(() => { const b = document.querySelector('.hotkey-row[data-hotkey="pause"] .hotkey-capture'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await sleep(150);
  await pressHotkey('F9', 'F9', 120, 10);
  await sleep(500);
  assert.equal(await evalIn(main, `window.jiurec.getSettings().then((s) => s.hotkeyPause)`), 'F10', '冲突的快捷键不应写入');
  assert.ok((await text(main, '.toasts')).includes('已经分配给其他动作'), '应提示快捷键冲突');
  // 暂停 / 继续 → Ctrl+Shift+F10
  if (!(await evalIn(main, `!!document.querySelector('.hotkey-row[data-hotkey="pause"] .hotkey-capture.is-recording')`))) {
    await evalIn(main, `document.querySelector('.hotkey-row[data-hotkey="pause"] .hotkey-capture').click()`);
    await sleep(150);
  }
  await pressHotkey('F10', 'F10', 121, 10);
  await waitFor(async () => (await evalIn(main, `window.jiurec.getSettings().then((s) => s.hotkeyPause)`)) === 'Ctrl+Shift+F10', 4000, '暂停/继续改键为 Ctrl+Shift+F10');
  const caps2 = await evalIn(main, 'window.jiurec.getCapabilities()');
  log('  自定义快捷键后 hotkeys:', JSON.stringify(caps2.hotkeys));
  assert.equal(caps2.hotkeys.pause.registered, true);
  assert.equal(caps2.hotkeys.toggle.registered, true);
  await waitFor(async () => (await text(main, '.hotkey-row[data-hotkey="pause"]')).includes('Ctrl+Shift+F10'), 3000, '界面回显新快捷键');
  assert.ok((await text(main, '.hotkey-row[data-hotkey="toggle"]')).includes('已生效'));
  assert.ok((await text(main, '.hotkey-row[data-hotkey="pause"]')).includes('已生效'));
  // 清空可选快捷键不显示；麦克风 / 画中画可设置
  assert.equal(await evalIn(main, `(() => { const b = document.querySelector('.hotkey-row[data-hotkey="mic"] .hotkey-capture'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await sleep(150);
  await pressHotkey('F11', 'F11', 122, 0);
  await waitFor(async () => (await evalIn(main, `window.jiurec.getSettings().then((s) => s.hotkeyMic)`)) === 'F11', 4000, '麦克风快捷键 F11');
  const caps3 = await evalIn(main, 'window.jiurec.getCapabilities()');
  assert.equal(caps3.hotkeys.mic.accelerator, 'F11');
  assert.equal(caps3.hotkeys.mic.registered, true);
  log('✓ 快捷键自定义：开始/停止 Ctrl+Shift+F9、暂停/继续 Ctrl+Shift+F10、麦克风 F11 均注册生效；重复绑定被拦截');
  await evalIn(main, `document.querySelector('.hotkey-list').scrollIntoView({ block: 'center' })`);
  await sleep(350);
  await shot(main, 'settings-light-hotkeys');

  // 自定义倒计时秒数 = 2（UI 操作）
  await evalIn(main, `document.querySelector('.settings-count-input').scrollIntoView({ block: 'center' })`);
  await sleep(250);
  await evalIn(main, `(() => { const input = document.querySelector('.settings-count-input'); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, '2'); input.dispatchEvent(new Event('input', { bubbles: true })); return input.value; })()`);
  await sleep(150);
  assert.equal(await clickText(main, '.settings-custom-row .btn', '应用'), 'clicked');
  await waitFor(async () => (await evalIn(main, `window.jiurec.getSettings().then((s) => s.countdown)`)) === 2, 4000, '自定义倒计时写入 2 秒');
  await sleep(300);
  await shot(main, 'settings-light-countdown');
  log('✓ 自定义倒计时 2 秒已保存');

  // ————— 4. 自定义倒计时 + 最小化主窗口继续录制 —————
  await evalIn(main, `window.jiurec.setSettings({ hotkeyToggle: 'F9', hotkeyPause: 'F10', hotkeyMic: '', hotkeyCamera: '', saveDir: ${JSON.stringify(OUT_DIR)}, format: 'mp4', quality: '1080p30', cameraEnabled: false, micEnabled: false, systemAudio: true, countdown: 2, scheduleEnabled: false, openLibraryAfterStop: true, minimizeMainOnRecord: false, notifyOnDone: false, hotkeysEnabled: true })`);
  await main.send('Page.reload');
  await sleep(1000);
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '录制', 15000, '回到录制页');
  await waitFor(async () => (await count(main, '.rec-source.is-on')) === 1, 9000, '源就绪');
  const hdr = await text(main, '.page-actions');
  assert.ok(hdr.includes('F9') && hdr.includes('F10'), '重置后页头应显示 F9 / F10');
  await evalIn(main, `document.querySelector('.rec-start').click()`);
  await waitFor(async () => (await count(main, '.rec-stage-countdown')) === 1, 3000, '进入 2 秒倒计时');
  const cd1 = await text(main, '.rec-count');
  await sleep(700);
  assert.equal(await count(main, '.rec-stage-countdown'), 1, '700ms 后应仍在倒计时');
  await waitFor(async () => (await count(main, '.rec-stage-live')) === 1, 8000, '倒计时结束自动开录');
  log(`✓ 自定义倒计时 ${cd1} 秒生效：倒计时结束自动开始录制`);
  await waitFor(async () => (await text(overlay, '.ov-sub')) === '正在录制', 5000, '最小化用例录制中');
  // 主窗口保持显示（minimizeMainOnRecord=false），手动最小化 → 录制继续
  await sleep(500);
  await evalIn(main, `window.jiurec.windowAction('minimize')`);
  await sleep(1100);
  assert.equal(await text(overlay, '.ov-sub'), '正在录制', '最小化主窗口后录制应继续');
  const tmA = await text(overlay, '.ov-time');
  await sleep(1000);
  const tmB = await text(overlay, '.ov-time');
  assert.notEqual(tmA, tmB, '最小化后悬浮条计时应继续走');
  await sleep(500);
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="停止并保存"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '素材库', 25000, '最小化用例保存');
  await waitFor(async () => (await count(main, '.lib-card')) === 3, 8000, '素材库三条');
  const recM = readHistory()[0];
  assert.ok(recM.sourceType === 'screen' && recM.durationSec > 1.5, '最小化录制应产生完整录像');
  assert.ok(probe(recM.filePath).duration > 1.2);
  log(`✓ 最小化主窗口录制：计时继续（${tmA} → ${tmB}），成片 ${recM.durationSec}s 有效`);

  // ————— 5. 定时开始：设置一个几秒后的时刻，点开始后等到点自动开录 —————
  const target = new Date(Date.now() + 9000);
  const hms = [target.getHours(), target.getMinutes(), target.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':');
  await evalIn(main, `window.jiurec.setSettings({ saveDir: ${JSON.stringify(OUT_DIR)}, format: 'mp4', quality: '720p30', countdown: 5, scheduleEnabled: true, scheduleAt: ${JSON.stringify(hms)}, systemAudio: true, micEnabled: false, cameraEnabled: false, openLibraryAfterStop: true, minimizeMainOnRecord: true, notifyOnDone: false, hotkeysEnabled: true })`);
  await main.send('Page.reload');
  await sleep(1000);
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '录制', 15000, '定时用例回到录制页');
  await waitFor(async () => (await count(main, '.rec-source.is-on')) === 1, 9000, '源就绪');
  const summaryT = await text(main, '.rec-launch-foot');
  assert.ok(summaryT.includes('定时 ' + hms.slice(0, 5)), '摘要应显示定时时间：' + summaryT);
  await evalIn(main, `document.querySelector('.rec-start').click()`);
  await waitFor(async () => (await count(main, '.rec-stage-countdown')) === 1, 3500, '进入定时等待');
  const stageT = (await text(main, '.rec-stage')).replace(/\s+/g, ' ');
  log('  定时等待舞台:', stageT.slice(0, 120));
  assert.ok(stageT.includes('定时录制'), '应显示定时录制');
  assert.ok(stageT.includes('将于 ' + hms + ' 自动开始'), '应显示计划时刻：' + stageT.slice(0, 80));
  await shot(main, 'scheduled-wait-light');
  const waitStart = Date.now();
  await waitFor(async () => (await count(main, '.rec-stage-live')) === 1, 16000, '到点自动开始录制');
  log(`✓ 定时开始到点触发（等待 ${((Date.now() - waitStart) / 1000).toFixed(1)}s）`);
  await waitFor(async () => (await text(overlay, '.ov-sub')) === '正在录制', 5000, '悬浮条定时录制');
  await sleep(1600);
  assert.equal(await evalIn(overlay, `(() => { const b = document.querySelector('.ov-btn[aria-label="停止并保存"]'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '素材库', 25000, '定时录制保存');
  await waitFor(async () => (await count(main, '.lib-card')) === 4, 8000, '素材库四条');
  const recS = readHistory()[0];
  const pS = probe(recS.filePath);
  assert.equal(pS.streams.find((s) => s.type === 'video')?.codec, 'h264');
  assert.ok(pS.duration > 0.9);
  log(`✓ 定时录制成片：${recS.width}×${recS.height}，${pS.duration.toFixed(2)}s`);

  // ————— 6. 删除（取消不动；确认后移入回收站）与重启后素材库仍在 —————
  const beforeDelete = await count(main, '.lib-card');
  const deleting = readHistory()[0];
  assert.equal(await evalIn(main, `(() => { const b = document.querySelector('.lib-card .lib-del'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await count(main, '.modal')) === 1, 3000, '删除确认弹窗');
  await shot(main, 'library-delete-light');
  assert.equal(await clickText(main, '.modal-actions .btn-ghost', '取消'), 'clicked');
  await waitFor(async () => (await count(main, '.modal')) === 0, 3000, '取消删除');
  assert.equal(await count(main, '.lib-card'), beforeDelete, '取消后条目数不变');
  assert.ok(fs.existsSync(deleting.filePath), '取消后文件仍在');
  assert.equal(await evalIn(main, `(() => { const b = document.querySelector('.lib-card .lib-del'); if (!b) return 'missing'; b.click(); return 'clicked'; })()`), 'clicked');
  await waitFor(async () => (await count(main, '.modal')) === 1, 3000, '再次打开删除确认');
  assert.equal(await clickText(main, '.modal-actions .btn-danger', '移入回收站'), 'clicked');
  await waitFor(async () => (await count(main, '.lib-card')) === beforeDelete - 1, 8000, '删除后条目减少');
  assert.ok(!fs.existsSync(deleting.filePath), '确认删除后文件应移入回收站');
  assert.equal(readHistory().length, beforeDelete - 1);
  log(`✓ 删除流程：取消保持原样；确认后文件移入回收站、记录移除（${beforeDelete} → ${beforeDelete - 1}）`);
  await sleep(300);
  await shot(main, 'library-all-light');

  const remain = await count(main, '.lib-card');
  await shutdownApp();
  await launchFresh();
  const capsR = await evalIn(main, 'window.jiurec.getCapabilities()');
  assert.equal(capsR.hotkeys.toggle.accelerator, 'F9');
  assert.equal(capsR.hotkeys.pause.accelerator, 'F10');
  assert.ok(capsR.hotkeys.registered);
  assert.equal(await clickNav('素材库'), 'ok');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '素材库', 6000, '重启后素材库');
  await waitFor(async () => (await count(main, '.lib-card')) === remain, 8000, '重启后素材数量一致');
  assert.equal(await count(main, '.lib-thumb img'), remain, '重启后缩略图仍在');
  await sleep(300);
  await shot(main, 'library-after-restart-light');
  log(`✓ 重启后素材库仍展示 ${remain} 条记录（含缩略图），快捷键恢复默认 F9 / F10 已生效`);

  // 设置页（关闭定时，便于默认可视状态）与外观主题截图
  await evalIn(main, `window.jiurec.setSettings({ scheduleEnabled: false })`);
  await main.send('Page.reload');
  await sleep(1000);
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '录制', 15000, '回到录制页');
  await waitFor(async () => (await count(main, '.rec-source.is-on')) === 1, 9000, '源就绪');
  await shot(main, 'record-home-final');
  assert.equal(await clickNav('设置'), 'ok');
  await waitFor(async () => (await text(main, '.pane[data-active="true"] .page-title')) === '设置', 5000, '设置页');
  await sleep(300);
  await shot(main, 'settings-light-final');
  await waitFor(async () => (await count(main, '.theme-option')) === 2, 5000, '外观主题选项');
  const developerRow = await text(main, '.developer-row');
  assert.ok(developerRow.includes('广西啾啾科技团队') && developerRow.includes('联系作者'), '设置页应有开发者与联系作者');
  await sleep(300);
  await shot(main, 'settings-theme-developer-light');

  log('\n[e2e] 全部通过 ✔');
  log(`[e2e] 输出目录：${OUT_DIR}`);
  log(`[e2e] 截图目录：${SHOTS}`);
}

main1().catch(async (e) => {
  console.error('\n[e2e] 失败：', e && e.stack ? e.stack : e);
  try {
    fs.mkdirSync(SHOTS, { recursive: true });
    if (main) {
      const r = await main.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, 'zz-failure-main.png'), Buffer.from(r.data, 'base64'));
      log('[e2e] 页面文本：' + (await evalIn(main, 'document.body.innerText')).slice(0, 1800));
    }
    if (overlay) {
      const r = await overlay.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(SHOTS, 'zz-failure-overlay.png'), Buffer.from(r.data, 'base64'));
    }
  } catch {
    /* 页面可能已关闭 */
  }
  try {
    const lf = path.join(PROFILE, 'jiulink-recorder.log');
    if (fs.existsSync(lf)) log('[e2e] 应用日志尾部：\n' + fs.readFileSync(lf, 'utf8').slice(-1800));
  } catch {
    /* 忽略 */
  }
  process.exitCode = 1;
}).finally(async () => {
  await shutdownApp();
});
