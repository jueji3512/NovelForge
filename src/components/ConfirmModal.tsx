import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Info } from "lucide-react";

export interface ConfirmModalSection {
  tone: "info" | "warn" | "danger";
  title?: string;
  items: string[];
}

interface Props {
  open: boolean;
  title: string;
  description: string;
  items?: string[];
  sections?: ConfirmModalSection[];
  confirmText?: string;
  cancelText?: string;
  variant?: "info" | "warn" | "danger";
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function getSectionStyle(tone: "info" | "warn" | "danger"): React.CSSProperties {
  if (tone === "danger") {
    return {
      background: "var(--bad-bg)",
      border: "1px solid color-mix(in srgb, var(--bad) 30%, transparent)",
    };
  }
  if (tone === "warn") {
    return {
      background: "var(--warn-bg)",
      border: "1px solid color-mix(in srgb, var(--warn) 30%, transparent)",
    };
  }
  return {
    background: "var(--info-bg)",
    border: "1px solid color-mix(in srgb, var(--info) 28%, transparent)",
  };
}

export const ConfirmModal: React.FC<Props> = ({
  open,
  title,
  description,
  items,
  sections,
  confirmText = "确认",
  cancelText = "取消",
  variant,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const effectiveVariant = variant ?? (danger ? "danger" : "info");

  const resolvedSections: ConfirmModalSection[] =
    sections && sections.length > 0
      ? sections.filter((s) => s.items.length > 0)
      : items && items.length > 0
        ? [{ tone: effectiveVariant, items }]
        : [];

  const hasListBody = resolvedSections.length > 0;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return createPortal(
    <div
      className="modal-backdrop"
      style={{ zIndex: 120 }}
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="modal confirm-modal"
        style={{ width: hasListBody ? 480 : 420, maxWidth: "92vw" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row confirm-modal-head" style={{ gap: 9 }}>
          {effectiveVariant === "danger" ? (
            <AlertTriangle size={18} style={{ color: "var(--bad)", flexShrink: 0 }} />
          ) : effectiveVariant === "warn" ? (
            <AlertTriangle size={18} style={{ color: "var(--warn)", flexShrink: 0 }} />
          ) : (
            <Info size={18} style={{ color: "var(--info)", flexShrink: 0 }} />
          )}
          <strong style={{ fontSize: 15, color: "var(--ink)" }}>{title}</strong>
        </div>

        <div className="confirm-modal-body">
          <p
            style={{
              margin: hasListBody ? "0 0 12px" : "0",
              fontSize: 13,
              lineHeight: 1.6,
              color: "var(--muted)",
              whiteSpace: "pre-line",
            }}
          >
            {description}
          </p>

          {hasListBody && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {resolvedSections.map((sec, sIdx) => (
              <div
                key={sIdx}
                style={{
                  borderRadius: 10,
                  padding: "10px 14px",
                  ...getSectionStyle(sec.tone),
                }}
              >
                {sec.title && (
                  <div
                    className="row"
                    style={{
                      gap: 6,
                      marginBottom: 6,
                      fontSize: 12,
                      fontWeight: 600,
                      color:
                        sec.tone === "danger"
                          ? "var(--bad)"
                          : sec.tone === "warn"
                            ? "var(--warn)"
                            : "var(--info)",
                    }}
                  >
                    {sec.tone === "info" ? (
                      <Info size={13} style={{ flexShrink: 0 }} />
                    ) : (
                      <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                    )}
                    <span>{sec.title}</span>
                  </div>
                )}
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: 16,
                    color: "var(--ink)",
                    fontSize: 12.5,
                    lineHeight: 1.65,
                  }}
                >
                  {sec.items.map((msg, i) => (
                    <li key={i}>{msg}</li>
                  ))}
                </ul>
              </div>
            ))}
            </div>
          )}
        </div>

        <div className="row confirm-modal-foot" style={{ justifyContent: "flex-end", gap: 10 }}>
          {effectiveVariant === "warn" ? (
            <>
              <button type="button" className="btn" disabled={busy} onClick={onConfirm}>
                {confirmText}
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={onCancel}>
                {cancelText}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn" disabled={busy} onClick={onCancel}>
                {cancelText}
              </button>
              <button
                type="button"
                className={`btn ${effectiveVariant === "danger" ? "btn-danger" : "btn-primary"}`}
                disabled={busy}
                onClick={onConfirm}
              >
                {confirmText}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
