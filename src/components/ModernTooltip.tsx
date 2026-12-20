import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type TooltipVariant = "default" | "danger" | "warn" | "info";
export type TooltipPlacement = "bottom" | "bottom-left" | "bottom-right" | "top";

interface Props {
  content: React.ReactNode;
  placement?: TooltipPlacement;
  variant?: TooltipVariant;
  width?: number;
  children: React.ReactNode;
}

const GAP = 8;
const VIEWPORT_MARGIN = 10;

function getAppZoom(): number {
  const raw = parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--app-zoom")
  );
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

export const ModernTooltip: React.FC<Props> = ({
  content,
  placement = "bottom",
  variant = "default",
  width = 270,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const bubbleEl = bubbleRef.current;
    if (!triggerEl || !bubbleEl) return;

    const zoom = getAppZoom();
    const tRect = triggerEl.getBoundingClientRect();
    const bRect = bubbleEl.getBoundingClientRect();

    const tLeft = tRect.left / zoom;
    const tRight = tRect.right / zoom;
    const tTop = tRect.top / zoom;
    const tBottom = tRect.bottom / zoom;
    const bW = bRect.width / zoom;
    const bH = bRect.height / zoom;
    const vw = window.innerWidth / zoom;
    const vh = window.innerHeight / zoom;

    let left: number;
    if (placement === "bottom-left") {
      left = tLeft;
    } else if (placement === "bottom-right") {
      left = tRight - bW;
    } else {
      left = (tLeft + tRight) / 2 - bW / 2;
    }
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - bW - VIEWPORT_MARGIN));

    let top: number;
    if (placement === "top") {
      if (tTop - GAP - bH >= VIEWPORT_MARGIN) {
        top = tTop - GAP - bH;
      } else if (tBottom + GAP + bH <= vh - VIEWPORT_MARGIN) {
        top = tBottom + GAP;
      } else {
        top = Math.max(VIEWPORT_MARGIN, Math.min(tTop - GAP - bH, vh - bH - VIEWPORT_MARGIN));
      }
    } else {
      if (tBottom + GAP + bH <= vh - VIEWPORT_MARGIN) {
        top = tBottom + GAP;
      } else if (tTop - GAP - bH >= VIEWPORT_MARGIN) {
        top = tTop - GAP - bH;
      } else {
        const spaceBelow = vh - tBottom;
        const spaceAbove = tTop;
        top =
          spaceAbove > spaceBelow
            ? Math.max(VIEWPORT_MARGIN, tTop - GAP - bH)
            : Math.max(VIEWPORT_MARGIN, Math.min(tBottom + GAP, vh - bH - VIEWPORT_MARGIN));
      }
    }

    setPos({ left, top });
  }, [placement]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePosition();
  }, [open, content, width, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onScroll = () => setOpen(false);
    const onResize = () => updatePosition();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, updatePosition]);

  return (
    <span
      ref={triggerRef}
      className="mtooltip-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open &&
        createPortal(
          <div
            ref={bubbleRef}
            className={`mtooltip-bubble mtooltip-portal variant-${variant}`}
            style={{
              width,
              left: pos ? pos.left : -9999,
              top: pos ? pos.top : -9999,
              visibility: pos ? "visible" : "hidden",
            }}
            role="tooltip"
          >
            {content}
          </div>,
          document.body
        )}
    </span>
  );
};
