import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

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
  fullWidth?: boolean;
}

export function ModernSelect<T extends string>({
  prefix,
  value,
  options,
  onChange,
  title,
  minWidth = 148,
  fullWidth = false,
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

  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <div
      className="mselect"
      ref={wrapRef}
      style={fullWidth ? { width: "100%", minWidth: 0 } : { minWidth }}
      title={title}
    >
      <button
        type="button"
        className={`mselect-trigger ${open ? "open" : ""}`}
        style={fullWidth ? { width: "100%" } : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mselect-label">
          {prefix && <span className="mselect-prefix">{prefix}</span>}
          <span>{current?.label ?? value}</span>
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
        <div className="mselect-menu">
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`mselect-item ${active ? "active" : ""}`}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                <div style={{ textAlign: "left" }}>
                  <div>{opt.label}</div>
                  {opt.hint && <div className="mselect-hint">{opt.hint}</div>}
                </div>
                {active && <Check size={14} style={{ flexShrink: 0, color: "var(--accent)" }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
