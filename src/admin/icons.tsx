// Local line icons for the admin shell. Same simple 24px stroke style as the
// pasted sidebar, with no extra runtime dependency.
import type { ReactNode } from 'react';

export type IconProps = { className?: string; strokeWidth?: number };

function Svg({
  className,
  strokeWidth = 1.5,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      className={className}
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth={strokeWidth}
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden='true'
    >
      {children}
    </svg>
  );
}

export function Search(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx='11' cy='11' r='7' />
      <path d='m16.5 16.5 4.5 4.5' />
    </Svg>
  );
}

export function LayoutDashboard(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='3' y='3' width='7' height='9' rx='1' />
      <rect x='14' y='3' width='7' height='5' rx='1' />
      <rect x='14' y='12' width='7' height='9' rx='1' />
      <rect x='3' y='16' width='7' height='5' rx='1' />
    </Svg>
  );
}

export function FolderKanban(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' />
      <path d='M8 11v5M12 11v5M16 11v5' />
    </Svg>
  );
}

export function Users(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' />
      <circle cx='9' cy='7' r='4' />
      <path d='M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' />
    </Svg>
  );
}

export function UserPlus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' />
      <circle cx='9' cy='7' r='4' />
      <path d='M19 8v6M22 11h-6' />
    </Svg>
  );
}

export function Settings(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx='12' cy='12' r='3' />
      <path d='M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 .4 1.1 1.7 1.7 0 0 0 1 .6 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 .6 1 1.7 1.7 0 0 0 1.1.4H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.1.4 1.7 1.7 0 0 0-.41.6Z' />
    </Svg>
  );
}

export function LogOut(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4' />
      <path d='m16 17 5-5-5-5M21 12H9' />
    </Svg>
  );
}

export function Hash(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M4 9h16M4 15h16M10 3 8 21M16 3l-2 18' />
    </Svg>
  );
}

export function ChevronDown(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='m6 9 6 6 6-6' />
    </Svg>
  );
}

export function ChevronRight(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='m9 18 6-6-6-6' />
    </Svg>
  );
}

export function Inbox(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M22 12h-6l-2 3h-4l-2-3H2' />
      <path d='M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z' />
    </Svg>
  );
}

export function Calendar(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='3' y='4' width='18' height='18' rx='2' />
      <path d='M16 2v4M8 2v4M3 10h18' />
    </Svg>
  );
}

export function Activity(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M22 12h-4l-3 9L9 3l-3 9H2' />
    </Svg>
  );
}

export function CreditCard(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='2' y='5' width='20' height='14' rx='2' />
      <path d='M2 10h20' />
    </Svg>
  );
}

export function Globe(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx='12' cy='12' r='10' />
      <path d='M2 12h20M12 2a15.3 15.3 0 0 1 0 20M12 2a15.3 15.3 0 0 0 0 20' />
    </Svg>
  );
}

export function Terminal(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='m4 17 6-6-6-6M12 19h8' />
    </Svg>
  );
}

export function Blocks(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='3' y='3' width='7' height='7' rx='1' />
      <rect x='14' y='3' width='7' height='7' rx='1' />
      <rect x='14' y='14' width='7' height='7' rx='1' />
      <rect x='3' y='14' width='7' height='7' rx='1' />
    </Svg>
  );
}

export function PanelLeftClose(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='3' y='3' width='18' height='18' rx='2' />
      <path d='M9 3v18M16 15l-3-3 3-3' />
    </Svg>
  );
}

export function PanelLeftOpen(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='3' y='3' width='18' height='18' rx='2' />
      <path d='M9 3v18M14 9l3 3-3 3' />
    </Svg>
  );
}

export function Command(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M18 3a3 3 0 0 0-3 3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 0 0 0-6Z' />
    </Svg>
  );
}

export function X(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M18 6 6 18M6 6l12 12' />
    </Svg>
  );
}

export function Shield(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z' />
      <path d='m9 12 2 2 4-4' />
    </Svg>
  );
}

export function Server(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='2' y='3' width='20' height='7' rx='2' />
      <rect x='2' y='14' width='20' height='7' rx='2' />
      <path d='M6 6.5h.01M6 17.5h.01' />
    </Svg>
  );
}

export function BarChart3(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M3 3v18h18M8 17V9M13 17V5M18 17v-4' />
    </Svg>
  );
}

export function Gift(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='3' y='8' width='18' height='4' rx='1' />
      <path d='M12 8v13M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7' />
      <path d='M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5' />
    </Svg>
  );
}

export function Ticket(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M3 9a2 2 0 0 0 0 6v3a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-3a2 2 0 0 0 0-6V6a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1Z' />
      <path d='M13 5v2M13 17v2M13 11v2' />
    </Svg>
  );
}

export function MessageSquare(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z' />
    </Svg>
  );
}

export function RefreshCw(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5' />
      <path d='M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16M16 16h5v5' />
    </Svg>
  );
}

export function Play(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='m6 3 14 9-14 9Z' />
    </Svg>
  );
}

export function Mail(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x='2' y='4' width='20' height='16' rx='2' />
      <path d='m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7' />
    </Svg>
  );
}

export function Ban(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx='12' cy='12' r='10' />
      <path d='m4.9 4.9 14.2 14.2' />
    </Svg>
  );
}

export function Package(props: IconProps) {
  return (
    <Svg {...props}>
      <path d='m7.5 4.27 9 5.15M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z' />
      <path d='m3.3 7 8.7 5 8.7-5M12 22V12' />
    </Svg>
  );
}
