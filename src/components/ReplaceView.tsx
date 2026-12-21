import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  FolderOpen,
  ListFilter,
  Regex,
  Search,
} from "lucide-react";
import { api } from "../api";
import { FEATURE_GUIDES } from "../data/featureGuides";
import type { ChapterReport, ReplacePreview } from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { PageHeader } from "./PageHeader";

interface Props {
  allReports: ChapterReport[];
  hasSource: boolean;
  onChooseFolder: () => void;
  onChooseFiles: () => void;
  onNotify: (msg: string) => void;
  onChanged: () => void;
}

export const ReplaceView: React.FC<Props> = ({
  allReports,
  hasSource,
  onChooseFolder,
  onChooseFiles,
  onNotify,
  onChanged,
}) => {
  // 独立检索范围：默认覆盖当前书稿全部章节，与格式化页勾选完全解耦
  const [scopeSet, setScopeSet] = useState<Set<string>>(() => new Set(allReports.map((r) => r.path)));
  const [showScope, setShowScope] = useState(false);
  const prevKeyRef = useRef<string>("");
  useEffect(() => {
    const key = allReports.map((r) => r.path).sort().join("|");
    if (key !== prevKeyRef.current) {
      prevKeyRef.current = key;
      setScopeSet(new Set(allReports.map((r) => r.path)));
    }
  }, [allReports]);

  const targetPaths = useMemo(
    () => allReports.filter((r) => scopeSet.has(r.path)).map((r) => r.path),
    [allReports, scopeSet]
  );
  const [find, setFind] = useState("");
  const [replaceWith, setReplaceWith] = useState("");
  const [showReplace, setShowReplace] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(true);

  const [preview, setPreview] = useState<ReplacePreview | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [excludedPaths, setExcludedPaths] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runSearch = useCallback(
    async (
      keyword: string,
      repl: string,
      paths: string[],
      regex: boolean,
      cs: boolean
    ) => {
      if (!keyword || paths.length === 0) {
        setPreview(null);
        setSelectedFile(null);
        setError(null);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await api.previewReplace(paths, {
          find: keyword,
          replace_with: repl,
          use_regex: regex,
          case_sensitive: cs,
          include_heading: true,
        });
        setPreview(res);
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
        setError(String(e));
        setPreview(null);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // 纯查找模式下固定传空字符串作为后端预览占位，确保即使曾填过与查找相同的替换词也能拿到全部命中行
  const effectivePreviewReplace = showReplace ? replaceWith : "";

  // 输入即搜（250ms 防抖，切换选项、展开替换或修改范围后自动刷新）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      runSearch(
        find,
        effectivePreviewReplace,
        targetPaths,
        useRegex,
        caseSensitive
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [find, effectivePreviewReplace, targetPaths, useRegex, caseSensitive, runSearch]);

  const includedFiles = useMemo(() => {
    if (!preview) return [];
    return preview.files.filter((f) => !excludedPaths.has(f.path));
  }, [preview, excludedPaths]);

  const includedMatches = useMemo(
    () => includedFiles.reduce((acc, f) => acc + f.match_count, 0),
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

  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);

  const noEffectiveChange = !useRegex && find === replaceWith;

  const handleExecute = () => {
    if (!showReplace || !preview || includedFiles.length === 0 || includedMatches === 0 || noEffectiveChange) {
      return;
    }
    setShowReplaceConfirm(true);
  };

  const executeReplaceNow = async () => {
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executeReplace(
        includedFiles.map((f) => f.path),
        {
          find,
          replace_with: replaceWith,
          use_regex: useRegex,
          case_sensitive: caseSensitive,
          include_heading: true,
        }
      );
      setShowReplaceConfirm(false);
      onNotify(`批量替换完成：已更新 ${res.changed_count} 个文件`);
      setPreview(null);
      setSelectedFile(null);
      setExcludedPaths(new Set());
      onChanged();
    } catch (e) {
      setShowReplaceConfirm(false);
      setError(String(e));
    } finally {
      setExecuting(false);
    }
  };

  const activeFile = preview?.files.find((f) => f.path === selectedFile) ?? preview?.files[0] ?? null;

  // 将当前文件的 diff 行提取为「命中段落卡片」
  const matchedParagraphs = useMemo(() => {
    if (!activeFile) return [];
    const lines = activeFile.diff.lines;
    const pairs: Array<{ lineNo: number; oldText: string; newText: string }> = [];
    let i = 0;
    while (i < lines.length) {
      if (lines[i].tag === "delete") {
        const dels: typeof lines = [];
        while (i < lines.length && lines[i].tag === "delete") {
          dels.push(lines[i]);
          i++;
        }
        const ins: typeof lines = [];
        while (i < lines.length && lines[i].tag === "insert") {
          ins.push(lines[i]);
          i++;
        }
        const count = Math.max(dels.length, ins.length);
        for (let k = 0; k < count; k++) {
          pairs.push({
            lineNo: dels[k]?.old_line ?? ins[k]?.new_line ?? k + 1,
            oldText: dels[k]?.content ?? "",
            newText: ins[k]?.content ?? "",
          });
        }
      } else if (lines[i].tag === "insert") {
        pairs.push({
          lineNo: lines[i].new_line ?? 1,
          oldText: "",
          newText: lines[i].content,
        });
        i++;
      } else {
        i++;
      }
    }
    return pairs;
  }, [activeFile]);

  // 纯查找模式：仅高亮命中关键词；替换模式：展示行内删除线 + 绿色新词预览
  const renderParagraphText = (oldText: string, newText: string) => {
    if (!find) return <span>{oldText}</span>;
    try {
      const pattern = useRegex
        ? new RegExp(find, caseSensitive ? "g" : "gi")
        : new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "g" : "gi");

      const parts: React.ReactNode[] = [];
      let lastIdx = 0;
      let matchCount = 0;
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(oldText)) !== null) {
        if (m[0].length === 0) {
          pattern.lastIndex++;
          continue;
        }
        if (m.index > lastIdx) {
          parts.push(<React.Fragment key={`t-${lastIdx}`}>{oldText.slice(lastIdx, m.index)}</React.Fragment>);
        }
        const matchedStr = m[0];
        if (!showReplace) {
          parts.push(
            <mark key={`h-${m.index}-${matchCount}`} className="rpl-hit">
              {matchedStr}
            </mark>
          );
        } else {
          const replacedStr = useRegex
            ? matchedStr.replace(
                new RegExp(find, caseSensitive ? "" : "i"),
                replaceWith
              )
            : replaceWith;
          parts.push(
            <span key={`m-${m.index}-${matchCount}`} className="rpl-pair">
              <del className="rpl-del">{matchedStr}</del>
              {replacedStr && <ins className="rpl-ins">{replacedStr}</ins>}
            </span>
          );
        }
        lastIdx = m.index + matchedStr.length;
        matchCount++;
        if (matchCount > 200) break;
      }
      if (matchCount > 0) {
        if (lastIdx < oldText.length) {
          parts.push(<React.Fragment key={`tail-${lastIdx}`}>{oldText.slice(lastIdx)}</React.Fragment>);
        }
        return parts;
      }
    } catch {
      // 正则语法兼容回退
    }

    if (!showReplace) {
      return <span>{oldText}</span>;
    }

    // 替换模式回退：对比 oldText 与 newText 首尾公共部分
    let p = 0;
    const minLen = Math.min(oldText.length, newText.length);
    while (p < minLen && oldText[p] === newText[p]) p++;
    let s = 0;
    while (
      s < minLen - p &&
      oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]
    ) {
      s++;
    }
    return (
      <>
        {oldText.slice(0, p)}
        <span className="rpl-pair">
          {p < oldText.length - s && <del className="rpl-del">{oldText.slice(p, oldText.length - s)}</del>}
          {p < newText.length - s && <ins className="rpl-ins">{newText.slice(p, newText.length - s)}</ins>}
        </span>
        {s > 0 ? oldText.slice(oldText.length - s) : ""}
      </>
    );
  };

  if (!hasSource) {
    return (
      <div className="feature-page-shell">
        <PageHeader guide={FEATURE_GUIDES.replace} />
        <div className="hero-empty">
          <div className="hero-icon">
            <Search size={26} />
          </div>
          <div>
            <h2 style={{ margin: "0 0 6px", fontSize: 19, fontWeight: 700 }}>
              先打开书稿目录或章节文件，再开始批量查找
            </h2>
            <div style={{ color: "var(--muted)", fontSize: 13 }}>
              支持跨章节检索人名、设定与关键词，需要时可展开替换一键修改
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
    <div className="feature-page-shell">
      <PageHeader guide={FEATURE_GUIDES.replace} />
      <div className="replace-layout">
      {/* 左栏：类 VS Code 折叠式查找/替换面板 + 命中文件列表 */}
      <div className="card replace-sidebar">
        <div className="replace-search-group">
          <div className="rpl-input-shell">
            <button
              type="button"
              className={`rpl-collapse-btn ${showReplace ? "open" : ""}`}
              onClick={() => setShowReplace((v) => !v)}
              title={showReplace ? "收起替换栏" : "展开替换栏"}
              aria-label={showReplace ? "收起替换栏" : "展开替换栏"}
            >
              {showReplace ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>

            <div className="rpl-input-stack">
              <div className="search-field">
                <Search size={14} className="search-field-icon" />
                <input
                  className="search-field-input"
                  placeholder="查找内容（输入后自动检索）"
                  value={find}
                  onChange={(e) => setFind(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      runSearch(
                        find,
                        effectivePreviewReplace,
                        targetPaths,
                        useRegex,
                        caseSensitive
                      );
                    }
                  }}
                />
                <div className="search-field-toggles">
                  <button
                    type="button"
                    className={`search-field-toggle ${caseSensitive ? "active" : ""}`}
                    onClick={() => setCaseSensitive((v) => !v)}
                    title="区分大小写"
                    aria-label="区分大小写"
                    aria-pressed={caseSensitive}
                  >
                    <CaseSensitive size={15} />
                  </button>
                  <button
                    type="button"
                    className={`search-field-toggle ${useRegex ? "active" : ""}`}
                    onClick={() => setUseRegex((v) => !v)}
                    title="使用正则表达式"
                    aria-label="使用正则表达式"
                    aria-pressed={useRegex}
                  >
                    <Regex size={14} />
                  </button>
                  <div className="scope-popover-wrap">
                    <button
                      type="button"
                      className={`search-field-toggle ${targetPaths.length < allReports.length || showScope ? "active" : ""}`}
                      onClick={() => setShowScope((v) => !v)}
                      title={
                        targetPaths.length === allReports.length
                          ? `查找范围：全书 (${allReports.length} 章)`
                          : `查找范围：已选 ${targetPaths.length} / ${allReports.length} 章`
                      }
                      aria-label="查找范围"
                      aria-expanded={showScope}
                    >
                      <ListFilter size={14} />
                      {targetPaths.length < allReports.length && (
                        <span className="search-scope-badge">{targetPaths.length}</span>
                      )}
                    </button>
                    {showScope && (
                      <div className="scope-popover-menu" style={{ right: 0, left: "auto", top: "calc(100% + 8px)" }}>
                        <div className="row-between">
                          <strong style={{ fontSize: 12.5 }}>查找范围（{targetPaths.length}/{allReports.length} 章）</strong>
                          <div className="row" style={{ gap: 4 }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => setScopeSet(new Set(allReports.map((r) => r.path)))}
                            >
                              全书
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => setScopeSet(new Set())}
                            >
                              清空
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              onClick={() => setShowScope(false)}
                            >
                              完成
                            </button>
                          </div>
                        </div>
                        <div className="scope-popover-list">
                          {allReports.map((r) => (
                            <label key={r.path} className="scope-popover-item">
                              <input
                                type="checkbox"
                                checked={scopeSet.has(r.path)}
                                onChange={() => {
                                  setScopeSet((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(r.path)) next.delete(r.path);
                                    else next.add(r.path);
                                    return next;
                                  });
                                }}
                              />
                              <span className="ellipsis-cell">{r.file_name}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {showReplace && (
                <div className="search-field">
                  <ArrowLeftRight size={14} className="search-field-icon" />
                  <input
                    className="search-field-input"
                    placeholder="替换为（留空表示删除）"
                    value={replaceWith}
                    onChange={(e) => setReplaceWith(e.target.value)}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {error && <div className="alert-banner alert-banner-bad">{error}</div>}

        {/* 命中统计与批量勾选（仅在检索中或有结果时显示） */}
        {(loading || (find && preview)) && (
          <div className="row-between" style={{ paddingTop: 2, gap: 6 }}>
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              {loading
                ? "检索中…"
                : preview
                ? `命中 ${preview.total_files_matched} 章 / ${preview.total_matches} 处`
                : ""}
            </span>
            {showReplace && preview && preview.files.length > 0 && (
              <div className="row" style={{ gap: 2 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setExcludedPaths(new Set())}
                >
                  全选
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setExcludedPaths(new Set(preview.files.map((f) => f.path)))}
                >
                  全不选
                </button>
              </div>
            )}
          </div>
        )}

        {/* 命中文件列表 */}
        <div className="table-wrap" style={{ marginTop: 4 }}>
          {!find ? (
            <div style={{ padding: "28px 12px", textAlign: "center", color: "var(--muted)", fontSize: 12.5 }}>
              在上方输入要查找的词，命中结果将实时显示在这里
            </div>
          ) : targetPaths.length === 0 ? (
            <div style={{ padding: "28px 12px", textAlign: "center", color: "var(--warn)", fontSize: 12.5 }}>
              当前未勾选任何章节，请点击搜索框右侧的筛选图标勾选要检索的章节
            </div>
          ) : preview && preview.files.length === 0 ? (
            <div style={{ padding: "28px 12px", textAlign: "center", color: "var(--muted)", fontSize: 12.5 }}>
              未在所选章节中找到「{find}」
            </div>
          ) : (
            <table style={{ tableLayout: "fixed" }}>
              <tbody>
                {(preview?.files ?? []).map((f) => {
                  const included = !excludedPaths.has(f.path);
                  return (
                    <tr
                      key={f.path}
                      className={activeFile?.path === f.path ? "selected-row" : ""}
                      onClick={() => setSelectedFile(f.path)}
                    >
                      {showReplace && (
                        <td style={{ width: 34, textAlign: "center" }} onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={included}
                            onChange={() => toggleIncludeFile(f.path)}
                            title={included ? "将参与本次替换" : "已排除，本次不替换此文件"}
                          />
                        </td>
                      )}
                      <td
                        className="ellipsis-cell"
                        title={f.file_name}
                        style={{
                          opacity: !showReplace || included ? 1 : 0.48,
                          textDecoration: !showReplace || included ? "none" : "line-through",
                        }}
                      >
                        {f.file_name}
                      </td>
                      <td style={{ textAlign: "right", width: 70, whiteSpace: "nowrap" }}>
                        <span className="badge badge-warn">{f.match_count} 处</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* 底部执行栏：仅展开替换时显示 */}
        {showReplace && (
          <div
            className="row-between"
            style={{ paddingTop: 10, borderTop: "1px solid var(--border)", gap: 8 }}
          >
            <span className="muted" style={{ fontSize: 12 }}>
              {noEffectiveChange && find
                ? "查找与替换内容相同"
                : includedMatches > 0
                  ? `已选 ${includedFiles.length} 章 · ${includedMatches} 处`
                  : "等待输入或勾选命中章节"}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!preview || includedMatches === 0 || executing || noEffectiveChange}
              onClick={handleExecute}
            >
              {executing ? "正在替换…" : `全部替换${includedMatches > 0 ? ` (${includedMatches})` : ""}`}
            </button>
          </div>
        )}
      </div>

      {/* 右栏：纯查找高亮 / 替换效果预览 */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12, minHeight: 0, overflow: "hidden" }}>
        <div className="row-between" style={{ paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
          <div className="row" style={{ gap: 8, minWidth: 0 }}>
            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {activeFile ? activeFile.file_name : showReplace ? "替换效果预览" : "匹配内容预览"}
            </strong>
            {activeFile && (
              <span className="badge badge-warn" style={{ flexShrink: 0 }}>
                共 {activeFile.match_count} 处
              </span>
            )}
          </div>
          {showReplace && activeFile && excludedPaths.has(activeFile.path) && (
            <span className="badge badge-muted">已取消勾选，本次替换将跳过此文件</span>
          )}
        </div>

        <div className="rpl-preview-list">
          {activeFile ? (
            matchedParagraphs.length > 0 ? (
              matchedParagraphs.map((p, idx) => (
                <div key={`${p.lineNo}-${idx}`} className="rpl-para-card">
                  <div className="rpl-para-meta">第 {p.lineNo} 行</div>
                  <div className="rpl-para-text">
                    {renderParagraphText(p.oldText, p.newText)}
                  </div>
                </div>
              ))
            ) : (
              <div className="muted" style={{ padding: 28, textAlign: "center", fontSize: 13 }}>
                {showReplace ? "替换前后正文无实际变化" : "当前章节无匹配段落"}
              </div>
            )
          ) : (
            <div className="muted" style={{ padding: 36, textAlign: "center", fontSize: 13 }}>
              {find
                ? showReplace
                  ? "点击左侧命中的文件，即可在正文中直观预览每一处替换效果"
                  : "点击左侧命中的文件，即可在正文中高亮查看每一处匹配"
                : "输入要查找的内容后，右侧将以正文阅读样式高亮展示每处匹配"}
            </div>
          )}
        </div>
      </div>
      </div>

      <ConfirmModal
        open={showReplaceConfirm}
        title="确认执行批量替换？"
        description={`将把 ${includedFiles.length} 个文件中的 ${includedMatches} 处「${find}」原地替换为「${replaceWith || "（删除）"}」。`}
        confirmText={executing ? "正在替换…" : "确认替换"}
        busy={executing}
        onConfirm={executeReplaceNow}
        onCancel={() => setShowReplaceConfirm(false)}
      />
    </div>
  );
};
