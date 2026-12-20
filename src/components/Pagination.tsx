import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, MoreHorizontal } from "lucide-react";

export interface PaginationProps {
  /** 当前页（1-indexed） */
  page: number;
  /** 总页数 */
  totalPages: number;
  /** 切页回调 */
  onChange: (page: number) => void;
  /** 左侧摘要信息，如“共 949 章 · 第 1–100 章” */
  summary?: React.ReactNode;
  /** 是否禁用交互（例如加载中） */
  disabled?: boolean;
  /** 是否显示“跳至 X 页”快捷输入，默认总页数 > 5 时自动开启 */
  showQuickJumper?: boolean;
  /** 紧凑模式（用于较窄的预览面板） */
  compact?: boolean;
}

type PageToken = number | "ellipsis-left" | "ellipsis-right";

function buildPageTokens(current: number, total: number, siblingCount: number): PageToken[] {
  const totalSlots = siblingCount * 2 + 5;
  if (total <= totalSlots) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  const leftSibling = Math.max(current - siblingCount, 1);
  const rightSibling = Math.min(current + siblingCount, total);

  const showLeftDots = leftSibling > 2;
  const showRightDots = rightSibling < total - 1;

  if (!showLeftDots && showRightDots) {
    const leftCount = 3 + siblingCount * 2;
    const leftRange = Array.from({ length: leftCount }, (_, i) => i + 1);
    return [...leftRange, "ellipsis-right", total];
  }

  if (showLeftDots && !showRightDots) {
    const rightCount = 3 + siblingCount * 2;
    const start = total - rightCount + 1;
    const rightRange = Array.from({ length: rightCount }, (_, i) => start + i);
    return [1, "ellipsis-left", ...rightRange];
  }

  const middleRange = Array.from(
    { length: rightSibling - leftSibling + 1 },
    (_, i) => leftSibling + i
  );
  return [1, "ellipsis-left", ...middleRange, "ellipsis-right", total];
}

export const Pagination: React.FC<PaginationProps> = ({
  page,
  totalPages,
  onChange,
  summary,
  disabled = false,
  showQuickJumper,
  compact = false,
}) => {
  const safeTotal = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotal);
  const [jumpValue, setJumpValue] = useState("");

  useEffect(() => {
    setJumpValue("");
  }, [safePage, safeTotal]);

  const siblingCount = compact ? 0 : 1;
  const tokens = useMemo(
    () => buildPageTokens(safePage, safeTotal, siblingCount),
    [safePage, safeTotal, siblingCount]
  );

  const shouldShowJumper = showQuickJumper ?? (!compact && safeTotal > 5);

  const go = (target: number) => {
    if (disabled) return;
    const clamped = Math.min(Math.max(1, target), safeTotal);
    if (clamped !== safePage) {
      onChange(clamped);
    }
  };

  const commitJump = () => {
    const raw = jumpValue.trim();
    if (!raw) return;
    const parsed = Number.parseInt(raw, 10);
    setJumpValue("");
    if (Number.isFinite(parsed)) {
      go(parsed);
    }
  };

  return (
    <div className={`ui-pagination-bar${compact ? " is-compact" : ""}`}>
      {summary ? <div className="ui-pagination-summary">{summary}</div> : <div />}

      <nav className="ui-pagination-controls" aria-label="分页导航">
        <button
          type="button"
          className="ui-page-btn ui-page-nav"
          disabled={disabled || safePage <= 1}
          onClick={() => go(safePage - 1)}
          title="上一页"
          aria-label="上一页"
        >
          <ChevronLeft size={14} />
        </button>

        <div className="ui-page-list">
          {tokens.map((token) => {
            if (token === "ellipsis-left") {
              return (
                <button
                  key="ellipsis-left"
                  type="button"
                  className="ui-page-btn ui-page-ellipsis"
                  disabled={disabled}
                  onClick={() => go(safePage - 5)}
                  title="向前 5 页"
                  aria-label="向前 5 页"
                >
                  <MoreHorizontal size={14} className="ui-ellipsis-dots" />
                  <ChevronsLeft size={14} className="ui-ellipsis-arrow" />
                </button>
              );
            }
            if (token === "ellipsis-right") {
              return (
                <button
                  key="ellipsis-right"
                  type="button"
                  className="ui-page-btn ui-page-ellipsis"
                  disabled={disabled}
                  onClick={() => go(safePage + 5)}
                  title="向后 5 页"
                  aria-label="向后 5 页"
                >
                  <MoreHorizontal size={14} className="ui-ellipsis-dots" />
                  <ChevronsRight size={14} className="ui-ellipsis-arrow" />
                </button>
              );
            }
            const isActive = token === safePage;
            return (
              <button
                key={token}
                type="button"
                className={`ui-page-btn ui-page-num${isActive ? " active" : ""}`}
                disabled={disabled}
                onClick={() => go(token)}
                aria-current={isActive ? "page" : undefined}
              >
                {token}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="ui-page-btn ui-page-nav"
          disabled={disabled || safePage >= safeTotal}
          onClick={() => go(safePage + 1)}
          title="下一页"
          aria-label="下一页"
        >
          <ChevronRight size={14} />
        </button>

        {shouldShowJumper && (
          <form
            className="ui-page-jumper"
            onSubmit={(e) => {
              e.preventDefault();
              commitJump();
            }}
          >
            <span className="ui-page-jumper-label">跳至</span>
            <input
              type="text"
              inputMode="numeric"
              className="ui-page-jumper-input"
              placeholder={String(safePage)}
              value={jumpValue}
              disabled={disabled}
              onChange={(e) => setJumpValue(e.target.value.replace(/[^\d]/g, ""))}
              onBlur={commitJump}
              aria-label="输入页码后回车跳转"
              title="输入页码后回车跳转"
            />
            <span className="ui-page-jumper-label">页</span>
          </form>
        )}
      </nav>
    </div>
  );
};
