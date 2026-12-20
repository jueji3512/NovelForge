import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  BookOpenCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  ExternalLink,
  GripVertical,
  Info,
  Minus,
  Plus,
  Sparkles,
  Undo2,
} from "lucide-react";
import { api } from "../api";
import { Pagination } from "./Pagination";
import { PreviewSkeleton } from "./PreviewSkeleton";
import type {
  ChapterReport,
  CompendiumPreviewPage,
  FormatOptions,
  MergeOptions,
  PreviewChapterInput,
  ScanMode,
} from "../types";
import { ConfirmModal, type ConfirmModalSection } from "./ConfirmModal";
import { ModernSelect } from "./ModernSelect";
import { ModernTooltip } from "./ModernTooltip";
import { compareChineseNatural } from "../utils/naturalSort";

/** 队列项结构：预留 volume_id 以便后续平滑扩展“卷 / 分组”功能 */
export interface MergeQueueItem {
  path: string;
  volume_id?: string | null;
}

type ColumnSide = "left" | "right";
type SortMode = "smart" | "name" | "mtime" | "reverse";

interface DropTarget {
  side: ColumnSide;
  index: number; // 插入到该列数组中的目标下标（0..len）
}

interface Props {
  orderedReports: ChapterReport[];
  defaultOutput: string;
  mode: ScanMode;
  formatOptions: FormatOptions;
  onReorder: (nextPaths: string[]) => void;
  onResetOrder: () => void;
  onGoFormat?: () => void;
  onInspectChapter?: (path: string) => void;
  onBuilt: (msg: string) => void;
}

const PROLOGUE_RE = /^(序章|序言|楔子|引子|前言)(\b|[\s·:：\-—_]|$)/;
const EXTRA_RE =
  /^(番外|外传|前传|后记|尾声|特典|特别篇|小剧场|彩蛋|幕间|间章|附篇|附录|完本感言|上架感言|感言|致谢|作者的话|说明|公告|人物志|人物设定|人设|设定集|世界观|大纲|年表)([\d一二三四五六七八九十百零两]*(\b|[\s·:：\-—_、]|$))/;

// 中文数字感知的文件名自然排序由 ../utils/naturalSort 提供

const MAX_MISSING_PREVIEW = 5;

function formatMissingChapters(sample: number[], totalCount: number): string {
  if (totalCount <= 0 || sample.length === 0) return "";
  if (totalCount <= MAX_MISSING_PREVIEW) {
    return `疑似缺少第 ${sample.join("、")} 章`;
  }
  return `疑似缺少第 ${sample.slice(0, MAX_MISSING_PREVIEW).join("、")} 等共 ${totalCount} 章`;
}

function formatMissingGapLabel(from: number, to: number): string {
  const count = to - from + 1;
  const sample: number[] = [];
  for (let n = from; n <= to && sample.length < MAX_MISSING_PREVIEW; n++) {
    sample.push(n);
  }
  return formatMissingChapters(sample, count);
}

function formatMissingGapDropLabel(from: number, to: number): string {
  const count = to - from + 1;
  if (count === 1) return `松手即可补到此处（第 ${from} 章）`;
  if (count <= 3) {
    const nums: number[] = [];
    for (let n = from; n <= to; n++) nums.push(n);
    return `松手即可补到此处（第 ${nums.join("、")} 章）`;
  }
  return `松手即可插入此处（此处共缺 ${count} 章）`;
}

function isPrologueReport(r: ChapterReport): boolean {
  const label = (r.heading || r.title || r.file_name).trim();
  return PROLOGUE_RE.test(label) || PROLOGUE_RE.test(r.file_name.trim());
}

const MERGE_BLOCKING_CODES = new Set(["read_failed", "encoding", "empty"]);

/** 仅真正无法合并的文件（空文件、读盘失败、编码损坏）才归为合并阻断；引号/排版类问题归「排版与整理」管 */
function isMergeBlocked(r: ChapterReport): boolean {
  return r.issues.some((d) => d.level === "error" && MERGE_BLOCKING_CODES.has(d.code));
}

function isExtraReport(r: ChapterReport): boolean {
  const label = (r.heading || r.title || r.file_name).trim();
  return EXTRA_RE.test(label) || EXTRA_RE.test(r.file_name.trim());
}

function compareSmart(a: ChapterReport, b: ChapterReport): number {
  const aPro = isPrologueReport(a);
  const bPro = isPrologueReport(b);
  if (aPro !== bPro) return aPro ? -1 : 1;

  const aNo = a.chapter_no;
  const bNo = b.chapter_no;
  if (aNo !== null && bNo !== null && aNo !== bNo) return aNo - bNo;
  if (aNo !== null && bNo === null) return -1;
  if (aNo === null && bNo !== null) return 1;

  return compareChineseNatural(a.file_name, b.file_name);
}

function autoPartition(reports: ChapterReport[]): { left: MergeQueueItem[]; right: MergeQueueItem[] } {
  const mainList: ChapterReport[] = [];
  const poolList: ChapterReport[] = [];

  // 统计重复章号：凡出现 2 次及以上的章号，相关文件一律归入左侧待安排区，不自动入书
  const chapterNoCount = new Map<number, number>();
  for (const r of reports) {
    if (r.chapter_no !== null && r.chapter_no > 0) {
      chapterNoCount.set(r.chapter_no, (chapterNoCount.get(r.chapter_no) ?? 0) + 1);
    }
  }

  for (const r of reports) {
    if (isMergeBlocked(r)) {
      poolList.push(r);
      continue;
    }
    if (r.chapter_no !== null && r.chapter_no > 0 && (chapterNoCount.get(r.chapter_no) ?? 0) >= 2) {
      poolList.push(r);
      continue;
    }
    if (r.chapter_no !== null && !isExtraReport(r)) {
      mainList.push(r);
    } else if (isPrologueReport(r)) {
      mainList.push(r);
    } else {
      poolList.push(r);
    }
  }

  mainList.sort(compareSmart);
  poolList.sort((a, b) => compareChineseNatural(a.file_name, b.file_name));

  return {
    left: poolList.map((r) => ({ path: r.path, volume_id: null })),
    right: mainList.map((r) => ({ path: r.path, volume_id: null })),
  };
}

function sortQueueItems(
  items: MergeQueueItem[],
  reportMap: Map<string, ChapterReport>,
  sortMode: SortMode
): MergeQueueItem[] {
  const next = [...items];
  if (sortMode === "reverse") {
    return next.reverse();
  }
  next.sort((ia, ib) => {
    const a = reportMap.get(ia.path);
    const b = reportMap.get(ib.path);
    if (!a || !b) return 0;
    if (sortMode === "smart") return compareSmart(a, b);
    if (sortMode === "name") return compareChineseNatural(a.file_name, b.file_name);
    if (sortMode === "mtime") {
      const ta = a.modified_ts ?? 0;
      const tb = b.modified_ts ?? 0;
      if (ta !== tb) return ta - tb;
      return compareChineseNatural(a.file_name, b.file_name);
    }
    return 0;
  });
  return next;
}

const SORT_OPTIONS = [
  { value: "smart", label: "智能章号排序" },
  { value: "name", label: "文件名自然排序" },
  { value: "mtime", label: "修改时间（旧→新）" },
  { value: "reverse", label: "倒序翻转" },
];

