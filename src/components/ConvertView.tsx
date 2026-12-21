import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  FileCheck2,
  Files,
  FolderOpen,
  FolderOutput,
  Languages,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  ChapterReport,
  ConvertFilePage,
  ConvertOptions,
  ConvertPreset,
  ConvertPreview,
} from "../types";
import { FEATURE_GUIDES } from "../data/featureGuides";
import { ConfirmModal } from "./ConfirmModal";
import { ModernSelect } from "./ModernSelect";
import { PageHeader } from "./PageHeader";
import { Pagination } from "./Pagination";
import { PreviewSkeleton } from "./PreviewSkeleton";
import { SegmentedControl } from "./SegmentedControl";

interface Props {
  allReports: ChapterReport[];
  hasSource: boolean;
  onChooseFolder: () => void;
  onChooseFiles: () => void;
  onNotify: (msg: string) => void;
  onChanged: () => void;
}

type PreviewViewMode = "split" | "unified" | "result";

const PRESET_OPTIONS: Array<{ value: ConvertPreset; label: string; desc: string }> = [
  { value: "t2s", label: "繁体 → 简体（标准字形）", desc: "按 OpenCC 词库将标准繁体转为大陆简体" },
  { value: "tw2sp", label: "台湾正体 → 大陆简体（含地区词）", desc: "转换字形并同步转换地区惯用词（如 軟體 → 软件）" },
  { value: "hk2s", label: "香港繁体 → 大陆简体", desc: "按香港繁体标准转为大陆简体" },
  { value: "s2t", label: "简体 → 繁体（标准字形）", desc: "按 OpenCC 词库将简体转为标准繁体" },
  { value: "s2twp", label: "简体 → 台湾正体（含地区词）", desc: "转换字形并同步转换台湾常用词汇（如 软件 → 軟體）" },
  { value: "s2hk", label: "简体 → 香港繁体", desc: "将简体转为香港繁体字形" },
];

const FILE_PAGE_SIZE = 50;
const PARA_PAGE_SIZE = 50;
const WHITELIST_STORAGE_KEY = "novelforge_convert_whitelist";

