import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { FEATURE_GUIDES } from "../data/featureGuides";
import type { FormatOptions, SplitChapterContentPage, SplitPreview } from "../types";
import { PageHeader } from "./PageHeader";
import { Pagination } from "./Pagination";
import { PreviewSkeleton } from "./PreviewSkeleton";

interface Props {
  formatOptions: FormatOptions;
  onNotify: (msg: string) => void;
  onOpenFolder?: (dir: string) => void;
}

type PreviewTarget = { kind: "chapter"; index: number } | { kind: "preamble" };

const TABLE_PAGE_SIZE = 100;
const CHAPTER_PREVIEW_PAGE_SIZE = 240;

export const SplitterView: React.FC<Props> = ({ formatOptions, onNotify, onOpenFolder }) => {
  const [sourcePath, setSourcePath] = useState("");
  const [outputDir, setOutputDir] = useState("");
  const [customRegex, setCustomRegex] = useState("");
  const [preview, setPreview] = useState<SplitPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [tablePage, setTablePage] = useState(1);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<PreviewTarget | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [chapterContent, setChapterContent] = useState<SplitChapterContentPage | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);

  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const paperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!searchInput.trim()) {
      setDebouncedQuery("");
      setTablePage(1);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setTablePage(1);
    }, 100);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const runPreview = async (path: string, regex: string) => {
    if (!path) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.previewSplit(path, regex || undefined);
      setPreview(res);
      setSearchInput("");
      setDebouncedQuery("");
      setTablePage(1);
      setPreviewOpen(false);
      setSelectedTarget(null);
      setPreviewPage(1);
      setChapterContent(null);
      setContentError(null);
    } catch (e) {
      setError(String(e));
      setPreview(null);
      setPreviewOpen(false);
      setSelectedTarget(null);
      setChapterContent(null);
    } finally {
      setLoading(false);
    }
  };

  const totalChars = useMemo(
    () => (preview ? preview.chapters.reduce((sum, ch) => sum + ch.chars_with_punct, 0) : 0),
    [preview]
  );

  // 严格保持原大文件出现顺序过滤（按章名 / 序号 / 输出文件名）
  const filteredChapters = useMemo(() => {
    if (!preview) return [];
    const q = debouncedQuery.trim().toLowerCase();
    if (!q) return preview.chapters;
    const numQuery = q.startsWith("#") ? q.slice(1) : q;
    const isNumericQuery = /^\d+$/.test(numQuery);
    return preview.chapters.filter((ch) => {
      if (ch.heading.toLowerCase().includes(q)) return true;
      if (ch.suggested_filename.toLowerCase().includes(q)) return true;
      if (isNumericQuery && String(ch.index) === numQuery) return true;
      return false;
    });
  }, [preview, debouncedQuery]);

  const totalTablePages = Math.max(1, Math.ceil(filteredChapters.length / TABLE_PAGE_SIZE));
  const safeTablePage = Math.min(Math.max(1, tablePage), totalTablePages);

  useEffect(() => {
    if (tableWrapRef.current) {
      tableWrapRef.current.scrollTop = 0;
    }
  }, [safeTablePage, debouncedQuery]);

  const pagedChapters = useMemo(() => {
    const start = (safeTablePage - 1) * TABLE_PAGE_SIZE;
    return filteredChapters.slice(start, start + TABLE_PAGE_SIZE);
  }, [filteredChapters, safeTablePage]);

  const navChapters = useMemo(() => {
    if (!preview) return [];
    return debouncedQuery ? filteredChapters : preview.chapters;
  }, [preview, debouncedQuery, filteredChapters]);

  const selectedNavIdx = useMemo(() => {
    if (!selectedTarget || selectedTarget.kind !== "chapter") return -1;
    return navChapters.findIndex((c) => c.index === selectedTarget.index);
  }, [navChapters, selectedTarget]);

  const selectedChapter = useMemo(() => {
    if (!preview || !selectedTarget || selectedTarget.kind !== "chapter") return null;
    return preview.chapters.find((c) => c.index === selectedTarget.index) ?? null;
  }, [preview, selectedTarget]);

  useEffect(() => {
    if (!previewOpen || !preview || !selectedTarget) {
      return;
    }

    let startLine = 0;
    let endLine = 0;
    if (selectedTarget.kind === "preamble") {
      if (preview.preamble_lines <= 0) {
        setChapterContent(null);
        return;
      }
      startLine = 1;
      endLine = preview.preamble_lines;
    } else {
      const ch = preview.chapters.find((c) => c.index === selectedTarget.index);
      if (!ch) {
        setChapterContent(null);
        return;
      }
      startLine = ch.start_line;
      endLine = ch.end_line;
    }

    let cancelled = false;
    setContentLoading(true);
    setContentError(null);
    api
      .previewSplitChapter(
        preview.source_path,
        startLine,
        endLine,
        previewPage,
        CHAPTER_PREVIEW_PAGE_SIZE
      )
      .then((res) => {
        if (cancelled) return;
        setChapterContent(res);
        if (paperRef.current) {
          paperRef.current.scrollTop = 0;
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setContentError(String(e));
        setChapterContent(null);
      })
      .finally(() => {
        if (!cancelled) setContentLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [previewOpen, preview, selectedTarget, previewPage]);

  const openChapterPreview = (index: number, syncTablePage = false) => {
    setSelectedTarget({ kind: "chapter", index });
    setPreviewPage(1);
    setPreviewOpen(true);
    if (syncTablePage) {
      const pos = filteredChapters.findIndex((c) => c.index === index);
      if (pos >= 0) {
        const targetPage = Math.floor(pos / TABLE_PAGE_SIZE) + 1;
        if (targetPage !== safeTablePage) {
          setTablePage(targetPage);
        }
      }
    }
  };

  const toggleChapterPreview = (index: number) => {
    if (previewOpen && selectedTarget?.kind === "chapter" && selectedTarget.index === index) {
      setPreviewOpen(false);
      return;
    }
    openChapterPreview(index, false);
  };

  const togglePreamblePreview = () => {
    if (previewOpen && selectedTarget?.kind === "preamble") {
      setPreviewOpen(false);
      return;
    }
    setSelectedTarget({ kind: "preamble" });
    setPreviewPage(1);
    setPreviewOpen(true);
  };


  const handlePickFile = async () => {
    const picked = await api.pickSingleFile();
    if (!picked) return;
    setSourcePath(picked);
    const dir = picked.replace(/\.txt$/i, "") + "_拆分单章";
    setOutputDir(dir);
    runPreview(picked, customRegex);
  };

  const handlePickOut = async () => {
    const picked = await api.pickFolder();
    if (picked) setOutputDir(picked);
  };

  const handleSplit = async () => {
    if (!sourcePath || !outputDir) return;
    setSplitting(true);
    setError(null);
    try {
      const res = await api.executeSplit(sourcePath, outputDir, customRegex || undefined, formatOptions);
      onNotify(`智能拆章完成：共拆出 ${res.written_count} 个单章文件至 ${res.output_dir}`);
      if (onOpenFolder) {
        onOpenFolder(res.output_dir);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setSplitting(false);
    }
  };

  const hasSource = sourcePath.trim().length > 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, height: "100%", overflow: "hidden" }}>
      <PageHeader
        guide={FEATURE_GUIDES.splitter}
        actions={
          <>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!hasSource || loading}
              onClick={() => runPreview(sourcePath, customRegex)}
            >
              {loading ? "识别中…" : "重新预览拆分"}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!preview || preview.chapters.length === 0 || splitting}
              onClick={handleSplit}
            >
              {splitting ? "拆分写入中…" : `一键拆出 ${preview?.chapters.length ?? 0} 章`}
            </button>
          </>
        }
      />
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10, flexShrink: 0 }}>
        {/* 整本文件输入与输出（与整本净化保持完全一致的交互位置） */}
        <div className="row" style={{ gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="选择待拆分的整本文件路径"
            value={sourcePath}
            onChange={(e) => setSourcePath(e.target.value)}
          />
          <button type="button" className={hasSource ? "btn" : "btn btn-primary"} onClick={handlePickFile}>
            选择整本文件
          </button>
          {hasSource && (
            <>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="拆分输出文件夹（默认同目录 *_拆分单章）"
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
              />
              <button type="button" className="btn" onClick={handlePickOut}>
                选输出目录
              </button>
            </>
          )}
        </div>

        <div className="row">
          <input
            className="input"
            style={{ flex: 1, fontFamily: "var(--mono)", fontSize: 12 }}
            placeholder="自定义章节标题正则（留空使用内置智能规则：第X章/回/节、序章、楔子、尾声、番外）"
            value={customRegex}
            onChange={(e) => setCustomRegex(e.target.value)}
          />
        </div>
        {error && <div className="alert-banner alert-banner-bad">{error}</div>}
      </div>

      <div className={`splitter-workspace${previewOpen ? "" : " preview-collapsed"}`}>
        <div className="card splitter-list-card">
          <div className="splitter-list-header">
            <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
              <div className="row" style={{ gap: 8 }}>
                <strong>拆分边界预览</strong>
                <span className="badge badge-muted">按原文件顺序</span>
              </div>
              {preview && (
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <span className="badge badge-muted">源编码：{preview.source_encoding}</span>
                  <span className="badge badge-ok">识别到 {preview.chapters.length} 章</span>
                  <span className="badge badge-muted" style={{ fontVariantNumeric: "tabular-nums" }}>
                    总字数：{totalChars.toLocaleString()} 字
                  </span>
                  {preview.preamble_lines > 0 && (
                    <button
                      type="button"
                      className={`badge badge-warn splitter-preamble-btn${
                        previewOpen && selectedTarget?.kind === "preamble" ? " active" : ""
                      }`}
                      onClick={togglePreamblePreview}
                      title="点击预览首章前的卷首内容"
                    >
                      卷首 {preview.preamble_lines} 行
                    </button>
                  )}
                </div>
              )}
            </div>

            {preview && preview.chapters.length > 0 && (
              <div className="splitter-search-bar">
                <div className="splitter-search-input-wrap">
                  <input
                    className="input splitter-search-input"
                    placeholder="搜索章名、序号（如 120）或输出文件名…"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                  />
                  {searchInput && (
                    <button
                      type="button"
                      className="splitter-search-clear"
                      onClick={() => setSearchInput("")}
                      title="清空搜索"
                    >
                      ×
                    </button>
                  )}
                </div>
                {debouncedQuery && (
                  <span className="badge badge-muted" style={{ flexShrink: 0 }}>
                    匹配 {filteredChapters.length} / {preview.chapters.length} 章
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="table-wrap splitter-table-wrap" ref={tableWrapRef}>
            <table>
              <thead>
                <tr>
                  <th style={{ width: 68, textAlign: "center" }}>序号</th>
                  <th>识别到的章名</th>
                  <th>输出文件名</th>
                  <th style={{ width: 86, textAlign: "right" }}>字数</th>
                  <th style={{ width: 84, textAlign: "right" }}>预览</th>
                </tr>
              </thead>
              <tbody>
                {!preview ? (
                  <tr>
                    <td colSpan={5} style={{ color: "var(--muted)", padding: 28, textAlign: "center" }}>
                      请先选择一个整本文件进行拆分预览
                    </td>
                  </tr>
                ) : preview.chapters.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: "var(--muted)", padding: 28, textAlign: "center" }}>
                      未识别到章节标题，可调整上方自定义正则后重新预览
                    </td>
                  </tr>
                ) : pagedChapters.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: "var(--muted)", padding: 28, textAlign: "center" }}>
                      未找到包含“{debouncedQuery}”的章节
                    </td>
                  </tr>
                ) : (
                  pagedChapters.map((ch) => {
                    const isActive =
                      previewOpen &&
                      selectedTarget?.kind === "chapter" &&
                      selectedTarget.index === ch.index;
                    return (
                      <tr key={ch.index} className={`splitter-row${isActive ? " selected" : ""}`}>
                        <td style={{ textAlign: "center" }}>
                          <span className="splitter-seq-badge">{ch.index}</span>
                        </td>
                        <td style={{ fontWeight: 560 }}>{ch.heading}</td>
                        <td
                          className="ellipsis-cell"
                          style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--muted)", maxWidth: 220 }}
                          title={ch.suggested_filename}
                        >
                          {ch.suggested_filename}
                        </td>
                        <td className="num-col">{ch.chars_with_punct.toLocaleString()}</td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            type="button"
                            className={`splitter-preview-btn${isActive ? " active" : ""}`}
                            onClick={() => toggleChapterPreview(ch.index)}
                          >
                            {isActive ? "收起" : "预览"}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {preview && totalTablePages > 1 && (
            <Pagination
              page={safeTablePage}
              totalPages={totalTablePages}
              onChange={setTablePage}
              compact={previewOpen}
              summary={`共 ${filteredChapters.length} 章 · 第 ${(safeTablePage - 1) * TABLE_PAGE_SIZE + 1}–${Math.min(
                safeTablePage * TABLE_PAGE_SIZE,
                filteredChapters.length
              )} 章`}
            />
          )}
        </div>

        <div className="splitter-preview-pane">
          <div className="card splitter-preview-card">
            <div className="merge-preview-toolbar">
              <div className="splitter-preview-heading">
                <strong className="splitter-preview-title">
                  {selectedTarget?.kind === "preamble"
                    ? "卷首内容（首章前）"
                    : selectedChapter
                    ? selectedChapter.heading
                    : "章节正文预览"}
                </strong>
                <span className="splitter-preview-meta">
                  {selectedTarget?.kind === "preamble" && preview
                    ? `首章前共 ${preview.preamble_lines} 行 · 拆分时不会作为正文章节写出`
                    : selectedChapter && preview
                    ? `原文件顺序 #${selectedChapter.index} / ${preview.chapters.length} · ${selectedChapter.chars_with_punct.toLocaleString()} 字`
                    : "点击左侧章节的「预览」按钮查看正文"}
                </span>
              </div>
              <div className="merge-preview-pager">
                {preview && selectedChapter && navChapters.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={selectedNavIdx <= 0}
                      onClick={() => openChapterPreview(navChapters[selectedNavIdx - 1].index, true)}
                    >
                      上一章
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={selectedNavIdx < 0 || selectedNavIdx >= navChapters.length - 1}
                      onClick={() => openChapterPreview(navChapters[selectedNavIdx + 1].index, true)}
                    >
                      下一章
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPreviewOpen(false)}
                  title="收起右侧正文预览"
                >
                  收起
                </button>
              </div>
            </div>

            <div className="merge-preview-paper" ref={paperRef}>
              {!preview || !selectedTarget ? (
                <div className="merge-preview-empty">
                  点击左侧章节行的「预览」按钮，即可核对拆分边界与对应正文内容。
                </div>
              ) : contentLoading ? (
                <PreviewSkeleton lines={12} label="正在读取章节正文…" showGutter={false} />
              ) : contentError ? (
                <div className="alert-banner alert-banner-bad">{contentError}</div>
              ) : chapterContent && chapterContent.text.length > 0 ? (
                <pre className="merge-preview-text">{chapterContent.text}</pre>
              ) : (
                <div className="merge-preview-empty">该范围内暂无正文内容。</div>
              )}
            </div>

            {chapterContent && chapterContent.total_pages > 1 && (
              <Pagination
                page={chapterContent.page}
                totalPages={chapterContent.total_pages}
                onChange={setPreviewPage}
                disabled={contentLoading}
                compact
                summary={`第 ${chapterContent.page} / ${chapterContent.total_pages} 页 · 本章共 ${chapterContent.total_lines} 行`}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
