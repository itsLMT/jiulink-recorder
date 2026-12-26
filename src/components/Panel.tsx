/** 面板容器：标题栏 + 内容。 */
import type { ReactNode } from 'react';

export interface PanelProps {
  title?: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
}

export default function Panel({ title, extra, children, className }: PanelProps) {
  return (
    <section className={`panel${className ? ` ${className}` : ''}`}>
      {title || extra ? (
        <header className="panel-head">
          <h3 className="panel-title">{title}</h3>
          {extra ? <div className="panel-extra">{extra}</div> : null}
        </header>
      ) : null}
      <div className="panel-body">{children}</div>
    </section>
  );
}
