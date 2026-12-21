import React from "react";
import { FeatureGuideButton, type FeatureGuideConfig } from "./FeatureGuideButton";

interface Props {
  guide: FeatureGuideConfig;
  title?: string;
  actions?: React.ReactNode;
}

/**
 * 统一功能页顶栏：
 * - 左侧固定锚点：功能图标 + 页面标题 + 极简圆形问号说明按钮
 * - 右侧按需承载本页核心主操作或状态控件
 */
export const PageHeader: React.FC<Props> = ({ guide, title, actions }) => {
  return (
    <header className="page-header">
      <div className="page-header-left">
        <span className="page-header-icon" aria-hidden="true">
          {guide.icon}
        </span>
        <h1 className="page-header-title">{title ?? guide.title}</h1>
        <FeatureGuideButton guide={guide} />
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
};
