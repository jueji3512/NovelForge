import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  AlertCircle,
  ArrowRight,
  BookCopy,
  BookOpen,
  ChevronDown,
  Clock,
  Eraser,
  FileCheck2,
  FileText,
  FolderOpen,
  Info,
  Languages,
  Layers,
  LayoutList,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PencilLine,
  RefreshCw,
  Replace,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { api } from "./api";
import { CleanupView } from "./components/CleanupView";
import { ConfirmModal } from "./components/ConfirmModal";
import { ConvertView } from "./components/ConvertView";
import { DiffView } from "./components/DiffView";
import { FormatPresetModal } from "./components/FormatPresetModal";
import { FEATURE_GUIDES } from "./data/featureGuides";
import { MergeView } from "./components/MergeView";
import { ModernSelect } from "./components/ModernSelect";
import { ModernTooltip } from "./components/ModernTooltip";
import { PageHeader } from "./components/PageHeader";
import { Pagination } from "./components/Pagination";
import { PreviewSkeleton } from "./components/PreviewSkeleton";
import { QuickFixModal } from "./components/QuickFixModal";
import { RenameModal } from "./components/RenameModal";
import { ReplaceView } from "./components/ReplaceView";
import { SegmentedControl } from "./components/SegmentedControl";
import { SplitterView } from "./components/SplitterView";
import {
  DEFAULT_PRESETS,
  type AppStateStore,
  type ChapterReport,
  type DiffPreviewPage,
  type FormatOptions,
  type PresetStore,
  type RecentSourceItem,
  type ScanMode,
  type ScanResult,
} from "./types";
import { compareChineseNatural } from "./utils/naturalSort";

type NavTab = "hub" | "workbench" | "replace" | "convert" | "cleanup" | "merge" | "splitter";
type FilterKind = "all" | "error" | "changed" | "ok" | "heading";
type WorkbenchViewMode = "list" | "group";
type WorkbenchSortMode = "name" | "mtime" | "words" | "issues";
type GroupKey = "error" | "changed" | "ok";
type InspectorTab = "diff" | "issues";

const MAX_RECENT_SOURCES = 5;

function getRecentSourceKey(item: Pick<RecentSourceItem, "kind" | "path" | "files">): string {
  if (item.kind === "dir") {
    const raw = (item.path ?? "").trim();
    const normalized = raw.replace(/[\\/]+$/, "").toLowerCase();
    return `dir:${normalized || raw.toLowerCase()}`;
  }
  const norm = item.files
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .sort();
  return `files:${norm.join("\n")}`;
}

function deriveRecentTitle(dir: string | null, files: string[] | null): string {
  if (dir) {
    const trimmed = dir.replace(/[\\/]+$/, "");
    const seg = trimmed.split(/[\\/]/).pop();
    return seg || dir;
  }
  if (files && files.length > 0) {
    const firstName = files[0].split(/[\\/]/).pop() || files[0];
    if (files.length === 1) return firstName;
    return `${firstName} 等 ${files.length} 个文件`;
  }
  return "未命名书稿";
}

