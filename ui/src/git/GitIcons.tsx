import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const baseProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  'aria-hidden': true,
});

export const IconBranch: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="4.5" cy="3.5" r="1.75" />
    <circle cx="4.5" cy="12.5" r="1.75" />
    <circle cx="11.5" cy="5.5" r="1.75" />
    <path d="M4.5 5.25v5.5M11.5 7.25c0 2.5-1.5 3.5-7 3.5" />
  </svg>
);

export const IconCommit: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v3.75M8 10.75v3.75" />
  </svg>
);

export const IconChanges: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 2.5h6.5L13 6v7.5H3z" />
    <path d="M9.5 2.5V6H13M6 9h4M8 7v4" />
  </svg>
);

export const IconRefresh: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M13 8a5 5 0 1 1-1.35-3.42L13 6" />
    <path d="M13 2.75V6H9.75" />
  </svg>
);

export const IconSearch: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="7.25" cy="7.25" r="4.5" />
    <path d="M10.75 10.75L14 14" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

export const IconMinus: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 8h10" />
  </svg>
);

export const IconUndo: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4.5 6H10a3.25 3.25 0 1 1 0 6.5H7.5" />
    <path d="M6.5 3.5L4 6l2.5 2.5" />
  </svg>
);

export const IconChevronDown: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4 6l4 4 4-4" />
  </svg>
);

export const IconChevronRight: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M6 4l4 4-4 4" />
  </svg>
);

export const IconOpenExternal: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5" />
    <path d="M11.5 9v3.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H7" />
  </svg>
);

export const IconCopy: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
    <path d="M3.5 10.5h-.75a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.75" />
  </svg>
);

export const IconSparkle: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M8 2l1.4 3.8L13.2 7.2 9.4 8.6 8 12.4 6.6 8.6 2.8 7.2l3.8-1.4z" />
  </svg>
);

export const IconPaperclip: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M11.75 7.25l-4.9 4.9a2.75 2.75 0 0 1-3.9-3.9l5.5-5.5a1.85 1.85 0 0 1 2.6 2.6l-5.1 5.1a.9.9 0 0 1-1.3-1.3l4.35-4.35" />
  </svg>
);

export const IconSplit: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M8 2.5v11" />
  </svg>
);

export const IconUnified: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M4.5 6h7M4.5 8.5h5M4.5 11h6" />
  </svg>
);

export const IconStash: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M2.5 5.5L8 2.5l5.5 3L8 8.5z" />
    <path d="M2.5 8.5L8 11.5l5.5-3M2.5 11.25L8 14.25l5.5-3" />
  </svg>
);

export const IconHistory: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M2.5 8a5.5 5.5 0 1 0 1.45-3.72L2.5 5.75" />
    <path d="M2.5 2.75v3h3M8 5.25V8l2 1.25" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 8.5l3.25 3.25L13 4.5" />
  </svg>
);

