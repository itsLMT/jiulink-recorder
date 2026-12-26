/** 分段选择器 */
export interface SegOption {
  value: string | number;
  label: string;
}

export default function SegGroup({
  options,
  value,
  onChange,
  label,
}: {
  options: SegOption[];
  value: string | number;
  onChange: (value: string | number) => void;
  label: string;
}) {
  return (
    <div className="seg-group" role="radiogroup" aria-label={label}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={on}
            className={`seg-btn${on ? ' is-on' : ''}`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
