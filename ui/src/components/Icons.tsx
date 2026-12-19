import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

export const IconRoadmap: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <circle cx="4" cy="3.5" r="1.75" stroke="currentColor" strokeWidth="1.4" />
    <circle cx="4" cy="8" r="1.75" fill="currentColor" />
    <circle cx="4" cy="12.5" r="1.75" stroke="currentColor" strokeWidth="1.4" />
    <path d="M7.5 3.5H13.5M7.5 8H13.5M7.5 12.5H11.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const IconBug: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <rect x="5" y="5" width="6" height="7" rx="3" stroke="currentColor" strokeWidth="1.35" />
    <path d="M6.2 5V4C6.2 3 7 2.2 8 2.2C9 2.2 9.8 3 9.8 4V5" stroke="currentColor" strokeWidth="1.3" />
    <path d="M5 7H2.5M5 9.5H2.5M11 7H13.5M11 9.5H13.5M5.5 11.5L3.5 13M10.5 11.5L12.5 13" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

export const IconSpark: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M8 1.8L9.6 6.2L14 7.8L9.6 9.4L8 13.8L6.4 9.4L2 7.8L6.4 6.2L8 1.8Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
  </svg>
);

export const IconBook: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M2.5 3.2C2.5 2.65 2.95 2.2 3.5 2.2H6.5C7.33 2.2 8 2.87 8 3.7V13.4C8 12.75 7.45 12.2 6.8 12.2H3.5C2.95 12.2 2.5 11.75 2.5 11.2V3.2Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    <path d="M13.5 3.2C13.5 2.65 13.05 2.2 12.5 2.2H9.5C8.67 2.2 8 2.87 8 3.7V13.4C8 12.75 8.55 12.2 9.2 12.2H12.5C13.05 12.2 13.5 11.75 13.5 11.2V3.2Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
  </svg>
);

export const IconSearch: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <circle cx="7.2" cy="7.2" r="4.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M10.6 10.6L13.8 13.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const IconRefresh: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    <path d="M11.7 2.2V4.6H9.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconSplit: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
    <path d="M7 2.5V13.5" stroke="currentColor" strokeWidth="1.35" />
  </svg>
);

export const IconChevronRight: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M6 3.8L10.2 8L6 12.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconChevronDown: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M3.8 6L8 10.2L12.2 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconArrowLeft: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M10.5 3.5L5.8 8L10.5 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconClose: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const IconFile: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M4 2.2H9.5L12.5 5.2V13.2C12.5 13.53 12.23 13.8 11.9 13.8H4C3.67 13.8 3.4 13.53 3.4 13.2V2.8C3.4 2.47 3.67 2.2 4 2.2Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    <path d="M9.3 2.2V5.4H12.5" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

export const IconFolder: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M2 4.2C2 3.54 2.54 3 3.2 3H6.2L7.5 4.4H12.8C13.46 4.4 14 4.94 14 5.6V11.8C14 12.46 13.46 13 12.8 13H3.2C2.54 13 2 12.46 2 11.8V4.2Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

export const IconPin: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M5.5 2.5H10.5L9.8 6.5L12 8.7V9.7H4V8.7L6.2 6.5L5.5 2.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    <path d="M8 9.7V13.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

export const IconExternal: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M9.2 2.8H13.2V6.8M13.2 2.8L7.4 8.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M12.2 9.4V12.4C12.2 12.84 11.84 13.2 11.4 13.2H3.6C3.16 13.2 2.8 12.84 2.8 12.4V4.6C2.8 4.16 3.16 3.8 3.6 3.8H6.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

export const IconChat: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M3 3.2H13C13.55 3.2 14 3.65 14 4.2V10.4C14 10.95 13.55 11.4 13 11.4H6.4L3.2 13.8V11.4H3C2.45 11.4 2 10.95 2 10.4V4.2C2 3.65 2.45 3.2 3 3.2Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

export const IconAttach: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M11.6 5.2L6.4 10.4C5.74 11.06 4.66 11.06 4 10.4C3.34 9.74 3.34 8.66 4 8L9.6 2.4C10.6 1.4 12.2 1.4 13.2 2.4C14.2 3.4 14.2 5 13.2 6L7.4 11.8C6.07 13.13 3.93 13.13 2.6 11.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

