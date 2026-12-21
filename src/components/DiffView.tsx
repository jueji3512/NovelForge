import React, { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
import type { DiffLine, DiffPreview } from "../types";
import { SegmentedControl } from "./SegmentedControl";

interface Props {
  diff: DiffPreview;
  compact?: boolean;
  defaultOnlyChanges?: boolean;
}

interface DiffHunk {
  id: number;
  startIndex: number;
  endIndex: number;
  additions: number;
  deletions: number;
}

type RenderRow =
  | { kind: "line"; line: DiffLine; index: number; hunkId: number | null }
  | { kind: "collapsed"; count: number; key: string };

export const DiffView: React.FC<Props> = ({ diff, compact, defaultOnlyChanges = false }) => {
  const [onlyChanges, setOnlyChanges] = useState(defaultOnlyChanges);
  const [activeHunk, setActiveHunk] = useState(0);
  const [inputVal, setInputVal] = useState("1");
  const hunkRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // 将连续的 delete / insert 行聚合成可跳转的“改动块”
  const { hunks, lineToHunk } = useMemo(() => {
    const result: DiffHunk[] = [];
    const map = new Map<number, number>();
    let i = 0;
    while (i < diff.lines.length) {
      if (diff.lines[i].tag === "equal") {
        i++;
        continue;
      }
      const start = i;
      let additions = 0;
      let deletions = 0;
      const hunkId = result.length;

      while (i < diff.lines.length && diff.lines[i].tag !== "equal") {
        const l = diff.lines[i];
        map.set(i, hunkId);
        if (l.tag === "insert") additions++;
        if (l.tag === "delete") deletions++;
        i++;
      }

      result.push({
        id: hunkId,
        startIndex: start,
        endIndex: i - 1,
        additions,
        deletions,
      });
    }
    return { hunks: result, lineToHunk: map };
  }, [diff.lines]);

  // 切换章节时重置当前定位索引
  useEffect(() => {
    setActiveHunk(0);
    setInputVal("1");
    hunkRefs.current = {};
  }, [diff.path, diff.lines]);

  const jumpToHunk = (idx: number) => {
    if (hunks.length === 0) return;
    const wrapped = ((idx % hunks.length) + hunks.length) % hunks.length;
    setActiveHunk(wrapped);
    setInputVal(String(wrapped + 1));
    requestAnimationFrame(() => {
      const el = hunkRefs.current[wrapped];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  };

  const commitInputJump = () => {
    const num = parseInt(inputVal, 10);
    if (!Number.isNaN(num) && hunks.length > 0) {
      const clamped = Math.min(hunks.length, Math.max(1, num));
      jumpToHunk(clamped - 1);
    } else {
      setInputVal(String(activeHunk + 1));
    }
  };

  // 构建渲染列表（支持全文对照 / 仅看改动前后保留 2 行上下文）
  const rows: RenderRow[] = useMemo(() => {
    if (!onlyChanges || hunks.length === 0) {
      return diff.lines.map((line, index) => ({
        kind: "line",
        line,
        index,
        hunkId: lineToHunk.get(index) ?? null,
      }));
    }

    const visible = new Set<number>();
    const context = 2;
    for (const h of hunks) {
      const from = Math.max(0, h.startIndex - context);
      const to = Math.min(diff.lines.length - 1, h.endIndex + context);
      for (let idx = from; idx <= to; idx++) {
        visible.add(idx);
      }
    }

    const out: RenderRow[] = [];
    let hiddenRun = 0;
    for (let idx = 0; idx < diff.lines.length; idx++) {
      if (visible.has(idx)) {
        if (hiddenRun > 0) {
          out.push({ kind: "collapsed", count: hiddenRun, key: `col-${idx}` });
          hiddenRun = 0;
        }
        out.push({
          kind: "line",
          line: diff.lines[idx],
          index: idx,
          hunkId: lineToHunk.get(idx) ?? null,
        });
      } else {
        hiddenRun++;
      }
    }
    if (hiddenRun > 0) {
      out.push({ kind: "collapsed", count: hiddenRun, key: "col-end" });
    }
    return out;
  }, [diff.lines, hunks, lineToHunk, onlyChanges]);

  const hasLineChanges = diff.additions > 0 || diff.deletions > 0 || hunks.length > 0;

  if (!diff.changed || !hasLineChanges) {
    const sampled = diff.sampled_lines ?? null;
    const title = !diff.changed
      ? "内容已符合当前预设"
      : sampled !== null
        ? `前 ${sampled} 行无正文改动`
        : "全文无正文行级改动";
    const subtitle = !diff.changed
      ? "无需任何排版、换行符或编码改动。"
      : sampled !== null
        ? `大文件预览仅采样比对前 ${sampled} 行，差异可能位于更靠后的章节，或仅涉及换行符/编码规范。`
        : "已完整比对全文，正文文字与排版保持不变，仅需统一换行符或文件编码规范。";
    return (
      <div className={`diff-empty-state${compact ? " compact" : ""}`}>
        <div className="diff-empty-icon">
          <CheckCircle2 size={22} />
        </div>
        <div className="diff-empty-title">{title}</div>
        <div className="diff-empty-sub">{subtitle}</div>
      </div>
    );
  }

  return (
    <div className={`diff-root ${compact ? "compact" : ""}`}>
      {/* 顶部固定导航栏：精简行内统计 + 模式切换 + 差异跳转器 */}
      <div className="diff-nav-bar">
        <div className="diff-stat-strip">
          <span className="diff-stat-add">+{diff.additions}</span>
          <span className="diff-stat-del">-{diff.deletions}</span>
          {diff.sampled_lines != null ? (
            <span className="diff-stat-hint">· 采样前 {diff.sampled_lines} 行</span>
          ) : diff.truncated ? (
            <span className="diff-stat-hint">· 预览前 {diff.lines.length} 行</span>
          ) : null}
        </div>

        <div className="diff-nav-controls">
          {!compact && (
            <SegmentedControl
              size="sm"
              value={onlyChanges ? "changes" : "all"}
              onChange={(val) => setOnlyChanges(val === "changes")}
              options={[
                { value: "all", label: "全文对照" },
                { value: "changes", label: "仅看改动" },
              ]}
            />
          )}

          {hunks.length > 0 && (
            <div className="diff-pager">
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => jumpToHunk(activeHunk - 1)}
                style={{ padding: "3px 6px" }}
              >
                <ChevronUp size={14} />
              </button>
              <div className="diff-pager-jump">
                <input
                  type="text"
                  inputMode="numeric"
                  className="diff-pager-input"
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value.replace(/[^\d]/g, ""))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      commitInputJump();
                      (e.target as HTMLInputElement).blur();
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      jumpToHunk(activeHunk - 1);
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      jumpToHunk(activeHunk + 1);
                    }
                  }}
                  onBlur={commitInputJump}
                  aria-label="跳转到第几处改动"
                />
                <span className="diff-pager-total">/ {hunks.length}</span>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => jumpToHunk(activeHunk + 1)}
                style={{ padding: "3px 6px" }}
              >
                <ChevronDown size={14} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 唯一滚动容器 */}
      <div className="diff-box" style={compact ? { maxHeight: 260 } : undefined}>
        {rows.map((row) => {
          if (row.kind === "collapsed") {
            return (
              <button
                key={row.key}
                type="button"
                className="diff-collapsed-row"
                onClick={() => setOnlyChanges(false)}
              >
                ··· 已折叠 {row.count} 行相同内容（点击展开全文）···
              </button>
            );
          }

          const { line, index, hunkId } = row;
          const isHunkStart = hunkId !== null && hunks[hunkId]?.startIndex === index;
          const isActiveHunk = hunkId !== null && hunkId === activeHunk;

          return (
            <div
              key={index}
              ref={
                isHunkStart && hunkId !== null
                  ? (el) => {
                      hunkRefs.current[hunkId] = el;
                    }
                  : undefined
              }
              className={`diff-line ${line.tag} ${isActiveHunk ? "hunk-active" : ""}`}
              onClick={
                hunkId !== null
                  ? () => {
                      setActiveHunk(hunkId);
                      setInputVal(String(hunkId + 1));
                    }
                  : undefined
              }
              style={hunkId !== null ? { cursor: "pointer" } : undefined}
            >
              <span className="diff-ln">{line.old_line ?? ""}</span>
              <span className="diff-ln">{line.new_line ?? ""}</span>
              <span style={{ width: 16, flexShrink: 0, userSelect: "none" }}>
                {line.tag === "insert" ? "+" : line.tag === "delete" ? "-" : " "}
              </span>
              <span>{line.content || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
