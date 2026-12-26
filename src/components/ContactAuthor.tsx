/** 联系作者：关于页与左侧导航共用的「联系作者」入口 + 微信二维码弹窗。 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Button from './Button';

export default function ContactAuthor({ mode = 'button' }: { mode?: 'button' | 'nav' }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const trigger =
    mode === 'nav' ? (
      <button type="button" className="nav-item nav-contact" title="微信扫码联系作者" onClick={() => setOpen(true)}>
        <span className="nav-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20.5 11.5a8.5 8.5 0 0 1-12.3 7.6L3.5 20.5l1.4-4.5A8.5 8.5 0 1 1 20.5 11.5Z" />
            <path d="M8.5 10.5h7M8.5 13.8h4.5" />
          </svg>
        </span>
        <span className="nav-text">联系作者</span>
      </button>
    ) : (
      <Button variant="subtle" onClick={() => setOpen(true)}>
        联系作者
      </Button>
    );

  return (
    <>
      {trigger}
      {open
        ? createPortal(
            <div
              className="contact-qr-overlay"
              role="presentation"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setOpen(false);
              }}
            >
              <div className="contact-qr-dialog" role="dialog" aria-modal="true" aria-labelledby="contact-qr-title">
                <button type="button" className="contact-qr-close" aria-label="关闭" onClick={() => setOpen(false)}>
                  ×
                </button>
                <h2 id="contact-qr-title">联系作者</h2>
                <p className="contact-qr-sub">微信扫码添加作者为朋友，反馈建议、问题咨询、合作交流都欢迎。</p>
                <div className="contact-qr-card">
                  <img src="./contact-author.jpg" alt="作者微信二维码，微信扫码添加好友" draggable={false} />
                </div>
                <p className="contact-qr-foot">广西啾啾科技团队 · 开发者微信</p>
                <div className="contact-qr-actions">
                  <Button variant="subtle" size="sm" onClick={() => setOpen(false)}>
                    关闭
                  </Button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
