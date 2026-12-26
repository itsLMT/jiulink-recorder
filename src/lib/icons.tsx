/** 内联 SVG 图标集：20×20、stroke 跟随 currentColor。 */
import type { ReactNode } from 'react';

export interface IconProps {
  size?: number;
  className?: string;
}

function Svg({ size = 20, className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function RecordIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <circle cx="10" cy="10" r="7.2" />
      <circle cx="10" cy="10" r="3.2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function PauseIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="5.5" y="4" width="3" height="12" rx="1" fill="currentColor" stroke="none" />
      <rect x="11.5" y="4" width="3" height="12" rx="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function PlayIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M6.4 4.2l9 5.8-9 5.8z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function StopIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function MicIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="7.2" y="2.8" width="5.6" height="9.4" rx="2.8" />
      <path d="M4.6 9.4a5.4 5.4 0 0 0 10.8 0" />
      <path d="M10 14.8v2.6M7.2 17.4h5.6" />
    </Svg>
  );
}

export function MicOffIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M7.2 6.2v-0.6a2.8 2.8 0 0 1 5.6 0v4.2a2.8 2.8 0 0 1-0.5 1.6" />
      <path d="M4.6 9.4a5.4 5.4 0 0 0 8.6 4.4M15.4 9.4a5.4 5.4 0 0 1-0.4 2" />
      <path d="M10 14.8v2.6M7.2 17.4h5.6M3.6 3.6l12.8 12.8" />
    </Svg>
  );
}

export function SpeakerIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M3.4 7.8h2.8L10 4.6v10.8l-3.8-3.2H3.4z" />
      <path d="M12.8 7.5a3.6 3.6 0 0 1 0 5M15.2 5.4a6.6 6.6 0 0 1 0 9.2" />
    </Svg>
  );
}

export function MonitorIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="2.6" y="3.6" width="14.8" height="10" rx="1.8" />
      <path d="M7 16.8h6M10 13.6v3.2" />
    </Svg>
  );
}

export function WindowIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="2.8" y="3.8" width="14.4" height="12.4" rx="2" />
      <path d="M2.8 7.4h14.4M5.4 5.6h0.01M7.6 5.6h0.01" />
    </Svg>
  );
}

export function LibraryIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="2.8" y="4.6" width="5.2" height="5.2" rx="1.2" />
      <rect x="12" y="4.6" width="5.2" height="5.2" rx="1.2" />
      <rect x="2.8" y="11.4" width="5.2" height="4.4" rx="1.2" />
      <rect x="12" y="11.4" width="5.2" height="4.4" rx="1.2" />
    </Svg>
  );
}

export function SettingsIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <circle cx="10" cy="10" r="2.6" />
      <path d="M10 2.9v1.7M10 15.4v1.7M2.9 10h1.7M15.4 10h1.7" />
      <path d="M4.98 4.98l1.2 1.2M13.82 13.82l1.2 1.2M15.02 4.98l-1.2 1.2M6.18 13.82l-1.2 1.2" />
    </Svg>
  );
}

export function AboutIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <circle cx="10" cy="10" r="7.2" />
      <path d="M10 9.3v4.1" />
      <circle cx="10" cy="6.6" r="0.85" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function FolderIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M2.9 6.3a1.6 1.6 0 0 1 1.6-1.6h3.2l1.7 1.8h5.1a1.6 1.6 0 0 1 1.6 1.6v5.7a1.6 1.6 0 0 1-1.6 1.6H4.5a1.6 1.6 0 0 1-1.6-1.6z" />
    </Svg>
  );
}

export function TrashIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M3.6 5.8h12.8" />
      <path d="M7.8 5.8V4.2a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1v1.6" />
      <path d="M5.2 5.8l.8 9.3a1.5 1.5 0 0 0 1.5 1.4h5a1.5 1.5 0 0 0 1.5-1.4l.8-9.3" />
      <path d="M8.4 9v4.2M11.6 9v4.2" />
    </Svg>
  );
}

export function RefreshIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M16.4 8.4A6.6 6.6 0 0 0 4.6 6.2" />
      <path d="M16.8 3.6v4.8h-4.8" />
      <path d="M3.6 11.6a6.6 6.6 0 0 0 11.8 2.2" />
      <path d="M3.2 16.4v-4.8h4.8" />
    </Svg>
  );
}

export function CloseIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6" />
    </Svg>
  );
}

export function CheckIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.3 10.3l3.6 3.6 7.8-7.9" />
    </Svg>
  );
}

export function FailIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <circle cx="10" cy="10" r="7.2" />
      <path d="M7.4 7.4l5.2 5.2M12.6 7.4l-5.2 5.2" />
    </Svg>
  );
}

export function WarnIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M10 3.3l7 12.2a1 1 0 0 1-.87 1.5H3.87A1 1 0 0 1 3 15.5z" />
      <path d="M10 7.9v3.5" />
      <circle cx="10" cy="14" r="0.72" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function SearchIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <circle cx="8.8" cy="8.8" r="5.3" />
      <path d="M12.8 12.8l3.9 3.9" />
    </Svg>
  );
}

export function ClockIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <circle cx="10" cy="10" r="7.2" />
      <path d="M10 5.8v4.5l3 1.8" />
    </Svg>
  );
}

export function ExpandIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M11.6 3.8h4.6v4.6M8.4 16.2H3.8v-4.6M16 4l-5.2 5.2M4 16l5.2-5.2" />
    </Svg>
  );
}

export function CursorIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M4.6 3.2l10.2 6.2-4.4 1.3 2.5 4.9-2 1-2.5-4.9-2.6 3.6z" />
    </Svg>
  );
}

export function CameraIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <rect x="2.2" y="5.4" width="10.2" height="9.2" rx="2.2" />
      <path d="M12.4 9.2l4-2.4a.9.9 0 0 1 1.4.8v4.8a.9.9 0 0 1-1.4.8l-4-2.4z" />
      <circle cx="7.2" cy="10" r="2.1" />
    </Svg>
  );
}

export function CameraOffIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M3.2 5.6h5.4a2 2 0 0 1 2 2v1.2l4-2.4a.8.8 0 0 1 1.2.7v5.8a.8.8 0 0 1-1.2.7l-2.6-1.6" />
      <path d="M10.6 13.8a2 2 0 0 1-2 1.4H4.2a2 2 0 0 1-2-2V8.6" />
      <path d="M3 3l14 14" />
    </Svg>
  );
}

export function RegionIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M6.4 2.6v11a1 1 0 0 0 1 1h10" />
      <path d="M13.6 17.4v-11a1 1 0 0 0-1-1h-10" />
    </Svg>
  );
}

export function BoltIcon({ size, className }: IconProps) {
  return (
    <Svg size={size} className={className}>
      <path d="M11.2 2.6L4.6 11.1h4.6l-.9 6.3 6.9-8.9h-4.7z" />
    </Svg>
  );
}
