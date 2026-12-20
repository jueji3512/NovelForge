import React, { useEffect, useMemo, useState } from "react";
import { AlertCircle } from "lucide-react";
import { api } from "../api";
import type { FormatOptions, RenamePlanItem, ScanMode } from "../types";
import { ModernSelect } from "./ModernSelect";
import { ModernTooltip } from "./ModernTooltip";

interface Props {
  paths: string[];
  mode: ScanMode;
  options: FormatOptions;
  onClose: () => void;
  onApplied: (msg: string) => void;
}

export const RenameModal: React.FC<Props> = ({ paths, mode, options, onClose, onApplied }) => {
  const [sep, setSep] = useState<string>(options.heading_separator ?? "keep");
  const [pad, setPad] = useState<number>(options.pad_chapter_digits || 0);
  const [syncFilename, setSyncFilename] = useState(true);
  const [plans, setPlans] = useState<RenamePlanItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveOpts: FormatOptions = {
    ...options,
    heading_separator: sep === "keep" ? null : sep,
    pad_chapter_digits: pad,
  };

  useEffect(() => {
    setLoading(true);
    api
      .previewRename(paths, mode, effectiveOpts, syncFilename)
      .then((res) => {
        setPlans(res);
        setLoading(false);
      })
      .catch((e) => {
        setError(String(e));
        setLoading(false);
      });
  }, [paths, mode, sep, pad, syncFilename]);

  const conflicts = plans.filter((p) => p.conflict);
  const unrecognized = plans.filter((p) => p.unrecognized);
  const changed = plans.filter((p) => !p.unrecognized && (p.heading_changed || p.filename_changed));

  // 汇总清晰的同名冲突提示（按目标文件名去重分组）
  const conflictSummaries = useMemo(() => {
    const byTarget = new Map<string, RenamePlanItem[]>();
    const others: string[] = [];
    for (const p of conflicts) {
      if (p.conflict?.includes("批量改名后都会变成")) {
        const key = p.target.toLowerCase();
        const list = byTarget.get(key) ?? [];
        list.push(p);
        byTarget.set(key, list);
      } else if (p.conflict) {
        others.push(`「${p.old_name}」：${p.conflict}`);
      }
    }
    const msgs: string[] = [];
    for (const group of byTarget.values()) {
      const names = group.map((g) => `「${g.old_name}」`).join("、");
      msgs.push(`${names} 批量修改后都会变成「${group[0].new_name}」，将产生同名文件，请先确认或取消勾选冲突文件`);
    }
    msgs.push(...others);
    return msgs;
  }, [conflicts]);

  const handleApply = async () => {
    setApplying(true);
    setError(null);
    try {
      const res = await api.applyRename(paths, mode, effectiveOpts, syncFilename);
      onApplied(`批量章名修改完成：已更新 ${res.changed_count} 个文件`);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: "min(920px, 94vw)" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <strong>批量修改章名与同步重命名</strong>
          <button className="btn btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="modal-body">
          <div className="row" style={{ marginBottom: 12, gap: 10 }}>
            <ModernSelect
              prefix="分隔符"
              value={sep}
              onChange={setSep}
              minWidth={190}
              options={[
                { value: "keep", label: "保持原分隔符不变", hint: "保留空格、中点、冒号等原有分隔符" },
                { value: "·", label: "中点 ·（第1章·标题）" },
                { value: " ", label: "空格（第1章 标题）" },
                { value: "：", label: "中文冒号（第1章：标题）" },
              ]}
            />
            <ModernSelect
              prefix="章号补零"
              value={String(pad)}
              onChange={(v) => setPad(Number(v))}
              minWidth={168}
              options={[
                { value: "0", label: "不补零（第1章）" },
                { value: "2", label: "2位（第01章）" },
                { value: "3", label: "3位（第001章）" },
                { value: "4", label: "4位（第0001章）" },
              ]}
            />
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={syncFilename}
                onChange={(e) => setSyncFilename(e.target.checked)}
              />
              同步重命名源文件（保留原扩展名）
            </label>
          </div>

          {error && <div className="alert-banner alert-banner-bad" style={{ marginBottom: 10 }}>{error}</div>}
          {conflictSummaries.length > 0 && (
            <div
              className="alert-banner alert-banner-bad"
              style={{ marginBottom: 12, flexDirection: "column", alignItems: "flex-start", gap: 5 }}
            >
              <div className="row" style={{ gap: 6, fontWeight: 650 }}>
                <AlertCircle size={14} />
                <span>检测到同名文件或异常冲突，已阻止直接应用：</span>
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.55 }}>
                {conflictSummaries.map((msg, idx) => (
                  <li key={idx}>{msg}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="row" style={{ marginBottom: 10 }}>
            <span className="badge badge-muted">共 {plans.length} 个文件</span>
            <span className="badge badge-ok">将变更 {changed.length} 个</span>
            {unrecognized.length > 0 && (
              <span className="badge badge-warn">未识别 {unrecognized.length} 个（将自动跳过）</span>
            )}
            {conflicts.length > 0 && <span className="badge badge-bad">存在 {conflicts.length} 处冲突</span>}
          </div>

          <div className="table-box" style={{ maxHeight: "48vh" }}>
            <table style={{ tableLayout: "fixed" }}>
              <thead>
                <tr>
                  <th style={{ width: "30%" }}>原文件名</th>
                  <th style={{ width: "30%" }}>新文件名</th>
                  <th style={{ width: "28%" }}>规范后章名</th>
                  <th style={{ width: 96, textAlign: "right" }}>状态</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={4} style={{ color: "var(--muted)", textAlign: "center", padding: 24 }}>
                      计算预览中…
                    </td>
                  </tr>
                ) : (
                  plans.map((p) => (
                    <tr key={p.source}>
                      <td className="ellipsis-cell" title={p.old_name} style={{ color: "var(--muted)" }}>
                        {p.old_name}
                      </td>
                      <td
                        className="ellipsis-cell"
                        title={p.new_name}
                        style={{
                          fontWeight: p.filename_changed ? 600 : 400,
                          color: p.conflict ? "var(--bad)" : undefined,
                        }}
                      >
                        {p.new_name}
                      </td>
                      <td className="ellipsis-cell" title={p.new_heading}>
                        {p.new_heading}
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        {p.conflict ? (
                          <ModernTooltip
                            placement="bottom-right"
                            variant="danger"
                            width={300}
                            content={
                              <div className="issue-tooltip-body">
                                <div className="issue-tooltip-title">
                                  <AlertCircle size={13} />
                                  <span>名称冲突</span>
                                </div>
                                <div style={{ fontSize: 12, lineHeight: 1.5 }}>{p.conflict}</div>
                              </div>
                            }
                          >
                            <span className="badge badge-bad issue-pill-trigger">
                              <span className="badge-dot" />
                              名称冲突
                            </span>
                          </ModernTooltip>
                        ) : p.unrecognized ? (
                          <span className="badge badge-muted">
                            未识别·跳过
                          </span>
                        ) : p.heading_changed || p.filename_changed ? (
                          <span className="badge badge-warn">
                            <span className="badge-dot" />
                            将更新
                          </span>
                        ) : (
                          <span className="badge badge-muted">无变化</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={loading || applying || conflicts.length > 0 || changed.length === 0}
            onClick={handleApply}
          >
            {applying ? "执行中…" : `确认应用（${changed.length} 个文件）`}
          </button>
        </div>
      </div>
    </div>
  );
};