function formatRelativeTime(ts: number): string {
  if (!ts) return "";
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatCompactChars(chars: number): string {
  if (chars >= 10_000) return `${(chars / 10_000).toFixed(1)} 万字`;
  return `${chars.toLocaleString("zh-CN")} 字`;
}

export default function App() {
  const [tab, setTab] = useState<NavTab>("hub");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("issues");
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    return localStorage.getItem("novelforge_theme") === "dark" ? "dark" : "light";
  });
  const [zoom, setZoom] = useState<number>(() => {
    const saved = Number(localStorage.getItem("novelforge_zoom"));
    return saved >= 0.75 && saved <= 1.6 ? saved : 1;
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem("novelforge_sidebar_collapsed") === "1";
  });
  const [inspectorCollapsed, setInspectorCollapsed] = useState<boolean>(() => {
    return localStorage.getItem("novelforge_inspector_collapsed") === "1";
  });
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem("novelforge_sidebar_collapsed", sidebarCollapsed ? "1" : "0");
  }, [sidebarCollapsed]);

  useEffect(() => {
    localStorage.setItem("novelforge_inspector_collapsed", inspectorCollapsed ? "1" : "0");
  }, [inspectorCollapsed]);

  // 工作源状态
  const [sourceDir, setSourceDir] = useState<string | null>(null);
  const [manualFiles, setManualFiles] = useState<string[] | null>(null);
  const [scanMode, setScanMode] = useState<ScanMode>("auto");
  const [presetStore, setPresetStore] = useState<PresetStore>(() => ({
    active_id: DEFAULT_PRESETS[0].id,
    presets: DEFAULT_PRESETS,
    file_path: "",
  }));
  const [appState, setAppState] = useState<AppStateStore>(() => ({
    version: 1,
    recent_sources: [],
    file_path: "",
  }));
  const appStateRef = useRef<AppStateStore>(appState);
  const [showPresetStudio, setShowPresetStudio] = useState(false);

  const activePreset = useMemo(
    () => presetStore.presets.find((p) => p.id === presetStore.active_id) ?? presetStore.presets[0] ?? DEFAULT_PRESETS[0],
    [presetStore]
  );
  const options = activePreset.options;

  // 扫描与勾选状态
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [orderedReports, setOrderedReports] = useState<ChapterReport[]>([]);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [activePath, setActivePath] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<DiffPreviewPage | null>(null);
  const [diffPage, setDiffPage] = useState<number>(1);
  const [diffLoading, setDiffLoading] = useState(false);
  const DIFF_PAGE_SIZE = 120;
  const [scanning, setScanning] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterKind, setFilterKind] = useState<FilterKind>("all");
  const [viewMode, setViewMode] = useState<WorkbenchViewMode>("list");
  const [sortMode, setSortMode] = useState<WorkbenchSortMode>("name");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<GroupKey>>(() => new Set(["ok"]));
  const [defaultOutput, setDefaultOutput] = useState("");

  // 弹窗与浮层状态
  const [showRename, setShowRename] = useState(false);
  const [quickFix, setQuickFix] = useState<{
    path: string;
    fileName: string;
    line: number | null;
    issueLines?: number[];
    issueLabel?: string;
  } | null>(null);
  const ISSUE_PAGE_SIZE = 50;
  const [issuePage, setIssuePage] = useState<number>(1);

  useEffect(() => {
    setIssuePage(1);
    setDiffPage(1);
  }, [activePath, scanMode, options]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 5200);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("novelforge_theme", theme);
  }, [theme]);

  // 启动时加载持久化的格式预设（novelforge_presets.json）与应用状态（novelforge_state.json）
  useEffect(() => {
    api
      .loadPresets()
      .then((loaded) => {
        if (loaded && loaded.presets.length > 0) {
          setPresetStore(loaded);
        }
      })
      .catch(() => {});
    api
      .loadAppState()
      .then((loaded) => {
        if (loaded) {
          appStateRef.current = loaded;
          setAppState(loaded);
        }
      })
      .catch(() => {});
  }, []);

  const persistAppState = useCallback((updater: (prev: AppStateStore) => AppStateStore) => {
    const next = updater(appStateRef.current);
    appStateRef.current = next;
    setAppState(next);
    api
      .saveAppState(next)
      .then((saved) => {
        appStateRef.current = saved;
        setAppState(saved);
      })
      .catch(() => {});
  }, []);

  const recordRecentSource = useCallback(
    (dir: string | null, files: string[] | null, chapterCount: number, totalChars: number) => {
      if (!dir && (!files || files.length === 0)) return;
      const item: RecentSourceItem = {
        kind: dir ? "dir" : "files",
        title: deriveRecentTitle(dir, files),
        path: dir,
        files: files ? [...files] : [],
        chapter_count: chapterCount,
        total_chars: totalChars,
        opened_at: Date.now(),
        exists: true,
      };
      const key = getRecentSourceKey(item);
      persistAppState((prev) => {
        const filtered = prev.recent_sources.filter((x) => getRecentSourceKey(x) !== key);
        return {
          ...prev,
          recent_sources: [item, ...filtered].slice(0, MAX_RECENT_SOURCES),
        };
      });
    },
    [persistAppState]
  );

  const adjustZoom = useCallback((delta: number | "reset") => {
    setZoom((prev) => {
      const next =
        delta === "reset"
          ? 1
          : Math.round(Math.min(1.6, Math.max(0.75, prev + delta)) * 100) / 100;
      localStorage.setItem("novelforge_zoom", String(next));
      return next;
    });
  }, []);

  useEffect(() => {
    (document.documentElement.style as unknown as Record<string, string>).zoom = String(zoom);
    document.documentElement.style.setProperty("--app-zoom", String(zoom));
  }, [zoom]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
        e.preventDefault();
        adjustZoom(0.1);
      } else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
        e.preventDefault();
        adjustZoom(-0.1);
      } else if (e.key === "0" || e.code === "Numpad0") {
        e.preventDefault();
        adjustZoom("reset");
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      adjustZoom(e.deltaY < 0 ? 0.1 : -0.1);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
    };
  }, [adjustZoom]);

  const scanSeqRef = useRef(0);

  const resetSourceResults = useCallback((startScanning: boolean) => {
    scanSeqRef.current += 1;
    setScanResult(null);
    setOrderedReports([]);
    setCheckedPaths(new Set());
    setActivePath(null);
    setActiveDiff(null);
    setDiffLoading(false);
    setSearchQuery("");
    setFilterKind("all");
    setScanning(startScanning);
  }, []);

  const runScan = useCallback(
    async (
      dir: string | null,
      files: string[] | null,
      mode: ScanMode,
      opts: FormatOptions,
      preserveChecked: boolean
    ) => {
      if (!dir && (!files || files.length === 0)) return;
      const seq = ++scanSeqRef.current;
      setScanning(true);
      try {
        let res: ScanResult;
        if (files && files.length > 0) {
          res = await api.scanFiles(files, mode, opts);
        } else if (dir) {
          const defOut = await api.defaultOutputPath(dir);
          if (seq !== scanSeqRef.current) return;
          setDefaultOutput(defOut);
          res = await api.scanDirectory(dir, mode, opts, defOut);
        } else {
          return;
        }
        if (seq !== scanSeqRef.current) return;
        setScanResult(res);
        setOrderedReports(res.reports);
        setCheckedPaths((prev) => {
          const next = new Set<string>();
          const hasPrevInRes = preserveChecked && res.reports.some((r) => prev.has(r.path));
          for (const r of res.reports) {
            if (!hasPrevInRes || prev.has(r.path)) {
              next.add(r.path);
            }
          }
          return next;
        });
        setActivePath((prev) =>
          prev && res.reports.some((r) => r.path === prev) ? prev : res.reports[0]?.path ?? null
        );
        const totalChars = res.reports.reduce((sum, r) => sum + (r.counts?.with_punct ?? 0), 0);
        recordRecentSource(dir, files, res.reports.length, totalChars);
      } catch (e) {
        if (seq === scanSeqRef.current) {
          const msg = String(e);
          notify(`扫描失败：${msg}`);
          if (dir && msg.includes("目录不存在")) {
            const deadKey = getRecentSourceKey({ kind: "dir", path: dir, files: [] });
            persistAppState((prev) => ({
              ...prev,
              recent_sources: prev.recent_sources.filter((x) => getRecentSourceKey(x) !== deadKey),
            }));
          }
        }
      } finally {
        if (seq === scanSeqRef.current) {
          setScanning(false);
        }
      }
    },
    [notify, recordRecentSource, persistAppState]
  );

  useEffect(() => {
    if (sourceDir || (manualFiles && manualFiles.length > 0)) {
      runScan(sourceDir, manualFiles, scanMode, options, true);
    }
  }, [scanMode, options, sourceDir, manualFiles, runScan]);

  const activeReport = useMemo(
    () => orderedReports.find((r) => r.path === activePath) ?? null,
    [orderedReports, activePath]
  );

  useEffect(() => {
    if (!activeReport) {
      setActiveDiff(null);
      return;
    }
    if (!activeReport.mergeable) {
      setInspectorTab("issues");
      setActiveDiff(null);
      return;
    }
    if (tab !== "workbench" || inspectorCollapsed || inspectorTab !== "diff") {
      return;
    }
    let alive = true;
    setDiffLoading(true);
    api
      .previewDiffPage(activeReport.path, scanMode, options, diffPage, DIFF_PAGE_SIZE)
      .then((d) => {
        if (alive) setActiveDiff(d);
      })
      .catch(() => {
        if (alive) setActiveDiff(null);
      })
      .finally(() => {
        if (alive) setDiffLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [activeReport, scanMode, options, tab, inspectorCollapsed, inspectorTab, diffPage]);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "drop") {
          const paths = event.payload.paths;
          if (!paths || paths.length === 0) return;
          resetSourceResults(true);
          if (paths.length === 1 && !paths[0].toLowerCase().endsWith(".txt")) {
            setManualFiles(null);
            setSourceDir(paths[0]);
            notify(`已拖入文件夹：${paths[0]}`);
          } else {
            setSourceDir(null);
            setManualFiles(paths);
            const firstParent = paths[0].replace(/[\\/][^\\/]+$/, "");
            setDefaultOutput(`${firstParent}\\所选章节合订本.txt`);
            notify(`已拖入 ${paths.length} 个文件`);
          }
          setTab("hub");
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [notify, resetSourceResults]);

  const handleChooseFolder = async () => {
    const dir = await api.pickFolder();
    if (!dir) return;
    resetSourceResults(true);
    setManualFiles(null);
    setSourceDir(dir);
    if (tab === "splitter" || tab === "cleanup") {
      setTab("hub");
    }
  };

  const handleChooseFiles = async () => {
    const files = await api.pickFiles();
    if (!files || files.length === 0) return;
    resetSourceResults(true);
    setSourceDir(null);
    setManualFiles(files);
    const firstParent = files[0].replace(/[\\/][^\\/]+$/, "");
    setDefaultOutput(`${firstParent}\\所选章节合订本.txt`);
    if (tab === "splitter" || tab === "cleanup") {
      setTab("hub");
    }
  };

  const handleClearSource = () => {
    setSourceDir(null);
    setManualFiles(null);
    setDefaultOutput("");
    resetSourceResults(false);
    if (tab === "workbench" || tab === "replace" || tab === "convert" || tab === "merge") {
      setTab("hub");
    }
    api
      .loadAppState()
      .then((loaded) => {
        if (loaded) {
          appStateRef.current = loaded;
          setAppState(loaded);
        }
      })
      .catch(() => {});
  };

  const handleOpenRecent = (item: RecentSourceItem) => {
    const key = getRecentSourceKey(item);
    if (!item.exists) {
      persistAppState((prev) => ({
        ...prev,
        recent_sources: prev.recent_sources.filter((x) => getRecentSourceKey(x) !== key),
      }));
      notify(`「${item.title}」原路径已不存在，已从最近打开中移除`);
      return;
    }
    resetSourceResults(true);
    if (item.kind === "dir" && item.path) {
      setManualFiles(null);
      setSourceDir(item.path);
    } else if (item.files.length > 0) {
      setSourceDir(null);
      setManualFiles(item.files);
      const firstParent = item.files[0].replace(/[\\/][^\\/]+$/, "");
      setDefaultOutput(`${firstParent}\\所选章节合订本.txt`);
    }
    setTab("hub");
  };

  const handleRemoveRecent = (item: RecentSourceItem) => {
    const key = getRecentSourceKey(item);
    persistAppState((prev) => ({
      ...prev,
      recent_sources: prev.recent_sources.filter((x) => getRecentSourceKey(x) !== key),
    }));
  };

  const handleClearRecent = () => {
    persistAppState((prev) => ({
      ...prev,
      recent_sources: [],
    }));
  };

  const handleSavePresetStore = useCallback(
    async (nextStore: PresetStore, toastMsg?: string) => {
      try {
        const saved = await api.savePresets(nextStore);
        setPresetStore(saved);
        if (toastMsg) notify(toastMsg);
      } catch (e) {
        notify(`保存预设失败：${e}`);
      }
    },
    [notify]
  );

  const handleQuickSwitchPreset = useCallback(
    async (nextId: string) => {
      if (nextId === presetStore.active_id) return;
      const target = presetStore.presets.find((p) => p.id === nextId);
      if (!target) return;
      const nextStore: PresetStore = { ...presetStore, active_id: nextId };
      setPresetStore(nextStore);
      try {
        const saved = await api.savePresets(nextStore);
        setPresetStore(saved);
        notify(`已切换格式标准：${target.name}`);
      } catch (e) {
        notify(`切换预设保存失败：${e}`);
      }
    },
    [presetStore, notify]
  );

  const handleResetPresets = useCallback(async () => {
    try {
      const fresh = await api.resetPresets();
      setPresetStore(fresh);
      notify("已恢复内置默认预设（网文标准 / 中文宽松标准 / 紧凑阅读版）");
      return fresh;
    } catch (e) {
      notify(`恢复默认预设失败：${e}`);
      return null;
    }
  }, [notify]);

  const selectedReports = useMemo(
    () => orderedReports.filter((r) => checkedPaths.has(r.path)),
    [orderedReports, checkedPaths]
  );

  const selectedPaths = useMemo(() => selectedReports.map((r) => r.path), [selectedReports]);
  const allSelectedMergeable =
    selectedReports.length > 0 && selectedReports.every((r) => r.mergeable);

  const hubTotalChars = useMemo(
    () => orderedReports.reduce((sum, r) => sum + (r.counts?.with_punct ?? 0), 0),
    [orderedReports]
  );
  const hubNeedsFormatCount = useMemo(
    () => orderedReports.filter((r) => r.would_change || r.error_count > 0 || r.issues.length > 0).length,
    [orderedReports]
  );

  const getFileIssues = useCallback((r: ChapterReport): string[] => {
    const items: string[] = [];
    for (const d of r.issues) {
      if (d.level === "error") {
        items.push(d.line ? `第 ${d.line} 行：${d.message}` : d.message);
      }
    }
    return items;
  }, []);

  const isUnreadableReport = useCallback(
    (r: ChapterReport): boolean =>
      r.issues.some((d) => d.code === "read_failed" || d.code === "encoding"),
    []
  );

  const sortReports = useCallback(
    (list: ChapterReport[]): ChapterReport[] => {
      const copy = [...list];
      copy.sort((a, b) => {
        if (sortMode === "mtime") {
          const tb = b.modified_ts ?? 0;
          const ta = a.modified_ts ?? 0;
          if (tb !== ta) return tb - ta;
          return compareChineseNatural(a.file_name, b.file_name);
        }
        if (sortMode === "words") {
          const wa = isUnreadableReport(a) ? -1 : a.counts.with_punct;
          const wb = isUnreadableReport(b) ? -1 : b.counts.with_punct;
          if (wb !== wa) return wb - wa;
          return compareChineseNatural(a.file_name, b.file_name);
        }
        if (sortMode === "issues") {
          const rank = (r: ChapterReport) => {
            if (!r.mergeable) return 0;
            if (r.would_change) return 1;
            return 2;
          };
          const diff = rank(a) - rank(b);
          if (diff !== 0) return diff;
          const errDiff = b.error_count - a.error_count;
          if (errDiff !== 0) return errDiff;
          const issueDiff = b.issues.length - a.issues.length;
          if (issueDiff !== 0) return issueDiff;
          return compareChineseNatural(a.file_name, b.file_name);
        }
        return compareChineseNatural(a.file_name, b.file_name);
      });
      return copy;
    },
    [sortMode, isUnreadableReport]
  );

  const searchMatchedReports = useMemo(() => {
    const base = orderedReports.filter((r) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        if (!r.file_name.toLowerCase().includes(q) && !r.title.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
    return sortReports(base);
  }, [orderedReports, searchQuery, sortReports]);

  const filteredReports = useMemo(() => {
    if (viewMode === "group") return searchMatchedReports;
    return searchMatchedReports.filter((r) => {
      if (filterKind === "error" && r.mergeable) return false;
      if (filterKind === "changed" && (!r.mergeable || !r.would_change)) return false;
      if (filterKind === "ok" && (!r.mergeable || r.would_change)) return false;
      if (filterKind === "heading" && r.heading !== null) return false;
      return true;
    });
  }, [searchMatchedReports, viewMode, filterKind]);

  const groupedReports = useMemo(() => {
    const error: ChapterReport[] = [];
    const changed: ChapterReport[] = [];
    const ok: ChapterReport[] = [];
    for (const r of searchMatchedReports) {
      if (!r.mergeable) error.push(r);
      else if (r.would_change) changed.push(r);
      else ok.push(r);
    }
    return [
      { key: "error" as GroupKey, label: "需手动修复", dotColor: "var(--bad)", items: error },
      { key: "changed" as GroupKey, label: "可自动格式化", dotColor: "var(--warn)", items: changed },
      { key: "ok" as GroupKey, label: "无需改动", dotColor: "var(--ok)", items: ok },
    ];
  }, [searchMatchedReports]);

  const toggleGroupCollapse = (key: GroupKey) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleGroupSelection = (items: ChapterReport[]) => {
    const allChecked = items.length > 0 && items.every((r) => checkedPaths.has(r.path));
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (allChecked) items.forEach((r) => next.delete(r.path));
      else items.forEach((r) => next.add(r.path));
      return next;
    });
  };

  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const allFilteredChecked =
    filteredReports.length > 0 && filteredReports.every((r) => checkedPaths.has(r.path));
  const someFilteredChecked =
    filteredReports.some((r) => checkedPaths.has(r.path)) && !allFilteredChecked;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someFilteredChecked;
    }
  }, [someFilteredChecked]);

  const toggleAllFiltered = () => {
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (allFilteredChecked) {
        filteredReports.forEach((r) => next.delete(r.path));
      } else {
        filteredReports.forEach((r) => next.add(r.path));
      }
      return next;
    });
  };

  const handleReorderAll = useCallback((nextPaths: string[]) => {
    setOrderedReports((prev) => {
      const byPath = new Map(prev.map((r) => [r.path, r]));
      return nextPaths.map((p) => byPath.get(p)).filter((r): r is ChapterReport => Boolean(r));
    });
  }, []);

  const handleResetOrder = useCallback(() => {
    if (scanResult) {
      setOrderedReports(scanResult.reports);
      notify("已恢复按章号与文件名自然排序");
    }
  }, [scanResult, notify]);

  const [showFormatConfirm, setShowFormatConfirm] = useState(false);
  const [formattingBatch, setFormattingBatch] = useState(false);

  const selectedChangeableCount = useMemo(
    () => selectedReports.filter((r) => r.would_change).length,
    [selectedReports]
  );
  const selectedCompendiumCount = useMemo(
    () => selectedReports.filter((r) => (r.extra_heading_count ?? 0) > 0 && r.would_change).length,
    [selectedReports]
  );

  const handleBatchInPlace = () => {
    if (!allSelectedMergeable) return;
    if (selectedChangeableCount === 0) {
      notify("所选文件已全部符合当前格式预设，无需改动");
      return;
    }
    setShowFormatConfirm(true);
  };

  const executeBatchInPlace = async () => {
    setFormattingBatch(true);
    try {
      const res = await api.applyInPlace(selectedPaths, scanMode, options);
      setShowFormatConfirm(false);
      if (res.changed_count === 0) {
        notify("所选文件已全部符合当前格式预设，无需改动");
      } else {
        notify(`批量格式化完成：已更新 ${res.changed_count} 个文件`);
        runScan(sourceDir, manualFiles, scanMode, options, true);
      }
    } catch (e) {
      setShowFormatConfirm(false);
      notify(`格式化失败：${e}`);
    } finally {
      setFormattingBatch(false);
    }
  };

  const hasSource = Boolean(sourceDir || (manualFiles && manualFiles.length > 0));
  const changeableCount = orderedReports.filter((r) => r.would_change).length;
  const blockedCount = orderedReports.filter((r) => !r.mergeable).length;
  const missingHeadingCount = orderedReports.filter((r) => r.heading === null && r.mergeable).length;
  const manualFileNames = useMemo(() => {
    if (!manualFiles || manualFiles.length === 0) return [];
    return manualFiles.map((p) => {
      const base = p.split(/[\\/]/).filter(Boolean).pop() ?? p;
      return base.replace(/\.txt$/i, "");
    });
  }, [manualFiles]);

  const clipName = (name: string, maxLen: number) =>
    name.length > maxLen ? `${name.slice(0, maxLen)}…` : name;

  const formatManualSummary = (maxItems: number, maxPerItem: number) => {
    const total = manualFileNames.length;
    if (total === 0) return "";
    if (total === 1) return clipName(manualFileNames[0], maxPerItem + 8);
    if (total <= maxItems) {
      return manualFileNames.map((n) => clipName(n, maxPerItem)).join("、");
    }
    const shown = manualFileNames
      .slice(0, maxItems)
      .map((n) => clipName(n, maxPerItem))
      .join("、");
    return `${shown} 等 ${total} 个文件`;
  };

  const bookDisplayName = sourceDir
    ? sourceDir.split(/[\\/]/).filter(Boolean).pop() ?? sourceDir
    : formatManualSummary(1, 10);

  const hubDisplayName = sourceDir
    ? sourceDir.split(/[\\/]/).filter(Boolean).pop() ?? sourceDir
    : formatManualSummary(2, 14);

  const fullSourceTooltip = sourceDir
    ? sourceDir
    : manualFileNames.join("\n");

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarCollapsed ? "collapsed" : ""}`}>
        <div className="brand">
          <div className="brand-mark" title="NovelForge 小说工坊">N</div>
          {!sidebarCollapsed && (
            <div style={{ flex: 1, minWidth: 0 }}>
              <h1>NovelForge</h1>
              <p>小说工坊</p>
            </div>
          )}
          <button
            type="button"
            className="sidebar-collapse-btn"
            onClick={() => setSidebarCollapsed((v) => !v)}
            title={sidebarCollapsed ? "展开左侧栏" : "收起左侧栏"}
            aria-label={sidebarCollapsed ? "展开左侧栏" : "收起左侧栏"}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>

        {!sidebarCollapsed && <div className="nav-section-label">批量工作台</div>}
        <div className="sidebar-workbench-group">
          {sidebarCollapsed ? (
            <>
              <button
                type="button"
                className={`nav-item ${hasSource && tab === "hub" ? "active" : ""}`}
                onClick={hasSource && tab !== "hub" ? () => setTab("hub") : handleChooseFolder}
                title={
                  hasSource
                    ? tab !== "hub"
                      ? `返回工作台入口：${bookDisplayName}（共 ${orderedReports.length} 章）`
                      : `当前书稿：${bookDisplayName}（共 ${orderedReports.length} 章，点击切换目录）`
                    : "打开书稿目录"
                }
              >
                <FolderOpen size={17} />
              </button>
              <div className="sidebar-rail-inner-divider" />
            </>
          ) : (
            <div className={`book-source-card${hasSource && tab === "hub" ? " active" : ""}`}>
              {!hasSource ? (
                <>
                  <button className="btn btn-primary btn-sm" style={{ width: "100%", justifyContent: "center" }} onClick={handleChooseFolder}>
                    <FolderOpen size={14} /> 打开书稿目录
                  </button>
                  <button className="btn btn-sm btn-ghost" style={{ width: "100%", justifyContent: "center" }} onClick={handleChooseFiles}>
                    <FileCheck2 size={13} /> 或手动多选文件
                  </button>
                </>
              ) : (
                <>
                  <div className="row-between" style={{ gap: 4, alignItems: "center" }}>
                    <button
                      type="button"
                      className="book-source-name book-source-link"
                      style={{ flex: 1, minWidth: 0 }}
                      onClick={() => setTab("hub")}
                      title={`${fullSourceTooltip}\n点击返回工作台功能入口`}
                    >
                      {bookDisplayName}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ padding: "2px 4px", flexShrink: 0 }}
                      onClick={handleClearSource}
                      title="取消选择当前书稿"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="book-source-meta">
                    <span>{scanning && !scanResult ? "正在扫描…" : `共 ${orderedReports.length} 章`}</span>
                    <div className="row" style={{ gap: 2 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ padding: "2px 5px" }}
                        onClick={handleChooseFolder}
                        title="切换书稿目录"
                      >
                        <FolderOpen size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ padding: "2px 5px" }}
                        onClick={handleChooseFiles}
                        title="重新多选文件"
                      >
                        <FileCheck2 size={13} />
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          <button
            className={`nav-item ${hasSource && tab === "workbench" ? "active" : ""}`}
            disabled={!hasSource}
            title={!hasSource ? "请先在上方选择书稿目录或文件" : sidebarCollapsed ? "批量格式化" : ""}
            onClick={() => setTab("workbench")}
          >
            <BookOpen size={17} /> {!sidebarCollapsed && "批量格式化"}
          </button>
          <button
            className={`nav-item ${hasSource && tab === "replace" ? "active" : ""}`}
            disabled={!hasSource}
            title={!hasSource ? "请先在上方选择书稿目录或文件" : sidebarCollapsed ? "批量查找" : ""}
            onClick={() => setTab("replace")}
          >
            <Replace size={17} /> {!sidebarCollapsed && "批量查找"}
          </button>
          <button
            className={`nav-item ${hasSource && tab === "convert" ? "active" : ""}`}
            disabled={!hasSource}
            title={!hasSource ? "请先在上方选择书稿目录或文件" : sidebarCollapsed ? "简繁转换" : ""}
            onClick={() => setTab("convert")}
          >
            <Languages size={17} /> {!sidebarCollapsed && "简繁转换"}
          </button>
          <button
            className={`nav-item ${hasSource && tab === "merge" ? "active" : ""}`}
            disabled={!hasSource}
            title={!hasSource ? "请先在上方选择书稿目录或文件" : sidebarCollapsed ? "合并导出" : ""}
            onClick={() => setTab("merge")}
          >
            <BookCopy size={17} /> {!sidebarCollapsed && "合并导出"}
          </button>
        </div>

        {sidebarCollapsed ? (
          <div className="sidebar-rail-divider" />
        ) : (
          <div className="nav-section-label" style={{ marginTop: 10 }}>
            独立工具
          </div>
        )}
        <button
          className={`nav-item ${tab === "splitter" ? "active" : ""}`}
          title={sidebarCollapsed ? "智能拆章" : ""}
          onClick={() => setTab("splitter")}
        >
          <Scissors size={17} /> {!sidebarCollapsed && "智能拆章"}
        </button>
        <button
          className={`nav-item ${tab === "cleanup" ? "active" : ""}`}
          title={sidebarCollapsed ? "整本净化" : ""}
          onClick={() => setTab("cleanup")}
        >
          <Eraser size={17} /> {!sidebarCollapsed && "整本净化"}
        </button>

        <div className="sidebar-footer">
          {sidebarCollapsed ? (
            <button
              type="button"
              className="zoom-rail-pill"
              onClick={() => adjustZoom("reset")}
              title={`当前缩放 ${Math.round(zoom * 100)}%（点击恢复 100%，支持 Ctrl + 滚轮缩放）`}
            >
              {Math.round(zoom * 100)}%
            </button>
          ) : (
            <div className="zoom-bar" title="支持 Ctrl + 加号/减号/0 或 Ctrl + 滚轮缩放界面">
              <button className="zoom-btn" onClick={() => adjustZoom(-0.1)} title="缩小">
                -
              </button>
              <button
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--sidebar-ink)",
                  fontSize: 12,
                  fontWeight: 500,
                }}
                onClick={() => adjustZoom("reset")}
                title="点击恢复 100%"
              >
                缩放 {Math.round(zoom * 100)}%
              </button>
              <button className="zoom-btn" onClick={() => adjustZoom(0.1)} title="放大">
                +
              </button>
            </div>
          )}

          <button
            className="nav-item"
            onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            title={theme === "light" ? "切换为深色护眼模式" : "切换为柔和暖纸模式"}
          >
            {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
            {!sidebarCollapsed && (theme === "light" ? "深色护眼模式" : "柔和暖纸模式")}
          </button>
        </div>
      </aside>

      <main className="main-area">
        {/* 批量格式化统一顶栏 */}
        {tab === "workbench" && (
          <PageHeader
            guide={FEATURE_GUIDES.format}
            actions={
              hasSource ? (
                <>
                  <div className="preset-combo" title={activePreset.description}>
                    <ModernSelect
                      prefix="格式标准"
                      minWidth={168}
                      value={activePreset.id}
                      onChange={(id) => handleQuickSwitchPreset(id)}
                      options={presetStore.presets.map((p) => ({
                        value: p.id,
                        label: p.name,
                        hint: p.description,
                      }))}
                    />
                    <button
                      type="button"
                      className="preset-combo-btn"
                      onClick={() => setShowPresetStudio(true)}
                      title="打开可视化预览与预设管理（新建 / 编辑 / 删除）"
                    >
                      <SlidersHorizontal size={14} /> 预览与编辑
                    </button>
                  </div>
                  <ModernSelect
                    prefix="章名"
                    value={scanMode}
                    onChange={(v) => setScanMode(v as ScanMode)}
                    minWidth={138}
                    options={[
                      {
                        value: "auto",
                        label: "自动识别",
                        hint: "识别「第N章 / 序章 / 番外」等常见章名，未识别时友好提示",
                      },
                      {
                        value: "first_line",
                        label: "首行即章名",
                        hint: "适合自定义章名格式，统一把每章第 1 行当作章名",
                      },
                      {
                        value: "file_name",
                        label: "文件名即章名",
                        hint: "适合纯正文无标题文件，直接用文件名作章名（整本导出可自动补上）",
                      },
                    ]}
                  />
                  <button
                    className="btn btn-sm"
                    disabled={scanning || !hasSource}
                    onClick={() => runScan(sourceDir, manualFiles, scanMode, options, true)}
                  >
                    <RefreshCw size={13} /> {scanning ? "检查中…" : "重新检查"}
                  </button>
                </>
              ) : undefined
            }
          />
        )}

        {tab === "hub" && (
          !hasSource ? (
            <div className="hero-empty">
              <div className="hero-icon">
                <Sparkles size={28} />
              </div>
              <div>
                <h2 style={{ margin: "0 0 6px", fontSize: 20, fontWeight: 700 }}>
                  拖入书稿目录或文件，开启批量工作台
                </h2>
                <div style={{ color: "var(--muted)", fontSize: 13.5 }}>
                  批量格式化 · 跨章查找替换 · 简繁互转 · 整本合并导出，全流程纯本地高速处理
                </div>
              </div>
              <div className="row" style={{ marginTop: 4 }}>
                <button className="btn btn-primary" onClick={handleChooseFolder}>
                  <FolderOpen size={15} /> 打开书稿目录
                </button>
                <button className="btn" onClick={handleChooseFiles}>
                  <FileCheck2 size={15} /> 手动多选文件
                </button>
              </div>
              <div className="hero-steps">
                <div className="hero-step"><BookOpen size={14} /> 批量格式化</div>
                <div className="hero-step"><Replace size={14} /> 批量查找替换</div>
                <div className="hero-step"><Languages size={14} /> 简繁转换</div>
                <div className="hero-step"><BookCopy size={14} /> 合并导出</div>
              </div>
              {appState.recent_sources.length > 0 && (
                <div className="recent-sources-panel">
                  <div className="recent-sources-header">
                    <span className="recent-sources-title">
                      <Clock size={13} /> 最近打开
                    </span>
                    <button
                      type="button"
                      className="recent-sources-clear"
                      onClick={handleClearRecent}
                    >
                      清空
                    </button>
                  </div>
                  <div className="recent-sources-list">
                    {appState.recent_sources.map((item) => {
                      const key = getRecentSourceKey(item);
                      const subtitle =
                        item.kind === "dir"
                          ? item.path ?? ""
                          : item.files[0]?.replace(/[\\/][^\\/]+$/, "") || item.files[0] || "";
                      return (
                        <div
                          key={key}
                          role="button"
                          tabIndex={0}
                          className={`recent-source-row${item.exists ? "" : " is-missing"}`}
                          onClick={() => handleOpenRecent(item)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              handleOpenRecent(item);
                            }
                          }}
                          title={item.exists ? `打开 ${item.title}` : "原路径已不存在，点击将移除该记录"}
                        >
                          <span className="recent-source-icon">
                            {item.kind === "dir" ? <FolderOpen size={15} /> : <FileText size={15} />}
                          </span>
                          <div className="recent-source-main">
                            <div className="recent-source-name-line">
                              <span className="recent-source-name">{item.title}</span>
                              {!item.exists && <span className="recent-source-missing-tag">已失效</span>}
                            </div>
                            <div className="recent-source-path" title={subtitle}>
                              {subtitle}
                            </div>
                          </div>
                          <div className="recent-source-meta">
                            {item.chapter_count != null && (
                              <span className="recent-source-stats">
                                {item.chapter_count} 章
                                {item.total_chars != null ? ` · ${formatCompactChars(item.total_chars)}` : ""}
                              </span>
                            )}
                            {item.opened_at > 0 && (
                              <span className="recent-source-time">
                                {formatRelativeTime(item.opened_at)}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="recent-source-remove"
                            title="从最近打开中移除"
                            aria-label={`移除 ${item.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveRecent(item);
                            }}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="hub-stage">
              <div className="card hub-banner">
                <div className="hub-banner-left">
                  <div className="hub-banner-icon">
                    <Sparkles size={18} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="hub-banner-title" title={fullSourceTooltip}>
                      {hubDisplayName}
                    </div>
                    <div className="hub-banner-sub">
                      {scanning
                        ? "正在读取书稿信息…"
                        : `已加载 ${orderedReports.length} 个文件 · 共 ${hubTotalChars >= 10000 ? `${(hubTotalChars / 10000).toFixed(1)} 万字` : `${hubTotalChars.toLocaleString()} 字`} · 请选择下方功能开始处理`}
                    </div>
                  </div>
                </div>
                <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                  <button type="button" className="btn btn-sm" onClick={handleChooseFolder}>
                    <FolderOpen size={13} /> 切换目录
                  </button>
                  <button type="button" className="btn btn-sm" onClick={handleChooseFiles}>
                    <FileCheck2 size={13} /> 重选文件
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={handleClearSource} title="取消选择当前书稿">
                    <X size={13} /> 清空
                  </button>
                </div>
              </div>

              <div className="hub-grid">
                <button type="button" className="hub-card" onClick={() => setTab("workbench")}>
                  <div className="hub-card-top">
                    <div className="hub-card-icon">
                      <BookOpen size={20} />
                    </div>
                    <span className={`badge ${scanning ? "badge-muted" : hubNeedsFormatCount > 0 ? "badge-warn" : "badge-ok"}`}>
                      {scanning ? "扫描中…" : hubNeedsFormatCount > 0 ? `${hubNeedsFormatCount} 章可优化` : "全部规范"}
                    </span>
                  </div>
                  <div className="hub-card-title">批量格式化</div>
                  <div className="hub-card-desc">
                    批量检测引号、首行缩进、段间空行、章名规范与文件编码，支持逐章差异对照与一键排版。
                  </div>
                  <div className="hub-card-cta">
                    <span>进入批量格式化</span>
                    <ArrowRight size={14} className="hub-card-arrow" />
                  </div>
                </button>

                <button type="button" className="hub-card" onClick={() => setTab("replace")}>
                  <div className="hub-card-top">
                    <div className="hub-card-icon">
                      <Replace size={20} />
                    </div>
                    <span className="badge badge-info">支持正则</span>
                  </div>
                  <div className="hub-card-title">批量查找替换</div>
                  <div className="hub-card-desc">
                    跨多章高速全文检索，支持普通文本与正则表达式、上下文行号定位与安全批量替换。
                  </div>
                  <div className="hub-card-cta">
                    <span>进入批量查找</span>
                    <ArrowRight size={14} className="hub-card-arrow" />
                  </div>
                </button>

                <button type="button" className="hub-card" onClick={() => setTab("convert")}>
                  <div className="hub-card-top">
                    <div className="hub-card-icon">
                      <Languages size={20} />
                    </div>
                    <span className="badge badge-info">OpenCC 词库</span>
                  </div>
                  <div className="hub-card-title">简繁转换</div>
                  <div className="hub-card-desc">
                    内置 OpenCC 词组级词库，支持繁简互转、港台地区词适配、专有名词白名单与全量分页对比。
                  </div>
                  <div className="hub-card-cta">
                    <span>进入简繁转换</span>
                    <ArrowRight size={14} className="hub-card-arrow" />
                  </div>
                </button>

                <button type="button" className="hub-card" onClick={() => setTab("merge")}>
                  <div className="hub-card-top">
                    <div className="hub-card-icon">
                      <BookCopy size={20} />
                    </div>
                    <span className="badge badge-muted">
                      {scanning && !scanResult ? "扫描中…" : `共 ${orderedReports.length} 章`}
                    </span>
                  </div>
                  <div className="hub-card-title">合并导出</div>
                  <div className="hub-card-desc">
                    按自然章序将分散章节合并为完整书稿，支持自定义卷名、分隔样式与多编码导出。
                  </div>
                  <div className="hub-card-cta">
                    <span>进入合并导出</span>
                    <ArrowRight size={14} className="hub-card-arrow" />
                  </div>
                </button>
              </div>

              <div className="hub-extra">
                <span style={{ color: "var(--muted)", fontSize: 12 }}>其他独立工具：</span>
                <button type="button" className="btn btn-sm" onClick={() => setTab("splitter")}>
                  <Scissors size={13} /> 智能拆章
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setTab("cleanup")}>
                  <Eraser size={13} /> 整本净化
                </button>
              </div>
            </div>
          )
        )}

        {tab === "workbench" && (
          <>
            {!hasSource ? (
              <div className="hero-empty">
                <div className="hero-icon">
                  <BookOpen size={26} />
                </div>
                <div>
                  <h2 style={{ margin: "0 0 6px", fontSize: 19, fontWeight: 700 }}>
                    先打开书稿目录或文件，再进行批量格式化
                  </h2>
                  <div style={{ color: "var(--muted)", fontSize: 13 }}>
                    自动检查引号、缩进、空行与编码规范，支持逐章差异预览与一键排版
                  </div>
                </div>
                <div className="row" style={{ marginTop: 4 }}>
                  <button className="btn btn-primary" onClick={handleChooseFolder}>
                    <FolderOpen size={15} /> 打开书稿目录
                  </button>
                  <button className="btn" onClick={handleChooseFiles}>
                    <FileCheck2 size={15} /> 手动多选文件
                  </button>
                </div>
              </div>
            ) : scanning && !scanResult ? (
              <>
                <div className="kpi-strip" aria-busy="true">
                  {["总章节", "可自动格式化", "需手动修复", "总字数（含标点）"].map((label) => (
                    <div key={label} className="kpi-card">
                      <span className="kpi-label">{label}</span>
                      <span className="nf-skeleton-bar kpi-val-skeleton" />
                    </div>
                  ))}
                </div>
                <div className={`split-pane ${inspectorCollapsed ? "inspector-collapsed" : ""}`}>
                  <div className="card wb-skeleton-card" aria-busy="true">
                    <div className="wb-skeleton-head">
                      <RefreshCw size={14} className="conv-spin" style={{ color: "var(--accent)" }} />
                      <span>正在高速解析与检测《{hubDisplayName}》…</span>
                    </div>
                    <div className="wb-skeleton-table">
                      {[72, 58, 84, 64, 78, 52, 68, 76].map((w, idx) => (
                        <div key={idx} className="wb-skeleton-row">
                          <span className="nf-skeleton-bar" style={{ width: 16, height: 16, borderRadius: 4 }} />
                          <span className="nf-skeleton-bar" style={{ width: `${w}%`, height: 14 }} />
                          <span className="nf-skeleton-bar" style={{ width: 52, height: 13, marginLeft: "auto" }} />
                          <span className="nf-skeleton-bar" style={{ width: 64, height: 20, borderRadius: 999 }} />
                        </div>
                      ))}
                    </div>
                  </div>
                  {!inspectorCollapsed && (
                    <div className="card" style={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
                      <PreviewSkeleton lines={10} label="等待书稿解析完成…" />
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                {/* 紧凑 KPI 概览条 */}
                {scanResult && (
                  <div className="kpi-strip">
                    <div className="kpi-card">
                      <span className="kpi-label">总章节</span>
                      <span className="kpi-val">{scanResult.total_chapters}</span>
                    </div>
                    <div className="kpi-card">
                      <span className="kpi-label">可自动格式化</span>
                      <span className="kpi-val" style={{ color: changeableCount > 0 ? "var(--warn)" : "var(--ok)" }}>
                        {changeableCount}
                      </span>
                    </div>
                    <div className="kpi-card">
                      <span className="kpi-label">需手动修复</span>
                      <span className="kpi-val" style={{ color: blockedCount > 0 ? "var(--bad)" : "var(--ok)" }}>
                        {blockedCount}
                      </span>
                    </div>
                    <div className="kpi-card">
                      <span className="kpi-label">总字数（含标点）</span>
                      <span className="kpi-val">{scanResult.total_chars_with_punct.toLocaleString()}</span>
                    </div>
                  </div>
                )}


                {/* 主分栏：章节列表 + 单章透视面板 */}
                <div className={`split-pane ${inspectorCollapsed ? "inspector-collapsed" : ""}`}>
                  <div className="card" style={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
                    <div className="row-between workbench-toolbar" style={{ gap: 8, flexWrap: "wrap" }}>
                      <div className="row" style={{ gap: 7, flexWrap: "wrap" }}>
                        <SegmentedControl
                          size="sm"
                          ariaLabel="列表视图切换"
                          value={viewMode}
                          onChange={setViewMode}
                          options={[
                            {
                              value: "list",
                              title: "平铺列表视图",
                              label: (
                                <>
                                  <LayoutList size={13} /> 列表
                                </>
                              ),
                            },
                            {
                              value: "group",
                              title: "按状态分组视图",
                              label: (
                                <>
                                  <Layers size={13} /> 分组
                                </>
                              ),
                            },
                          ]}
                        />
                        <input
                          className="input"
                          style={{ width: 152 }}
                          placeholder="搜索文件名…"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                        />
                        {viewMode === "list" && (
                          <ModernSelect
                            minWidth={136}
                            value={filterKind}
                            onChange={(v) => setFilterKind(v)}
                            options={[
                              { value: "all", label: `全部 (${orderedReports.length})` },
                              { value: "error", label: `需手动修复 (${blockedCount})` },
                              { value: "changed", label: `可自动格式化 (${changeableCount})` },
                              {
                                value: "ok",
                                label: `无需改动 (${orderedReports.filter((r) => r.mergeable && !r.would_change).length})`,
                              },
                              { value: "heading", label: `未识别章名 (${missingHeadingCount})` },
                            ]}
                          />
                        )}
                        <span className="row" style={{ gap: 4, display: "inline-flex" }}>
                          <ModernSelect
                            minWidth={132}
                            prefix="排序"
                            value={sortMode}
                            onChange={(v) => setSortMode(v)}
                            options={[
                              { value: "name", label: "文件名自然排序" },
                              { value: "issues", label: "问题优先" },
                              { value: "words", label: "字数从多到少" },
                              { value: "mtime", label: "修改时间最新" },
                            ]}
                          />
                          <ModernTooltip
                            placement="bottom-left"
                            width={320}
                            content={
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                <div style={{ fontWeight: 650, fontSize: 12.5 }}>排序方式说明</div>
                                <div className="mtooltip-row">
                                  <div><strong>文件名自然排序</strong>：仅按文件名排，并识别编号中的中文数字（如「第六章 → 第三十二章 → 第六十四章」「番外一 → 番外十」）</div>
                                </div>
                                <div className="mtooltip-row">
                                  <div><strong>问题优先</strong>：需手动修复 → 可自动格式化 → 无需改动，同状态内问题越多越靠前</div>
                                </div>
                                <div className="mtooltip-row">
                                  <div><strong>字数从多到少</strong>：按正文字数降序排列，方便快速定位长章或异常整本</div>
                                </div>
                                <div className="mtooltip-row">
                                  <div><strong>修改时间最新</strong>：按文件最近保存时间从新到旧排列</div>
                                </div>
                              </div>
                            }
                          >
                            <span className="info-trigger-icon" aria-label="排序方式说明">
                              <Info size={13} />
                            </span>
                          </ModernTooltip>
                        </span>
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() =>
                            setCheckedPaths(
                              new Set(orderedReports.filter((r) => r.mergeable).map((r) => r.path))
                            )
                          }
                        >
                          只选可用
                        </button>
                        {inspectorCollapsed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setInspectorCollapsed(false)}
                            title="展开右侧章节详情面板"
                          >
                            <PanelRightOpen size={14} /> 展开详情
                          </button>
                        )}
                      </div>
                    </div>

                    {(() => {
                      const renderChapterRow = (r: ChapterReport) => {
                        const isChecked = checkedPaths.has(r.path);
                        const issues = getFileIssues(r);
                        const issueTooltipContent = (
                          <div className="issue-tooltip-body">
                            <div className="issue-tooltip-title">
                              <AlertCircle size={13} />
                              <span>检测到 {issues.length} 项问题</span>
                            </div>
                            <ul className="issue-tooltip-list">
                              {issues.slice(0, 5).map((msg, i) => (
                                <li key={i}>{msg}</li>
                              ))}
                            </ul>
                            {issues.length > 5 && (
                              <div className="issue-tooltip-more">
                                其余 {issues.length - 5} 项请点击该章查看右侧详情
                              </div>
                            )}
                          </div>
                        );
                        return (
                          <tr
                            key={r.path}
                            className={activePath === r.path ? "selected-row" : ""}
                            onClick={() => setActivePath(r.path)}
                          >
                            <td
                              style={{ textAlign: "center" }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setCheckedPaths((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(r.path)) next.delete(r.path);
                                  else next.add(r.path);
                                  return next;
                                });
                              }}
                            >
                              <input type="checkbox" checked={isChecked} readOnly />
                            </td>
                            <td>
                              <div className="chapter-cell-single">
                                <span className="chapter-title" title={r.file_name}>
                                  {r.file_name}
                                </span>
                              </div>
                            </td>
                            <td className="num-col">
                              {isUnreadableReport(r) ? "—" : r.counts.with_punct.toLocaleString()}
                            </td>
                            <td style={{ whiteSpace: "nowrap" }}>
                              {!r.mergeable ? (
                                <ModernTooltip
                                  placement="bottom-right"
                                  variant="danger"
                                  width={300}
                                  content={issueTooltipContent}
                                >
                                  <span
                                    className="badge badge-bad issue-pill-trigger"
                                    title={`需手动修复 ${issues.length.toLocaleString()} 处`}
                                  >
                                    <span className="badge-dot" />
                                    需手动修复({issues.length > 999 ? "999+" : issues.length})
                                    <Info size={12} style={{ opacity: 0.85, marginLeft: 1 }} />
                                  </span>
                                </ModernTooltip>
                              ) : (r.extra_heading_count ?? 0) > 0 ? (
                                <ModernTooltip
                                  placement="bottom-right"
                                  variant="info"
                                  width={290}
                                  content={
                                    <div className="issue-tooltip-body">
                                      <div className="issue-tooltip-title" style={{ color: "var(--accent)" }}>
                                        <Info size={13} />
                                        <span>
                                          {`疑似合订本（约 ${((r.extra_heading_count ?? 0) + (r.heading ? 1 : 0)).toLocaleString()} 章）`}
                                        </span>
                                      </div>
                                      <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                                        {r.would_change
                                          ? "检测到多处章节标题；可直接批量格式化（自动保留章内标题不缩进）或与续章合并，也可在「智能拆章」拆分。"
                                          : "检测到多处章节标题，当前排版已符合预设无需改动；可直接与续章合并或在「智能拆章」拆分。"}
                                      </div>
                                    </div>
                                  }
                                >
                                  <span
                                    className={`badge ${r.would_change ? "badge-warn" : "badge-info"} issue-pill-trigger`}
                                  >
                                    <span className="badge-dot" />
                                    疑似合订本
                                    <Info size={12} style={{ opacity: 0.85, marginLeft: 1 }} />
                                  </span>
                                </ModernTooltip>
                              ) : r.heading === null ? (
                                <ModernTooltip
                                  placement="bottom-right"
                                  variant={scanMode === "file_name" ? "info" : "warn"}
                                  width={280}
                                  content={
                                    <div className="issue-tooltip-body">
                                      <div
                                        className="issue-tooltip-title"
                                        style={{
                                          color: scanMode === "file_name" ? "var(--accent)" : "var(--warn)",
                                        }}
                                      >
                                        <Info size={13} />
                                        <span>
                                          {scanMode === "file_name" ? "已按文件名作章名" : "未识别出常见章名"}
                                        </span>
                                      </div>
                                      <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                                        {scanMode === "file_name"
                                          ? "当前正文无章名行，合并导出整本时将自动使用文件名作为章名。"
                                          : "首行未识别出常见章名，可能是纯正文或自定义标题；合并导出时默认按文件名补上章名。"}
                                      </div>
                                    </div>
                                  }
                                >
                                  <span
                                    className={`badge ${r.would_change ? "badge-warn" : "badge-ok"} issue-pill-trigger`}
                                  >
                                    <span className="badge-dot" />
                                    {r.would_change ? "可自动格式化" : "无需改动"}
                                    <Info size={12} style={{ opacity: 0.85, marginLeft: 1 }} />
                                  </span>
                                </ModernTooltip>
                              ) : r.would_change ? (
                                <span className="badge badge-warn">
                                  <span className="badge-dot" />
                                  可自动格式化
                                </span>
                              ) : (
                                <span className="badge badge-ok">
                                  <span className="badge-dot" />
                                  无需改动
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      };

                      const statusHeaderContent = (
                        <span className="th-label-with-info">
                          <span>状态</span>
                          <ModernTooltip
                            placement="bottom-right"
                            width={286}
                            content={
                              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                                <div style={{ fontWeight: 650, fontSize: 12.5 }}>章节状态说明</div>
                                <div className="mtooltip-row">
                                  <span className="badge-dot" style={{ color: "var(--ok)", marginTop: 5 }} />
                                  <div><strong>无需改动</strong>：已完全符合当前格式标准</div>
                                </div>
                                <div className="mtooltip-row">
                                  <span className="badge-dot" style={{ color: "var(--warn)", marginTop: 5 }} />
                                  <div><strong>可自动格式化</strong>：无内容硬伤，可一键统一排版</div>
                                </div>
                                <div className="mtooltip-row">
                                  <span className="badge-dot" style={{ color: "var(--bad)", marginTop: 5 }} />
                                  <div><strong>需手动修复</strong>：悬停红色标签可查看全部问题明细</div>
                                </div>
                              </div>
                            }
                          >
                            <span className="info-trigger-icon" aria-label="状态说明">
                              <Info size={13} />
                            </span>
                          </ModernTooltip>
                        </span>
                      );

                      if (viewMode === "group") {
                        const nonEmptyGroups = groupedReports.filter((g) => g.items.length > 0);
                        return (
                          <div className="group-sections-wrap">
                            {nonEmptyGroups.length === 0 ? (
                              <div style={{ padding: 40, textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
                                没有匹配的章节
                              </div>
                            ) : (
                              nonEmptyGroups.map((g) => {
                                const isCollapsed = collapsedGroups.has(g.key);
                                const allGrpChecked = g.items.every((r) => checkedPaths.has(r.path));
                                const someGrpChecked =
                                  g.items.some((r) => checkedPaths.has(r.path)) && !allGrpChecked;
                                const groupWords = g.items
                                  .filter((r) => !isUnreadableReport(r))
                                  .reduce((s, r) => s + r.counts.with_punct, 0);
                                return (
                                  <div
                                    key={g.key}
                                    className={`group-section-card group-tone-${g.key} ${isCollapsed ? "is-collapsed" : ""}`}
                                  >
                                    <div
                                      className="group-section-head"
                                      onClick={() => toggleGroupCollapse(g.key)}
                                    >
                                      <div className="group-header-inner">
                                        <input
                                          type="checkbox"
                                          checked={allGrpChecked}
                                          ref={(el) => {
                                            if (el) el.indeterminate = someGrpChecked;
                                          }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            toggleGroupSelection(g.items);
                                          }}
                                          onChange={() => {}}
                                          title={`勾选 / 取消勾选「${g.label}」全部 ${g.items.length} 章`}
                                        />
                                        <span className="group-chevron">
                                          <ChevronDown size={14} />
                                        </span>
                                        <span className="group-header-label">{g.label}</span>
                                        <span className="group-header-count">{g.items.length} 章</span>
                                      </div>
                                      <span className="group-header-words">
                                        {groupWords.toLocaleString()} 字
                                      </span>
                                    </div>

                                    <div className="group-section-body" aria-hidden={isCollapsed}>
                                      <div className="group-section-body-inner">
                                        <table className="group-section-table" style={{ tableLayout: "fixed" }}>
                                          <thead>
                                            <tr>
                                              <th style={{ width: 38, textAlign: "center" }} />
                                              <th>文件名</th>
                                              <th style={{ width: 88, textAlign: "right" }}>字数</th>
                                              <th style={{ width: 168 }}>{statusHeaderContent}</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {g.items.map((r) => renderChapterRow(r))}
                                          </tbody>
                                        </table>
                                      </div>
                                    </div>
                                  </div>
                                );
                              })
                            )}
                          </div>
                        );
                      }

                      return (
                        <div className="table-wrap">
                          <table style={{ tableLayout: "fixed" }}>
                            <thead>
                              <tr>
                                <th style={{ width: 38, textAlign: "center" }}>
                                  <input
                                    ref={selectAllRef}
                                    type="checkbox"
                                    checked={allFilteredChecked}
                                    onChange={toggleAllFiltered}
                                    title="全选 / 取消全选当前列表"
                                  />
                                </th>
                                <th>文件名</th>
                                <th style={{ width: 88, textAlign: "right" }}>字数</th>
                                <th style={{ width: 168 }}>{statusHeaderContent}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredReports.length === 0 ? (
                                <tr>
                                  <td colSpan={4} style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>
                                    当前筛选条件下没有匹配的章节
                                  </td>
                                </tr>
                              ) : (
                                filteredReports.map((r) => renderChapterRow(r))
                              )}
                            </tbody>
                          </table>
                        </div>
                      );
                    })()}

                    <div
                      className="row-between"
                      style={{
                        paddingTop: 9,
                        borderTop: "1px solid var(--border)",
                        fontSize: 12,
                        color: "var(--muted)",
                      }}
                    >
                      <span>
                        已选 {selectedReports.length} / {orderedReports.length} 章
                        {scanResult ? ` · 耗时 ${scanResult.elapsed_ms} ms` : ""}
                      </span>
                      <span>
                        已选正文{" "}
                        <strong style={{ color: "var(--ink)" }}>
                          {selectedReports
                            .filter((r) => !isUnreadableReport(r))
                            .reduce((s, r) => s + r.counts.with_punct, 0)
                            .toLocaleString()}
                        </strong>{" "}
                        字
                      </span>
                    </div>
                  </div>

                  {/* 右侧单章透视面板（带现代分段 Tab 与平滑收起动画） */}
                  <div className="inspector-pane" aria-hidden={inspectorCollapsed}>
                    <div className="card inspector-card">
                      {!activeReport ? (
                        <>
                          <div className="row-between" style={{ justifyContent: "flex-end" }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              style={{ padding: "4px 6px" }}
                              onClick={() => setInspectorCollapsed(true)}
                              title="收起章节详情面板"
                              aria-label="收起章节详情面板"
                            >
                              <PanelRightClose size={15} />
                            </button>
                          </div>
                          <div style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>
                            点击左侧任意章节查看详情与排版改动对比
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="inspector-head-row">
                            <div className="inspector-title" title={activeReport.file_name}>
                              {activeReport.file_name}
                            </div>
                            <div className="inspector-head-actions">
                              <button
                                className="btn btn-sm"
                                title="在内置编辑器中直接修改原文件（报错时自动跳到出错行），保存后自动重新检测"
                                onClick={() =>
                                  setQuickFix({
                                    path: activeReport.path,
                                    fileName: activeReport.file_name,
                                    line:
                                      activeReport.issues.find((i) => i.level === "error")?.line ??
                                      activeReport.issues[0]?.line ??
                                      null,
                                  })
                                }
                              >
                                <PencilLine size={13} /> 直接编辑文件
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                style={{ padding: "5px 7px" }}
                                onClick={() => setInspectorCollapsed(true)}
                                title="收起章节详情面板"
                                aria-label="收起章节详情面板"
                              >
                                <PanelRightClose size={15} />
                              </button>
                            </div>
                          </div>

                          <div className="inspector-sub-row">
                            <div className="inspector-meta-line">
                              <span>{activeReport.source_encoding}</span>
                              <span className="inspector-meta-dot">·</span>
                              <span>{activeReport.paragraph_count.toLocaleString()} 段</span>
                              <span className="inspector-meta-dot">·</span>
                              <span>{activeReport.counts.pure_han.toLocaleString()} 字</span>
                            </div>
                            <SegmentedControl
                              size="sm"
                              value={inspectorTab}
                              onChange={setInspectorTab}
                              options={[
                                { value: "issues", label: `检测明细 (${activeReport.issues.length})` },
                                { value: "diff", label: "排版改动对比" },
                              ]}
                            />
                          </div>

                        <div
                          style={{
                            flex: 1,
                            minHeight: 0,
                            display: "flex",
                            flexDirection: "column",
                            overflow: "hidden",
                          }}
                        >
                          {inspectorTab === "issues" || !activeReport.mergeable ? (
                            activeReport.issues.length === 0 ? (
                              <div style={{ padding: 18, color: "var(--ok)", fontSize: 13 }}>
                                ✓ 没有任何格式问题或提醒。
                              </div>
                            ) : (() => {
                              const issueTotalPages = Math.max(
                                1,
                                Math.ceil(activeReport.issues.length / ISSUE_PAGE_SIZE)
                              );
                              const safeIssuePage = Math.min(Math.max(1, issuePage), issueTotalPages);
                              const pageStart = (safeIssuePage - 1) * ISSUE_PAGE_SIZE;
                              const pagedIssues = activeReport.issues.slice(
                                pageStart,
                                pageStart + ISSUE_PAGE_SIZE
                              );
                              return (
                                <>
                                  <div
                                    style={{
                                      flex: 1,
                                      minHeight: 0,
                                      overflowY: "auto",
                                      display: "flex",
                                      flexDirection: "column",
                                      gap: 6,
                                      paddingRight: 2,
                                    }}
                                  >
                                    {pagedIssues.map((issue, idx) => {
                                      const issueKey = `${pageStart + idx}-${issue.code}-${issue.line ?? 0}`;
                                      const relatedLines =
                                        issue.related_lines && issue.related_lines.length > 1
                                          ? issue.related_lines
                                          : null;
                                      const issueShortLabel =
                                        issue.code === "unbalanced_quotes"
                                          ? "引号未配对"
                                          : issue.code === "multiple_headings"
                                            ? "章内标题"
                                            : "命中位置";
                                      const canEdit = Boolean(issue.line || relatedLines);
                                      return (
                                        <div
                                          key={issueKey}
                                          className="issue-card"
                                          style={{
                                            background:
                                              issue.level === "error"
                                                ? "var(--bad-bg)"
                                                : issue.level === "warning"
                                                  ? "var(--warn-bg)"
                                                  : "var(--surface-alt)",
                                            color:
                                              issue.level === "error"
                                                ? "var(--bad)"
                                                : issue.level === "warning"
                                                  ? "var(--warn)"
                                                  : "var(--muted)",
                                          }}
                                        >
                                          <div className="issue-card-main">
                                            <span className="issue-card-msg">{issue.message}</span>
                                            {canEdit && (
                                              <button
                                                type="button"
                                                className="issue-action-icon-btn"
                                                aria-label={
                                                  relatedLines
                                                    ? `逐处处理（共 ${relatedLines.length.toLocaleString()} 处）`
                                                    : `定位第 ${issue.line?.toLocaleString()} 行编辑`
                                                }
                                                title={
                                                  relatedLines
                                                    ? `进入编辑器逐处处理（共 ${relatedLines.length.toLocaleString()} 处）`
                                                    : `进入编辑器定位第 ${issue.line?.toLocaleString()} 行`
                                                }
                                                onClick={() =>
                                                  setQuickFix({
                                                    path: activeReport.path,
                                                    fileName: activeReport.file_name,
                                                    line: issue.line ?? relatedLines?.[0] ?? null,
                                                    issueLines: relatedLines ?? undefined,
                                                    issueLabel: relatedLines ? issueShortLabel : undefined,
                                                  })
                                                }
                                              >
                                                <PencilLine size={14} />
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                  {issueTotalPages > 1 && (
                                    <Pagination
                                      page={safeIssuePage}
                                      totalPages={issueTotalPages}
                                      onChange={setIssuePage}
                                      compact
                                      summary={`共 ${activeReport.issues.length.toLocaleString()} 条`}
                                    />
                                  )}
                                </>
                              );
                            })()
                          ) : diffLoading && (!activeDiff || activeDiff.path !== activeReport.path) ? (
                            <PreviewSkeleton lines={10} label="正在全量对比改动…" />
                          ) : activeDiff ? (
                            <DiffView
                              diff={activeDiff}
                              onPageChange={setDiffPage}
                              loading={diffLoading}
                            />
                          ) : null}
                        </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* 底部悬浮操作坞 */}
                <div className="action-dock" style={{ justifyContent: "flex-end" }}>
                  <div className="row" style={{ gap: 14 }}>
                    <button
                      type="button"
                      className={selectedPaths.length > 0 ? "btn btn-accent-soft" : "btn"}
                      disabled={selectedPaths.length === 0}
                      onClick={() => setShowRename(true)}
                      title="批量规范所选文件的章名与文件名"
                    >
                      批量修改章名
                    </button>
                    <button
                      type="button"
                      className={allSelectedMergeable ? "btn btn-primary" : "btn"}
                      disabled={!allSelectedMergeable}
                      onClick={handleBatchInPlace}
                      title="按当前排版预设批量格式化所选文件的正文"
                    >
                      批量格式化正文
                    </button>
                  </div>
                </div>
              </>
            )}
          </>
        )}

        {tab === "splitter" && (
          <SplitterView
            formatOptions={options}
            onNotify={notify}
            onOpenFolder={(dir) => {
              setManualFiles(null);
              setSourceDir(dir);
              setTab("workbench");
            }}
          />
        )}

        {tab === "replace" && (
          <ReplaceView
            allReports={orderedReports}
            hasSource={hasSource}
            onChooseFolder={handleChooseFolder}
            onChooseFiles={handleChooseFiles}
            onNotify={notify}
            onChanged={() => runScan(sourceDir, manualFiles, scanMode, options, true)}
          />
        )}

        {tab === "convert" && (
          <ConvertView
            allReports={orderedReports}
            hasSource={hasSource}
            onChooseFolder={handleChooseFolder}
            onChooseFiles={handleChooseFiles}
            onNotify={notify}
            onChanged={() => runScan(sourceDir, manualFiles, scanMode, options, true)}
          />
        )}

        {tab === "cleanup" && <CleanupView onNotify={notify} />}

        {tab === "merge" && (
          <MergeView
            orderedReports={orderedReports}
            defaultOutput={defaultOutput}
            mode={scanMode}
            formatOptions={options}
            onReorder={handleReorderAll}
            onResetOrder={handleResetOrder}
            onGoFormat={() => setTab("workbench")}
            onInspectChapter={(path) => {
              setActivePath(path);
              setSearchQuery("");
              setFilterKind("all");
              setInspectorCollapsed(false);
              setTab("workbench");
            }}
            onBuilt={(msg) => notify(msg)}
          />
        )}


      </main>

      <ConfirmModal
        open={showFormatConfirm}
        title="确认批量格式化正文？"
        description={
          (selectedChangeableCount < selectedPaths.length
            ? `已选 ${selectedPaths.length} 个文件，其中 ${selectedChangeableCount} 个存在排版差异将被原地更新，其余 ${selectedPaths.length - selectedChangeableCount} 个已符合标准不会改动。`
            : `将按当前格式预设原地更新所选 ${selectedChangeableCount} 个文件的正文排版。`) +
          (selectedCompendiumCount > 0
            ? ` 其中包含 ${selectedCompendiumCount} 个疑似合订本，将自动保留章内章节标题不缩进。`
            : "")
        }
        confirmText={formattingBatch ? "正在格式化…" : "确认格式化"}
        busy={formattingBatch}
        onConfirm={executeBatchInPlace}
        onCancel={() => setShowFormatConfirm(false)}
      />

      {showRename && (
        <RenameModal
          paths={selectedPaths}
          mode={scanMode}
          options={options}
          onClose={() => setShowRename(false)}
          onApplied={(msg) => {
            notify(msg);
            runScan(sourceDir, manualFiles, scanMode, options, false);
          }}
        />
      )}

      {quickFix && (
        <QuickFixModal
          path={quickFix.path}
          fileName={quickFix.fileName}
          targetLine={quickFix.line}
          issueLines={quickFix.issueLines}
          issueLabel={quickFix.issueLabel}
          onClose={() => setQuickFix(null)}
          onSaved={() => {
            notify(`已保存 ${quickFix.fileName}，正在自动重新检测…`);
            runScan(sourceDir, manualFiles, scanMode, options, true);
          }}
        />
      )}

      {showPresetStudio && (
        <FormatPresetModal
          store={presetStore}
          activeChapterPath={activeReport?.path ?? null}
          activeChapterTitle={activeReport?.title ?? null}
          onClose={() => setShowPresetStudio(false)}
          onSaveStore={handleSavePresetStore}
          onResetDefaults={handleResetPresets}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
