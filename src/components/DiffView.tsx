import React, { useEffect, useRef } from "react";
import { CheckCircle2 } from "lucide-react";
import type { DiffPreviewPage } from "../types";
import { Pagination } from "./Pagination";

interface Props {
  diff: DiffPreviewPage;
  onPageChange: (page: number) => void;
  loading?: boolean;
  compact?: boolean;
}

export const DiffView: React.FC<Props> = ({ diff, onPageChange, loading = false, compact }) => {
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (boxRef.current) {
      boxRef.current.scrollTop = 0;
    }
  }, [diff.path, diff.page]);

  if (!diff.changed || diff.total_hunks === 0) {
    const title = !diff.changed ? "内容已符合当前预设" : "全文无正文行级改动";
    const subtitle = !diff.changed
      ? "无需任何排版、换行符或编码改动。"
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
      {/* 顶部精简全量统计栏 */}
      <div className="diff-nav-bar">
        <div className="diff-stat-strip">
          <span className="diff-stat-add">+{diff.total_additions.toLocaleString()}</span>
          <span className="diff-stat-del">-{diff.total_deletions.toLocaleString()}</span>
          <span className="diff-stat-hint">· 全文共 {diff.total_hunks.toLocaleString()} 处改动</span>
        </div>
      </div>

      {/* 唯一滚动容器：仅展示当前页的差异改动块（每块带前后 2 行上下文） */}
      <div ref={boxRef} className="diff-box" style={compact ? { maxHeight: 260 } : undefined}>
        {diff.hunks.map((hunk, idx) => {
          const prev = idx > 0 ? diff.hunks[idx - 1] : null;
          const skippedBefore = prev
            ? Math.max(0, hunk.old_start - prev.old_end - 1)
            : diff.page === 1 && hunk.old_start > 1
              ? hunk.old_start - 1
              : 0;

          return (
            <React.Fragment key={hunk.index}>
              {skippedBefore > 0 && (
                <div className="diff-collapsed-row is-static">
                  ··· {prev ? `跳过 ${skippedBefore.toLocaleString()} 行相同内容` : `前 ${skippedBefore.toLocaleString()} 行无改动`} ···
                </div>
              )}
              {hunk.lines.map((line, lIdx) => (
                <div key={`${hunk.index}-${lIdx}`} className={`diff-line ${line.tag}`}>
                  <span className="diff-ln">{line.old_line ?? ""}</span>
                  <span className="diff-ln">{line.new_line ?? ""}</span>
                  <span style={{ width: 16, flexShrink: 0, userSelect: "none" }}>
                    {line.tag === "insert" ? "+" : line.tag === "delete" ? "-" : " "}
                  </span>
                  <span>{line.content || " "}</span>
                </div>
              ))}
            </React.Fragment>
          );
        })}
      </div>

      {diff.total_pages > 1 && (
        <Pagination
          page={diff.page}
          totalPages={diff.total_pages}
          onChange={onPageChange}
          disabled={loading}
          compact
          summary={`共 ${diff.total_hunks.toLocaleString()} 处`}
        />
      )}
    </div>
  );
};