export const IconX: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export const IconFolderFilled: React.FC<IconProps & { open?: boolean }> = ({
  size = 14,
  className,
  open = false,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    {open ? (
      <>
        <path
          d="M1.75 4.25C1.75 3.42 2.42 2.75 3.25 2.75H6.1L7.45 4.25H12.75C13.58 4.25 14.25 4.92 14.25 5.75V6.6H2.7L1.75 11.7V4.25Z"
          fill="currentColor"
          fillOpacity="0.82"
        />
        <path
          d="M2.55 6.4H14.15C14.7 6.4 15.08 6.92 14.92 7.45L13.72 12.15C13.56 12.72 13.04 13.1 12.45 13.1H2.85C2.12 13.1 1.6 12.42 1.77 11.72L2.55 6.4Z"
          fill="currentColor"
        />
      </>
    ) : (
      <path
        d="M1.75 4.25C1.75 3.42 2.42 2.75 3.25 2.75H6.15L7.55 4.25H12.75C13.58 4.25 14.25 4.92 14.25 5.75V11.75C14.25 12.58 13.58 13.25 12.75 13.25H3.25C2.42 13.25 1.75 12.58 1.75 11.75V4.25Z"
        fill="currentColor"
      />
    )}
  </svg>
);

export const IconRemote: React.FC<IconProps> = ({ size = 11, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M2.8 8h10.4M8 2.5c1.7 1.6 1.7 9.4 0 11M8 2.5c-1.7 1.6-1.7 9.4 0 11" />
  </svg>
);

export const IconFileKind: React.FC<IconProps & { fileName: string }> = ({
  size = 13,
  className,
  fileName,
}) => {
  const lower = fileName.toLowerCase();
  const isImage = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|tga|psd)$/.test(lower);
  const isDoc = /\.(md|mdx|txt|rst|adoc|pdf|docx?)$/.test(lower);
  const isConfig = /\.(json|ya?ml|toml|ini|env|lock|xml|cfg)$/.test(lower);

  if (isImage) {
    return (
      <svg {...baseProps(size, className)}>
        <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1.4" />
        <circle cx="5.75" cy="6" r="1.1" fill="currentColor" stroke="none" />
        <path d="M2.8 11.4l2.9-3 2.2 2.1 1.7-1.6 3.5 2.8" />
      </svg>
    );
  }
  if (isDoc) {
    return (
      <svg {...baseProps(size, className)}>
        <path d="M3.5 2.25h5.75L12.75 5.75v8H3.5z" />
        <path d="M9.25 2.25v3.5h3.5M5.75 8.5h4.5M5.75 10.9h3.2" />
      </svg>
    );
  }
  if (isConfig) {
    return (
      <svg {...baseProps(size, className)}>
        <path d="M5.5 3.25C4.25 3.25 4 4 4 5v1.6c0 .8-.5 1.4-1.25 1.4.75 0 1.25.6 1.25 1.4V11c0 1 .25 1.75 1.5 1.75" />
        <path d="M10.5 3.25C11.75 3.25 12 4 12 5v1.6c0 .8.5 1.4 1.25 1.4-.75 0-1.25.6-1.25 1.4V11c0 1-.25 1.75-1.5 1.75" />
      </svg>
    );
  }
  return (
    <svg {...baseProps(size, className)}>
      <path d="M3.5 2.25h5.75L12.75 5.75v8H3.5z" />
      <path d="M9.25 2.25v3.5h3.5" />
    </svg>
  );
};

export const IconCollapseAll: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M5 4l3 2.5L11 4" />
    <path d="M5 12l3-2.5L11 12" />
    <path d="M2.5 8h11" />
  </svg>
);

export const IconExpandAll: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M5 6.25L8 3.5l3 2.75" />
    <path d="M5 9.75L8 12.5l3-2.75" />
  </svg>
);

export const IconWorkbench: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M6.25 2.5v11" />
  </svg>
);

export const IconSidebarCompact: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M2 8h12" />
  </svg>
);

export const IconTree: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3.5 3v9.5M3.5 5.5h3.5M3.5 10h3.5" />
    <rect x="7.5" y="4" width="5.5" height="3" rx="0.8" />
    <rect x="7.5" y="8.5" width="5.5" height="3" rx="0.8" />
  </svg>
);

export const IconList: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 4.5h10M3 8h10M3 11.5h10" />
  </svg>
);

export const IconMerge: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="4.5" cy="3.5" r="1.65" />
    <circle cx="4.5" cy="12.5" r="1.65" />
    <circle cx="11.5" cy="10.5" r="1.65" />
    <path d="M4.5 5.15v5.7M4.5 5.2c0 2.6 1.9 4.5 5.35 5.1" />
  </svg>
);

export const IconPush: React.FC<IconProps> = ({ size = 13, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M8 11.75V3.5" />
    <path d="M4.5 6.75L8 3.25l3.5 3.5" />
    <path d="M3.25 13.5h9.5" />
  </svg>
);

export const IconStepLink: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="4" cy="4" r="1.5" />
    <circle cx="4" cy="8" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="4" cy="12" r="1.5" />
    <path d="M7.5 4h6M7.5 8h6M7.5 12h4.2" />
  </svg>
);
