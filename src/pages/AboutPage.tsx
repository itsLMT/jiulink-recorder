/** 关于页：简洁的品牌与能力一览。 */
import type { Capabilities } from '../../shared/types';
import { APP_VERSION } from '../lib/version';
import { CameraIcon, ClockIcon, ExpandIcon, LibraryIcon, MicIcon, MonitorIcon, RegionIcon, SpeakerIcon } from '../lib/icons';

const TEAM = '广西啾啾科技团队';
const HIGHLIGHTS = [
  { icon: <MonitorIcon size={18} />, title: '屏幕、窗口、区域', desc: '整屏录制、单个应用窗口，或拖一下鼠标只录一块区域。' },
  { icon: <SpeakerIcon size={18} />, title: '声音随手控', desc: '系统声音回环采集，与麦克风混音；悬浮条上随时开关麦克风。' },
  { icon: <CameraIcon size={18} />, title: '摄像头画中画', desc: '摄像头小窗叠在录像角落，位置、大小、镜像都能调。' },
  { icon: <ExpandIcon size={18} />, title: '一条悬浮控制条', desc: '开始后主窗口收起成一条，暂停、停止、麦克风、画中画一键完成。' },
  { icon: <ClockIcon size={18} />, title: '自己的快捷键与开始时间', desc: '四个动作都能自己改键；倒计时、定时开始随你设，录制时长不限。' },
  { icon: <LibraryIcon size={18} />, title: '清晰画质 · 素材库', desc: '最高 4K60、H.264 + AAC；录完自动入库，可搜索、打开、定位与清理。' },
];
const STEPS = [
  ['选对象', '在「录制」页选屏幕、窗口，或框选一块区域；按需打开麦克风与画中画。'],
  ['点开始', '点「开始录制」或按自己的快捷键；主窗口收起，屏幕底部只剩一条控制条。'],
  ['保存', '在控制条或快捷键停止，录完自动进素材库，点「打开」就能播放。'],
];

export default function AboutPage({ caps }: { caps: Capabilities | null }) {
  return (
    <div className="page about-page">
      <div className="page-scroll">
        <div className="about">
          <section className="about-hero">
            <div className="about-logo" aria-hidden="true">
              <svg viewBox="0 0 64 64" width="64" height="64">
                <defs>
                  <linearGradient id="aboutLogoGrad" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="#FF9A3D" />
                    <stop offset="1" stopColor="#FF5A1F" />
                  </linearGradient>
                </defs>
                <rect x="2" y="2" width="60" height="60" rx="17" fill="url(#aboutLogoGrad)" />
                <circle cx="32" cy="32" r="15" fill="none" stroke="#ffffff" strokeWidth="5" />
                <circle cx="32" cy="32" r="7.5" fill="#ffffff" />
              </svg>
            </div>
            <div className="about-id">
              <h1 className="about-name">啾录屏</h1>
              <div className="about-ver">
                <span className="ver-badge">v{APP_VERSION}</span>
                <span>简单、顺手的 Windows 桌面录屏</span>
              </div>
              <p className="about-tagline">屏幕上的每一刻，都值得被清晰记录。</p>
              {caps ? (
                <p className="about-env num">
                  {caps.platform} · ffmpeg {caps.ffmpeg ? '可用' : '缺失'} · 快捷键 {caps.hotkeys.registered ? '已生效' : '未生效'}
                </p>
              ) : null}
            </div>
          </section>

          <section className="about-section">
            <h2 className="about-h2">录屏，本该很简单</h2>
            <p className="about-p">啾录屏是{TEAM}做的 Windows 桌面录屏工具。选好要录的地方，点一下就开始；录制时主窗口收成一条小控制条，麦克风、画中画、暂停、停止随手就能操作。</p>
          </section>

          <section className="about-section">
            <h2 className="about-h2">能做什么</h2>
            <div className="about-grid">
              {HIGHLIGHTS.map((f) => (
                <div key={f.title} className="about-card">
                  <span className="about-card-icon" aria-hidden="true">
                    {f.icon}
                  </span>
                  <div className="about-card-body">
                    <div className="about-card-title">{f.title}</div>
                    <div className="about-card-desc">{f.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="about-section">
            <h2 className="about-h2">三步开录</h2>
            <ol className="about-steps">
              {STEPS.map(([title, desc], i) => (
                <li key={title}>
                  <span className="about-step-no">{i + 1}</span>
                  <div>
                    <b>{title}</b>：{desc}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <footer className="about-footer">
            <span>
              <RegionIcon size={12} /> {TEAM} · 啾录屏 v{APP_VERSION}
            </span>
            <span>MIT License · © 2026 {TEAM}</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
