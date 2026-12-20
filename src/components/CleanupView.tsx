import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eraser,
  Eye,
  Plus,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  CleanupContextPreview,
  CleanupInlineStrip,
  CleanupOptions,
  CleanupPreview,
  CleanupScope,
  CustomCleanupRule,
} from "../types";
import { ConfirmModal } from "./ConfirmModal";
import { ModernMultiSelect } from "./ModernMultiSelect";
import { ModernSelect } from "./ModernSelect";
import { Pagination } from "./Pagination";
import { PreviewSkeleton } from "./PreviewSkeleton";

interface Props {
  onNotify: (msg: string) => void;
}

interface FlatCleanupHit {
  line_no: number;
  end_line_no?: number;
  chapter_name: string;
  position: string;
  rule_label: string;
  matched_keyword: string;
  text: string;
  inline_fragment?: string;
}

const CUSTOM_RULES_STORAGE_KEY = "novelforge_cleanup_custom_rules_v1";
const TABLE_PAGE_SIZE = 50;
const DEFAULT_CONTEXT_RADIUS = 6;
const CACHE_IDLE_RELEASE_MS = 3 * 60 * 1000;

const SCOPE_OPTIONS: { value: CleanupScope; label: string }[] = [
  { value: "tail_only", label: "仅章末（最后 5 段）" },
  { value: "head_and_tail", label: "章首或章末" },
  { value: "anywhere", label: "整章任意位置" },
];

const SCOPE_SHORT_LABEL: Record<CleanupScope, string> = {
  tail_only: "仅章末",
  head_and_tail: "章首/章末",
  anywhere: "全章",
};


function loadSavedCustomRules(): CustomCleanupRule[] {
  try {
    const raw = localStorage.getItem(CUSTOM_RULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is CustomCleanupRule =>
          r &&
          typeof r.id === "string" &&
          typeof r.pattern === "string" &&
          typeof r.name === "string"
      )
      .map((r) => ({
        ...r,
        exclude: Boolean(r.exclude),
      }));
  } catch {
    return [];
  }
}

function defaultCleanedPath(src: string): string {
  if (/\.txt$/i.test(src)) {
    return src.replace(/\.txt$/i, "_已净化.txt");
  }
  return `${src}_已净化.txt`;
}

function renderHighlightedText(text: string, keyword: string): React.ReactNode {
  if (!keyword || keyword === "分隔线后尾注") return text;
  const idx = text.toLowerCase().indexOf(keyword.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rpl-hit">{text.slice(idx, idx + keyword.length)}</mark>
      {text.slice(idx + keyword.length)}
    </>
  );
}

function renderHitContent(
  text: string,
  keyword: string,
  inlineFragment: string | undefined,
  checked: boolean
): React.ReactNode {
  if (inlineFragment) {
    const pos = text.indexOf(inlineFragment);
    if (pos >= 0) {
      const before = text.slice(0, pos);
      const after = text.slice(pos + inlineFragment.length);
      return (
        <>
          {before}
          <span className={checked ? "cleanup-inline-del" : "rpl-hit"}>
            {inlineFragment}
          </span>
          {after}
        </>
      );
    }
  }
  return renderHighlightedText(text, keyword);
}

