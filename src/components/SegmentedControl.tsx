import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
  title?: string;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  size?: "sm" | "md";
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
}

interface ThumbRect {
  left: number;
  width: number;
  ready: boolean;
}

/**
 * 通用分段胶囊选择器（Segmented Control）：
 * 内置平滑滑动指示滑块，自适应不同文字宽度、动态数字徽章与窗口缩放。
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  size = "md",
  className = "",
  style,
  ariaLabel,
}: SegmentedControlProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const [thumb, setThumb] = useState<ThumbRect>({ left: 0, width: 0, ready: false });
  const [animated, setAnimated] = useState(false);

  const measure = useCallback(() => {
    const activeBtn = btnRefs.current.get(value);
    if (!activeBtn) return;
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    if (width <= 0) return;
    setThumb((prev) =>
      prev.ready && prev.left === left && prev.width === width
        ? prev
        : { left, width, ready: true }
    );
  }, [value]);

  // 初次测量后下一帧再开启滑动过渡，避免首帧从最左侧飞入
  useLayoutEffect(() => {
    measure();
  }, [measure, options]);

  useEffect(() => {
    if (!thumb.ready || animated) return;
    const raf = window.requestAnimationFrame(() => setAnimated(true));
    return () => window.cancelAnimationFrame(raf);
  }, [thumb.ready, animated]);

  // 监听容器及按钮尺寸变化（如动态数字变化、窗口缩放、字体加载）
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(root);
    btnRefs.current.forEach((btn) => ro.observe(btn));
    return () => ro.disconnect();
  }, [measure, options.length]);

  return (
    <div
      ref={rootRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`segmented ${size === "sm" ? "segmented-sm" : ""} ${className}`.trim()}
      style={style}
    >
      <span
        className={`seg-thumb ${animated ? "is-animated" : ""}`}
        aria-hidden="true"
        style={{
          transform: `translateX(${thumb.left}px)`,
          width: `${thumb.width}px`,
          opacity: thumb.ready ? 1 : 0,
        }}
      />
      {options.map((opt) => {
        const isActive = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              if (el) btnRefs.current.set(opt.value, el);
              else btnRefs.current.delete(opt.value);
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            disabled={opt.disabled}
            title={opt.title}
            className={`seg-btn ${isActive ? "active" : ""}`}
            onClick={() => {
              if (!opt.disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
          >
            <span className="seg-btn-inner">
              <span className="seg-btn-sizer" aria-hidden="true">
                {opt.label}
              </span>
              <span className="seg-btn-label">{opt.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
