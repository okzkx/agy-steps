import React, { useEffect, useMemo, useRef, useState } from 'react';
import { renderMarkdownSafe, resolveRelativeDocPath } from '../markdown';
import type { DocReadResult } from '../types';
import {
  IconArrowLeft,
  IconAttach,
  IconChat,
  IconClose,
  IconExternal,
  IconList,
} from './Icons';

interface DocReaderProps {
  doc: DocReadResult | null;
  titleOverride?: string;
  loading: boolean;
  error: string;
  embedded?: boolean;
  canGoBack: boolean;
  canMessage: boolean;
  canAttach: boolean;
  showCloseButton: boolean;
  onGoBack: () => void;
  onClose: () => void;
  onNavigateRelativeDoc: (relPath: string) => void;
  onLoadLocalAsset: (baseRelPath: string, assetHref: string) => Promise<string | null>;
  onOpenExternalUrl: (url: string) => void;
  onOpenNativeFile: (relPath: string) => void;
  onAttachContext: (label: string, text: string) => void;
  onSendMessage: (text: string) => void;
  onCopyText?: (text: string) => Promise<boolean>;
}

export const DocReader: React.FC<DocReaderProps> = ({
  doc,
  titleOverride,
  loading,
  error,
  embedded = false,
  canGoBack,
  canMessage,
  canAttach,
  showCloseButton,
  onGoBack,
  onClose,
  onNavigateRelativeDoc,
  onLoadLocalAsset,
  onOpenExternalUrl,
  onOpenNativeFile,
  onAttachContext,
  onSendMessage,
  onCopyText,
}) => {
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [showToc, setShowToc] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const rendered = useMemo(() => {
    if (!doc) return { html: '', codeBlocks: [], localImages: [] };
    return renderMarkdownSafe(doc.body || '');
  }, [doc]);

  // Hydrate local relative images via server tool
  useEffect(() => {
    if (!doc || mode !== 'preview' || rendered.localImages.length === 0) return;
    let cancelled = false;
    const container = bodyRef.current;
    if (!container) return;

    for (const href of rendered.localImages) {
      onLoadLocalAsset(doc.relPath, href).then((dataUrl) => {
        if (cancelled || !dataUrl || !bodyRef.current) return;
        const imgs = bodyRef.current.querySelectorAll<HTMLImageElement>('img[data-local-img]');
        imgs.forEach((img) => {
          if (img.getAttribute('data-local-img') === href) {
            img.src = dataUrl;
            img.classList.remove('md-img-loading');
          }
        });
      });
    }

    return () => {
      cancelled = true;
    };
  }, [doc, mode, rendered.localImages, onLoadLocalAsset]);

  // Scroll to top on doc change
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    setShowToc(false);
  }, [doc?.relPath]);

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    // Code block copy button
    const copyBtn = target.closest<HTMLButtonElement>('[data-copy-idx]');
    if (copyBtn) {
      const idx = Number(copyBtn.getAttribute('data-copy-idx'));
      const code = rendered.codeBlocks[idx];
      if (typeof code === 'string') {
        const doCopy = onCopyText
          ? onCopyText(code)
          : navigator.clipboard
            ? navigator.clipboard.writeText(code).then(() => true, () => false)
            : Promise.resolve(false);
        void doCopy.then((ok) => {
          if (!ok) return;
          copyBtn.textContent = '已复制';
          setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1200);
        });
      }
      return;
    }

    // External link
    const ext = target.closest<HTMLAnchorElement>('[data-external-href]');
    if (ext) {
      e.preventDefault();
      const url = ext.getAttribute('data-external-href');
      if (url) onOpenExternalUrl(url);
      return;
    }

    // Local relative markdown link
    const local = target.closest<HTMLAnchorElement>('[data-local-href]');
    if (local && doc) {
      e.preventDefault();
      const href = local.getAttribute('data-local-href');
      if (!href) return;
      const targetRel = resolveRelativeDocPath(doc.relPath, href);
      if (targetRel.toLowerCase().endsWith('.md')) {
        onNavigateRelativeDoc(targetRel);
      } else {
        onOpenNativeFile(targetRel);
      }
      return;
    }

    // Same-doc anchor link
    const anchor = target.closest<HTMLAnchorElement>('a.md-anchor-link');
    if (anchor) {
      e.preventDefault();
      const id = decodeURIComponent((anchor.getAttribute('href') || '').slice(1));
      const el = bodyRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (loading && !doc) {
    return (
      <div className="detail-loading">
        <span className="mini-spinner" />
        <span>读取文档中…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="detail-error">
        {!embedded && (
          <button type="button" className="btn-subtle-sm" onClick={canGoBack ? onGoBack : onClose}>
            <IconArrowLeft size={13} /> 返回
          </button>
        )}
        <p>{error}</p>
      </div>
    );
  }

  if (!doc) return null;

  const displayTitle = titleOverride || doc.name.replace(/\.md$/i, '');

  return (
    <div className={`doc-reader ${embedded ? 'is-embedded' : ''}`}>
      {/* Reader Header */}
      <div className={`reader-header ${embedded ? 'is-embedded' : ''}`}>
        <div className="reader-left">
          {!embedded && canGoBack && (
            <button type="button" className="icon-btn" onClick={onGoBack} title="返回上一视图">
              <IconArrowLeft size={15} />
            </button>
          )}
          <div className="reader-title-wrap">
            {!embedded && (
              <div className="reader-title" title={displayTitle}>
                {displayTitle}
              </div>
            )}
            <div className="reader-path mono" title={doc.relPath}>
              {doc.relPath}
            </div>
          </div>
        </div>

        <div className="reader-actions">
          <div className="segmented-toggle">
            <button
              type="button"
              className={mode === 'preview' ? 'is-active' : ''}
              onClick={() => setMode('preview')}
            >
              预览
            </button>
            <button
              type="button"
              className={mode === 'source' ? 'is-active' : ''}
              onClick={() => setMode('source')}
            >
              源码
            </button>
          </div>

          {doc.toc.length > 1 && mode === 'preview' && (
            <button
              type="button"
              className={`icon-btn ${showToc ? 'is-active' : ''}`}
              title="文档目录"
              onClick={() => setShowToc((v) => !v)}
            >
              <IconList size={14} />
            </button>
          )}

          {canAttach && (
            <button
              type="button"
              className="icon-btn"
              title="将本文档附带到下条对话上下文"
              onClick={() =>
                onAttachContext(
                  doc.name,
                  `文件：${doc.relPath}\n\n${doc.body.slice(0, 12000)}${
                    doc.body.length > 12000 ? '\n...(已截断)' : ''
                  }`,
                )
              }
            >
              <IconAttach size={14} />
            </button>
          )}

          {canMessage && (
            <button
              type="button"
              className="icon-btn"
              title="发给当前对话 AI 解读"
              onClick={() =>
                onSendMessage(
                  `请结合文档 \`${doc.relPath}\` 用大白话为我总结核心目标、做法与关键结论，不要堆晦涩黑话。`,
                )
              }
            >
              <IconChat size={14} />
            </button>
          )}

          <button
            type="button"
            className="icon-btn"
            title="在 AGY 原生侧栏打开文件"
            onClick={() => onOpenNativeFile(doc.relPath)}
          >
            <IconExternal size={14} />
          </button>

          {!embedded && showCloseButton && (
            <button type="button" className="icon-btn" onClick={onClose} title="关闭阅读器">
              <IconClose size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Collapsible TOC */}
      {showToc && doc.toc.length > 0 && (
        <div className="reader-toc">
          {doc.toc.map((item, idx) => (
            <button
              key={idx}
              type="button"
              className={`toc-item toc-d${item.depth}`}
              onClick={() => {
                const el = bodyRef.current?.querySelector(`[id="${CSS.escape(item.slug)}"]`);
                el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                setShowToc(false);
              }}
            >
              {item.text}
            </button>
          ))}
        </div>
      )}

      {/* Body */}
      <div className="reader-scroll" ref={bodyRef} onClick={handleBodyClick}>
        {doc.truncated && (
          <div className="reader-notice">文档体积较大，当前已展示前 512 KiB 内容。</div>
        )}
        {mode === 'preview' ? (
          <article className="md-body" dangerouslySetInnerHTML={{ __html: rendered.html }} />
        ) : (
          <pre className="reader-source mono">{doc.raw}</pre>
        )}
      </div>
    </div>
  );
};
