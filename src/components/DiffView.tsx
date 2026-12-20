import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { DiffLine, DiffPreview } from "../types";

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

  if (!diff.changed) {
    return (
      <div style={{ padding: "14px", color: "var(--ok)", fontSize: 13 }}>
        ✓ 内容已完全符合当前规则，无需改动。
      </div>
    );
  }

  return (
    <div className={`diff-root ${compact ? "compact" : ""}`}>
      {/* 顶部固定导航栏：统计 + 模式切换 + 可输入跳转的上下差异切换器 */}
      <div className="diff-nav-bar">
        <div className="row" style={{ gap: 6 }}>
          <span className="badge badge-ok">+{diff.additions}</span>
          <span className="badge badge-bad">-{diff.deletions}</span>
          <span className="meta-chip">共 {hunks.length} 处改动</span>
          {diff.truncated && <span className="badge badge-muted">前 {diff.lines.length} 行</span>}
        </div>

        <div className="row" style={{ gap: 6 }}>
          {!compact && (
            <div className="segmented">
              <button
                type="button"
                className={`seg-btn ${!onlyChanges ? "active" : ""}`}
                onClick={() => setOnlyChanges(false)}
              >
                全文对照
              </button>
              <button
                type="button"
                className={`seg-btn ${onlyChanges ? "active" : ""}`}
                onClick={() => setOnlyChanges(true)}
              >
                仅看改动
              </button>
            </div>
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
