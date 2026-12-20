import React from "react";

interface Props {
  lines?: number;
  label?: string;
  showGutter?: boolean;
  className?: string;
}

const WIDTH_PATTERN = [68, 92, 84, 56, 95, 78, 88, 42, 91, 74, 86, 62];

export const PreviewSkeleton: React.FC<Props> = ({
  lines = 10,
  label,
  showGutter = true,
  className = "",
}) => {
  return (
    <div className={`nf-skeleton-wrap ${className}`.trim()} role="status" aria-live="polite">
      {label && <div className="nf-skeleton-label">{label}</div>}
      <div className="nf-skeleton-list" aria-hidden="true">
        {Array.from({ length: lines }).map((_, idx) => {
          const w = WIDTH_PATTERN[idx % WIDTH_PATTERN.length];
          return (
            <div key={idx} className="nf-skeleton-row">
              {showGutter && <span className="nf-skeleton-gutter" />}
              <span className="nf-skeleton-bar" style={{ width: `${w}%` }} />
            </div>
          );
        })}
      </div>
    </div>
  );
};
