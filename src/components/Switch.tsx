/** 开关：带 label / desc 时排成一条设置项。 */
export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  desc?: string;
  disabled?: boolean;
}

export default function Switch({ checked, onChange, label, desc, disabled = false }: SwitchProps) {
  const knob = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label ?? '开关'}
      className={`switch${checked ? ' is-on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" />
    </button>
  );

  if (!label && !desc) return knob;

  return (
    <div className={`switch-row${disabled ? ' is-disabled' : ''}`}>
      <div className="switch-text">
        {label ? <span className="switch-label">{label}</span> : null}
        {desc ? <span className="switch-desc">{desc}</span> : null}
      </div>
      {knob}
    </div>
  );
}