export const CleanupView: React.FC<Props> = ({ onNotify }) => {
  const [sourcePath, setSourcePath] = useState("");
  const [outputPath, setOutputPath] = useState("");

  const [siteWatermark, setSiteWatermark] = useState(true);
  const [authorNote, setAuthorNote] = useState(true);
  const [ticketBeg, setTicketBeg] = useState(true);
  const [dividerTail, setDividerTail] = useState(true);
  const [duplicateHeading, setDuplicateHeading] = useState(true);
  const [preambleBeforeFirst, setPreambleBeforeFirst] = useState(false);
  const [limitBlankLines, setLimitBlankLines] = useState(true);
  const [maxBlankLines, setMaxBlankLines] = useState(1);
  const [customRules, setCustomRules] = useState<CustomCleanupRule[]>(loadSavedCustomRules);
  const [configCollapsed, setConfigCollapsed] = useState(false);

  // 新增自定义规则表单（屏蔽规则 / 白名单排除规则）
  const [showAddRule, setShowAddRule] = useState(false);
  const [newRuleExclude, setNewRuleExclude] = useState(false);
  const [newRuleName, setNewRuleName] = useState("");
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleScope, setNewRuleScope] = useState<CleanupScope>("tail_only");
  const [newRuleRegex, setNewRuleRegex] = useState(false);

  // 扫描与勾选状态
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [lastScannedSig, setLastScannedSig] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);

  // 选中的待清理行号（包含命中行与上下文抽屉中手动勾选的相邻行/空行）
  const [selectedLines, setSelectedLines] = useState<Set<number>>(new Set());

  // 表格筛选与分页
  const [searchQuery, setSearchQuery] = useState("");
  const [ruleFilters, setRuleFilters] = useState<string[]>([]);
  const [tablePage, setTablePage] = useState(1);

  // 右侧折叠上下文预览抽屉（默认收起）
  const [previewOpen, setPreviewOpen] = useState(false);
  const [activeHitLineNo, setActiveHitLineNo] = useState<number | null>(null);
  const [contextRadius, setContextRadius] = useState<number>(DEFAULT_CONTEXT_RADIUS);
  const [contextData, setContextData] = useState<CleanupContextPreview | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CUSTOM_RULES_STORAGE_KEY, JSON.stringify(customRules));
    } catch {
      // ignore storage quota errors
    }
  }, [customRules]);

  // 离开广告清理页面（切 tab / 卸载）时，立即释放后端大文件热缓存
  useEffect(() => {
    return () => {
      void api.clearCleanupCache();
    };
  }, []);

  // 停留在页面但超过 3 分钟无扫描/预览交互时，自动释放后端热缓存（下次点预览会自动重读）
  useEffect(() => {
    if (!preview) return;
    const timer = window.setTimeout(() => {
      void api.clearCleanupCache();
    }, CACHE_IDLE_RELEASE_MS);
    return () => window.clearTimeout(timer);
  }, [preview, previewOpen, activeHitLineNo, contextRadius]);

  const buildOptions = (): CleanupOptions => ({
    site_watermark: siteWatermark,
    author_note: authorNote,
    ticket_beg: ticketBeg,
    divider_tail: dividerTail,
    duplicate_heading: duplicateHeading,
    preamble_before_first_chapter: preambleBeforeFirst,
    custom_rules: customRules,
  });

  const makeScanSig = (path: string, opts: CleanupOptions) =>
    JSON.stringify({ path: path.trim(), opts });

  const currentScanSig = useMemo(
    () =>
      makeScanSig(sourcePath, {
        site_watermark: siteWatermark,
        author_note: authorNote,
        ticket_beg: ticketBeg,
        divider_tail: dividerTail,
        duplicate_heading: duplicateHeading,
        preamble_before_first_chapter: preambleBeforeFirst,
        custom_rules: customRules,
      }),
    [
      sourcePath,
      siteWatermark,
      authorNote,
      ticketBeg,
      dividerTail,
      duplicateHeading,
      preambleBeforeFirst,
      customRules,
    ]
  );

  // 抽屉打开或切换命中行 / 展开行数时按需加载上下文（后端走热缓存毫秒级返回）
  useEffect(() => {
    const src = sourcePath.trim();
    if (!previewOpen || activeHitLineNo === null || !src) return;
    let cancelled = false;
    setContextLoading(true);
    setContextError(null);

    let reqLine = activeHitLineNo;
    let reqRadius = contextRadius;
    if (preview) {
      for (const f of preview.files) {
        const hit = f.hits.find((h) => h.line_no === activeHitLineNo);
        if (hit) {
          if (hit.end_line_no && hit.end_line_no > hit.line_no) {
            reqLine = Math.ceil((hit.line_no + hit.end_line_no) / 2);
            reqRadius = Math.min(80, Math.ceil((hit.end_line_no - hit.line_no) / 2) + 4);
          }
          break;
        }
      }
    }

    api
      .previewCleanupContext(src, reqLine, reqRadius)
      .then((res) => {
        if (!cancelled) setContextData(res);
      })
      .catch((e) => {
        if (!cancelled) {
          setContextError(String(e));
          setContextData(null);
        }
      })
      .finally(() => {
        if (!cancelled) setContextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewOpen, activeHitLineNo, contextRadius, sourcePath, preview]);

  const runScan = async (overridePath?: string) => {
    const targetPath = (overridePath ?? sourcePath).trim();
    if (!targetPath) return;
    const opts = buildOptions();
    const sig = makeScanSig(targetPath, opts);
    setScanning(true);
    setError(null);
    setPreviewOpen(false);
    setActiveHitLineNo(null);
    setContextData(null);
    setContextError(null);
    try {
      const res = await api.previewCleanupSingleFile(targetPath, opts);
      setPreview(res);
      setLastScannedSig(sig);
      setTablePage(1);
      setSearchQuery("");
      setRuleFilters([]);

      const nextSelected = new Set<number>();
      for (const f of res.files) {
        for (const h of f.hits) {
          nextSelected.add(h.line_no);
        }
      }
      setSelectedLines(nextSelected);
    } catch (e) {
      setError(String(e));
      setPreview(null);
      setLastScannedSig(null);
      setSelectedLines(new Set());
    } finally {
      setScanning(false);
    }
  };

  const handlePickFile = async () => {
    const picked = await api.pickSingleFile();
    if (!picked) return;
    setSourcePath(picked);
    setOutputPath(defaultCleanedPath(picked));
    await runScan(picked);
  };

  const handlePickSavePath = async () => {
    const picked = await api.pickSavePath(
      outputPath || (sourcePath ? defaultCleanedPath(sourcePath) : undefined)
    );
    if (picked) setOutputPath(picked);
  };

  const handleSwitchRuleMode = (exclude: boolean) => {
    setNewRuleExclude(exclude);
    setNewRuleScope(exclude ? "anywhere" : "tail_only");
  };

  const handleAddCustomRule = (e: React.FormEvent) => {
    e.preventDefault();
    const pattern = newRulePattern.trim();
    if (!pattern) return;
    const firstWord = pattern.split(/[,，\n;；]/)[0]?.trim() || pattern;
    const defaultLabel = newRuleExclude
      ? newRuleRegex
        ? "正则白名单"
        : `放行“${firstWord.slice(0, 10)}”`
      : newRuleRegex
      ? "高级正则规则"
      : `含“${firstWord.slice(0, 10)}”`;
    const name = newRuleName.trim() || defaultLabel;
    const item: CustomCleanupRule = {
      id: `cr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      pattern,
      scope: newRuleScope,
      use_regex: newRuleRegex,
      exclude: newRuleExclude,
      enabled: true,
    };
    setCustomRules((prev) => [...prev, item]);
    setNewRuleName("");
    setNewRulePattern("");
    setNewRuleExclude(false);
    setNewRuleScope("tail_only");
    setNewRuleRegex(false);
    setShowAddRule(false);
  };

  const toggleCustomRule = (id: string) => {
    setCustomRules((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)));
  };

  const removeCustomRule = (id: string) => {
    setCustomRules((prev) => prev.filter((r) => r.id !== id));
  };

  // 全书打平的命中列表（严格按原文件顺序）
  const allHits = useMemo<FlatCleanupHit[]>(() => {
    if (!preview) return [];
    const list: FlatCleanupHit[] = [];
    for (const f of preview.files) {
      for (const h of f.hits) {
        list.push({
          line_no: h.line_no,
          end_line_no: h.end_line_no,
          chapter_name: f.file_name,
          position: h.position,
          rule_label: h.rule_label,
          matched_keyword: h.matched_keyword,
          text: h.text,
          inline_fragment: h.inline_fragment,
        });
      }
    }
    return list;
  }, [preview]);

  const hitByLineMap = useMemo(() => {
    const map = new Map<number, FlatCleanupHit>();
    for (const h of allHits) {
      map.set(h.line_no, h);
    }
    return map;
  }, [allHits]);

  // 按规则聚合计数，用于多选下拉筛选
  const ruleFilterOptions = useMemo(() => {
    const map = new Map<string, number>();
    for (const h of allHits) {
      map.set(h.rule_label, (map.get(h.rule_label) ?? 0) + 1);
    }
    return Array.from(map.entries()).map(([label, count]) => ({
      value: label,
      label,
      count,
    }));
  }, [allHits]);

  const filteredHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filterSet = ruleFilters.length > 0 ? new Set(ruleFilters) : null;
    return allHits.filter((h) => {
      if (filterSet && !filterSet.has(h.rule_label)) return false;
      if (!q) return true;
      return (
        h.chapter_name.toLowerCase().includes(q) ||
        h.text.toLowerCase().includes(q) ||
        h.rule_label.toLowerCase().includes(q) ||
        String(h.line_no).includes(q)
      );
    });
  }, [allHits, ruleFilters, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredHits.length / TABLE_PAGE_SIZE));
  const safePage = Math.min(Math.max(1, tablePage), totalPages);

  const pagedHits = useMemo(() => {
    const start = (safePage - 1) * TABLE_PAGE_SIZE;
    return filteredHits.slice(start, start + TABLE_PAGE_SIZE);
  }, [filteredHits, safePage]);

  const activeHitIndex = useMemo(() => {
    if (activeHitLineNo === null) return -1;
    return filteredHits.findIndex((h) => h.line_no === activeHitLineNo);
  }, [filteredHits, activeHitLineNo]);

  const activeHit = useMemo(() => {
    if (activeHitLineNo === null) return null;
    return hitByLineMap.get(activeHitLineNo) ?? null;
  }, [hitByLineMap, activeHitLineNo]);

  const filteredAllSelected = useMemo(() => {
    if (filteredHits.length === 0) return false;
    return filteredHits.every((h) => selectedLines.has(h.line_no));
  }, [filteredHits, selectedLines]);

  const selectedSummary = useMemo(() => {
    if (!preview) {
      return {
        totalActions: 0,
        deleteLineNos: [] as number[],
        inlineStrips: [] as CleanupInlineStrip[],
        extraContextLines: 0,
        affectedChapters: 0,
      };
    }
    let affectedChapters = 0;
    for (const f of preview.files) {
      if (f.hits.some((h) => selectedLines.has(h.line_no))) {
        affectedChapters += 1;
      }
    }
    const sorted = Array.from(selectedLines).sort((a, b) => a - b);
    const deleteLineSet = new Set<number>();
    const inlineStrips: CleanupInlineStrip[] = [];
    let logicalActions = 0;
    let extraContextLines = 0;

    for (const ln of sorted) {
      const hit = hitByLineMap.get(ln);
      logicalActions += 1;
      if (hit?.inline_fragment) {
        inlineStrips.push({ line_no: ln, fragment: hit.inline_fragment });
      } else if (hit?.end_line_no && hit.end_line_no > hit.line_no) {
        for (let k = hit.line_no; k <= hit.end_line_no; k += 1) {
          deleteLineSet.add(k);
        }
      } else {
        deleteLineSet.add(ln);
        if (!hit) extraContextLines += 1;
      }
    }

    const deleteLineNos = Array.from(deleteLineSet).sort((a, b) => a - b);

    return {
      totalActions: logicalActions,
      deleteLineNos,
      inlineStrips,
      extraContextLines,
      affectedChapters,
    };
  }, [preview, selectedLines, hitByLineMap]);

  const toggleLine = (lineNo: number) => {
    setSelectedLines((prev) => {
      const next = new Set(prev);
      if (next.has(lineNo)) next.delete(lineNo);
      else next.add(lineNo);
      return next;
    });
  };

  const toggleFilteredHits = (selectAll: boolean) => {
    setSelectedLines((prev) => {
      const next = new Set(prev);
      for (const h of filteredHits) {
        if (selectAll) next.add(h.line_no);
        else next.delete(h.line_no);
      }
      return next;
    });
  };

  const toggleRowPreview = (lineNo: number) => {
    if (previewOpen && activeHitLineNo === lineNo) {
      setPreviewOpen(false);
      return;
    }
    setActiveHitLineNo(lineNo);
    setPreviewOpen(true);
  };

  const stepPreviewHit = (delta: number) => {
    if (filteredHits.length === 0) return;
    const baseIdx = activeHitIndex >= 0 ? activeHitIndex : 0;
    const nextIdx = baseIdx + delta;
    if (nextIdx < 0 || nextIdx >= filteredHits.length) return;
    const target = filteredHits[nextIdx];
    setActiveHitLineNo(target.line_no);
    setPreviewOpen(true);
    const targetPage = Math.floor(nextIdx / TABLE_PAGE_SIZE) + 1;
    if (targetPage !== safePage) {
      setTablePage(targetPage);
    }
  };

  const effectiveMaxBlankLines = limitBlankLines ? maxBlankLines : null;

  // 实时计算右侧上下文预览中，哪些紧邻被删广告的空行会被自动缩短
  const autoTrimmedBlankLines = useMemo(() => {
    const trimmed = new Set<number>();
    if (!contextData || effectiveMaxBlankLines === null) return trimmed;
    let runBlanks: number[] = [];
    let touchedDeleted = false;

    const flush = () => {
      if (touchedDeleted && runBlanks.length > effectiveMaxBlankLines) {
        for (let i = effectiveMaxBlankLines; i < runBlanks.length; i++) {
          trimmed.add(runBlanks[i]);
        }
      }
      runBlanks = [];
      touchedDeleted = false;
    };

    const blockEnd = activeHit?.end_line_no;
    const blockSelected = activeHit ? selectedLines.has(activeHit.line_no) : false;

    for (const line of contextData.lines) {
      const inActiveBlock =
        Boolean(activeHit && blockEnd && blockEnd > activeHit.line_no) &&
        line.line_no >= activeHit!.line_no &&
        line.line_no <= blockEnd!;
      const isSelected = inActiveBlock ? blockSelected : selectedLines.has(line.line_no);
      const hit = hitByLineMap.get(line.line_no);
      const isInlineOnly = Boolean(hit?.inline_fragment);
      const isDeleted = isSelected && !isInlineOnly;

      if (isDeleted) {
        touchedDeleted = true;
      } else if (line.is_blank) {
        runBlanks.push(line.line_no);
      } else {
        flush();
      }
    }
    flush();
    return trimmed;
  }, [contextData, selectedLines, hitByLineMap, effectiveMaxBlankLines, activeHit]);

  const canExecuteClean = Boolean(preview) && selectedSummary.totalActions > 0;

  const handleConfirmCleanup = async () => {
    if (!canExecuteClean || !sourcePath.trim()) return;
    setShowConfirm(false);
    setApplying(true);
    setError(null);
    try {
      const src = sourcePath.trim();
      const out = outputPath.trim() || defaultCleanedPath(src);
      await api.executeCleanupSingleFile(
        src,
        out,
        selectedSummary.deleteLineNos,
        selectedSummary.inlineStrips,
        effectiveMaxBlankLines
      );
      const overwritten = out === src;
      const summaryDesc = `整行删除 ${selectedSummary.deleteLineNos.length} 行、剥离同行括号杂项 ${selectedSummary.inlineStrips.length} 处`;
      onNotify(
        overwritten
          ? `整本内容净化完成：${summaryDesc}`
          : `整本内容净化完成：${summaryDesc}，保存至 ${out}`
      );
      if (overwritten) {
        await runScan(src);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setApplying(false);
    }
  };

  const hasSource = sourcePath.trim().length > 0;
  const rulesDirty = Boolean(preview && lastScannedSig && lastScannedSig !== currentScanSig);
  const scanIsPrimary = hasSource && (!preview || rulesDirty);
  const cleanIsPrimary = !scanIsPrimary && canExecuteClean;

  const blankModeSummary =
    effectiveMaxBlankLines === null
      ? "清理后周边空行保留原样"
      : effectiveMaxBlankLines === 0
      ? "清理后紧邻空行自动清除（其他空行不变）"
      : `清理后紧邻空行最多保留 ${effectiveMaxBlankLines} 行（其他空行不变）`;

  const activeRuleCount =
    (siteWatermark ? 1 : 0) +
    (ticketBeg ? 1 : 0) +
    (authorNote ? 1 : 0) +
    (dividerTail ? 1 : 0) +
    (duplicateHeading ? 1 : 0) +
    (preambleBeforeFirst ? 1 : 0) +
    customRules.filter((r) => r.enabled).length;
  const sourceFileName = sourcePath.trim().split(/[\\/]/).pop() || sourcePath.trim();
  const resolvedOutPath = outputPath.trim() || (hasSource ? defaultCleanedPath(sourcePath.trim()) : "");
  const outFileName =
    resolvedOutPath === sourcePath.trim()
      ? "覆盖原文件"
      : resolvedOutPath.split(/[\\/]/).pop() || resolvedOutPath;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, height: "100%", overflow: "hidden" }}>
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10, flexShrink: 0 }}>
        <div className="row-between" style={{ gap: 10, flexWrap: "wrap" }}>
          <div>
            <strong>整本内容净化</strong>
            {!configCollapsed && (
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                自动识别网站水印、章末求票、作者的话与章首重复章名；正文同行括号内的杂项仅剥离括号片段、保留正文。
              </div>
            )}
          </div>

          <div className="row" style={{ gap: 8 }}>
            {preview && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setConfigCollapsed((v) => !v)}
                title={configCollapsed ? "展开文件与规则配置" : "收起顶部配置，扩大下方命中列表视野"}
              >
                {configCollapsed ? (
                  <>
                    <ChevronDown size={13} /> 展开配置
                  </>
                ) : (
                  <>
                    <ChevronUp size={13} /> 收起配置
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              className={scanIsPrimary ? "btn btn-primary" : "btn"}
              disabled={scanning || applying || !hasSource}
              onClick={() => runScan()}
              title={rulesDirty ? "规则或文件已变更，点击重新扫描生效" : undefined}
            >
              <Search size={14} />{" "}
              {scanning
                ? "扫描中…"
                : !preview
                ? "开始扫描"
                : rulesDirty
                ? "重新扫描（规则已变）"
                : "重新扫描"}
            </button>
            <button
              type="button"
              className={cleanIsPrimary ? "btn btn-primary" : "btn"}
              disabled={applying || !canExecuteClean}
              onClick={() => setShowConfirm(true)}
            >
              <Eraser size={14} />{" "}
              {applying
                ? "清理写入中…"
                : selectedSummary.totalActions > 0
                ? selectedSummary.extraContextLines > 0
                  ? `清理已选 ${selectedSummary.totalActions} 处（含 ${selectedSummary.extraContextLines} 行上下文）`
                  : `清理已选 ${selectedSummary.totalActions} 处（${selectedSummary.affectedChapters} 章）`
                : "清理已选条目"}
            </button>
          </div>
        </div>

        {configCollapsed ? (
          <div className="cleanup-config-summary">
            <span className="cleanup-config-file" title={sourcePath}>
              源文件：<strong>{sourceFileName}</strong>
            </span>
            <span className="cleanup-config-sep" aria-hidden="true">·</span>
            <span title={resolvedOutPath}>
              输出：<strong>{outFileName}</strong>
            </span>
            <span className="cleanup-config-sep" aria-hidden="true">·</span>
            <span>
              已启用 <strong>{activeRuleCount}</strong> 项规则
              {limitBlankLines ? ` · 周边空行 ≤ ${maxBlankLines} 行` : ""}
            </span>
          </div>
        ) : (
          <>
            {/* 整本文件输入与输出（未选源文件前保持极简） */}
            <div className="row" style={{ gap: 8 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="选择待净化的整本文件路径"
                value={sourcePath}
                onChange={(e) => setSourcePath(e.target.value)}
              />
              <button type="button" className={hasSource ? "btn" : "btn btn-primary"} onClick={handlePickFile}>
                选择整本文件
              </button>
              {hasSource && (
                <>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="净化后输出路径（默认同目录另存为 *_已净化）"
                    value={outputPath}
                    onChange={(e) => setOutputPath(e.target.value)}
                  />
                  <button type="button" className="btn" onClick={handlePickSavePath}>
                    另存位置
                  </button>
                  {outputPath !== sourcePath && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setOutputPath(sourcePath)}
                      title="直接安全原子覆盖原文件"
                    >
                      覆盖原文件
                    </button>
                  )}
                </>
              )}
            </div>

            {/* 内容识别规则 + 自定义入口 */}
            <div className="cleanup-rules-row">
              <span className="cleanup-rules-label">内容识别</span>
              <div className="row" style={{ gap: 6, flexWrap: "wrap", flex: 1, alignItems: "center" }}>
                <button
                  type="button"
                  className={`rpl-opt-chip${siteWatermark ? " active" : ""}`}
                  onClick={() => setSiteWatermark((v) => !v)}
                  title="全章扫描网址域名、书城水印、无弹窗与防盗提示"
                >
                  网站水印与网址
                </button>
                <button
                  type="button"
                  className={`rpl-opt-chip${ticketBeg ? " active" : ""}`}
                  onClick={() => setTicketBeg((v) => !v)}
                  title="仅扫描每章最后 5 段：求月票、求推荐票、求订阅、感谢打赏等"
                >
                  求月票 / 打赏 / 催订
                </button>
                <button
                  type="button"
                  className={`rpl-opt-chip${authorNote ? " active" : ""}`}
                  onClick={() => setAuthorNote((v) => !v)}
                  title="仅扫描每章开头前 3 段与末尾后 5 段：PS、作者有话说、书友群、请假、推书、本章完等"
                >
                  作者的话 / 书友群
                </button>
                <button
                  type="button"
                  className={`rpl-opt-chip${dividerTail ? " active" : ""}`}
                  onClick={() => setDividerTail((v) => !v)}
                  title="仅扫描每章最后 5 段：成排 === / --- / *** 分隔线及其后短尾注"
                >
                  章末分隔线
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginLeft: "auto" }}
                  onClick={() => setShowAddRule((v) => !v)}
                >
                  <Plus size={13} /> {showAddRule ? "收起添加" : "自定义 / 白名单"}
                </button>
              </div>
            </div>

            {/* 结构净化开关：去重复章节名 + 移除首章前杂项 + 缩短周边空行 */}
            <div className="cleanup-rules-row">
              <span className="cleanup-rules-label">结构净化</span>
              <div className="row" style={{ gap: 14, flexWrap: "wrap", flex: 1, alignItems: "center" }}>
                <label
                  className="row"
                  style={{
                    gap: 8,
                    cursor: "pointer",
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: "var(--ink)",
                    userSelect: "none",
                  }}
                  title="仅检查紧邻章节标题后的重复章名（空括号、尾注、章号变体或裸副标题重复），自动保留更完整干净的一行"
                >
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={duplicateHeading}
                    onChange={(e) => setDuplicateHeading(e.target.checked)}
                  />
                  <span>去重复章节名</span>
                </label>

                <span
                  aria-hidden="true"
                  style={{ width: 1, height: 16, background: "var(--border)", flexShrink: 0 }}
                />

                <label
                  className="row"
                  style={{
                    gap: 8,
                    cursor: "pointer",
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: "var(--ink)",
                    userSelect: "none",
                  }}
                  title="默认关闭；开启后整块清除首个正文标题（含序章、序言、楔子、引子、前言、第X章等）之前的全部内容"
                >
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={preambleBeforeFirst}
                    onChange={(e) => setPreambleBeforeFirst(e.target.checked)}
                  />
                  <span>移除首章前杂项</span>
                </label>

                <span
                  aria-hidden="true"
                  style={{ width: 1, height: 16, background: "var(--border)", flexShrink: 0 }}
                />

                <div className="row" style={{ gap: 8, alignItems: "center" }}>
                  <label
                    className="row"
                    style={{
                      gap: 8,
                      cursor: "pointer",
                      fontSize: 12.5,
                      fontWeight: 500,
                      color: "var(--ink)",
                      userSelect: "none",
                    }}
                    title="仅缩短被清理行上下紧邻的连续空行，正文其他位置的空行不受影响"
                  >
                    <input
                      type="checkbox"
                      className="toggle-input"
                      checked={limitBlankLines}
                      onChange={(e) => setLimitBlankLines(e.target.checked)}
                    />
                    <span>缩短周边空行</span>
                  </label>
                  {limitBlankLines && (
                    <div className="cleanup-stepper">
                      <span>≤</span>
                      <div className="cleanup-stepper-box">
                        <button
                          type="button"
                          className="cleanup-stepper-btn"
                          disabled={maxBlankLines <= 0}
                          onClick={() => setMaxBlankLines((n) => Math.max(0, n - 1))}
                          title="减少保留空行数（0 表示清理后不留空行）"
                        >
                          −
                        </button>
                        <span className="cleanup-stepper-val">{maxBlankLines}</span>
                        <button
                          type="button"
                          className="cleanup-stepper-btn"
                          disabled={maxBlankLines >= 5}
                          onClick={() => setMaxBlankLines((n) => Math.min(5, n + 1))}
                          title="增加保留空行数"
                        >
                          +
                        </button>
                      </div>
                      <span>行{maxBlankLines === 0 ? "（无空行）" : ""}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 已添加的自定义 / 白名单规则（为空时不占行） */}
            {customRules.length > 0 && (
              <div className="cleanup-rules-row">
                <span className="cleanup-rules-label">自定义规则</span>
                <div className="row" style={{ gap: 6, flexWrap: "wrap", flex: 1 }}>
                  {customRules.map((rule) => (
                    <div
                      key={rule.id}
                      className={`cleanup-custom-chip${rule.enabled ? " active" : ""}${
                        rule.exclude ? " is-whitelist" : ""
                      }`}
                      title={`${rule.exclude ? "白名单（强制保留）" : "屏蔽规则"} · ${
                        rule.use_regex ? "正则" : "关键词"
                      }：${rule.pattern}（范围：${SCOPE_SHORT_LABEL[rule.scope]}）`}
                    >
                      <button
                        type="button"
                        className="cleanup-custom-chip-toggle"
                        onClick={() => toggleCustomRule(rule.id)}
                      >
                        {rule.exclude && <ShieldCheck size={12} />}
                        <span>{rule.name}</span>
                        {rule.exclude && <span className="cleanup-custom-whitelist">白名单</span>}
                        <span className="cleanup-custom-scope">{SCOPE_SHORT_LABEL[rule.scope]}</span>
                        {rule.use_regex && <span className="cleanup-custom-regex">正则</span>}
                      </button>
                      <button
                        type="button"
                        className="cleanup-custom-chip-del"
                        onClick={() => removeCustomRule(rule.id)}
                        title="删除此规则"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {!configCollapsed && showAddRule && (
          <form className="cleanup-add-box" onSubmit={handleAddCustomRule}>
            <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
              <div className="cleanup-mode-switch" role="group" aria-label="规则类型">
                <button
                  type="button"
                  className={`cleanup-mode-btn${!newRuleExclude ? " active" : ""}`}
                  onClick={() => handleSwitchRuleMode(false)}
                >
                  屏蔽规则（待清理）
                </button>
                <button
                  type="button"
                  className={`cleanup-mode-btn is-whitelist${newRuleExclude ? " active" : ""}`}
                  onClick={() => handleSwitchRuleMode(true)}
                >
                  <ShieldCheck size={13} /> 白名单 / 排除规则（强制保留）
                </button>
              </div>
              <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                {newRuleExclude
                  ? "白名单优先于所有内置与自定义净化规则，命中的段落不会被标为待清理。"
                  : "命中的段落会在扫描结果中标出，供确认后删除。"}
              </span>
            </div>

            <div className="cleanup-add-grid">
              <input
                className="input"
                placeholder={
                  newRuleRegex
                    ? newRuleExclude
                      ? "输入白名单正则表达式（如：《.*?演义》）"
                      : "输入正则表达式（如：^【.*?】$）"
                    : newRuleExclude
                    ? "输入强制保留的关键词，多个用逗号隔开（如：红楼梦, 西游记）"
                    : "输入要屏蔽的关键词，多个用逗号隔开（如：公众号, 扫码关注, 免费阅读）"
                }
                value={newRulePattern}
                onChange={(e) => setNewRulePattern(e.target.value)}
                style={newRuleRegex ? { fontFamily: "var(--mono)", fontSize: 12.5 } : undefined}
              />
              <ModernSelect
                value={newRuleScope}
                options={SCOPE_OPTIONS}
                onChange={(v) => setNewRuleScope(v as CleanupScope)}
                title="选择规则扫描位置"
                fullWidth
              />
              <input
                className="input"
                placeholder="规则名称（可选）"
                value={newRuleName}
                onChange={(e) => setNewRuleName(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" disabled={!newRulePattern.trim()}>
                保存规则
              </button>
            </div>
            <div className="row-between" style={{ fontSize: 12, color: "var(--muted)" }}>
              <span>
                {newRuleRegex
                  ? "高级正则模式：按正则表达式匹配段落（不区分大小写）。"
                  : newRuleExclude
                  ? "友好关键词模式：无需写正则，段落只要包含任意一个白名单关键词就会直接放行。"
                  : "友好关键词模式：无需写正则，段落只要包含任意一个关键词就会被标出供确认。"}
              </span>
              <label className="row" style={{ gap: 6, cursor: "pointer", userSelect: "none" }}>
                <input
                  type="checkbox"
                  checked={newRuleRegex}
                  onChange={(e) => setNewRuleRegex(e.target.checked)}
                />
                <span>高级：使用正则表达式</span>
              </label>
            </div>
          </form>
        )}

        {error && <div className="alert-banner alert-banner-bad">{error}</div>}
      </div>

      {/* 全书统一表格（单行省略号）+ 右侧点击滑出的上下文预览抽屉 */}
      <div className={`splitter-workspace${previewOpen ? "" : " preview-collapsed"}`}>
        <div className="card splitter-list-card">
          <div className="splitter-list-header">
            <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
              <div className="row" style={{ gap: 8 }}>
                <strong>命中列表</strong>
                {preview && (
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>
                    按原文件顺序 · 耗时 {preview.elapsed_ms} ms · 点击右侧“预览”查看详情
                  </span>
                )}
              </div>
              {preview && (
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <span className="badge badge-muted">
                    命中 {preview.matched_files} / {preview.total_files_scanned} 章
                  </span>
                  <span className="badge badge-warn">共 {preview.total_hits} 处</span>
                  <span className="badge badge-info">已选 {selectedSummary.totalActions} 处</span>
                </div>
              )}
            </div>

            {preview && allHits.length > 0 && (
              <div className="cleanup-filter-bar">
                <div className="row" style={{ gap: 8, flexWrap: "wrap", flex: 1, alignItems: "center" }}>
                  <ModernMultiSelect
                    prefix="规则筛选"
                    selected={ruleFilters}
                    options={ruleFilterOptions}
                    onChange={(next) => {
                      setRuleFilters(next);
                      setTablePage(1);
                    }}
                    allLabel="全部规则"
                    totalCount={allHits.length}
                    title="按命中规则多选筛选"
                    minWidth={210}
                  />
                  {ruleFilters.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setRuleFilters([]);
                        setTablePage(1);
                      }}
                    >
                      重置筛选
                    </button>
                  )}
                </div>

                <div className="row" style={{ gap: 6 }}>
                  <div className="splitter-search-box" style={{ width: 220 }}>
                    <input
                      className="input splitter-search-input"
                      placeholder="搜索章名、行号或内容…"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setTablePage(1);
                      }}
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        className="splitter-search-clear"
                        onClick={() => {
                          setSearchQuery("");
                          setTablePage(1);
                        }}
                        title="清空搜索"
                      >
                        ×
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => toggleFilteredHits(!filteredAllSelected)}
                    disabled={filteredHits.length === 0}
                  >
                    {filteredAllSelected ? "取消全选" : "全选当前"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {!preview ? (
            scanning ? (
              <PreviewSkeleton lines={10} label="正在扫描整本文件…" />
            ) : (
              <div className="merge-preview-empty">
                先在上方选择一个整本文件，自动按章节扫描重复章名、水印广告与章末杂项并列在这里供核对。
              </div>
            )
          ) : allHits.length === 0 ? (
            <div className="merge-preview-empty">
              太干净了！在 {preview.total_files_scanned} 个章节中未扫描到符合当前规则的杂项内容（耗时{" "}
              {preview.elapsed_ms} ms）。
            </div>
          ) : (
            <>
              <div className="table-wrap splitter-table-wrap">
                <table className="table cleanup-table">
                  <thead>
                    <tr>
                      <th className="cleanup-col-check">
                        <input
                          type="checkbox"
                          checked={filteredAllSelected}
                          onChange={() => toggleFilteredHits(!filteredAllSelected)}
                          title={filteredAllSelected ? "取消全选当前列表" : "全选当前列表"}
                        />
                      </th>
                      <th style={{ width: 60, textAlign: "center" }}>序号</th>
                      <th style={{ width: 72, textAlign: "center" }}>行号</th>
                      <th style={{ width: 165 }}>章节</th>
                      <th style={{ width: 190 }}>位置 / 规则</th>
                      <th>命中内容</th>
                      <th style={{ width: 88, textAlign: "right" }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedHits.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: "center", padding: "28px 12px", color: "var(--muted)" }}>
                          没有匹配当前筛选条件的命中记录
                        </td>
                      </tr>
                    ) : (
                      pagedHits.map((hit, idx) => {
                        const seqNo = (safePage - 1) * TABLE_PAGE_SIZE + idx + 1;
                        const checked = selectedLines.has(hit.line_no);
                        const isActive = previewOpen && activeHitLineNo === hit.line_no;
                        const isInline = Boolean(hit.inline_fragment);
                        return (
                          <tr
                            key={hit.line_no}
                            className={`splitter-row cleanup-row${isActive ? " active" : ""}${
                              checked ? " is-checked" : ""
                            }`}
                            onClick={() => toggleRowPreview(hit.line_no)}
                            style={{ cursor: "pointer" }}
                          >
                            <td
                              className="cleanup-col-check"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleLine(hit.line_no)}
                              />
                            </td>
                            <td style={{ textAlign: "center" }}>
                              <span className="splitter-seq-badge">{seqNo}</span>
                            </td>
                            <td
                              style={{
                                textAlign: "center",
                                fontFamily: "var(--mono)",
                                fontSize: 12,
                                color: "var(--muted)",
                                fontVariantNumeric: "tabular-nums",
                              }}
                            >
                              {hit.end_line_no && hit.end_line_no > hit.line_no
                                ? `${hit.line_no}–${hit.end_line_no}`
                                : hit.line_no}
                            </td>
                            <td>
                              <div className="cleanup-cell-ellipsis" title={hit.chapter_name}>
                                {hit.chapter_name}
                              </div>
                            </td>
                            <td>
                              <div className="cleanup-cell-tags">
                                {isInline ? (
                                  <span
                                    className="badge badge-info"
                                    title="仅剥离同行括号内杂项片段，保留同行正文"
                                  >
                                    仅删括号
                                  </span>
                                ) : (
                                  <span
                                    className={`badge ${
                                      hit.position === "章末"
                                        ? "badge-warn"
                                        : hit.position === "章首"
                                        ? "badge-info"
                                        : "badge-muted"
                                    }`}
                                  >
                                    {hit.position}
                                  </span>
                                )}
                                <span className="badge badge-bad cleanup-rule-badge" title={hit.rule_label}>
                                  {hit.rule_label}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div
                                className={`cleanup-cell-text${checked && !isInline ? " is-del" : ""}`}
                                title={hit.text}
                              >
                                {renderHitContent(
                                  hit.text,
                                  hit.matched_keyword,
                                  hit.inline_fragment,
                                  checked
                                )}
                              </div>
                            </td>
                            <td
                              style={{ textAlign: "right" }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className={`splitter-preview-btn${isActive ? " active" : ""}`}
                                onClick={() => toggleRowPreview(hit.line_no)}
                                title={isActive ? "收起右侧上下文预览" : "展开查看完整段落与上下行"}
                              >
                                <Eye size={13} />
                                <span>{isActive ? "收起" : "预览"}</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <Pagination
                  page={safePage}
                  totalPages={totalPages}
                  onChange={setTablePage}
                  summary={`共 ${filteredHits.length} 处命中`}
                />
              )}
            </>
          )}
        </div>

        {/* 右侧折叠上下文预览抽屉 */}
        <div className="splitter-preview-pane" aria-hidden={!previewOpen}>
          <div className="card splitter-preview-card">
            <div className="merge-preview-toolbar">
              <div className="splitter-preview-heading">
                <strong className="splitter-preview-title" title={activeHit?.chapter_name}>
                  {activeHit ? activeHit.chapter_name : "上下文预览"}
                </strong>
                <span className="splitter-preview-meta">
                  {activeHit
                    ? activeHit.end_line_no && activeHit.end_line_no > activeHit.line_no
                      ? `第 ${activeHit.line_no}–${activeHit.end_line_no} 行 · ${activeHit.position} · ${activeHit.rule_label}`
                      : `第 ${activeHit.line_no} 行 · ${activeHit.position} · ${activeHit.rule_label}`
                    : "点击表格右侧“预览”查看详情"}
                </span>
              </div>

              <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                {activeHit && !(activeHit.end_line_no && activeHit.end_line_no > activeHit.line_no) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={contextLoading}
                    onClick={() => setContextRadius((r) => (r <= 6 ? 12 : 6))}
                    title="切换上下显示行数"
                  >
                    {contextRadius <= 6 ? "±12 行" : "±6 行"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPreviewOpen(false)}
                  title="收起预览"
                  aria-label="收起预览"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {!activeHit ? (
              <div className="merge-preview-empty">点击表格任意行的「预览」按钮查看完整段落与上下行。</div>
            ) : (
              <>
                {/* 完整命中段落（不省略；行内括号广告仅标红删除括号片段，正文不受影响） */}
                <div className="cleanup-drawer-full">
                  <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
                    <label className="row" style={{ gap: 6, cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={selectedLines.has(activeHit.line_no)}
                        onChange={() => toggleLine(activeHit.line_no)}
                      />
                      <span>
                        {activeHit.end_line_no && activeHit.end_line_no > activeHit.line_no
                          ? `整块移除首章前杂项（第 ${activeHit.line_no}–${activeHit.end_line_no} 行）`
                          : activeHit.inline_fragment
                          ? `仅剥离括号内广告，保留同行正文（第 ${activeHit.line_no} 行）`
                          : `整行删除此命中行（第 ${activeHit.line_no} 行）`}
                      </span>
                    </label>
                    <div className="row" style={{ gap: 5 }}>
                      {activeHit.inline_fragment && (
                        <span className="badge badge-info">仅删括号片段</span>
                      )}
                      <span className="badge badge-bad">{activeHit.rule_label}</span>
                    </div>
                  </div>
                  <div
                    className={`cleanup-drawer-full-text${
                      selectedLines.has(activeHit.line_no) && !activeHit.inline_fragment
                        ? " is-del"
                        : ""
                    }`}
                  >
                    {renderHitContent(
                      activeHit.text,
                      activeHit.matched_keyword,
                      activeHit.inline_fragment,
                      selectedLines.has(activeHit.line_no)
                    )}
                  </div>
                </div>

                {/* 上下 ±6 / ±12 行原文（块级命中则展示整块与首章衔接） */}
                <div className="cleanup-ctx-bar">
                  <span>
                    {activeHit.end_line_no && activeHit.end_line_no > activeHit.line_no
                      ? `第 ${activeHit.line_no}–${activeHit.end_line_no} 行整块内容及首章衔接预览`
                      : `上下 ${contextRadius} 行原文 · ${blankModeSummary}`}
                  </span>
                </div>

                <div className="cleanup-drawer-ctx-wrap">
                  {contextLoading && !contextData ? (
                    <PreviewSkeleton lines={9} label="正在读取上下文行…" />
                  ) : contextError ? (
                    <div className="merge-preview-empty" style={{ color: "var(--bad)" }}>
                      读取上下文失败：{contextError}
                    </div>
                  ) : contextData && contextData.lines.length > 0 ? (
                    <div className="cleanup-ctx-lines cleanup-drawer-ctx-lines">
                      {contextData.lines.map((line) => {
                        const isBlockHit = Boolean(
                          activeHit.end_line_no && activeHit.end_line_no > activeHit.line_no
                        );
                        const inBlock =
                          isBlockHit &&
                          line.line_no >= activeHit.line_no &&
                          line.line_no <= activeHit.end_line_no!;
                        const lineSelected = inBlock
                          ? selectedLines.has(activeHit.line_no)
                          : selectedLines.has(line.line_no);
                        const lineHit = hitByLineMap.get(line.line_no);
                        const lineIsInline = Boolean(lineHit?.inline_fragment);
                        const isAutoTrim = !lineSelected && autoTrimmedBlankLines.has(line.line_no);
                        const isTargetRow = isBlockHit
                          ? line.line_no === activeHit.line_no
                          : line.is_target;
                        return (
                          <label
                            key={line.line_no}
                            className={`cleanup-ctx-line${isTargetRow ? " is-target" : ""}${
                              line.is_blank ? " is-blank" : ""
                            }${lineSelected && !lineIsInline ? " is-del" : ""}${
                              isAutoTrim ? " is-auto-trim" : ""
                            }`}
                            title={
                              isAutoTrim
                                ? "受上方「缩短清理周边空行」开关控制，调整步进器或关闭开关可更改"
                                : undefined
                            }
                          >
                            <input
                              type="checkbox"
                              checked={lineSelected || isAutoTrim}
                              disabled={isAutoTrim}
                              onChange={() => {
                                if (!isAutoTrim) {
                                  toggleLine(inBlock ? activeHit.line_no : line.line_no);
                                }
                              }}
                            />
                            <span className="cleanup-ctx-lineno">{line.line_no}</span>
                            <span className="cleanup-ctx-content">
                              {line.is_blank ? (
                                <span className="cleanup-ctx-blank-tag">（空行）</span>
                              ) : lineIsInline && lineHit ? (
                                renderHitContent(
                                  line.text,
                                  lineHit.matched_keyword,
                                  lineHit.inline_fragment,
                                  lineSelected
                                )
                              ) : (
                                line.text
                              )}
                            </span>
                            {isAutoTrim && (
                              <span
                                className="cleanup-ctx-trim-tag"
                                title="清理后紧邻空行超出上限，写入时会自动缩短"
                              >
                                自动缩短
                              </span>
                            )}
                            {isTargetRow && (
                              <span className="cleanup-ctx-target-tag">
                                {isBlockHit ? "整块删除" : lineIsInline ? "仅删括号" : "命中行"}
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="merge-preview-empty">未读取到上下文内容。</div>
                  )}
                </div>

                {/* 抽屉底部快速切换上/下一条 */}
                {filteredHits.length > 1 && (
                  <div className="cleanup-drawer-footer">
                    <span style={{ fontSize: 12, color: "var(--muted)", fontVariantNumeric: "tabular-nums" }}>
                      {activeHitIndex >= 0
                        ? `第 ${activeHitIndex + 1} / ${filteredHits.length} 条`
                        : `共 ${filteredHits.length} 条`}
                    </span>
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={activeHitIndex <= 0}
                        onClick={() => stepPreviewHit(-1)}
                      >
                        <ChevronLeft size={13} /> 上一条
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={activeHitIndex < 0 || activeHitIndex >= filteredHits.length - 1}
                        onClick={() => stepPreviewHit(1)}
                      >
                        下一条 <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={showConfirm}
        title="确认导出净化后的整本文件？"
        description={`将整行移除 ${selectedSummary.deleteLineNos.length} 行、仅剥离同行括号杂项 ${
          selectedSummary.inlineStrips.length
        } 处（同行正文完整保留），并${blankModeSummary}，写入：${
          outputPath.trim() || defaultCleanedPath(sourcePath)
        }。`}
        confirmText={
          selectedSummary.totalActions > 0
            ? `确认清理 ${selectedSummary.totalActions} 处`
            : "确认处理空行"
        }
        danger
        onConfirm={handleConfirmCleanup}
        onCancel={() => setShowConfirm(false)}
      />
    </div>
  );
};
