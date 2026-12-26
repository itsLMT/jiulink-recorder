/** 统一按钮：primary / subtle / ghost / danger，带 loading 与禁用态。 */
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'subtle' | 'ghost' | 'danger';
export type ButtonSize = 'md' | 'sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  loading?: boolean;
  icon?: ReactNode;
}

export default function Button({
  variant = 'subtle',
  size = 'md',
  block = false,
  loading = false,
  icon,
  children,
  className,
  disabled,
  ...rest
}: ButtonProps) {
  const cls = ['btn', `btn-${variant}`, size === 'sm' ? 'btn-sm' : '', block ? 'btn-block' : '', loading ? 'is-loading' : '', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <button {...rest} type={rest.type ?? 'button'} className={cls} disabled={disabled === true || loading}>
      {loading ? (
        <span className="btn-spin" aria-hidden="true" />
      ) : icon ? (
        <span className="btn-icon">{icon}</span>
      ) : null}
      {children === undefined || children === null ? null : <span className="btn-text">{children}</span>}
    </button>
  );
}
