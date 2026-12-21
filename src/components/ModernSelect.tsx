import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search, X } from "lucide-react";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

interface Props<T extends string> {
  prefix?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  title?: string;
  minWidth?: number;
  maxWidth?: number | string;
  fullWidth?: boolean;
  align?: "left" | "right";
  /** 显式控制是否显示顶部搜索框；不传则在选项数达到阈值（15 项，约 2 屏）时自动启用 */
  searchable?: boolean;
  searchPlaceholder?: string;
}

const LIST_MAX_HEIGHT = 268;
const AUTO_SEARCH_THRESHOLD = 15;
const VIRTUAL_SCROLL_THRESHOLD = 80;
const OVERSCAN = 5;
const MENU_GAP = 5;
const VIEWPORT_MARGIN = 10;

function getAppZoom(): number {
  const raw = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--app-zoom")
  );
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

export function ModernSelect<T extends string>({
  prefix,
  value,
  options,
  onChange,
  title,
  minWidth = 148,
  maxWidth,
  fullWidth = false,
  align = "left",
  searchable,
  searchPlaceholder = "输入关键词筛选…",
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; minWidth: number } | null>(null);
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const showSearch = searchable ?? options.length >= AUTO_SEARCH_THRESHOLD;
  const hasHints = useMemo(() => options.some((o) => Boolean(o.hint)), [options]);
  const rowHeight = hasHints ? 48 : 34;

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!showSearch || !q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.hint && opt.hint.toLowerCase().includes(q))
    );
  }, [options, query, showSearch]);

  const useVirtual = filteredOptions.length >= VIRTUAL_SCROLL_THRESHOLD;

  const updatePosition = useCallback(() => {
    const wrapEl = wrapRef.current;
    const menuEl = menuRef.current;
    if (!wrapEl || !menuEl) return;

    const zoom = getAppZoom();
    const tRect = wrapEl.getBoundingClientRect();
    const mRect = menuEl.getBoundingClientRect();

    const tLeft = tRect.left / zoom;
    const tRight = tRect.right / zoom;
    const tTop = tRect.top / zoom;
    const tBottom = tRect.bottom / zoom;
    const tW = tRect.width / zoom;
    const mW = mRect.width / zoom;
    const mH = mRect.height / zoom;
    const vw = document.documentElement.clientWidth / zoom;
    const vh = window.innerHeight / zoom;

    let left = align === "right" ? tRight - mW : tLeft;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - mW - VIEWPORT_MARGIN));

    let top: number;
    if (tBottom + MENU_GAP + mH <= vh - VIEWPORT_MARGIN) {
      top = tBottom + MENU_GAP;
    } else if (tTop - MENU_GAP - mH >= VIEWPORT_MARGIN) {
      top = tTop - MENU_GAP - mH;
    } else {
      top = Math.max(VIEWPORT_MARGIN, Math.min(tBottom + MENU_GAP, vh - mH - VIEWPORT_MARGIN));
    }

    setMenuPos({ left, top, minWidth: tW });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    updatePosition();
  }, [open, filteredOptions.length, showSearch, updatePosition]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setScrollTop(0);
      return;
    }
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current &&
        !wrapRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };
    const onResize = () => updatePosition();

    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, updatePosition]);

  // 打开时聚焦搜索框，并滚动定位到当前选中项
  useEffect(() => {
    if (!open) return;
    if (showSearch) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
    const listEl = listRef.current;
    if (!listEl) return;
    const activeIdx = options.findIndex((o) => o.value === value);
    if (activeIdx > 2) {
      const targetTop = Math.max(0, activeIdx * rowHeight - Math.floor(LIST_MAX_HEIGHT / 2) + rowHeight / 2);
      listEl.scrollTop = targetTop;
      setScrollTop(targetTop);
    }
  }, [open, showSearch, options, value, rowHeight]);

  // 搜索词变化时回到顶部
  useEffect(() => {
    if (!open) return;
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
    setScrollTop(0);
  }, [query, open]);

  const current = useMemo(
    () => options.find((o) => o.value === value) ?? options[0],
    [options, value]
  );

  const startIdx = useVirtual ? Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN) : 0;
  const endIdx = useVirtual
    ? Math.min(filteredOptions.length, Math.ceil((scrollTop + LIST_MAX_HEIGHT) / rowHeight) + OVERSCAN)
    : filteredOptions.length;

  const renderOption = (opt: SelectOption<T>, style?: React.CSSProperties) => {
    const active = opt.value === value;
    return (
      <button
        key={opt.value}
        type="button"
        className={`mselect-item ${active ? "active" : ""}`}
        style={style}
        title={opt.label}
        onClick={() => {
          onChange(opt.value);
          setOpen(false);
        }}
      >
        <div className="mselect-item-body">
          <div className="mselect-item-text">{opt.label}</div>
          {opt.hint && <div className="mselect-hint">{opt.hint}</div>}
        </div>
        {active && <Check size={14} style={{ flexShrink: 0, color: "var(--accent)" }} />}
      </button>
    );
  };

  const menuPortal =
    open &&
    createPortal(
      <div
        ref={menuRef}
        className="mselect-menu"
        style={
          menuPos
            ? {
                left: menuPos.left,
                top: menuPos.top,
                minWidth: menuPos.minWidth,
                visibility: "visible",
              }
            : {
                left: -9999,
                top: -9999,
                visibility: "hidden",
              }
        }
      >
        {showSearch && (
          <div className="mselect-search-wrap">
            <Search size={13} className="mselect-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              className="mselect-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
            />
            {query && (
              <button
                type="button"
                className="mselect-search-clear"
                onClick={() => setQuery("")}
                aria-label="清空筛选"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        <div
          ref={listRef}
          className="mselect-list"
          style={{ maxHeight: LIST_MAX_HEIGHT }}
          onScroll={useVirtual ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        >
          {filteredOptions.length === 0 ? (
            <div className="mselect-empty">无匹配选项</div>
          ) : useVirtual ? (
            <div
              className="mselect-virtual-spacer"
              style={{ height: filteredOptions.length * rowHeight }}
            >
              {filteredOptions.slice(startIdx, endIdx).map((opt, offset) => {
                const idx = startIdx + offset;
                return renderOption(opt, {
                  position: "absolute",
                  top: idx * rowHeight,
                  left: 0,
                  right: 0,
                  height: rowHeight - 2,
                });
              })}
            </div>
          ) : (
            filteredOptions.map((opt) => renderOption(opt))
          )}
        </div>
      </div>,
      document.body
    );

  return (
    <div
      className="mselect"
      ref={wrapRef}
      style={
        fullWidth
          ? { width: "100%", minWidth: 0, maxWidth }
          : { minWidth, maxWidth }
      }
      title={title ?? current?.label}
    >
      <button
        type="button"
        className={`mselect-trigger ${open ? "open" : ""}`}
        style={fullWidth ? { width: "100%" } : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mselect-label">
          {prefix && <span className="mselect-prefix">{prefix}</span>}
          <span className="mselect-label-text">{current?.label ?? value}</span>
        </span>
        <ChevronDown
          size={14}
          style={{
            flexShrink: 0,
            opacity: 0.65,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 0.16s ease",
          }}
        />
      </button>

      {menuPortal}
    </div>
  );
}