export const MergeView: React.FC<Props> = ({
  orderedReports,
  defaultOutput,
  mode,
  formatOptions,
  onReorder,
  onGoFormat,
  onInspectChapter,
  onBuilt,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [resetFlash, setResetFlash] = useState(false);

  // 双栏编排状态
  const [leftItems, setLeftItems] = useState<MergeQueueItem[]>([]);
  const [rightItems, setRightItems] = useState<MergeQueueItem[]>([]);
  const [leftSort, setLeftSort] = useState<SortMode>("name");
  const [extrasCollapsed, setExtrasCollapsed] = useState<boolean>(() => {
    return localStorage.getItem("novelforge_merge_extras_collapsed") === "1";
  });

  useEffect(() => {
    localStorage.setItem("novelforge_merge_extras_collapsed", extrasCollapsed ? "1" : "0");
  }, [extrasCollapsed]);

  // 单侧高亮选中（两侧互斥，避免底部浮条产生歧义）
  const [selSide, setSelSide] = useState<ColumnSide | null>(null);
  const [selPaths, setSelPaths] = useState<Set<string>>(new Set());
  const lastClickRef = useRef<{ section: "left-main" | "left-extra" | "right"; index: number } | null>(null);

  // 底部浮条的“插入/移动到第 N 位”输入
  const [targetPosInput, setTargetPosInput] = useState<string>("1");

  // 批量拖拽状态（采用 Pointer Events，完全绕开 Tauri WebView2 对 HTML5 拖拽的拦截）
  const [dragState, setDragState] = useState<{
    paths: string[];
    sourceSide: ColumnSide;
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const suppressClickRef = useRef<boolean>(false);

  // 第 2 步：导出设置
  const [outputPath, setOutputPath] = useState(defaultOutput);
  const [bookTitle, setBookTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [synopsis, setSynopsis] = useState("");
  const [includeToc, setIncludeToc] = useState(false);
  const [missingHeadingMode, setMissingHeadingMode] = useState<"filename" | "omit">("filename");
  const [headingAfterBlanks, setHeadingAfterBlanks] = useState<number>(1);
  const [chapterGapBlanks, setChapterGapBlanks] = useState<number>(2);
  const [dividerPreset, setDividerPreset] = useState<string>("none");
  const [customDivider, setCustomDivider] = useState("");
  const [exportFormat, setExportFormat] = useState<"txt">("txt");
  const [showFormatMenu, setShowFormatMenu] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reportMap = useMemo(() => {
    const m = new Map<string, ChapterReport>();
    for (const r of orderedReports) m.set(r.path, r);
    return m;
  }, [orderedReports]);

  // 持久化存储键：同目录书稿以目录路径为键（改名/增删单章也能保留其余已排顺序），混合手选以文件集合为键
  const bookStorageKey = useMemo(() => {
    if (orderedReports.length === 0) return "";
    const dirs = new Set(
      orderedReports.map((r) => r.path.replace(/[\\/][^\\/]+$/, "").toLowerCase())
    );
    if (dirs.size === 1) {
      return `dir:${Array.from(dirs)[0]}`;
    }
    return `files:${orderedReports.map((r) => r.path.toLowerCase()).sort().join("|")}`;
  }, [orderedReports]);

  const MERGE_ORDER_STORAGE_KEY = "novelforge_merge_order_v2";
  const hydratedKeyRef = useRef<string>("");

  // 仅收集与合订本直接相关的问题（空文件/读取失败 + 重复章号 + 内容与文件名均无章名），不混入预设排版格式问题
  const mergeRowIssuesByPath = useMemo(() => {
    const byNo = new Map<number, ChapterReport[]>();
    for (const r of orderedReports) {
      if (r.chapter_no !== null && r.chapter_no > 0) {
        const arr = byNo.get(r.chapter_no) ?? [];
        arr.push(r);
        byNo.set(r.chapter_no, arr);
      }
    }
    const map = new Map<string, string[]>();
    for (const r of orderedReports) {
      const items: string[] = [];
      for (const d of r.issues) {
        if (d.level === "error" && MERGE_BLOCKING_CODES.has(d.code)) {
          items.push(d.message);
        }
      }
      if (r.chapter_no !== null && r.chapter_no > 0) {
        const dupGroup = byNo.get(r.chapter_no) ?? [];
        if (dupGroup.length >= 2) {
          const others = dupGroup.filter((o) => o.path !== r.path).map((o) => o.file_name);
          items.push(`与「${others.join("、")}」重复章号（第 ${r.chapter_no} 章），已自动暂存左侧`);
        }
      }
      if (
        !isMergeBlocked(r) &&
        r.heading_status === "unrecognized" &&
        !isPrologueReport(r) &&
        !isExtraReport(r)
      ) {
        items.push("正文与文件名均未识别出章名，建议先去「批量格式化」补充章名");
      }
      if (items.length > 0) {
        map.set(r.path, items);
      }
    }
    return map;
  }, [orderedReports]);

  const readSavedArrangement = (key: string): { left: string[]; right: string[] } | null => {
    if (!key) return null;
    try {
      const raw = localStorage.getItem(MERGE_ORDER_STORAGE_KEY);
      if (!raw) return null;
      const store = JSON.parse(raw) as Record<
        string,
        { left: string[]; right: string[]; updatedAt: number }
      >;
      const entry = store[key];
      if (entry && Array.isArray(entry.left) && Array.isArray(entry.right)) {
        return { left: entry.left, right: entry.right };
      }
    } catch {
      // 忽略损坏缓存
    }
    return null;
  };

  const writeSavedArrangement = (key: string, left: MergeQueueItem[], right: MergeQueueItem[]) => {
    if (!key) return;
    try {
      const raw = localStorage.getItem(MERGE_ORDER_STORAGE_KEY);
      const store: Record<string, { left: string[]; right: string[]; updatedAt: number }> = raw
        ? JSON.parse(raw)
        : {};
      store[key] = {
        left: left.map((x) => x.path),
        right: right.map((x) => x.path),
        updatedAt: Date.now(),
      };
      // 最多保留最近 20 本书稿的编排记录，防止无限增长
      const entries = Object.entries(store);
      if (entries.length > 20) {
        entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
        const trimmed = Object.fromEntries(entries.slice(0, 20));
        localStorage.setItem(MERGE_ORDER_STORAGE_KEY, JSON.stringify(trimmed));
      } else {
        localStorage.setItem(MERGE_ORDER_STORAGE_KEY, JSON.stringify(store));
      }
    } catch {
      // 忽略存储配额等异常
    }
  };

  // 初始化或文件集合变化时：优先恢复已保存的编排顺序，并增量合并新增/删除的文件
  const prevFilesSigRef = useRef<string>("");
  useEffect(() => {
    const filesSig = orderedReports.map((r) => r.path).sort().join("|");
    if (filesSig === prevFilesSigRef.current && hydratedKeyRef.current === bookStorageKey) {
      return;
    }
    prevFilesSigRef.current = filesSig;

    const validPaths = new Set(orderedReports.map((r) => r.path));
    const saved = readSavedArrangement(bookStorageKey);

    if (saved) {
      const seen = new Set<string>();
      const nextRight: MergeQueueItem[] = [];
      const nextLeft: MergeQueueItem[] = [];

      for (const p of saved.right) {
        if (validPaths.has(p) && !seen.has(p)) {
          seen.add(p);
          nextRight.push({ path: p });
        }
      }
      for (const p of saved.left) {
        if (validPaths.has(p) && !seen.has(p)) {
          seen.add(p);
          nextLeft.push({ path: p });
        }
      }

      // 增量处理中途新增或重命名后的文件
      const newcomers = orderedReports.filter((r) => !seen.has(r.path));
      if (newcomers.length > 0) {
        const part = autoPartition(newcomers);
        nextRight.push(...part.right);
        nextLeft.push(...part.left);
      }

      setLeftItems(nextLeft);
      setRightItems(nextRight);
    } else {
      const { left, right } = autoPartition(orderedReports);
      setLeftItems(left);
      setRightItems(right);
    }

    if (hydratedKeyRef.current !== bookStorageKey) {
      setSelSide(null);
      setSelPaths(new Set());
      lastClickRef.current = null;
      setStep(1);
    }
    hydratedKeyRef.current = bookStorageKey;
  }, [orderedReports, bookStorageKey]);

  // 每次用户调整左右栏顺序后自动持久化到 localStorage
  useEffect(() => {
    if (!bookStorageKey || hydratedKeyRef.current !== bookStorageKey) return;
    if (leftItems.length === 0 && rightItems.length === 0 && orderedReports.length > 0) return;
    writeSavedArrangement(bookStorageKey, leftItems, rightItems);
  }, [bookStorageKey, leftItems, rightItems, orderedReports.length]);

  useEffect(() => {
    if (defaultOutput) setOutputPath(defaultOutput);
  }, [defaultOutput]);

  // 选中切换时更新默认插入位置
  useEffect(() => {
    if (selSide === "left") {
      setTargetPosInput(String(rightItems.length + 1));
    } else if (selSide === "right") {
      setTargetPosInput("1");
    }
  }, [selSide, selPaths.size, rightItems.length]);

  const rightReports = useMemo(
    () =>
      rightItems
        .map((it) => reportMap.get(it.path))
        .filter((r): r is ChapterReport => Boolean(r)),
    [rightItems, reportMap]
  );

  const blockedInRight = useMemo(
    () => rightReports.filter((r) => isMergeBlocked(r)),
    [rightReports]
  );
  const unrecognizedInRight = useMemo(
    () =>
      rightReports.filter(
        (r) =>
          !isMergeBlocked(r) &&
          r.heading_status === "unrecognized" &&
          !isPrologueReport(r) &&
          !isExtraReport(r)
      ),
    [rightReports]
  );
  const missingHeadingInRight = useMemo(
    () => rightReports.filter((r) => r.heading === null).length,
    [rightReports]
  );
  const totalRightWords = useMemo(
    () => rightReports.reduce((sum, r) => sum + (!isMergeBlocked(r) ? r.counts.with_punct : 0), 0),
    [rightReports]
  );

  // 同步通知父组件顺序（保持全局顺序记录一致）
  const syncParentOrder = (nextRight: MergeQueueItem[], nextLeft: MergeQueueItem[]) => {
    onReorder([...nextRight.map((i) => i.path), ...nextLeft.map((i) => i.path)]);
  };

  // 左侧拆分为「待安排与未入书」（上栏）与「番外与附篇」（下栏，无番外时不显示）
  const { leftMainEntries, leftExtraEntries } = useMemo(() => {
    const main: { item: MergeQueueItem; origIdx: number }[] = [];
    const extra: { item: MergeQueueItem; origIdx: number }[] = [];
    leftItems.forEach((item, origIdx) => {
      const ch = reportMap.get(item.path);
      if (ch && isExtraReport(ch) && ch.chapter_no === null && !isMergeBlocked(ch)) {
        extra.push({ item, origIdx });
      } else {
        main.push({ item, origIdx });
      }
    });
    return { leftMainEntries: main, leftExtraEntries: extra };
  }, [leftItems, reportMap]);

  const rightEntries = useMemo(
    () => rightItems.map((item, origIdx) => ({ item, origIdx })),
    [rightItems]
  );

  // 全选框 ref
  const leftMainAllRef = useRef<HTMLInputElement | null>(null);
  const leftExtraAllRef = useRef<HTMLInputElement | null>(null);
  const rightAllRef = useRef<HTMLInputElement | null>(null);

  const leftMainSelectedCount =
    selSide === "left" ? leftMainEntries.filter((e) => selPaths.has(e.item.path)).length : 0;
  const leftMainAllSelected =
    leftMainEntries.length > 0 && leftMainSelectedCount === leftMainEntries.length;
  const leftMainSomeSelected =
    leftMainSelectedCount > 0 && leftMainSelectedCount < leftMainEntries.length;

  const leftExtraSelectedCount =
    selSide === "left" ? leftExtraEntries.filter((e) => selPaths.has(e.item.path)).length : 0;
  const leftExtraAllSelected =
    leftExtraEntries.length > 0 && leftExtraSelectedCount === leftExtraEntries.length;
  const leftExtraSomeSelected =
    leftExtraSelectedCount > 0 && leftExtraSelectedCount < leftExtraEntries.length;

  const rightAllSelected =
    rightItems.length > 0 && selSide === "right" && selPaths.size === rightItems.length;
  const rightSomeSelected =
    selSide === "right" && selPaths.size > 0 && selPaths.size < rightItems.length;

  useEffect(() => {
    if (leftMainAllRef.current) leftMainAllRef.current.indeterminate = leftMainSomeSelected;
    if (leftExtraAllRef.current) leftExtraAllRef.current.indeterminate = leftExtraSomeSelected;
    if (rightAllRef.current) rightAllRef.current.indeterminate = rightSomeSelected;
  }, [leftMainSomeSelected, leftExtraSomeSelected, rightSomeSelected]);

  const clearSelection = () => {
    setSelSide(null);
    setSelPaths(new Set());
    lastClickRef.current = null;
  };

  const toggleSelectGroup = (side: ColumnSide, groupPaths: string[]) => {
    if (groupPaths.length === 0) return;
    const allIn = selSide === side && groupPaths.every((p) => selPaths.has(p));
    const next = selSide === side ? new Set(selPaths) : new Set<string>();
    if (allIn) {
      for (const p of groupPaths) next.delete(p);
    } else {
      for (const p of groupPaths) next.add(p);
    }
    if (next.size === 0) {
      clearSelection();
    } else {
      setSelSide(side);
      setSelPaths(next);
      lastClickRef.current = null;
    }
  };

  const handleRowSelect = (
    side: ColumnSide,
    section: "left-main" | "left-extra" | "right",
    visualPaths: string[],
    visualIdx: number,
    path: string,
    shiftKey: boolean
  ) => {
    if (shiftKey && lastClickRef.current && lastClickRef.current.section === section) {
      const start = Math.min(lastClickRef.current.index, visualIdx);
      const end = Math.max(lastClickRef.current.index, visualIdx);
      const next = selSide === side ? new Set(selPaths) : new Set<string>();
      for (let i = start; i <= end; i++) {
        if (visualPaths[i]) next.add(visualPaths[i]);
      }
      setSelSide(side);
      setSelPaths(next);
      return;
    }

    const next = selSide === side ? new Set(selPaths) : new Set<string>();
    if (next.has(path)) next.delete(path);
    else next.add(path);

    if (next.size === 0) {
      clearSelection();
    } else {
      setSelSide(side);
      setSelPaths(next);
      lastClickRef.current = { section, index: visualIdx };
    }
  };

  /** 核心批量移动函数：将一组路径按当前相对顺序插入到目标列的 targetIndex */
  const moveBatchTo = (pathsToMove: string[], targetSide: ColumnSide, targetIndex: number) => {
    if (pathsToMove.length === 0) return;
    const moveSet = new Set(pathsToMove);

    // 按当前在原列中的顺序提取对象
    const itemByPath = new Map<string, MergeQueueItem>();
    for (const it of leftItems) itemByPath.set(it.path, it);
    for (const it of rightItems) itemByPath.set(it.path, it);

    const movingItems = pathsToMove
      .map((p) => itemByPath.get(p))
      .filter((it): it is MergeQueueItem => Boolean(it));
    if (movingItems.length === 0) return;

    const targetList = targetSide === "left" ? leftItems : rightItems;
    const otherList = targetSide === "left" ? rightItems : leftItems;

    // 计算目标列中位于 targetIndex 之前且不在 moveSet 里的元素个数，保证同列拖拽落点精准
    let adjustedIndex = 0;
    const clampedTarget = Math.max(0, Math.min(targetIndex, targetList.length));
    for (let i = 0; i < clampedTarget; i++) {
      if (!moveSet.has(targetList[i].path)) adjustedIndex++;
    }

    const nextTarget = targetList.filter((it) => !moveSet.has(it.path));
    nextTarget.splice(adjustedIndex, 0, ...movingItems);
    const nextOther = otherList.filter((it) => !moveSet.has(it.path));

    const nextLeft = targetSide === "left" ? nextTarget : nextOther;
    const nextRight = targetSide === "right" ? nextTarget : nextOther;

    setLeftItems(nextLeft);
    setRightItems(nextRight);
    syncParentOrder(nextRight, nextLeft);
  };

  // 获取某侧当前选中的有序路径列表
  const getOrderedSelectedPaths = (side: ColumnSide): string[] => {
    if (selSide !== side || selPaths.size === 0) return [];
    const list = side === "left" ? leftItems : rightItems;
    return list.filter((it) => selPaths.has(it.path)).map((it) => it.path);
  };

  // 快捷操作：单章移到右侧末尾 / 移回左侧
  const quickMoveToRight = (path: string) => {
    moveBatchTo([path], "right", rightItems.length);
    if (selPaths.has(path)) {
      const next = new Set(selPaths);
      next.delete(path);
      if (next.size === 0) clearSelection();
      else setSelPaths(next);
    }
  };

  const quickMoveToLeft = (path: string) => {
    moveBatchTo([path], "left", leftItems.length);
    if (selPaths.has(path)) {
      const next = new Set(selPaths);
      next.delete(path);
      if (next.size === 0) clearSelection();
      else setSelPaths(next);
    }
  };

  // 顶部快捷操作：智能自动分列 / 全部移回左侧
  const handleAutoPartition = () => {
    const { left, right } = autoPartition(orderedReports);
    setLeftItems(left);
    setRightItems(right);
    setLeftSort("name");
    clearSelection();
    syncParentOrder(right, left);
    setResetFlash(true);
    window.setTimeout(() => setResetFlash(false), 1200);
  };

  const handleMoveAllToLeft = () => {
    if (rightItems.length === 0) return;
    const merged = [...leftItems, ...rightItems];
    setLeftItems(merged);
    setRightItems([]);
    clearSelection();
    syncParentOrder([], merged);
  };

  // 单列排序
  const handleColumnSort = (side: ColumnSide, sortMode: SortMode) => {
    if (side === "left") {
      const nextLeft = sortQueueItems(leftItems, reportMap, sortMode);
      setLeftItems(nextLeft);
      syncParentOrder(rightItems, nextLeft);
    } else {
      const nextRight = sortQueueItems(rightItems, reportMap, sortMode);
      setRightItems(nextRight);
      syncParentOrder(nextRight, leftItems);
    }
  };

  // 底部浮条按钮操作
  const handleCapsuleApplyPosition = () => {
    const parsed = parseInt(targetPosInput, 10);
    if (selSide === "left") {
      const batch = getOrderedSelectedPaths("left");
      const idx = Number.isNaN(parsed)
        ? rightItems.length
        : Math.max(0, Math.min(parsed - 1, rightItems.length));
      moveBatchTo(batch, "right", idx);
      clearSelection();
    } else if (selSide === "right") {
      const batch = getOrderedSelectedPaths("right");
      const maxPos = Math.max(1, rightItems.length);
      const targetHuman = Number.isNaN(parsed) ? 1 : Math.max(1, Math.min(parsed, maxPos));
      // 移动到第 targetHuman 位（1-based）：先剔除自身后插入到 targetHuman - 1
      const moveSet = new Set(batch);
      const movingItems = rightItems.filter((it) => moveSet.has(it.path));
      const remaining = rightItems.filter((it) => !moveSet.has(it.path));
      const insertAt = Math.max(0, Math.min(targetHuman - 1, remaining.length));
      remaining.splice(insertAt, 0, ...movingItems);
      setRightItems(remaining);
      syncParentOrder(remaining, leftItems);
      clearSelection();
    }
  };

  const handleCapsuleSecondary = () => {
    if (selSide === "left") {
      const batch = getOrderedSelectedPaths("left");
      moveBatchTo(batch, "right", rightItems.length);
      clearSelection();
    } else if (selSide === "right") {
      const batch = getOrderedSelectedPaths("right");
      moveBatchTo(batch, "left", leftItems.length);
      clearSelection();
    }
  };

  // 保持最新回调引用，供 window pointerup 监听器安全调用
  const moveBatchRef = useRef(moveBatchTo);
  moveBatchRef.current = moveBatchTo;
  const clearSelectionRef = useRef(clearSelection);
  clearSelectionRef.current = clearSelection;
  const selSideRef = useRef(selSide);
  selSideRef.current = selSide;

  // Pointer Events 批量拖拽处理（兼容 Tauri v2 WebView2，丝滑跟随 + 边缘自动滚动）
  const handleRowPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    side: ColumnSide,
    path: string
  ) => {
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement;
    if (targetEl.closest("input, button")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const batch =
      selSide === side && selPaths.has(path)
        ? getOrderedSelectedPaths(side)
        : [path];
    const rep = reportMap.get(path);
    const label =
      batch.length > 1
        ? `拖动 ${batch.length} 章`
        : rep?.file_name || "拖动 1 章";

    let dragging = false;

    const computeDropTarget = (clientX: number, clientY: number): DropTarget | null => {
      const els = document.elementsFromPoint(clientX, clientY);
      for (const el of els) {
        if (!(el instanceof HTMLElement)) continue;
        const gapEl = el.closest<HTMLElement>("[data-arrange-gap]");
        if (gapEl) {
          const gSide = gapEl.dataset.side as ColumnSide | undefined;
          const gIdx = Number(gapEl.dataset.idx);
          if (gSide && !Number.isNaN(gIdx)) {
            return { side: gSide, index: gIdx };
          }
        }
        const rowEl = el.closest<HTMLElement>("[data-arrange-row]");
        if (rowEl) {
          const rSide = rowEl.dataset.side as ColumnSide | undefined;
          const rIdx = Number(rowEl.dataset.idx);
          if (rSide && !Number.isNaN(rIdx)) {
            const rect = rowEl.getBoundingClientRect();
            const isBottomHalf = clientY > rect.top + rect.height / 2;
            return { side: rSide, index: isBottomHalf ? rIdx + 1 : rIdx };
          }
        }
        const colEl = el.closest<HTMLElement>("[data-arrange-col]");
        if (colEl) {
          const cSide = colEl.dataset.side as ColumnSide | undefined;
          const cCount = Number(colEl.dataset.count);
          if (cSide && !Number.isNaN(cCount)) {
            return { side: cSide, index: cCount };
          }
        }
      }
      return null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!dragging) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dx * dx + dy * dy < 25) return;
        dragging = true;
        document.body.classList.add("is-dragging-chapters");
      }
      ev.preventDefault();

      // 边缘自动滚动
      const els = document.elementsFromPoint(ev.clientX, ev.clientY);
      for (const el of els) {
        if (el instanceof HTMLElement && el.classList.contains("arrange-list")) {
          const rect = el.getBoundingClientRect();
          if (ev.clientY < rect.top + 38) el.scrollTop -= 12;
          else if (ev.clientY > rect.bottom - 38) el.scrollTop += 12;
          break;
        }
      }

      const nextTarget = computeDropTarget(ev.clientX, ev.clientY);
      dropTargetRef.current = nextTarget;
      setDropTarget(nextTarget);
      setDragState({ paths: batch, sourceSide: side, label, x: ev.clientX, y: ev.clientY });
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      document.body.classList.remove("is-dragging-chapters");
    };

    const onPointerUp = () => {
      cleanup();
      if (dragging) {
        suppressClickRef.current = true;
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 60);
        const finalTarget = dropTargetRef.current;
        if (finalTarget && batch.length > 0) {
          moveBatchRef.current(batch, finalTarget.side, finalTarget.index);
          if (selSideRef.current && selSideRef.current !== finalTarget.side) {
            clearSelectionRef.current();
          }
        }
        dropTargetRef.current = null;
        setDropTarget(null);
        setDragState(null);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  // 第 2 步：导出执行
  const effectiveDivider =
    dividerPreset === "none"
      ? null
      : dividerPreset === "custom"
        ? customDivider.trim() || null
        : dividerPreset;

  const handleBrowse = async () => {
    const picked = await api.pickSavePath(outputPath || undefined);
    if (picked) setOutputPath(picked);
  };

  const [showStep2Confirm, setShowStep2Confirm] = useState(false);

  // 推算右侧成书队列的预期起始章号（序章不视作第 1 章；全书或有序章时从第 1 章起算，纯中后段分卷则不误报前面的章号）
  const expectedStartChapterNo = useMemo(() => {
    const rightNums = rightReports
      .map((ch) => ch.chapter_no)
      .filter((n): n is number => n !== null && n > 0);
    if (rightNums.length === 0) return null;

    const rightMin = Math.min(...rightNums);
    const hasPrologue = rightReports.some((ch) => isPrologueReport(ch));
    const allNums = orderedReports
      .map((ch) => ch.chapter_no)
      .filter((n): n is number => n !== null && n > 0);
    const allMin = allNums.length > 0 ? Math.min(...allNums) : rightMin;

    if (hasPrologue || rightMin <= 10 || allMin === 1) {
      return 1;
    }
    return Math.min(rightMin, allMin);
  }, [rightReports, orderedReports]);

  // 第 1 步进入第 2 步前检测疑似缺章与重复章号，用于二次确认
  const rightSequenceAnomalies = useMemo(() => {
    const anomalies: string[] = [];
    const byNo = new Map<number, string[]>();
    const nums: number[] = [];
    for (const ch of rightReports) {
      if (ch.chapter_no !== null && ch.chapter_no > 0) {
        nums.push(ch.chapter_no);
        const arr = byNo.get(ch.chapter_no) ?? [];
        arr.push(ch.file_name);
        byNo.set(ch.chapter_no, arr);
      }
    }
    for (const [no, files] of Array.from(byNo.entries()).sort((a, b) => a[0] - b[0])) {
      if (files.length >= 2) {
        anomalies.push(`重复章号 · 第 ${no} 章：${files.join("、")}`);
      }
    }
    if (nums.length >= 1 && expectedStartChapterNo !== null) {
      const uniqueSorted = Array.from(new Set(nums)).sort((a, b) => a - b);
      const sample: number[] = [];
      let totalMissing = 0;
      let prev = expectedStartChapterNo - 1;
      for (const curr of uniqueSorted) {
        if (curr > prev + 1) {
          totalMissing += curr - prev - 1;
          for (let n = prev + 1; n < curr && sample.length < MAX_MISSING_PREVIEW; n++) {
            sample.push(n);
          }
        }
        prev = curr;
      }
      if (totalMissing > 0) {
        anomalies.push(formatMissingChapters(sample, totalMissing));
      }
    }
    if (unrecognizedInRight.length > 0) {
      const names = unrecognizedInRight.slice(0, 3).map((r) => r.file_name).join("、");
      anomalies.push(
        `正文与文件名均无章名（共 ${unrecognizedInRight.length} 章）：${names}${unrecognizedInRight.length > 3 ? " 等" : ""}`
      );
    }
    return anomalies;
  }, [rightReports, expectedStartChapterNo, unrecognizedInRight]);

  // 常规提示（非警告）：合并导出与预设格式解耦，仅保留合并相关提示
  const step2InfoItems = useMemo<string[]>(() => [], []);

  const step2NoticeSections = useMemo<ConfirmModalSection[]>(() => {
    const secs: ConfirmModalSection[] = [];
    if (rightSequenceAnomalies.length > 0) {
      secs.push({
        tone: "warn",
        title: "章序提醒",
        items: rightSequenceAnomalies,
      });
    }
    if (step2InfoItems.length > 0) {
      secs.push({
        tone: "info",
        title: "常规提示",
        items: step2InfoItems,
      });
    }
    return secs;
  }, [rightSequenceAnomalies, step2InfoItems]);

  const handleGoToStep2 = () => {
    if (rightItems.length === 0 || step === 2) return;
    if (step2NoticeSections.length > 0) {
      setShowStep2Confirm(true);
      return;
    }
    setStep(2);
  };

  const handleBuild = async () => {
    if (rightReports.length === 0) {
      setError("右侧成书顺序队列为空，请先在第 1 步编排至少 1 个章节");
      return;
    }
    if (blockedInRight.length > 0) {
      setError(
        `成书队列中有 ${blockedInRight.length} 章存在阻断错误，请移回左侧或先去「批量格式化」修复`
      );
      return;
    }
    if (!outputPath.trim()) {
      setError("请填写输出文件路径");
      return;
    }
    setBuilding(true);
    setError(null);
    const mergeOpts: MergeOptions = {
      book_title: bookTitle.trim() || null,
      author: author.trim() || null,
      synopsis: synopsis.trim() || null,
      include_toc: includeToc,
      chapter_divider: effectiveDivider,
      auto_insert_heading: missingHeadingMode === "filename",
      heading_after_blank_lines: headingAfterBlanks,
      chapter_gap_blank_lines: chapterGapBlanks,
    };
    try {
      const res = await api.buildCompendium(
        rightReports.map((c) => c.path),
        mode,
        formatOptions,
        mergeOpts,
        outputPath.trim()
      );
      onBuilt(
        `整本文件已导出：${res.output_path}（共 ${res.chapter_count} 章，正文 ${res.chars_with_punct.toLocaleString()} 字）`
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBuilding(false);
    }
  };

  const renderColumnList = (
    side: ColumnSide,
    entries: { item: MergeQueueItem; origIdx: number }[],
    section: "left-main" | "left-extra" | "right"
  ) => {
    const dragSet = new Set(dragState?.paths ?? []);
    const totalSideCount = side === "left" ? leftItems.length : rightItems.length;
    const isEmptyDrop = entries.length === 0 && dropTarget?.side === side;
    const visualPaths = entries.map((e) => e.item.path);

    if (entries.length === 0) {
      return (
        <div
          data-arrange-col="true"
          data-side={side}
          data-count={totalSideCount}
          className={`arrange-empty ${isEmptyDrop ? "drop-active" : ""}`}
        >
          {side === "left" ? (
            <>
              <CheckCircle2 size={22} style={{ color: "var(--ok)", opacity: 0.85 }} />
              <div className="arrange-empty-title">
                {leftExtraEntries.length > 0 ? "常规待安排章节已清空" : "全部章节已编排入书"}
              </div>
              <div className="arrange-empty-sub">
                {leftExtraEntries.length > 0
                  ? "下方仍有番外与附篇可按需拖入右侧，也可将右侧章节拖回暂存"
                  : "可将右侧暂不合订的章节或番外拖回此处暂存"}
              </div>
            </>
          ) : (
            <>
              <BookOpenCheck size={22} style={{ color: "var(--muted)", opacity: 0.7 }} />
              <div className="arrange-empty-title">成书顺序队列为空</div>
              <div className="arrange-empty-sub">
                从左侧拖拽或批量勾选移入章节，按此顺序原样拼接整本
              </div>
            </>
          )}
        </div>
      );
    }

    let lastNumberedNo: number | null = null;

    return (
      <div
        data-arrange-col="true"
        data-side={side}
        data-count={totalSideCount}
        className={`arrange-list ${section === "left-extra" ? "arrange-extra-list" : ""}`}
      >
        {entries.map(({ item, origIdx }, visualIdx) => {
          const ch = reportMap.get(item.path);
          if (!ch) return null;

          let gapInfo: { from: number; to: number } | null = null;
          if (side === "right" && ch.chapter_no !== null && ch.chapter_no > 0) {
            if (lastNumberedNo === null) {
              if (expectedStartChapterNo !== null && ch.chapter_no > expectedStartChapterNo) {
                gapInfo = { from: expectedStartChapterNo, to: ch.chapter_no - 1 };
              }
            } else if (ch.chapter_no > lastNumberedNo + 1) {
              gapInfo = { from: lastNumberedNo + 1, to: ch.chapter_no - 1 };
            }
            lastNumberedNo = ch.chapter_no;
          }

          const isSelected = selSide === side && selPaths.has(ch.path);
          const isDragging = dragSet.has(ch.path);
          const isGapDropActive =
            Boolean(gapInfo) && dropTarget?.side === side && dropTarget.index === origIdx;
          const showTopLine = !gapInfo && dropTarget?.side === side && dropTarget.index === origIdx;
          const showBottomLine =
            visualIdx === entries.length - 1 &&
            dropTarget?.side === side &&
            dropTarget.index === totalSideCount;

          return (
            <React.Fragment key={ch.path}>
              {gapInfo && (
                <div
                  data-arrange-gap="true"
                  data-side={side}
                  data-idx={origIdx}
                  className={`arrange-gap-hint ${isGapDropActive ? "drop-active" : ""}`}
                  title="可将左侧章节直接拖放到此虚线处补位"
                >
                  <span className="arrange-gap-line" />
                  <span className="arrange-gap-pill">
                    {isGapDropActive
                      ? formatMissingGapDropLabel(gapInfo.from, gapInfo.to)
                      : formatMissingGapLabel(gapInfo.from, gapInfo.to)}
                  </span>
                  <span className="arrange-gap-line" />
                </div>
              )}
              <div
                data-arrange-row="true"
                data-side={side}
                data-idx={origIdx}
                className={`arrange-row ${isSelected ? "selected" : ""} ${isDragging ? "dragging" : ""} ${showTopLine ? "drop-line-top" : ""} ${showBottomLine ? "drop-line-bottom" : ""}`}
                onPointerDown={(e) => handleRowPointerDown(e, side, ch.path)}
                onClick={(e) => {
                  if (suppressClickRef.current) return;
                  handleRowSelect(side, section, visualPaths, visualIdx, ch.path, e.shiftKey);
                }}
              >
                <span className="arrange-grip" title="按住拖拽排序或跨栏移动（已勾选多章时将整批拖动）">
                  <GripVertical size={14} />
                </span>

                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => {}}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRowSelect(side, section, visualPaths, visualIdx, ch.path, e.shiftKey);
                  }}
                />

                {side === "right" && (
                  <span className="arrange-seq">{visualIdx + 1}</span>
                )}

                <div className="arrange-main">
                  <span className="arrange-title" title={ch.file_name}>
                    {ch.file_name}
                  </span>
                  {(() => {
                    const rowIssues = mergeRowIssuesByPath.get(ch.path);
                    if (!rowIssues || rowIssues.length === 0) return null;
                    return (
                      <ModernTooltip
                        placement="bottom-left"
                        variant="danger"
                        width={295}
                        content={
                          <div className="issue-tooltip-body">
                            <div className="issue-tooltip-title">
                              <AlertCircle size={13} />
                              <span>检测到 {rowIssues.length} 项问题</span>
                            </div>
                            <ul className="issue-tooltip-list">
                              {rowIssues.slice(0, 5).map((msg, i) => (
                                <li key={i}>{msg}</li>
                              ))}
                            </ul>
                            {rowIssues.length > 5 && (
                              <div className="issue-tooltip-more">
                                其余 {rowIssues.length - 5} 项请点击 ↗ 去「批量格式化」查看详情
                              </div>
                            )}
                          </div>
                        }
                      >
                        <span
                          className="issue-icon-trigger"
                          aria-label="存在检测到的问题"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <AlertCircle size={12} />
                        </span>
                      </ModernTooltip>
                    );
                  })()}
                  {section !== "left-extra" && !isMergeBlocked(ch) && isExtraReport(ch) && ch.chapter_no === null && (
                    <span className="mini-tag">番外/附篇</span>
                  )}
                </div>

                <span className="arrange-words">
                  {ch.counts.with_punct.toLocaleString()} 字
                </span>

                {onInspectChapter && (
                  <button
                    type="button"
                    className="arrange-quick-btn"
                    title="去「批量格式化」查看此章"
                    onClick={(e) => {
                      e.stopPropagation();
                      onInspectChapter(ch.path);
                    }}
                  >
                    <ExternalLink size={13} />
                  </button>
                )}

                {side === "left" ? (
                  <button
                    type="button"
                    className="arrange-quick-btn"
                    title="移入右侧队列末尾"
                    onClick={(e) => {
                      e.stopPropagation();
                      quickMoveToRight(ch.path);
                    }}
                  >
                    <ArrowRight size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="arrange-quick-btn"
                    title="移回左侧待安排区"
                    onClick={(e) => {
                      e.stopPropagation();
                      quickMoveToLeft(ch.path);
                    }}
                  >
                    <ArrowLeft size={14} />
                  </button>
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  // 第 2 步整本连续流式分页预览（由 Rust 后端按 240 行/页精准切片，短章无缝连看、长章自动跨页）
  const PREVIEW_PAGE_SIZE = 240;
  const [previewPage, setPreviewPage] = useState<number>(1);

  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<CompendiumPreviewPage | null>(null);
  const previewPaperRef = useRef<HTMLDivElement>(null);

  const previewChapterInputs = useMemo<PreviewChapterInput[]>(
    () =>
      rightReports.map((r) => ({
        path: r.path,
        file_name: r.file_name,
        title: r.title,
        heading: r.heading,
        heading_status: r.heading_status,
      })),
    [rightReports]
  );

  const previewMergeOptions = useMemo<MergeOptions>(
    () => ({
      book_title: bookTitle.trim() ? bookTitle.trim() : null,
      author: author.trim() ? author.trim() : null,
      synopsis: synopsis.trim() ? synopsis.trim() : null,
      include_toc: includeToc,
      chapter_divider: effectiveDivider,
      auto_insert_heading: missingHeadingMode === "filename",
      heading_after_blank_lines: headingAfterBlanks,
      chapter_gap_blank_lines: chapterGapBlanks,
    }),
    [
      bookTitle,
      author,
      synopsis,
      includeToc,
      effectiveDivider,
      missingHeadingMode,
      headingAfterBlanks,
      chapterGapBlanks,
    ]
  );

  useEffect(() => {
    if (step !== 2) return;
    if (previewChapterInputs.length === 0) {
      setPreviewData(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      api
        .previewCompendiumPage(
          previewChapterInputs,
          previewMergeOptions,
          previewPage,
          PREVIEW_PAGE_SIZE
        )
        .then((res) => {
          if (cancelled) return;
          setPreviewData(res);
          setPreviewError(null);
          if (res.page !== previewPage) {
            setPreviewPage(res.page);
          }
          setPreviewLoading(false);
          if (previewPaperRef.current) previewPaperRef.current.scrollTop = 0;
        })
        .catch((e) => {
          if (cancelled) return;
          setPreviewError(String(e));
          setPreviewLoading(false);
        });
    }, 90);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [step, previewChapterInputs, previewMergeOptions, previewPage]);

  // 计算当前页所属的章节锚点（供顶部章节下拉框同步显示）
  const activeChapterAnchorIndex = useMemo(() => {
    if (!previewData || previewData.chapter_anchors.length === 0) return 0;
    let matched = 0;
    for (const a of previewData.chapter_anchors) {
      if (a.start_line <= previewData.start_line || a.page === previewData.page) {
        matched = a.index;
      } else {
        break;
      }
    }
    return matched;
  }, [previewData]);

  return (
    <div className="merge-studio">
      {/* 顶部 2 步进度条 */}
      <div className="step-bar">
        <div className="step-pills">
          <button
            type="button"
            className={`step-pill ${step === 1 ? "active" : "done"}`}
            onClick={() => setStep(1)}
          >
            <span className="step-num">{step > 1 ? <Check size={12} /> : "1"}</span>
            <span>编排成书顺序</span>
            <span className="step-meta">已入书 {rightItems.length} 章</span>
          </button>

          <div className="step-connector" />

          <button
            type="button"
            className={`step-pill ${step === 2 ? "active" : ""}`}
            disabled={rightItems.length === 0}
            title={rightItems.length === 0 ? "请先在右侧成书队列中安排至少 1 个章节" : undefined}
            onClick={handleGoToStep2}
          >
            <span className="step-num">2</span>
            <span>分隔与导出设置</span>
            {blockedInRight.length > 0 ? (
              <span className="badge badge-bad" style={{ padding: "1px 6px", fontSize: 10.5 }}>
                {blockedInRight.length} 阻断
              </span>
            ) : (
              <span className="step-meta">原样拼接</span>
            )}
          </button>
        </div>

        <div className="row" style={{ gap: 8 }}>
          {step === 1 ? (
            <>
              {rightItems.length > 0 && step2NoticeSections.length > 0 && (() => {
                const hasWarn = rightSequenceAnomalies.length > 0;
                const totalCount = rightSequenceAnomalies.length + step2InfoItems.length;
                return (
                  <ModernTooltip
                    placement="bottom-right"
                    variant="default"
                    width={330}
                    content={
                      <div className="step-notice-tooltip">
                        {step2NoticeSections.map((sec, sIdx) => (
                          <div key={sIdx} className={`step-notice-group is-${sec.tone}`}>
                            <div className="step-notice-group-title">
                              {sec.tone === "warn" ? <AlertTriangle size={13} /> : <Info size={13} />}
                              <span>{sec.title}</span>
                            </div>
                            <ul className="step-notice-group-list">
                              {sec.items.map((msg, i) => (
                                <li key={i}>{msg}</li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    }
                  >
                    <span
                      className={`step-notice-trigger ${hasWarn ? "is-warn" : "is-info"}`}
                      aria-label={hasWarn ? `查看 ${totalCount} 项提醒` : `查看 ${totalCount} 项提示`}
                    >
                      {hasWarn ? <AlertTriangle size={13} /> : <Info size={13} />}
                      <span>{hasWarn ? `${totalCount} 项提醒` : `${totalCount} 项提示`}</span>
                    </span>
                  </ModernTooltip>
                );
              })()}
              <button
                type="button"
                className="btn btn-primary"
                disabled={rightItems.length === 0}
                onClick={handleGoToStep2}
              >
                下一步：分隔与导出 <ArrowRight size={14} />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() => setStep(1)}
            >
              <ArrowLeft size={14} /> 返回调整顺序
            </button>
          )}
        </div>
      </div>

      {step === 1 ? (
        <div className="arrange-stage">
          {/* 双栏等宽布局（左侧永不收窄） */}
          <div className="arrange-grid">
            {/* 左栏：上方「待安排与未入书」，下方可收起「番外与附篇」（无番外时不显示） */}
            <div className="arrange-left-stack">
              <div className="card arrange-col arrange-col-main">
                <div className="arrange-col-head">
                  <div className="row" style={{ gap: 8, minWidth: 0 }}>
                    <input
                      ref={leftMainAllRef}
                      type="checkbox"
                      checked={leftMainAllSelected}
                      disabled={leftMainEntries.length === 0}
                      onChange={() =>
                        toggleSelectGroup(
                          "left",
                          leftMainEntries.map((e) => e.item.path)
                        )
                      }
                      title="全选 / 取消全选待安排章节"
                    />
                    <strong className="arrange-col-title">待安排与未入书</strong>
                    <span className="badge badge-muted">{leftMainEntries.length} 章</span>
                  </div>

                  <div className="row" style={{ gap: 4 }}>
                    <ModernSelect
                      prefix="排序"
                      minWidth={136}
                      value={leftSort}
                      onChange={(v) => {
                        const m = v as SortMode;
                        setLeftSort(m);
                        handleColumnSort("left", m);
                      }}
                      options={SORT_OPTIONS}
                    />
                    <ModernTooltip
                      placement="bottom-right"
                      width={316}
                      content={
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <div style={{ fontWeight: 650, fontSize: 12.5 }}>排序方式说明</div>
                          <div className="mtooltip-row">
                            <div><strong>智能章号排序</strong>：按序章 → 正文章号升序 → 无章号文件自动整理</div>
                          </div>
                          <div className="mtooltip-row">
                            <div><strong>文件名自然排序</strong>：仅按文件名排，并识别编号中的中文数字（如「第六章 → 第三十二章」「番外一 → 番外十」）</div>
                          </div>
                          <div className="mtooltip-row">
                            <div><strong>修改时间（旧→新）</strong>：按文件保存时间从早到晚排列</div>
                          </div>
                          <div className="mtooltip-row">
                            <div><strong>倒序翻转</strong>：将当前列表顺序整体前后翻转</div>
                          </div>
                        </div>
                      }
                    >
                      <span className="info-trigger-icon" aria-label="排序方式说明">
                        <Info size={13} />
                      </span>
                    </ModernTooltip>
                  </div>
                </div>

                <div className="arrange-col-hint">
                  支持勾选或按住 Shift 连选后整批拖入右侧指定位置
                </div>

                {renderColumnList("left", leftMainEntries, "left-main")}
              </div>

              {leftExtraEntries.length > 0 && (
                <div className={`card arrange-extra-drawer ${extrasCollapsed ? "is-collapsed" : ""}`}>
                  <div
                    className="arrange-extra-head"
                    onClick={() => setExtrasCollapsed((v) => !v)}
                    title={extrasCollapsed ? "点击展开番外与附篇" : "点击收起到底部"}
                  >
                    <div className="row" style={{ gap: 8, minWidth: 0 }}>
                      <input
                        ref={leftExtraAllRef}
                        type="checkbox"
                        checked={leftExtraAllSelected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() =>
                          toggleSelectGroup(
                            "left",
                            leftExtraEntries.map((e) => e.item.path)
                          )
                        }
                        title="全选 / 取消全选番外与附篇"
                      />
                      <strong className="arrange-col-title">番外与附篇</strong>
                      <span className="badge badge-muted">{leftExtraEntries.length} 章</span>
                      <span className="arrange-extra-sub">番外 / 外传 / 后记 / 小剧场 / 设定等</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost arrange-extra-toggle"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExtrasCollapsed((v) => !v);
                      }}
                      aria-label={extrasCollapsed ? "展开番外与附篇" : "收起番外与附篇"}
                    >
                      <span>{extrasCollapsed ? "展开" : "收起"}</span>
                      {extrasCollapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                  </div>

                  <div className="arrange-extra-body" aria-hidden={extrasCollapsed}>
                    <div className="arrange-extra-body-inner">
                      {renderColumnList("left", leftExtraEntries, "left-extra")}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 右栏：成书顺序队列 */}
            <div className="card arrange-col arrange-col-right">
              <div className="arrange-col-head">
                <div className="row" style={{ gap: 8, minWidth: 0 }}>
                  <input
                    ref={rightAllRef}
                    type="checkbox"
                    checked={rightAllSelected}
                    disabled={rightItems.length === 0}
                    onChange={() =>
                      toggleSelectGroup(
                        "right",
                        rightItems.map((i) => i.path)
                      )
                    }
                    title="全选 / 取消全选右侧章节"
                  />
                  <strong className="arrange-col-title">成书顺序队列</strong>
                  <span className="badge badge-ok">{rightItems.length} 章</span>
                  <span className="muted" style={{ fontSize: 11.5, fontVariantNumeric: "tabular-nums" }}>
                    约 {totalRightWords.toLocaleString()} 字
                  </span>
                </div>
              </div>

              <div className="arrange-col-hint">
                导出时将严格按下方 #1 → #{Math.max(1, rightItems.length)} 的顺序原样拼接各章正文
              </div>

              {renderColumnList("right", rightEntries, "right")}
            </div>
          </div>

          {/* 底部居中常驻悬浮工具栏：未选时仅显示常驻快捷操作，选中后展开批量插位/移入，绝不挤压上方双栏 */}
          <div className={`arrange-dock ${selSide && selPaths.size > 0 ? "has-selection" : ""}`}>
            {selSide && selPaths.size > 0 && (
              <>
                <span className="floating-dock-count">
                  已选 <strong>{selPaths.size}</strong> 章
                </span>

                <div className="floating-dock-divider" />

                {(() => {
                  const maxPos = selSide === "left" ? rightItems.length + 1 : Math.max(1, rightItems.length);
                  const curVal = parseInt(targetPosInput, 10);
                  const clampedVal = Number.isFinite(curVal) ? Math.max(1, Math.min(maxPos, curVal)) : 1;
                  return (
                    <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        {selSide === "left" ? "插到第" : "移到第"}
                      </span>
                      <div className="pos-stepper">
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={clampedVal <= 1}
                          onClick={() => setTargetPosInput(String(Math.max(1, clampedVal - 1)))}
                          aria-label="位置减一"
                        >
                          <Minus size={12} />
                        </button>
                        <input
                          type="text"
                          inputMode="numeric"
                          className="pos-stepper-input"
                          value={targetPosInput}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/[^0-9]/g, "");
                            setTargetPosInput(digits);
                          }}
                          onBlur={() => {
                            const n = parseInt(targetPosInput, 10);
                            if (!Number.isFinite(n) || n < 1) setTargetPosInput("1");
                            else if (n > maxPos) setTargetPosInput(String(maxPos));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleCapsuleApplyPosition();
                            else if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setTargetPosInput(String(Math.min(maxPos, clampedVal + 1)));
                            } else if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setTargetPosInput(String(Math.max(1, clampedVal - 1)));
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="pos-stepper-btn"
                          disabled={clampedVal >= maxPos}
                          onClick={() => setTargetPosInput(String(Math.min(maxPos, clampedVal + 1)))}
                          aria-label="位置加一"
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                      <span className="muted" style={{ fontSize: 12.5 }}>位</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-accent-soft"
                        onClick={handleCapsuleApplyPosition}
                      >
                        <CornerDownRight size={13} />
                        {selSide === "left" ? "插入" : "移动"}
                      </button>
                    </div>
                  );
                })()}

                <button
                  type="button"
                  className="btn btn-sm btn-accent-soft"
                  onClick={handleCapsuleSecondary}
                >
                  {selSide === "left" ? (
                    <>
                      追加到末尾 <ArrowRight size={13} />
                    </>
                  ) : (
                    <>
                      <ArrowLeft size={13} /> 移回左侧
                    </>
                  )}
                </button>

                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={clearSelection}
                >
                  取消
                </button>

                <div className="floating-dock-divider" />
              </>
            )}

            <button
              type="button"
              className="btn btn-sm"
              disabled={rightItems.length === 0}
              onClick={handleMoveAllToLeft}
              title="将右侧所有章节移回左侧重新编排"
            >
              <Undo2 size={13} /> 全部移回
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleAutoPartition}
              title="重置为默认智能分列：序章与正文章节按章号入右栏，番外与未识别归左栏"
            >
              {resetFlash ? <Check size={13} /> : <Sparkles size={13} />}
              {resetFlash ? "已重置" : "重置分列"}
            </button>
          </div>

          {/* 跟随鼠标的丝滑拖拽胶囊（按全局 --app-zoom 换算坐标，缩放后也紧贴指针） */}
          {dragState && (() => {
            const rawZoom = parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue("--app-zoom")
            );
            const appZoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
            return (
              <div
                className="drag-floating-pill"
                style={{
                  left: dragState.x / appZoom + 10,
                  top: dragState.y / appZoom + 10,
                }}
              >
                <GripVertical size={13} />
                <span>{dragState.label}</span>
              </div>
            );
          })()}
        </div>
      ) : (
        /* 第 2 步：分隔与导出设置 */
        <div className="merge-step2">
          {/* 仅在存在无法读取/空文件等真正阻断合并的问题时显示顶部提示条 */}
          {blockedInRight.length > 0 && (
            <div className="alert-banner alert-banner-bad">
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <div style={{ flex: 1 }}>
                成书队列中有 <strong>{blockedInRight.length}</strong> 章存在无法合并的错误（如空文件或读取失败），需移回左侧或先修复后再导出。
              </div>
              {onGoFormat && (
                <button type="button" className="btn btn-sm" onClick={onGoFormat}>
                  去批量格式化修复 →
                </button>
              )}
            </div>
          )}

          <div className="merge-step2-grid">
            {/* 左栏：紧凑对齐的导出配置面板 */}
            <div className="card merge-step2-config">
              <div className="merge-config-scroll">
                {/* 分区 1：章名与章间分隔 */}
                <div className="merge-config-section">
                  <div className="row-between">
                    <strong style={{ fontSize: 13.5 }}>章名与章间分隔</strong>
                    <span className="badge badge-muted">原样拼接正文</span>
                  </div>

                  <div>
                    <div className="row-between" style={{ marginBottom: 4 }}>
                      <span className="muted" style={{ fontSize: 12 }}>章节缺少章名时</span>
                      {missingHeadingInRight > 0 ? (
                        <span className="badge badge-warn">队列有 {missingHeadingInRight} 章无章名</span>
                      ) : (
                        <span className="muted" style={{ fontSize: 11.5 }}>当前队列均有章名</span>
                      )}
                    </div>
                    <ModernSelect
                      fullWidth
                      value={missingHeadingMode}
                      onChange={(v) => setMissingHeadingMode(v as "filename" | "omit")}
                      options={[
                        { value: "filename", label: "用文件名作为章名（推荐）" },
                        { value: "omit", label: "不补章名，直接衔接正文" },
                      ]}
                    />
                  </div>

                  <div className="merge-config-row2">
                    <div>
                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>章名后空行</div>
                      <ModernSelect
                        fullWidth
                        value={String(headingAfterBlanks)}
                        onChange={(v) => setHeadingAfterBlanks(Number(v))}
                        options={[
                          { value: "0", label: "不空行（0 行）" },
                          { value: "1", label: "空 1 行（推荐）" },
                          { value: "2", label: "空 2 行" },
                        ]}
                      />
                    </div>
                    <div>
                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>章间空行</div>
                      <ModernSelect
                        fullWidth
                        value={String(chapterGapBlanks)}
                        onChange={(v) => setChapterGapBlanks(Number(v))}
                        options={[
                          { value: "1", label: "空 1 行" },
                          { value: "2", label: "空 2 行（推荐）" },
                          { value: "3", label: "空 3 行" },
                        ]}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>章间分隔线</div>
                    <ModernSelect
                      fullWidth
                      value={dividerPreset}
                      onChange={setDividerPreset}
                      options={[
                        { value: "none", label: "无分隔线（仅用空行分隔）" },
                        { value: "***", label: "***" },
                        { value: "——————", label: "——————" },
                        { value: "custom", label: "自定义分隔线…" },
                      ]}
                    />
                    {dividerPreset === "custom" && (
                      <input
                        className="input"
                        style={{ width: "100%", marginTop: 6 }}
                        value={customDivider}
                        onChange={(e) => setCustomDivider(e.target.value)}
                        placeholder="输入自定义分隔线文本，例如：✦ ✦ ✦"
                      />
                    )}
                  </div>
                </div>

                <div className="merge-config-divider" />

                {/* 分区 2：书籍信息与导出 */}
                <div className="merge-config-section">
                  <strong style={{ fontSize: 13.5 }}>书籍信息与导出</strong>

                  <div className="merge-config-row2">
                    <div>
                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>书名（可选）</div>
                      <input
                        className="input"
                        style={{ width: "100%" }}
                        value={bookTitle}
                        onChange={(e) => setBookTitle(e.target.value)}
                        placeholder="例如：红楼梦"
                      />
                    </div>
                    <div>
                      <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>作者（可选）</div>
                      <input
                        className="input"
                        style={{ width: "100%" }}
                        value={author}
                        onChange={(e) => setAuthor(e.target.value)}
                        placeholder="笔名"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>简介（可选）</div>
                    <textarea
                      className="input"
                      rows={3}
                      value={synopsis}
                      onChange={(e) => setSynopsis(e.target.value)}
                      placeholder="填写书籍简介，会附在书首位置…"
                      style={{ width: "100%", resize: "vertical" }}
                    />
                  </div>

                  <label className="checkbox-pill" style={{ alignSelf: "flex-start" }}>
                    <input
                      type="checkbox"
                      checked={includeToc}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setIncludeToc(next);
                        if (next) setPreviewPage(1);
                      }}
                    />
                    <span>在书首生成章节目录</span>
                  </label>

                  <div>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>输出文件</div>
                    <div className="merge-output-row">
                      <input
                        className="input"
                        style={{ flex: 1, minWidth: 0 }}
                        value={outputPath}
                        onChange={(e) => setOutputPath(e.target.value)}
                        placeholder="选择整本文件保存位置"
                        title={outputPath}
                      />
                      <button type="button" className="btn" style={{ flexShrink: 0 }} onClick={handleBrowse}>
                        浏览…
                      </button>
                    </div>
                  </div>

                  {error && (
                    <div className="alert-banner alert-banner-bad" style={{ padding: "8px 10px", wordBreak: "break-word" }}>
                      {error}
                    </div>
                  )}
                </div>
              </div>

              {/* 底部固定生成区 */}
              <div className="merge-config-footer">
                <div className="row-between" style={{ marginBottom: 8 }}>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    共 <strong>{rightReports.length}</strong> 章 · 正文约{" "}
                    <strong style={{ fontVariantNumeric: "tabular-nums" }}>
                      {totalRightWords.toLocaleString()}
                    </strong>{" "}
                    字
                  </span>
                </div>

                <div className="split-btn" style={{ width: "100%" }}>
                  <button
                    type="button"
                    className="btn btn-primary split-btn-main"
                    style={{ flex: 1, justifyContent: "center" }}
                    disabled={building || rightReports.length === 0 || blockedInRight.length > 0}
                    onClick={handleBuild}
                  >
                    <BookOpenCheck size={15} />
                    {building ? "正在生成整本…" : `生成整本（${rightReports.length} 章）`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary split-btn-caret"
                    onClick={() => setShowFormatMenu((v) => !v)}
                    title="选择导出格式"
                  >
                    <span>{exportFormat.toUpperCase()}</span>
                    <ChevronUp size={13} />
                  </button>

                  {showFormatMenu && (
                    <div className="split-btn-menu">
                      <div className="split-btn-menu-title">导出格式</div>
                      <button
                        type="button"
                        className={`split-btn-item ${exportFormat === "txt" ? "active" : ""}`}
                        onClick={() => {
                          setExportFormat("txt");
                          setShowFormatMenu(false);
                        }}
                      >
                        <span>TXT 纯文本（UTF-8）</span>
                        <Check size={13} />
                      </button>
                      <button type="button" className="split-btn-item" disabled>
                        <span>DOCX Word 文档</span>
                        <span className="split-soon-tag">即将支持</span>
                      </button>
                      <button type="button" className="split-btn-item" disabled>
                        <span>EPUB 电子书</span>
                        <span className="split-soon-tag">即将支持</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 右栏：整本连续分页实时预览阅读器 */}
            <div className="card merge-step2-preview">
              <div className="merge-preview-toolbar">
                <div className="row" style={{ gap: 8, minWidth: 0 }}>
                  <BookOpen size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
                  <strong style={{ fontSize: 13.5, whiteSpace: "nowrap" }}>成书连续预览</strong>
                  {previewData && (
                    <span className="badge badge-muted" style={{ whiteSpace: "nowrap" }}>
                      第 {previewData.page} / {previewData.total_pages} 页
                    </span>
                  )}
                </div>

                <div className="merge-preview-pager">
                  <select
                    className="merge-preview-jump"
                    value={activeChapterAnchorIndex}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (val === 0) {
                        setPreviewPage(1);
                        return;
                      }
                      const anchor = previewData?.chapter_anchors.find((a) => a.index === val);
                      if (anchor) setPreviewPage(anchor.page);
                    }}
                    title="按章节快速跳转到对应页"
                  >
                    <option value={0}>书首（第 1 页）</option>
                    {(previewData?.chapter_anchors ?? []).map((a) => (
                      <option key={a.index} value={a.index}>
                        {a.index}. {a.title}（P{a.page}）
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div ref={previewPaperRef} className="merge-preview-paper">
                {rightReports.length === 0 ? (
                  <div className="merge-preview-empty">请先在步骤 1 编排至少一个章节</div>
                ) : previewError ? (
                  <div className="alert-banner alert-banner-bad">{previewError}</div>
                ) : previewLoading && !previewData ? (
                  <PreviewSkeleton lines={12} label="正在生成连续成书预览…" showGutter={false} />
                ) : previewData ? (
                  <pre className="merge-preview-text" style={{ opacity: previewLoading ? 0.65 : 1 }}>
                    {previewData.text}
                  </pre>
                ) : null}
              </div>

              <Pagination
                page={previewData?.page ?? previewPage}
                totalPages={previewData?.total_pages ?? 1}
                onChange={setPreviewPage}
                disabled={previewLoading || !previewData}
                summary={
                  previewData
                    ? `共 ${previewData.total_lines.toLocaleString()} 行 · 第 ${previewData.start_line.toLocaleString()}–${previewData.end_line.toLocaleString()} 行`
                    : `共 ${rightReports.length} 章`
                }
              />
            </div>
          </div>
        </div>
      )}

      {(() => {
        const hasWarn = rightSequenceAnomalies.length > 0;
        const hasInfo = step2InfoItems.length > 0;
        const modalVariant = hasWarn ? "warn" : "info";
        const modalTitle =
          hasWarn && hasInfo
            ? "进入下一步前请确认"
            : hasWarn
              ? "检测到章序提醒，是否进入下一步？"
              : "进入下一步前的提示";
        const modalDesc =
          hasWarn && hasInfo
            ? "当前右侧成书队列中有以下提醒，确认无误后可直接继续："
            : hasWarn
              ? "当前右侧成书队列中发现以下章号异常，若属于刻意安排可直接继续："
              : "以下情况不影响导出，若无需调整可直接继续：";
        const modalSections = step2NoticeSections.map((sec) => ({
          ...sec,
          title: hasWarn && hasInfo ? sec.title : undefined,
        }));
        return (
          <ConfirmModal
            open={showStep2Confirm}
            variant={modalVariant}
            title={modalTitle}
            description={modalDesc}
            sections={modalSections}
            cancelText={hasWarn ? "留在此页调整" : "留在此页"}
            confirmText={hasWarn ? "忽略提示，进入下一步" : "继续进入下一步"}
            onCancel={() => setShowStep2Confirm(false)}
            onConfirm={() => {
              setShowStep2Confirm(false);
              setStep(2);
            }}
          />
        );
      })()}
    </div>
  );
};
