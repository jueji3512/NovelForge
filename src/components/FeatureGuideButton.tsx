import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { HelpCircle, X } from "lucide-react";

export interface FeatureGuideHighlight {
  title: string;
  desc: string;
}

export interface FeatureGuideRow {
  name: string;
  scope?: string;
  desc: string;
}

export interface FeatureGuideSection {
  title: string;
  rows: FeatureGuideRow[];
}

export interface FeatureGuideConfig {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  lead: string;
  highlights?: FeatureGuideHighlight[];
  sections: FeatureGuideSection[];
  note?: {
    label: string;
    text: string;
  };
}

interface Props {
  guide: FeatureGuideConfig;
  className?: string;
}

/**
 * 通用功能说明入口按钮与弹窗：
 * - 页面上仅展示一枚极简圆形问号图标
 * - 点击后通过 Portal 挂载至 document.body，支持窗口任意缩放时固定头尾、正文平滑滚动
 */
export const FeatureGuideButton: React.FC<Props> = ({ guide, className }) => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        className={`feature-help-icon${className ? ` ${className}` : ""}`}
        onClick={() => setOpen(true)}
        aria-label={`${guide.title}功能与规则说明`}
        title="功能与规则说明"
      >
        <HelpCircle size={15} />
      </button>

      {open &&
        createPortal(
          <div
            className="modal-backdrop"
            style={{ zIndex: 130 }}
            onClick={() => setOpen(false)}
          >
            <div
              className="modal feature-guide-modal"
              role="dialog"
              aria-modal="true"
              aria-label={`${guide.title}功能说明`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="feature-guide-head">
                <div className="row" style={{ gap: 10, alignItems: "center", minWidth: 0 }}>
                  <span className="feature-guide-badge" aria-hidden="true">
                    {guide.icon}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div className="feature-guide-title">{guide.title}</div>
                    {guide.subtitle && (
                      <div className="feature-guide-sub">{guide.subtitle}</div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="feature-guide-close"
                  onClick={() => setOpen(false)}
                  aria-label="关闭说明"
                >
                  <X size={15} />
                </button>
              </div>

              <div className="feature-guide-body">
                <p className="feature-guide-lead">{guide.lead}</p>

                {guide.highlights && guide.highlights.length > 0 && (
                  <div className="feature-guide-highlights">
                    {guide.highlights.map((hl, idx) => (
                      <div key={idx} className="feature-guide-hl">
                        <strong>{hl.title}</strong>
                        <span>{hl.desc}</span>
                      </div>
                    ))}
                  </div>
                )}

                {guide.sections.map((sec, sIdx) => (
                  <div key={sIdx} className="feature-guide-section">
                    <div className="feature-guide-section-title">{sec.title}</div>
                    <div className="feature-guide-table">
                      {sec.rows.map((row, rIdx) => (
                        <div key={rIdx} className="feature-guide-row">
                          <div className="feature-guide-key">
                            <span>{row.name}</span>
                            {row.scope && <small>{row.scope}</small>}
                          </div>
                          <div className="feature-guide-val">{row.desc}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}

                {guide.note && (
                  <div className="feature-guide-note">
                    <strong>{guide.note.label}：</strong>
                    {guide.note.text}
                  </div>
                )}
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setOpen(false)}
                >
                  我知道了
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