function parseWhitelistTerms(raw: string): string[] {
  return raw
    .split(/[\r\n,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatCompactChars(n: number): string {
  if (n >= 10000) {
    return `${(n / 10000).toFixed(1)}万字`;
  }
  return `${n} 字`;
}

/** 分别为原文栏与转换后栏生成柔和的字级高亮（保持完整句子通读） */
function buildSideHighlights(
  oldText: string,
  newText: string,
  highlight: boolean
): { oldNode: React.ReactNode; newNode: React.ReactNode } {
  if (!highlight || oldText === newText) {
    return { oldNode: oldText, newNode: newText };
  }

  const a = Array.from(oldText);
  const b = Array.from(newText);

  if (a.length === b.length) {
    const oldNodes: React.ReactNode[] = [];
    const newNodes: React.ReactNode[] = [];
    let i = 0;
    while (i < a.length) {
      if (a[i] === b[i]) {
        const start = i;
        while (i < a.length && a[i] === b[i]) i++;
        const seg = a.slice(start, i).join("");
        oldNodes.push(<React.Fragment key={`o-eq-${start}`}>{seg}</React.Fragment>);
        newNodes.push(<React.Fragment key={`n-eq-${start}`}>{seg}</React.Fragment>);
      } else {
        const start = i;
        while (i < a.length && a[i] !== b[i]) i++;
        oldNodes.push(
          <span key={`o-chg-${start}`} className="conv-hl-del">
            {a.slice(start, i).join("")}
          </span>
        );
        newNodes.push(
          <span key={`n-chg-${start}`} className="conv-hl-ins">
            {b.slice(start, i).join("")}
          </span>
        );
      }
    }
    return { oldNode: oldNodes, newNode: newNodes };
  }

  const minLen = Math.min(a.length, b.length);
  let p = 0;
  while (p < minLen && a[p] === b[p]) p++;
  let s = 0;
  while (s < minLen - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;

  const prefix = a.slice(0, p).join("");
  const oldMid = a.slice(p, a.length - s).join("");
  const newMid = b.slice(p, b.length - s).join("");
  const suffix = s > 0 ? a.slice(a.length - s).join("") : "";

  return {
    oldNode: (
      <>
        {prefix}
        {oldMid && <span className="conv-hl-del">{oldMid}</span>}
        {suffix}
      </>
    ),
    newNode: (
      <>
        {prefix}
        {newMid && <span className="conv-hl-ins">{newMid}</span>}
        {suffix}
      </>
    ),
  };
}

export const ConvertView: React.FC<Props> = ({
  allReports,
  hasSource,
  onChooseFolder,
  onChooseFiles,
  onNotify,
  onChanged,
}) => {
  const [preset, setPreset] = useState<ConvertPreset>("t2s");
  const [includeHeading, setIncludeHeading] = useState(true);
  const [showWhitelist, setShowWhitelist] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [viewMode, setViewMode] = useState<PreviewViewMode>("split");
  const [highlightDiff, setHighlightDiff] = useState(true);
  const whitelistAnchorRef = useRef<HTMLDivElement>(null);
  const [whitelistText, setWhitelistText] = useState<string>(() => {
    try {
      return localStorage.getItem(WHITELIST_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [whitelistDraft, setWhitelistDraft] = useState<string>(whitelistText);

  useEffect(() => {
    try {
      localStorage.setItem(WHITELIST_STORAGE_KEY, whitelistText);
    } catch {
      // ignore storage errors
    }
  }, [whitelistText]);

  const targetPaths = useMemo(() => allReports.map((r) => r.path), [allReports]);
  const preserveTerms = useMemo(() => parseWhitelistTerms(whitelistText), [whitelistText]);
  const draftTerms = useMemo(() => parseWhitelistTerms(whitelistDraft), [whitelistDraft]);
  const whitelistDirty = whitelistDraft !== whitelistText;

  const openWhitelistPopover = () => {
    setWhitelistDraft(whitelistText);
    setShowWhitelist(true);
  };

  const closeWhitelistPopover = () => {
    setShowWhitelist(false);
    setWhitelistDraft(whitelistText);
  };

  const saveWhitelist = () => {
    setWhitelistText(whitelistDraft);
    setShowWhitelist(false);
    onNotify(
      draftTerms.length > 0
        ? `白名单已保存（${draftTerms.length} 个词），正在更新预览`
        : "已清空白名单，正在更新预览"
    );
  };

  const options: ConvertOptions = useMemo(
    () => ({
      preset,
      include_heading: includeHeading,
      convert_filename: false,
      preserve_terms: preserveTerms,
    }),
    [preset, includeHeading, preserveTerms]
  );

  const [preview, setPreview] = useState<ConvertPreview | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [excludedPaths, setExcludedPaths] = useState<Set<string>>(new Set());
  const [filePage, setFilePage] = useState(1);

  // 右侧后端按页全量预览状态（支持任意大文件完整翻页，零截断）
  const [paraPage, setParaPage] = useState(1);
  const [pageData, setPageData] = useState<ConvertFilePage | null>(null);
  const [pageLoading, setPageLoading] = useState(false);

  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showApplyConfirm, setShowApplyConfirm] = useState(false);
  const reqIdRef = useRef(0);
  const pageReqIdRef = useRef(0);
  const diffScrollRef = useRef<HTMLDivElement>(null);

  const runPreview = useCallback(async (paths: string[], opts: ConvertOptions) => {
    const reqId = ++reqIdRef.current;
    if (paths.length === 0) {
      setPreview(null);
      setSelectedFile(null);
      setPageData(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.previewConvert(paths, opts);
      if (reqId !== reqIdRef.current) return;
      setPreview(res);
      setFilePage(1);
      setExcludedPaths((prev) => {
        const valid = new Set(res.files.map((f) => f.path));
        const next = new Set<string>();
        prev.forEach((p) => {
          if (valid.has(p)) next.add(p);
        });
        return next;
      });
      setSelectedFile((prev) =>
        prev && res.files.some((f) => f.path === prev) ? prev : res.files[0]?.path ?? null
      );
    } catch (e) {
      if (reqId !== reqIdRef.current) return;
      setError(String(e));
      setPreview(null);
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      runPreview(targetPaths, options);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [targetPaths, options, runPreview]);

  const activeFile = useMemo(
    () => preview?.files.find((f) => f.path === selectedFile) ?? preview?.files[0] ?? null,
    [preview, selectedFile]
  );

  // 切换文件或方案时重置到第 1 页
  useEffect(() => {
    setParaPage(1);
  }, [activeFile?.path, options]);

  // 后端按页拉取当前选中文件的完整 Diff 切片（Rust 单文件缓存，翻页毫秒级）
  useEffect(() => {
    const reqId = ++pageReqIdRef.current;
    if (!activeFile) {
      setPageData(null);
      setPageLoading(false);
      return;
    }
    setPageLoading(true);
    api
      .previewConvertFilePage(activeFile.path, options, paraPage, PARA_PAGE_SIZE)
      .then((res) => {
        if (reqId !== pageReqIdRef.current) return;
        setPageData(res);
        if (diffScrollRef.current) {
          diffScrollRef.current.scrollTop = 0;
        }
      })
      .catch((e) => {
        if (reqId !== pageReqIdRef.current) return;
        setError(String(e));
        setPageData(null);
      })
      .finally(() => {
        if (reqId === pageReqIdRef.current) setPageLoading(false);
      });
  }, [activeFile?.path, options, paraPage]);

  const includedFiles = useMemo(() => {
    if (!preview) return [];
    return preview.files.filter((f) => !excludedPaths.has(f.path));
  }, [preview, excludedPaths]);

  const includedChangedChars = useMemo(
    () => includedFiles.reduce((acc, f) => acc + f.changed_chars, 0),
    [includedFiles]
  );

  const toggleIncludeFile = (path: string) => {
    setExcludedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const fileTotalPages = Math.max(1, Math.ceil((preview?.files.length ?? 0) / FILE_PAGE_SIZE));
  const safeFilePage = Math.min(Math.max(1, filePage), fileTotalPages);
  const pagedFiles = useMemo(() => {
    const list = preview?.files ?? [];
    const start = (safeFilePage - 1) * FILE_PAGE_SIZE;
    return list.slice(start, start + FILE_PAGE_SIZE);
  }, [preview, safeFilePage]);

  const executeInPlace = async () => {
    if (includedFiles.length === 0) return;
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executeConvert(
        includedFiles.map((f) => f.path),
        options,
        null
      );
      setShowApplyConfirm(false);
      onNotify(`简繁转换完成：已更新 ${res.changed_count} 个文件`);
      onChanged();
      runPreview(targetPaths, options);
    } catch (e) {
      setShowApplyConfirm(false);
      setError(String(e));
    } finally {
      setExecuting(false);
    }
  };

  const executeExportFolder = async () => {
    if (includedFiles.length === 0 || executing) return;
    const outDir = await api.pickFolder();
    if (!outDir) return;
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executeConvert(
        includedFiles.map((f) => f.path),
        options,
        outDir
      );
      onNotify(`已导出 ${res.changed_count} 个转换后的文件到所选目录`);
    } catch (e) {
      setError(String(e));
    } finally {
      setExecuting(false);
    }
  };

  const activePresetMeta = PRESET_OPTIONS.find((p) => p.value === preset) ?? PRESET_OPTIONS[0];
  const pageItems = pageData?.items ?? [];
  const totalChangedLines = pageData?.total_changed_lines ?? activeFile?.changed_lines ?? 0;
  const totalPages = pageData?.total_pages ?? Math.max(1, Math.ceil(totalChangedLines / PARA_PAGE_SIZE));
  const currentPage = pageData?.page ?? paraPage;
  const rangeStart = totalChangedLines > 0 ? (currentPage - 1) * PARA_PAGE_SIZE + 1 : 0;
  const rangeEnd = Math.min(currentPage * PARA_PAGE_SIZE, totalChangedLines);
  const isMultiFile = targetPaths.length > 1 || (preview?.files.length ?? 0) > 1;

  // 点击外部或按 Escape 时平滑关闭白名单浮层与文件抽屉
  useEffect(() => {
    if (!showWhitelist && !drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowWhitelist(false);
        setDrawerOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (
        showWhitelist &&
        whitelistAnchorRef.current &&
        !whitelistAnchorRef.current.contains(e.target as Node)
      ) {
        setShowWhitelist(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [showWhitelist, drawerOpen]);

  if (!hasSource) {
    return (
      <div className="feature-page-shell">
        <PageHeader guide={FEATURE_GUIDES.convert} />
        <div className="hero-empty">
          <div className="hero-icon">
            <Languages size={26} />
          </div>
          <div>
            <h2 style={{ margin: "0 0 6px", fontSize: 19, fontWeight: 700 }}>
              先打开书稿目录或文件，再进行批量简繁转换
            </h2>
            <div style={{ color: "var(--muted)", fontSize: 13 }}>
              内置 OpenCC 词组级词库，支持繁简互转、港台地区词适配、专有名词白名单与全量分页 Diff 预览
            </div>
          </div>
          <div className="row" style={{ marginTop: 4 }}>
            <button className="btn btn-primary" onClick={onChooseFolder}>
              <FolderOpen size={15} /> 打开书稿目录
            </button>
            <button className="btn" onClick={onChooseFiles}>
              <FileCheck2 size={15} /> 手动多选文件
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="convert-shell">
      <PageHeader
        guide={FEATURE_GUIDES.convert}
        actions={
          <>
            <button
              type="button"
              className="btn btn-sm"
              style={{ whiteSpace: "nowrap" }}
              disabled={includedFiles.length === 0 || executing || loading}
              onClick={executeExportFolder}
              title="转换并另存到所选目录，自动追加目标变体后缀，不改动原文件"
            >
              {executing ? <Loader2 size={13} className="conv-spin" /> : <FolderOutput size={13} />} 转换并另存为
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ whiteSpace: "nowrap" }}
              disabled={includedFiles.length === 0 || executing || loading}
              onClick={() => setShowApplyConfirm(true)}
            >
              {executing ? (
                <>
                  <Loader2 size={13} className="conv-spin" /> 转换中…
                </>
              ) : (
                "直接转换"
              )}
            </button>
          </>
        }
      />
      {/* 顶部单行工作台工具栏：方案 + 选项 + 白名单浮层 + 扫描状态与刷新 */}
      <div className="card convert-toolbar">
        <div className="convert-toolbar-left">
          <div className="convert-preset-box">
            <ModernSelect
              value={preset}
              fullWidth
              title={activePresetMeta.desc}
              options={PRESET_OPTIONS.map((p) => ({ value: p.value, label: p.label }))}
              onChange={(val) => setPreset(val)}
            />
          </div>

          <span className="convert-toolbar-divider" aria-hidden="true" />

          <label className="row conv-check-option">
            <input
              type="checkbox"
              checked={includeHeading}
              onChange={(e) => setIncludeHeading(e.target.checked)}
            />
            <span>含首行章名</span>
          </label>

          <div className="conv-popover-anchor" ref={whitelistAnchorRef}>
            <button
              type="button"
              className={`btn btn-sm ${showWhitelist || preserveTerms.length > 0 ? "btn-accent-soft" : ""}`}
              style={{ gap: 5, fontSize: 12 }}
              onClick={() => (showWhitelist ? closeWhitelistPopover() : openWhitelistPopover())}
              aria-expanded={showWhitelist}
              title="设置转换时保持原样的专有名词白名单"
            >
              <ShieldCheck size={13} />
              <span>白名单</span>
              {preserveTerms.length > 0 && <span className="conv-count-pill">{preserveTerms.length}</span>}
            </button>

            <div className={`conv-popover ${showWhitelist ? "is-open" : ""}`} aria-hidden={!showWhitelist}>
              <div className="conv-popover-head">
                <div className="conv-popover-title">
                  <ShieldCheck size={14} className="conv-popover-title-icon" />
                  <span>专有名词白名单</span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ width: 26, height: 26, padding: 0 }}
                  tabIndex={showWhitelist ? 0 : -1}
                  onClick={closeWhitelistPopover}
                  aria-label="关闭白名单"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="conv-popover-body">
                <textarea
                  className="conv-popover-textarea"
                  rows={4}
                  tabIndex={showWhitelist ? 0 : -1}
                  placeholder="每行一个词，或用逗号、顿号分隔（如：林砚、乾坤），转换时保持原样"
                  value={whitelistDraft}
                  onChange={(e) => setWhitelistDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && whitelistDirty) {
                      e.preventDefault();
                      saveWhitelist();
                    }
                  }}
                />
              </div>

              <div className="conv-popover-foot">
                <div className="conv-popover-meta">
                  {whitelistDirty && <span className="conv-dirty-dot" title="有未保存的改动" />}
                  <span>{draftTerms.length > 0 ? `已识别 ${draftTerms.length} 个词` : "暂无词条"}</span>
                  {whitelistDraft.trim().length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ height: 24, padding: "0 7px", fontSize: 11.5 }}
                      tabIndex={showWhitelist ? 0 : -1}
                      onClick={() => setWhitelistDraft("")}
                    >
                      清空
                    </button>
                  )}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    tabIndex={showWhitelist ? 0 : -1}
                    onClick={closeWhitelistPopover}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    tabIndex={showWhitelist ? 0 : -1}
                    disabled={!whitelistDirty}
                    onClick={saveWhitelist}
                  >
                    <Check size={13} /> 保存
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="convert-toolbar-right">
          <span
            className="convert-toolbar-stat"
            title={preview ? `上次扫描耗时 ${preview.elapsed_ms}ms` : undefined}
          >
            {loading && !preview
              ? "扫描中…"
              : preview
                ? includedFiles.length > 0
                  ? `${isMultiFile ? `已选 ${includedFiles.length}/${preview.files.length} 文件 · ` : ""}预计变动 ${formatCompactChars(includedChangedChars)}`
                  : "当前无需转换"
                : ""}
          </span>
          <button
            type="button"
            className="btn btn-sm conv-refresh-btn"
            onClick={() => runPreview(targetPaths, options)}
            disabled={loading}
            title="重新扫描预览"
            aria-label="重新扫描预览"
          >
            <RefreshCw size={13} className={loading ? "conv-spin" : ""} />
          </button>
        </div>
      </div>

      {/* 主画布：100% 宽度的现代文本 Diff 视图 + 按需滑出的多文件抽屉 */}
      <div className="card convert-main-card">
        <div className="conv-main-head">
          <div className="conv-main-head-left">
            {isMultiFile && (
              <>
                <button
                  type="button"
                  className="btn btn-sm conv-files-trigger"
                  onClick={() => setDrawerOpen(true)}
                  title="打开待转换文件列表，切换预览或勾选排除"
                >
                  <Files size={13} />
                  <span>文件列表</span>
                  {preview && (
                    <span className="conv-count-pill">
                      {includedFiles.length}/{preview.files.length}
                    </span>
                  )}
                </button>
                <span className="convert-toolbar-divider" aria-hidden="true" />
              </>
            )}
            <strong
              className="conv-main-filename"
              title={activeFile ? activeFile.file_name : undefined}
            >
              {loading && !preview
                ? "正在扫描转换效果…"
                : activeFile
                  ? activeFile.file_name
                  : "转换效果预览"}
            </strong>
            {activeFile && activeFile.changed_lines > 0 && (
              <span className="conv-main-stat">
                {activeFile.changed_lines.toLocaleString()} 行 · {activeFile.changed_chars.toLocaleString()} 字变动
              </span>
            )}
            {activeFile && excludedPaths.has(activeFile.path) && (
              <span className="badge badge-muted" style={{ flexShrink: 0 }}>
                已取消勾选
              </span>
            )}
          </div>

          <div className="conv-main-head-right">
            <label className="row conv-check-option is-subtle">
              <input
                type="checkbox"
                checked={highlightDiff}
                onChange={(e) => setHighlightDiff(e.target.checked)}
              />
              <span>高亮变动</span>
            </label>
            <span className="convert-toolbar-divider" aria-hidden="true" />
            <SegmentedControl
              size="sm"
              ariaLabel="对比预览模式"
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: "split", label: "左右对比" },
                { value: "unified", label: "上下对比" },
                { value: "result", label: "仅看结果" },
              ]}
            />
          </div>
        </div>

        {error && (
          <div
            style={{
              padding: "8px 12px",
              borderRadius: 8,
              background: "var(--bad-bg)",
              color: "var(--bad)",
              fontSize: 12.5,
              lineHeight: 1.45,
            }}
          >
            {error}
          </div>
        )}

        {(loading && !preview) || (activeFile && pageLoading && pageItems.length === 0) ? (
          <div className="conv-diff-editor" aria-busy="true" aria-live="polite">
            <div className="conv-loading-bar" />
            <div className={`conv-diff-bar ${viewMode !== "split" ? "is-single" : ""}`}>
              {viewMode === "split" ? (
                <>
                  <div>原文（转换前）</div>
                  <div>转换后</div>
                </>
              ) : viewMode === "unified" ? (
                <div>上下对比（- 原文 / + 转换后）</div>
              ) : (
                <div>转换后正文预览</div>
              )}
            </div>
            {viewMode === "split" ? (
              <div className="conv-split-skeleton">
                <div className="conv-split-skeleton-label">
                  {loading && !preview
                    ? "正在使用 OpenCC 词库并发扫描并生成对比…"
                    : `正在加载第 ${paraPage} 页对比内容…`}
                </div>
                {[82, 68, 90, 56, 76, 86, 62, 80, 70, 50].map((w, i) => (
                  <div className="conv-split-skeleton-row" key={i}>
                    <div className="conv-split-skeleton-cell">
                      <span className="nf-skeleton-gutter" />
                      <span className="nf-skeleton-bar" style={{ width: `${w}%` }} />
                    </div>
                    <div className="conv-split-skeleton-cell">
                      <span className="nf-skeleton-gutter" />
                      <span className="nf-skeleton-bar" style={{ width: `${Math.max(40, w - (i % 2 === 0 ? 4 : -5))}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <PreviewSkeleton
                lines={10}
                label={
                  loading && !preview
                    ? "正在使用 OpenCC 词库并发扫描并生成对比…"
                    : `正在加载第 ${paraPage} 页对比内容…`
                }
              />
            )}
          </div>
        ) : activeFile ? (
          pageItems.length > 0 ? (
            <div className="conv-diff-editor">
              {(pageLoading || loading) && <div className="conv-loading-bar" />}
              <div className={`conv-diff-bar ${viewMode !== "split" ? "is-single" : ""}`}>
                {viewMode === "split" ? (
                  <>
                    <div>原文（转换前）</div>
                    <div>转换后</div>
                  </>
                ) : viewMode === "unified" ? (
                  <div>上下对比（- 原文 / + 转换后）</div>
                ) : (
                  <div>转换后正文预览</div>
                )}
              </div>
              <div className={`conv-diff-scroll ${pageLoading || loading ? "is-fading" : ""}`} ref={diffScrollRef}>
                {pageItems.map((p, idx) => {
                  const prevLineNo = idx > 0 ? pageItems[idx - 1].line_no : null;
                  const skipped =
                    prevLineNo !== null && p.line_no > prevLineNo + 1 ? p.line_no - prevLineNo - 1 : 0;
                  const { oldNode, newNode } = buildSideHighlights(
                    p.old_text,
                    p.new_text,
                    highlightDiff
                  );
                  return (
                    <React.Fragment key={`${p.line_no}-${idx}`}>
                      {skipped > 0 && (
                        <div className="conv-hunk-sep">
                          <span>第 {p.line_no} 行 · 略过 {skipped} 行未改动</span>
                        </div>
                      )}
                      {viewMode === "split" ? (
                        <div className="conv-split-row">
                          <div className="conv-split-side is-del">
                            <div className="conv-gutter-num">{p.line_no}</div>
                            <div className="conv-gutter-sign">-</div>
                            <div className="conv-code-text">{oldNode}</div>
                          </div>
                          <div className="conv-split-side is-ins">
                            <div className="conv-gutter-num">{p.line_no}</div>
                            <div className="conv-gutter-sign">+</div>
                            <div className="conv-code-text">{newNode}</div>
                          </div>
                        </div>
                      ) : viewMode === "unified" ? (
                        <>
                          <div className="conv-uni-line is-del">
                            <div className="conv-gutter-num">{p.line_no}</div>
                            <div className="conv-gutter-sign">-</div>
                            <div className="conv-code-text">{oldNode}</div>
                          </div>
                          <div className="conv-uni-line is-ins">
                            <div className="conv-gutter-num">{p.line_no}</div>
                            <div className="conv-gutter-sign">+</div>
                            <div className="conv-code-text">{newNode}</div>
                          </div>
                        </>
                      ) : (
                        <div className="conv-uni-line is-plain">
                          <div className="conv-gutter-num">{p.line_no}</div>
                          <div className="conv-gutter-sign" />
                          <div className="conv-code-text">{newNode}</div>
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="muted" style={{ padding: 28, textAlign: "center", fontSize: 13 }}>
              当前文件在所选方案下无正文改动
            </div>
          )
        ) : preview && preview.files.length === 0 ? (
          <div style={{ padding: 48, textAlign: "center", color: "var(--ok)", fontSize: 13.5 }}>
            ✓ 当前所有文件在所选方案下均无需转换
          </div>
        ) : (
          <div className="muted" style={{ padding: 36, textAlign: "center", fontSize: 13 }}>
            {isMultiFile
              ? "点击左上角「文件列表」切换文件，即可全量翻页查看每一处转换效果"
              : "当前文件在所选方案下无正文改动"}
          </div>
        )}

        {totalChangedLines > PARA_PAGE_SIZE && (
          <Pagination
            page={currentPage}
            totalPages={totalPages}
            disabled={pageLoading}
            summary={`第 ${rangeStart.toLocaleString()}–${rangeEnd.toLocaleString()} 条 / 共 ${totalChangedLines.toLocaleString()} 行变动`}
            onChange={setParaPage}
          />
        )}

        {/* 多文件平滑滑出抽屉（保持挂载，确保进出场动画丝滑） */}
        {isMultiFile && (
          <>
            <div
              className={`conv-drawer-backdrop ${drawerOpen ? "is-open" : ""}`}
              onClick={() => setDrawerOpen(false)}
              aria-hidden={!drawerOpen}
            />
            <aside className={`conv-drawer-panel ${drawerOpen ? "is-open" : ""}`} aria-hidden={!drawerOpen}>
              <div className="conv-drawer-head">
                <div className="row" style={{ gap: 6, minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>待转换文件</strong>
                  {preview && (
                    <span className="conv-count-pill">
                      {includedFiles.length}/{preview.files.length}
                    </span>
                  )}
                </div>
                <div className="row" style={{ gap: 2 }}>
                  {preview && preview.files.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ padding: "2px 6px", fontSize: 11.5 }}
                        onClick={() => setExcludedPaths(new Set())}
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ padding: "2px 6px", fontSize: 11.5 }}
                        onClick={() => setExcludedPaths(new Set(preview.files.map((f) => f.path)))}
                      >
                        全不选
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: "3px 5px" }}
                    onClick={() => setDrawerOpen(false)}
                    aria-label="关闭文件列表"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              <div className={`table-wrap ${loading && preview ? "conv-table-fading" : ""}`} style={{ flex: 1, minHeight: 0 }}>
                {loading && !preview ? (
                  <div className="conv-file-skeleton-list" aria-busy="true" aria-live="polite">
                    <div className="conv-file-skeleton-label">正在使用 OpenCC 词库扫描文件…</div>
                    {[72, 58, 84, 64, 78, 52].map((w, i) => (
                      <div className="conv-file-skeleton-row" key={i}>
                        <span className="conv-sk-box" />
                        <span className="nf-skeleton-bar" style={{ width: `${w}%`, height: 12, maxWidth: "none", flex: "0 1 auto" }} />
                        <span className="conv-sk-pill" />
                      </div>
                    ))}
                  </div>
                ) : preview && preview.files.length === 0 ? (
                  <div style={{ padding: "28px 12px", textAlign: "center", color: "var(--ok)", fontSize: 12.5 }}>
                    ✓ 当前所有文件在所选方案下均无需转换
                  </div>
                ) : (
                  <table style={{ tableLayout: "fixed", width: "100%" }}>
                    <tbody>
                      {pagedFiles.map((f) => {
                        const included = !excludedPaths.has(f.path);
                        return (
                          <tr
                            key={f.path}
                            className={activeFile?.path === f.path ? "selected-row" : ""}
                            onClick={() => {
                              setSelectedFile(f.path);
                              setDrawerOpen(false);
                            }}
                          >
                            <td
                              style={{ width: 32, textAlign: "center" }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={included}
                                onChange={() => toggleIncludeFile(f.path)}
                                title={included ? "将参与本次转换" : "已排除，本次跳过此文件"}
                              />
                            </td>
                            <td
                              className="ellipsis-cell"
                              title={f.file_name}
                              style={{
                                opacity: included ? 1 : 0.48,
                                textDecoration: included ? "none" : "line-through",
                              }}
                            >
                              {f.file_name}
                            </td>
                            <td
                              style={{ textAlign: "right", width: 84, paddingRight: 10, whiteSpace: "nowrap" }}
                              title={`共 ${f.changed_chars.toLocaleString()} 字将转换`}
                            >
                              <span className="badge badge-warn">
                                {formatCompactChars(f.changed_chars)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {preview && preview.files.length > FILE_PAGE_SIZE && (
                <Pagination
                  page={safeFilePage}
                  totalPages={fileTotalPages}
                  compact
                  summary={`共 ${preview.files.length} 个文件`}
                  onChange={setFilePage}
                />
              )}
            </aside>
          </>
        )}
      </div>

      <ConfirmModal
        open={showApplyConfirm}
        title="确认直接执行简繁转换？"
        description={`将按「${activePresetMeta.label}」直接覆盖更新所选 ${includedFiles.length} 个文件（预计变动 ${includedChangedChars.toLocaleString()} 字），并自动保留各文件原始编码。`}
        confirmText={executing ? "正在转换…" : "确认转换"}
        busy={executing}
        onConfirm={executeInPlace}
        onCancel={() => setShowApplyConfirm(false)}
      />
    </div>
  );
};
