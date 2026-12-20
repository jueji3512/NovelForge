import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FolderOpen,
  RefreshCw,
} from "lucide-react";
import { api } from "../api";
import type { FileTextWindow } from "../types";
import { PreviewSkeleton } from "./PreviewSkeleton";

interface Props {
  path: string;
  fileName: string;
  targetLine?: number | null;
  issueLines?: number[] | null;
  issueLabel?: string | null;
  onClose: () => void;
  onSaved: () => void;
}

const LINE_HEIGHT_PX = 22;
const EXACT_MEASURE_LIMIT = 4000;
const WINDOW_RADIUS = 200;

function getRelativeLineFromCursor(text: string, cursorPos: number): number {
  let line = 1;
  for (let i = 0; i < cursorPos && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${bytes} B`;
}

export const QuickFixModal: React.FC<Props> = ({
  path,
  fileName,
  targetLine,
  issueLines,
  issueLabel,
  onClose,
  onSaved,
}) => {
  const [trackedIssueLines, setTrackedIssueLines] = useState<number[]>(() =>
    issueLines && issueLines.length > 1 ? [...issueLines] : []
  );
  const hasIssueStepper = trackedIssueLines.length > 1;
  const issueLineSet = useMemo(() => new Set(trackedIssueLines), [trackedIssueLines]);

  const computeInitialIndex = useCallback((list: number[], line?: number | null) => {
    if (list.length <= 1) return 0;
    if (line && line > 0) {
      const idx = list.indexOf(line);
      if (idx >= 0) return idx;
    }
    return 0;
  }, []);

  const [content, setContent] = useState("");
  const [encoding, setEncoding] = useState("UTF-8");
  const [windowInfo, setWindowInfo] = useState<FileTextWindow | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReloadHint, setNeedsReloadHint] = useState(false);
  const [savedStepNotice, setSavedStepNotice] = useState<string | null>(null);
  const [issueIndex, setIssueIndex] = useState<number>(() =>
    computeInitialIndex(issueLines && issueLines.length > 1 ? issueLines : [], targetLine)
  );
  const [issueIndexInput, setIssueIndexInput] = useState<string>(() =>
    String(computeInitialIndex(issueLines && issueLines.length > 1 ? issueLines : [], targetLine) + 1)
  );
  const [focusedTargetLine, setFocusedTargetLine] = useState<number | null>(
    targetLine && targetLine > 0 ? targetLine : issueLines?.[0] ?? null
  );
  const [activeLine, setActiveLine] = useState<number>(targetLine && targetLine > 0 ? targetLine : 1);
  const [jumpInput, setJumpInput] = useState("");
  const [taInnerWidth, setTaInnerWidth] = useState<number>(0);
  const [lineHeights, setLineHeights] = useState<number[]>([]);
  const hasSavedAnyRef = useRef(false);

  useEffect(() => {
    const nextList = issueLines && issueLines.length > 1 ? [...issueLines] : [];
    const nextIdx = computeInitialIndex(nextList, targetLine);
    setTrackedIssueLines(nextList);
    setIssueIndex(nextIdx);
    setIssueIndexInput(String(nextIdx + 1));
    setFocusedTargetLine(targetLine && targetLine > 0 ? targetLine : nextList[0] ?? null);
    setSavedStepNotice(null);
  }, [issueLines, targetLine, computeInitialIndex]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const measureBoxRef = useRef<HTMLDivElement>(null);
  const heightCacheRef = useRef<Map<string, number>>(new Map());
  const cachedWidthRef = useRef<number>(0);
  const pendingScrollLineRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lines = useMemo(() => content.split("\n"), [content]);
  const startLine = windowInfo?.start_line ?? 1;
  const totalLines = windowInfo?.total_lines ?? lines.length;
  const isWindowed = Boolean(windowInfo?.windowed);

  const loadWindow = useCallback(
    async (centerLine: number | null, scrollToLine?: number | null) => {
      setLoading(true);
      setError(null);
      pendingScrollLineRef.current = scrollToLine ?? centerLine ?? null;
      try {
        const res = await api.readFileWindow(path, centerLine, WINDOW_RADIUS);
        if (!mountedRef.current) return;
        const normalized = res.text.replace(/\r\n/g, "\n");
        setContent(normalized);
        setEncoding(res.encoding_name);
        setWindowInfo(res);
        setDirty(false);
        const focusLine = scrollToLine ?? centerLine ?? res.start_line;
        setActiveLine(Math.min(Math.max(res.start_line, focusLine), res.end_line));
        setLoading(false);
      } catch (e) {
        if (!mountedRef.current) return;
        setError(String(e));
        setLoading(false);
      }
    },
    [path]
  );

  // 首次打开或目标行变化时读取文件（大文件自动走切片窗口）
  useEffect(() => {
    loadWindow(targetLine && targetLine > 0 ? targetLine : null, targetLine && targetLine > 0 ? targetLine : null);
  }, [loadWindow, targetLine]);

  // 监听 textarea 内部可用宽度变化（窗口缩放 / 滚动条出现）
  useEffect(() => {
    if (loading) return;
    const ta = textareaRef.current;
    if (!ta) return;

    const syncWidth = () => {
      const cs = getComputedStyle(ta);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const w = Math.max(80, Math.floor(ta.clientWidth - padL - padR));
      setTaInnerWidth((prev) => (prev === w ? prev : w));
    };

    syncWidth();
    const ro = new ResizeObserver(syncWidth);
    ro.observe(ta);
    return () => ro.disconnect();
  }, [loading]);

  // 精确测量每条逻辑行在自动换行后的实际像素高度（带按宽度分桶的缓存，编辑单行时零卡顿）
  useLayoutEffect(() => {
    if (loading || taInnerWidth <= 0) return;

    if (cachedWidthRef.current !== taInnerWidth) {
      heightCacheRef.current.clear();
      cachedWidthRef.current = taInnerWidth;
    }

    // 超大整本书文件（>4000 行）走快速估算，确保秒开不卡顿
    if (lines.length > EXACT_MEASURE_LIMIT) {
      const approxCharPx = 13;
      const cols = Math.max(12, Math.floor(taInnerWidth / approxCharPx));
      const est = lines.map((line) => {
        if (!line) return LINE_HEIGHT_PX;
        let units = 0;
        for (let i = 0; i < line.length; i++) {
          units += line.charCodeAt(i) > 255 ? 1 : 0.55;
        }
        return Math.max(1, Math.ceil(units / cols)) * LINE_HEIGHT_PX;
      });
      setLineHeights(est);
      return;
    }

    const box = measureBoxRef.current;
    if (!box) return;

    const cache = heightCacheRef.current;
    const uncached: string[] = [];
    const seen = new Set<string>();
    for (const line of lines) {
      if (!cache.has(line) && !seen.has(line)) {
        seen.add(line);
        uncached.push(line);
      }
    }

    if (uncached.length > 0) {
      box.style.width = `${taInnerWidth}px`;
      const frag = document.createDocumentFragment();
      for (const text of uncached) {
        const div = document.createElement("div");
        div.textContent = text.length > 0 ? text : "\u00a0";
        frag.appendChild(div);
      }
      box.textContent = "";
      box.appendChild(frag);

      const children = box.children;
      for (let i = 0; i < uncached.length; i++) {
        const h = (children[i] as HTMLElement).offsetHeight;
        cache.set(uncached[i], Math.max(LINE_HEIGHT_PX, h));
      }
      box.textContent = "";
    }

    const nextHeights = lines.map((line) => cache.get(line) ?? LINE_HEIGHT_PX);
    setLineHeights(nextHeights);
  }, [loading, lines, taInnerWidth]);

  // 加载完成且测得行高后，精准滚动并选中目标行
  useEffect(() => {
    const desiredLine = pendingScrollLineRef.current;
    if (loading || desiredLine === null || lineHeights.length !== lines.length) return;
    const ta = textareaRef.current;
    if (!ta) return;

    pendingScrollLineRef.current = null;
    const relIdx = Math.min(Math.max(0, desiredLine - startLine), Math.max(0, lines.length - 1));
    let pos = 0;
    let topOffset = 0;
    for (let i = 0; i < relIdx; i++) {
      pos += lines[i].length + 1;
      topOffset += lineHeights[i] ?? LINE_HEIGHT_PX;
    }
    ta.focus();
    ta.setSelectionRange(pos, pos + (lines[relIdx]?.length || 0));
    const targetScroll = Math.max(0, topOffset - 120);
    ta.scrollTop = targetScroll;
    if (gutterRef.current) gutterRef.current.scrollTop = targetScroll;
    setActiveLine(startLine + relIdx);
  }, [loading, startLine, lines, lineHeights]);

  const syncScroll = useCallback(() => {
    const ta = textareaRef.current;
    const gutter = gutterRef.current;
    if (ta && gutter) {
      gutter.scrollTop = ta.scrollTop;
    }
  }, []);

  const syncCursorLine = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    setActiveLine(startLine + getRelativeLineFromCursor(ta.value, ta.selectionStart) - 1);
  }, [startLine]);

  const selectLocalLine = useCallback(
    (absLineNo: number) => {
      const ta = textareaRef.current;
      if (!ta) return;
      const idx = Math.min(Math.max(0, absLineNo - startLine), Math.max(0, lines.length - 1));
      let pos = 0;
      for (let i = 0; i < idx; i++) {
        pos += lines[i].length + 1;
      }
      ta.focus();
      ta.setSelectionRange(pos, pos + (lines[idx]?.length || 0));
      setActiveLine(startLine + idx);
    },
    [lines, startLine]
  );

  const confirmDiscardIfDirty = useCallback(() => {
    if (!dirty) return true;
    return window.confirm("当前切片有未保存的修改，切换页面或重新读取将丢弃这些改动，确定继续吗？");
  }, [dirty]);

  const handleShiftWindow = useCallback(
    (direction: "prev" | "next") => {
      if (!windowInfo || loading) return;
      if (!confirmDiscardIfDirty()) return;
      const step = Math.max(100, Math.floor((windowInfo.end_line - windowInfo.start_line + 1) * 0.75));
      const nextCenter =
        direction === "prev"
          ? Math.max(1, windowInfo.start_line - Math.floor(step / 2))
          : Math.min(windowInfo.total_lines, windowInfo.end_line + Math.floor(step / 2));
      loadWindow(nextCenter, nextCenter);
    },
    [windowInfo, loading, confirmDiscardIfDirty, loadWindow]
  );

  const jumpToAbsLine = useCallback(
    (absLine: number, markAsTarget = false): boolean => {
      if (!windowInfo || loading) return false;
      const clamped = Math.min(windowInfo.total_lines, Math.max(1, absLine));
      if (clamped >= windowInfo.start_line && clamped <= windowInfo.end_line) {
        // 已在当前切片内，直接滚过去（不重载切片、不打断当前编辑）
        const ta = textareaRef.current;
        if (ta) {
          const relIdx = clamped - windowInfo.start_line;
          let pos = 0;
          let topOffset = 0;
          for (let i = 0; i < relIdx; i++) {
            pos += lines[i].length + 1;
            topOffset += lineHeights[i] ?? LINE_HEIGHT_PX;
          }
          ta.focus();
          ta.setSelectionRange(pos, pos + (lines[relIdx]?.length || 0));
          const targetScroll = Math.max(0, topOffset - 120);
          ta.scrollTop = targetScroll;
          if (gutterRef.current) gutterRef.current.scrollTop = targetScroll;
          setActiveLine(clamped);
        }
        if (markAsTarget) setFocusedTargetLine(clamped);
        return true;
      }
      if (!confirmDiscardIfDirty()) return false;
      if (markAsTarget) setFocusedTargetLine(clamped);
      loadWindow(clamped, clamped);
      return true;
    },
    [windowInfo, loading, lines, lineHeights, confirmDiscardIfDirty, loadWindow]
  );

  const goToIssueIndex = useCallback(
    (nextIdx: number, listOverride?: number[], skipDirtyCheck = false) => {
      const list = listOverride ?? trackedIssueLines;
      if (list.length <= 1 || loading) return false;
      const clampedIdx = Math.min(list.length - 1, Math.max(0, nextIdx));
      const nextLine = list[clampedIdx];
      if (skipDirtyCheck) {
        setFocusedTargetLine(nextLine);
        setIssueIndex(clampedIdx);
        setIssueIndexInput(String(clampedIdx + 1));
        if (windowInfo && nextLine >= windowInfo.start_line && nextLine <= windowInfo.end_line) {
          const ta = textareaRef.current;
          if (ta) {
            const relIdx = nextLine - windowInfo.start_line;
            let pos = 0;
            let topOffset = 0;
            for (let i = 0; i < relIdx; i++) {
              pos += lines[i].length + 1;
              topOffset += lineHeights[i] ?? LINE_HEIGHT_PX;
            }
            ta.focus();
            ta.setSelectionRange(pos, pos + (lines[relIdx]?.length || 0));
            const targetScroll = Math.max(0, topOffset - 120);
            ta.scrollTop = targetScroll;
            if (gutterRef.current) gutterRef.current.scrollTop = targetScroll;
            setActiveLine(nextLine);
          }
        } else {
          loadWindow(nextLine, nextLine);
        }
        return true;
      }
      if (jumpToAbsLine(nextLine, true)) {
        setIssueIndex(clampedIdx);
        setIssueIndexInput(String(clampedIdx + 1));
        return true;
      }
      return false;
    },
    [trackedIssueLines, loading, windowInfo, lines, lineHeights, loadWindow, jumpToAbsLine]
  );

  const handleStepIssue = useCallback(
    (delta: -1 | 1) => {
      if (!hasIssueStepper || loading) return;
      const nextIdx = issueIndex + delta;
      if (nextIdx < 0 || nextIdx >= trackedIssueLines.length) return;
      goToIssueIndex(nextIdx);
    },
    [hasIssueStepper, loading, issueIndex, trackedIssueLines.length, goToIssueIndex]
  );

  const handleIssueIndexSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!hasIssueStepper || loading) return;
      const parsed = Number.parseInt(issueIndexInput.trim(), 10);
      if (!Number.isFinite(parsed)) {
        setIssueIndexInput(String(issueIndex + 1));
        return;
      }
      const clampedIdx = Math.min(trackedIssueLines.length - 1, Math.max(0, parsed - 1));
      if (clampedIdx === issueIndex) {
        setIssueIndexInput(String(issueIndex + 1));
        return;
      }
      const moved = goToIssueIndex(clampedIdx);
      if (!moved) {
        setIssueIndexInput(String(issueIndex + 1));
      }
    },
    [hasIssueStepper, loading, issueIndexInput, issueIndex, trackedIssueLines.length, goToIssueIndex]
  );

  const handleJumpSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!windowInfo || loading) return;
      const parsed = Number.parseInt(jumpInput.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) return;
      setJumpInput("");
      jumpToAbsLine(parsed, false);
    },
    [windowInfo, loading, jumpInput, jumpToAbsLine]
  );

  const handleOpenExternal = useCallback(
    async (chooseApp: boolean) => {
      setError(null);
      try {
        await api.openFileWith(path, chooseApp);
        setNeedsReloadHint(true);
      } catch (e) {
        setError(String(e));
      }
    },
    [path]
  );

  const handleReloadFromDisk = useCallback(async () => {
    if (loading) return;
    if (!confirmDiscardIfDirty()) return;
    setNeedsReloadHint(false);
    await loadWindow(isWindowed ? activeLine : null, activeLine);
    onSaved();
  }, [loading, confirmDiscardIfDirty, loadWindow, isWindowed, activeLine, onSaved]);

  const handleCloseModal = useCallback(() => {
    if (hasSavedAnyRef.current) {
      onSaved();
    }
    onClose();
  }, [onSaved, onClose]);

  const persistCurrentContent = useCallback(async (): Promise<number[]> => {
    const oldSliceCount = windowInfo ? windowInfo.end_line - windowInfo.start_line + 1 : lines.length;
    const newSliceCount = content.split("\n").length;
    const lineDelta = newSliceCount - oldSliceCount;
    const sliceEnd = windowInfo?.end_line ?? oldSliceCount;

    if (windowInfo?.windowed) {
      await api.saveFileWindow(path, windowInfo.start_line, windowInfo.end_line, content, encoding);
    } else {
      await api.saveFileText(path, content, encoding);
    }
    setDirty(false);
    hasSavedAnyRef.current = true;

    if (lineDelta !== 0 && windowInfo) {
      setWindowInfo((prev) =>
        prev
          ? {
              ...prev,
              end_line: Math.max(prev.start_line, prev.end_line + lineDelta),
              total_lines: Math.max(1, prev.total_lines + lineDelta),
            }
          : prev
      );
    }

    if (lineDelta !== 0 && trackedIssueLines.length > 0) {
      const adjusted = trackedIssueLines.map((ln) => (ln > sliceEnd ? Math.max(1, ln + lineDelta) : ln));
      setTrackedIssueLines(adjusted);
      return adjusted;
    }
    return trackedIssueLines;
  }, [windowInfo, lines.length, content, path, encoding, trackedIssueLines]);

  const handleSave = useCallback(async () => {
    if (loading || saving) return;
    setSaving(true);
    setError(null);
    try {
      await persistCurrentContent();
      onSaved();
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }, [loading, saving, persistCurrentContent, onSaved, onClose]);

  const handleSaveAndNext = useCallback(async () => {
    if (loading || saving || !hasIssueStepper) return;
    const nextIdx = issueIndex + 1;
    if (nextIdx >= trackedIssueLines.length) {
      await handleSave();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      let nextList = trackedIssueLines;
      if (dirty) {
        nextList = await persistCurrentContent();
        setSavedStepNotice(`已保存第 ${issueIndex + 1} 处`);
      } else {
        setSavedStepNotice(null);
      }
      goToIssueIndex(nextIdx, nextList, true);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }, [
    loading,
    saving,
    hasIssueStepper,
    issueIndex,
    trackedIssueLines,
    handleSave,
    dirty,
    persistCurrentContent,
    goToIssueIndex,
  ]);

  const maxVisibleLineNo = startLine + Math.max(0, lines.length - 1);
  const gutterDigits = Math.max(2, String(maxVisibleLineNo).length);
  const gutterWidth = Math.max(44, gutterDigits * 9 + 22);

  return (
    <div className="modal-backdrop" onClick={handleCloseModal}>
      <div className="modal qf-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ minWidth: 0 }}>
            <strong>直接编辑文件 · {fileName}</strong>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
              编码：{encoding} ｜ 第 {activeLine.toLocaleString()} / {totalLines.toLocaleString()} 行
              {windowInfo ? ` ｜ ${formatByteSize(windowInfo.total_bytes)}` : ""}
              {focusedTargetLine ? ` ｜ 定位第 ${focusedTargetLine.toLocaleString()} 行` : ""}
            </div>
          </div>
          <div className="qf-header-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => handleOpenExternal(false)}
              title="使用系统默认文本编辑器打开此文件"
            >
              <ExternalLink size={13} /> 默认应用打开
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => handleOpenExternal(true)}
              title="呼出 Windows「打开方式」选择 VS Code、Notepad++ 等应用打开"
            >
              <FolderOpen size={13} /> 选择应用打开
            </button>
            <button
              type="button"
              className={`btn btn-sm${needsReloadHint ? " qf-reload-ready" : ""}`}
              disabled={loading}
              onClick={handleReloadFromDisk}
              title={
                needsReloadHint
                  ? "已在外部应用打开，修改保存后点击重新读取即可同步"
                  : "从磁盘重新读取文件并刷新检测结果（外部应用保存后使用）"
              }
            >
              <RefreshCw size={13} />
              <span>重新读取</span>
              {needsReloadHint && <span className="qf-reload-dot" aria-hidden="true" />}
            </button>
            <button type="button" className="btn btn-sm" onClick={handleCloseModal}>
              关闭
            </button>
          </div>
        </div>
        <div className="modal-body">
          {error && (
            <div className="badge badge-bad" style={{ marginBottom: 10 }}>
              {error}
            </div>
          )}
          {hasIssueStepper && (
            <div className="qf-issue-bar">
              <div className="qf-issue-bar-info">
                <span className="qf-issue-badge">
                  <AlertTriangle size={12} />
                  <span>{issueLabel || "命中位置"}</span>
                </span>
                <form className="qf-issue-index-form" onSubmit={handleIssueIndexSubmit}>
                  <span>第</span>
                  <input
                    type="number"
                    min={1}
                    max={trackedIssueLines.length}
                    className="qf-issue-index-input"
                    value={issueIndexInput}
                    onChange={(e) => setIssueIndexInput(e.target.value)}
                    onBlur={() => handleIssueIndexSubmit()}
                    aria-label="跳转到第几处"
                    title="输入序号按回车直接跳转"
                  />
                  <span>/ {trackedIssueLines.length.toLocaleString()} 处</span>
                </form>
                {savedStepNotice && <span className="qf-issue-saved-tag">✓ {savedStepNotice}</span>}
              </div>
              <div className="qf-issue-bar-actions">
                <button
                  type="button"
                  className="btn btn-sm qf-issue-step-btn"
                  disabled={loading || saving || issueIndex <= 0}
                  onClick={() => handleStepIssue(-1)}
                  title="跳转到上一处（Alt + ↑）"
                >
                  <ChevronUp size={13} /> 上一处
                </button>
                <button
                  type="button"
                  className="btn btn-sm qf-issue-step-btn"
                  disabled={loading || saving || issueIndex >= trackedIssueLines.length - 1}
                  onClick={() => handleStepIssue(1)}
                  title="跳转到下一处（Alt + ↓）"
                >
                  <ChevronDown size={13} /> 下一处
                </button>
              </div>
            </div>
          )}
          {isWindowed && windowInfo && (
            <div className="qf-window-bar">
              <div className="qf-window-bar-info">
                <span className="qf-window-badge">大文件切片</span>
                <span>
                  当前载入第 <strong>{windowInfo.start_line.toLocaleString()}</strong> ～{" "}
                  <strong>{windowInfo.end_line.toLocaleString()}</strong> 行（共{" "}
                  {windowInfo.total_lines.toLocaleString()} 行）
                </span>
              </div>
              <div className="qf-window-bar-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loading || windowInfo.start_line <= 1}
                  onClick={() => handleShiftWindow("prev")}
                  title="向前翻动文件切片区间"
                >
                  <ChevronLeft size={13} /> 上一切片
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loading || windowInfo.end_line >= windowInfo.total_lines}
                  onClick={() => handleShiftWindow("next")}
                  title="向后翻动文件切片区间"
                >
                  下一切片 <ChevronRight size={13} />
                </button>
                <form className="qf-jump-form" onSubmit={handleJumpSubmit}>
                  <input
                    type="number"
                    min={1}
                    max={windowInfo.total_lines}
                    className="qf-jump-input"
                    placeholder="跳转行号"
                    value={jumpInput}
                    onChange={(e) => setJumpInput(e.target.value)}
                  />
                  <button type="submit" className="btn btn-sm" disabled={loading || !jumpInput.trim()}>
                    跳转
                  </button>
                </form>
              </div>
            </div>
          )}
          {loading ? (
            <div className="qf-editor-shell">
              <PreviewSkeleton lines={12} label="正在读取原文件…" />
            </div>
          ) : (
            <div className="qf-editor-shell">
              <div
                ref={gutterRef}
                className="qf-gutter"
                style={{ width: gutterWidth }}
                aria-hidden="true"
              >
                <div className="qf-gutter-inner">
                  {lines.map((_, idx) => {
                    const lineNo = startLine + idx;
                    const isActive = lineNo === activeLine;
                    const isTarget = Boolean(focusedTargetLine && lineNo === focusedTargetLine);
                    const isOtherIssue = !isTarget && issueLineSet.has(lineNo);
                    const h = lineHeights[idx] ?? LINE_HEIGHT_PX;
                    return (
                      <div
                        key={lineNo}
                        className={`qf-gutter-line ${isActive ? "is-active" : ""} ${isTarget ? "is-target" : ""} ${isOtherIssue ? "is-issue-mark" : ""}`}
                        style={{ height: h }}
                        onClick={() => selectLocalLine(lineNo)}
                        title={
                          isTarget
                            ? `当前定位行 · 第 ${lineNo} 行（点击选中）`
                            : isOtherIssue
                              ? `同类命中行 · 第 ${lineNo} 行（点击选中）`
                              : `点击选中第 ${lineNo} 行`
                        }
                      >
                        {lineNo}
                      </div>
                    );
                  })}
                </div>
              </div>

              <textarea
                ref={textareaRef}
                className="qf-textarea"
                value={content}
                spellCheck={false}
                onChange={(e) => {
                  setContent(e.target.value);
                  setDirty(true);
                  setActiveLine(
                    startLine + getRelativeLineFromCursor(e.target.value, e.target.selectionStart) - 1
                  );
                }}
                onScroll={syncScroll}
                onClick={syncCursorLine}
                onKeyUp={syncCursorLine}
                onSelect={syncCursorLine}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    handleSave();
                  } else if (hasIssueStepper && e.altKey && e.key === "ArrowUp") {
                    e.preventDefault();
                    handleStepIssue(-1);
                  } else if (hasIssueStepper && e.altKey && e.key === "ArrowDown") {
                    e.preventDefault();
                    handleStepIssue(1);
                  }
                }}
              />

              <div ref={measureBoxRef} className="qf-measure-box" aria-hidden="true" />
            </div>
          )}
        </div>
        <div className="modal-footer" style={{ justifyContent: "space-between" }}>
          <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
            {hasIssueStepper
              ? "支持 Alt + ↑/↓ 切换上一处/下一处 · 关闭时自动重新检测"
              : isWindowed
                ? "切片保存仅原位更新当前区间，自动保留原换行符与编码 · 全文大改可点击右上角用外部应用打开"
                : "点击左侧行号可快速选中整行 · 支持 Ctrl + S 快捷保存"}
          </span>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn" onClick={handleCloseModal}>
              {hasSavedAnyRef.current ? "完成并关闭" : "取消"}
            </button>
            {hasIssueStepper && issueIndex < trackedIssueLines.length - 1 ? (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={loading || saving}
                  onClick={handleSave}
                >
                  {saving ? "保存中…" : "保存并关闭"}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={loading || saving}
                  onClick={handleSaveAndNext}
                >
                  {saving ? "保存中…" : dirty ? "保存并继续下一处" : "跳过并继续下一处"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={loading || saving}
                onClick={handleSave}
              >
                {saving ? "保存中…" : isWindowed ? "保存当前切片并重新检查" : "保存文件并重新检查"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
