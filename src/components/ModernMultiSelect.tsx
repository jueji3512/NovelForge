import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface MultiSelectOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
}

interface Props<T extends string = string> {
  prefix?: string;
  selected: T[];
  options: MultiSelectOption<T>[];
  onChange: (next: T[]) => void;
  allLabel?: string;
  totalCount?: number;
  title?: string;
  minWidth?: number;
}

export function ModernMultiSelect<T extends string = string>({
  prefix,
  selected,
  options,
  onChange,
  allLabel = "全部",
  totalCount,
  title,
  minWidth = 200,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const hasFilter = selected.length > 0 && selected.length < options.length;

  const summaryText = useMemo(() => {
    if (selected.length === 0 || (options.length > 0 && selected.length === options.length)) {
      return totalCount !== undefined ? `${allLabel} (${totalCount})` : allLabel;
    }
    const matchedOpts = options.filter((o) => selectedSet.has(o.value));
    if (matchedOpts.length === 1) {
      const only = matchedOpts[0];
      return only.count !== undefined ? `${only.label} (${only.count})` : only.label;
    }
    const sum = matchedOpts.reduce((acc, o) => acc + (o.count ?? 0), 0);
    const hasCount = matchedOpts.some((o) => o.count !== undefined);
    return hasCount
      ? `已选 ${matchedOpts.length} 项 (${sum})`
      : `已选 ${matchedOpts.length} 项`;
  }, [selected, selectedSet, options, allLabel, totalCount]);

  const tooltipText = useMemo(() => {
    if (selected.length === 0) return title;
    const names = options
      .filter((o) => selectedSet.has(o.value))
      .map((o) => (o.count !== undefined ? `${o.label} (${o.count})` : o.label))
      .join("、");
    return names ? `当前筛选：${names}` : title;
  }, [selected, selectedSet, options, title]);

  const toggleValue = (val: T) => {
    if (selectedSet.has(val)) {
      onChange(selected.filter((v) => v !== val));
    } else {
      const next = [...selected, val];
      // 若手动勾满了所有项，自动归回“全部（不限）”状态更清爽
      if (options.length > 0 && next.length === options.length) {
        onChange([]);
      } else {
        onChange(next);
      }
    }
  };

  return (
    <div
      className="mselect"
      ref={wrapRef}
      style={{ minWidth }}
      title={tooltipText}
    >
      <button
        type="button"
        className={`mselect-trigger${open ? " open" : ""}${hasFilter ? " has-filter" : ""}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mselect-label" style={{ overflow: "hidden" }}>
          {prefix && <span className="mselect-prefix">{prefix}</span>}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{summaryText}</span>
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

      {open && (
        <div className="mselect-menu mselect-multi-menu">
          <div className="mselect-multi-header">
            <span>
              {selected.length === 0
                ? `显示全部（${options.length} 类）`
                : `已选 ${selected.length} / ${options.length} 类`}
            </span>
            <button
              type="button"
              className="mselect-multi-reset"
              disabled={selected.length === 0}
              onClick={() => onChange([])}
            >
              显示全部
            </button>
          </div>

          <div className="mselect-multi-list">
            {options.map((opt) => {
              const checked = selectedSet.has(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  className={`mselect-item mselect-multi-item${checked ? " active" : ""}`}
                  onClick={() => toggleValue(opt.value)}
                >
                  <span className="mselect-multi-left">
                    <span className={`mselect-check${checked ? " checked" : ""}`}>
                      {checked && <Check size={11} strokeWidth={2.8} />}
                    </span>
                    <span className="mselect-multi-text">{opt.label}</span>
                  </span>
                  {opt.count !== undefined && (
                    <span className="mselect-count">{opt.count}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