export const IconPlay: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M4.5 3.2L12.8 8L4.5 12.8V3.2Z" fill="currentColor" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconList: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M3 4H13M3 8H11M3 12H9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const IconLink: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M6.6 9.4L9.4 6.6M5.4 10.6L4.2 11.8C3.2 12.8 1.6 12.8 0.9 11.8C0.2 10.9 0.4 9.5 1.3 8.6L3.4 6.5C4.3 5.6 5.8 5.6 6.7 6.5M10.6 5.4L11.8 4.2C12.8 3.2 14.4 3.2 15.1 4.2C15.8 5.1 15.6 6.5 14.7 7.4L12.6 9.5C11.7 10.4 10.2 10.4 9.3 9.5"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
  </svg>
);

export const IconUnlink: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M9.6 6.4L11.8 4.2C12.7 3.3 14.1 3.3 14.9 4.2C15.6 5 15.5 6.3 14.7 7.2L12.5 9.4M6.4 9.6L4.2 11.8C3.3 12.7 1.9 12.7 1.1 11.8C0.4 11 0.5 9.7 1.3 8.8L3.5 6.6M2.8 2.8L13.2 13.2"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
  </svg>
);

export const IconCopy: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <rect x="5.2" y="5.2" width="8" height="8.4" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
    <path
      d="M10.8 5.2V3.6C10.8 2.9 10.25 2.4 9.6 2.4H3.8C3.15 2.4 2.6 2.9 2.6 3.6V9.8C2.6 10.45 3.15 11 3.8 11H5.2"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

export const IconPlusChat: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M3 3.2H13C13.55 3.2 14 3.65 14 4.2V10.4C14 10.95 13.55 11.4 13 11.4H6.4L3.2 13.8V11.4H3C2.45 11.4 2 10.95 2 10.4V4.2C2 3.65 2.45 3.2 3 3.2Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
    />
    <path d="M8 5.4V9.2M6.1 7.3H9.9" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
  </svg>
);

export const IconBranch: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <circle cx="4.5" cy="3.5" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    <circle cx="4.5" cy="12.5" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    <circle cx="11.5" cy="5.5" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    <path
      d="M4.5 5.1V10.9M11.5 7.1C11.5 9.4 9.5 10.2 6.1 10.2"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
  </svg>
);

export const IconCommit: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <circle cx="8" cy="8" r="2.6" stroke="currentColor" strokeWidth="1.4" />
    <path d="M1.8 8H5.4M10.6 8H14.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const IconMerge: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <circle cx="4.5" cy="3.5" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    <circle cx="4.5" cy="12.5" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    <circle cx="11.5" cy="10.5" r="1.6" stroke="currentColor" strokeWidth="1.35" />
    <path
      d="M4.5 5.1V10.9M4.5 5.2C4.5 7.4 6.7 8.4 9.9 10"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
    />
  </svg>
);

export const IconPanelLeft: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
    <path d="M5.8 2.5V13.5" stroke="currentColor" strokeWidth="1.35" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const IconSort: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M5.2 3.2V12.8M5.2 12.8L3 10.6M5.2 12.8L7.4 10.6M10.8 12.8V3.2M10.8 3.2L8.6 5.4M10.8 3.2L13 5.4"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const IconPinFilled: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M5.5 2.5H10.5L9.8 6.5L12 8.7V9.7H4V8.7L6.2 6.5L5.5 2.5Z"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.1"
      strokeLinejoin="round"
    />
    <path d="M8 9.7V13.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const IconFolderSearch: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M2 4.2C2 3.54 2.54 3 3.2 3H6.1L7.3 4.3H12.8C13.46 4.3 14 4.84 14 5.5V7.5M8.2 12.8H3.2C2.54 12.8 2 12.26 2 11.6V4.2Z"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="11.2" cy="10.8" r="2.1" stroke="currentColor" strokeWidth="1.3" />
    <path d="M12.8 12.4L14.2 13.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

export const IconAlert: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className}>
    <path
      d="M8 2.4L14 13H2L8 2.4Z"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
    <path d="M8 6.2V9.3M8 11.2H8.01" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);
