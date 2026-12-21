import React, { useEffect, useMemo, useState } from "react";
import { Check, CornerDownLeft, Pilcrow, Plus, RotateCcw, Save, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../api";
import { ConfirmModal } from "./ConfirmModal";
import { ModernTooltip } from "./ModernTooltip";
import { SegmentedControl } from "./SegmentedControl";
import type {
  FormatOptions,
  FormatPresetItem,
  IndentStyle,
  LineEnding,
  OutputEncoding,
  ParagraphGap,
  PresetStore,
  QuoteStyle,
} from "../types";

interface Props {
  store: PresetStore;
  activeChapterPath?: string | null;
  activeChapterTitle?: string | null;
  onClose: () => void;
  onSaveStore: (nextStore: PresetStore, toastMsg?: string) => Promise<void>;
  onResetDefaults: () => Promise<PresetStore | null>;
}

const SAMPLE_TEXT = [
  "第12章 雨夜来客",
  "",
  "  窗外的雨越下越大...檐下滴水连成一线，像是在替谁倒数时间。",
  "\"你确定要在这个时候出门？\"林砚合上书页，抬眼望向门边的黑衣人，\"师父常说'夜行不问归期'，可今晚不同--城门已经落锁了。\"",
  "　　\"Don't worry，\"对方低笑一声，指尖敲了敲剑柄，\"我从不走正门。。。\"",
  "",
  "",
  "　　他推开门，一阵夹杂着泥土腥气的冷风灌入屋内\u200B，烛火猛地晃了晃。",
].join("\n");

function isAsciiWord(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function summarizeOptions(o: FormatOptions): string {
  const indent =
    o.indent === "two_full_width"
      ? "2全角空格"
      : o.indent === "four_spaces"
      ? "4半角空格"
      : o.indent === "none"
      ? "无缩进"
      : "保留原缩进";
  const gap =
    o.paragraph_gap === "one_blank"
      ? "段间空行"
      : o.paragraph_gap === "compact"
      ? "段间不空行"
      : "保留原空行";
  const quote =
    o.quote_style === "curly"
      ? "“”‘’中文弯引号"
      : o.quote_style === "corner"
      ? "「」『』角引号"
      : o.quote_style === "straight"
      ? '""英文直引号'
      : "保留原引号";
  const enc = o.encoding === "utf8" ? "UTF-8" : o.encoding === "utf8_bom" ? "UTF-8 BOM" : "GB18030";
  const eol = o.line_ending === "crlf" ? "CRLF" : "LF";
  return `${indent} · ${gap} · ${quote} · ${enc} ${eol}`;
}

function transformQuotes(line: string, style: QuoteStyle): string {
  if (style === "keep") return line;

  const [oOpen, oClose, iOpen, iClose] =
    style === "corner"
      ? ["「", "」", "『", "』"]
      : style === "curly"
      ? ["“", "”", "‘", "’"]
      : ['"', '"', "'", "'"];

  const chars = Array.from(line);
  let outerOpen = false;
  let innerOpen = false;
  let out = "";

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const prev = chars[i - 1];
    const next = chars[i + 1];

    if ((ch === "'" || ch === "’") && isAsciiWord(prev) && isAsciiWord(next)) {
      out += ch;
      continue;
    }

    if (ch === '"' || ch === "“" || ch === "”" || ch === "「" || ch === "」") {
      if (ch === "“" || ch === "「") {
        outerOpen = true;
        out += oOpen;
      } else if (ch === "”" || ch === "」") {
        outerOpen = false;
        out += oClose;
      } else {
        outerOpen = !outerOpen;
        out += outerOpen ? oOpen : oClose;
      }
      continue;
    }

    if (ch === "'" || ch === "‘" || ch === "’" || ch === "『" || ch === "』") {
      if (ch === "‘" || ch === "『") {
        innerOpen = true;
        out += iOpen;
      } else if (ch === "’" || ch === "』") {
        innerOpen = false;
        out += iClose;
      } else {
        innerOpen = !innerOpen;
        out += innerOpen ? iOpen : iClose;
      }
      continue;
    }

    out += ch;
  }

  return out;
}

function formatPreviewLines(rawText: string, opts: FormatOptions): string[] {
  const rawLines = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const headingIdx = rawLines.findIndex((l) => l.trim().length > 0);
  if (headingIdx === -1) return [];

  let heading = rawLines[headingIdx].trim();
  if (opts.strip_zero_width) {
    heading = heading.replace(/[\u200B\u200C\u200D\uFEFF\u2060\u00AD]/g, "");
  }

  const afterHeading = rawLines.slice(headingIdx + 1);
  let bodyStart = 0;
  while (bodyStart < afterHeading.length && afterHeading[bodyStart].trim() === "") {
    bodyStart++;
  }
  const bodySlice = afterHeading.slice(bodyStart);

  const prefix =
    opts.indent === "four_spaces"
      ? "    "
      : opts.indent === "two_full_width"
      ? "　　"
      : opts.indent === "none"
      ? ""
      : null;

  const formatOneBodyLine = (raw: string): string => {
    let line = raw.replace(/\s+$/, "");
    if (opts.strip_zero_width) {
      line = line.replace(/[\u200B\u200C\u200D\uFEFF\u2060\u00AD]/g, "");
    }
    if (prefix !== null) {
      line = prefix + line.replace(/^[\s\u3000]+/, "");
    }
    if (opts.normalize_ellipsis) {
      line = line.replace(/(?:\.{3,}|。{3,}|…{3,})/g, "……");
    }
    if (opts.normalize_dash) {
      line = line.replace(/(?:--+|—{3,})/g, "——");
    }
    line = transformQuotes(line, opts.quote_style);
    return line;
  };

  const formattedBody: string[] = [];
  if (opts.paragraph_gap === "keep") {
    let lastNonEmpty = bodySlice.length - 1;
    while (lastNonEmpty >= 0 && bodySlice[lastNonEmpty].trim() === "") {
      lastNonEmpty--;
    }
    for (let i = 0; i <= lastNonEmpty; i++) {
      if (bodySlice[i].trim() === "") {
        formattedBody.push("");
      } else {
        formattedBody.push(formatOneBodyLine(bodySlice[i]));
      }
    }
  } else {
    const paras = bodySlice.filter((l) => l.trim().length > 0).map(formatOneBodyLine);
    paras.forEach((p, idx) => {
      formattedBody.push(p);
      if (opts.paragraph_gap === "one_blank" && idx < paras.length - 1) {
        formattedBody.push("");
      }
    });
  }

  const out = opts.blank_line_after_heading
    ? [heading, "", ...formattedBody]
    : [heading, ...formattedBody];
  if (opts.trailing_blank_line) {
    out.push("");
  }
  return out;
}

function renderVisibleLine(line: string, showInvisibles: boolean, eolLabel: string, isHeading: boolean) {
  if (line === "") {
    if (!showInvisibles) {
      return <span className="preview-blank-spacer">&nbsp;</span>;
    }
    return (
      <span className="preview-blank-marker">
        <CornerDownLeft size={10} strokeWidth={2.2} aria-hidden="true" />
        <span>空行</span>
      </span>
    );
  }

  if (!showInvisibles) {
    return <span className={isHeading ? "preview-heading-text" : ""}>{line}</span>;
  }

  const leadMatch = line.match(/^([ \t\u3000]+)/);
  const lead = leadMatch ? leadMatch[1] : "";
  const rest = line.slice(lead.length);

  const leadNodes = Array.from(lead).map((ch, idx) => {
    if (ch === " ") {
      return (
        <span key={`l-${idx}`} className="ws-dot" title="半角空格">
          ·
        </span>
      );
    }
    if (ch === "\u3000") {
      return (
        <span key={`l-${idx}`} className="ws-full" title="全角空格">
          ⌷
        </span>
      );
    }
    return (
      <span key={`l-${idx}`} className="ws-dot">
        →
      </span>
    );
  });

  const parts = rest.split(/([\u200B\u200C\u200D\uFEFF\u2060\u00AD])/);
  const bodyNodes = parts.map((part, idx) => {
    if (/^[\u200B\u200C\u200D\uFEFF\u2060\u00AD]$/.test(part)) {
      return (
        <span key={`zw-${idx}`} className="ws-zw" title="不可见零宽字符">
          零宽
        </span>
      );
    }
    return <React.Fragment key={`t-${idx}`}>{part}</React.Fragment>;
  });

  return (
    <span className={isHeading ? "preview-heading-text" : ""}>
      {leadNodes}
      {bodyNodes}
      <span className="ws-eol">{eolLabel}</span>
    </span>
  );
}

export const FormatPresetModal: React.FC<Props> = ({
  store,
  activeChapterPath,
  activeChapterTitle,
  onClose,
  onSaveStore,
  onResetDefaults,
}) => {
  const [presets, setPresets] = useState<FormatPresetItem[]>(() =>
    store.presets.map((p) => ({ ...p, options: { ...p.options } }))
  );
  const [selectedId, setSelectedId] = useState<string>(store.active_id);
  const [saving, setSaving] = useState(false);

  const currentItem = useMemo(
    () => presets.find((p) => p.id === selectedId) ?? presets[0],
    [presets, selectedId]
  );

  const [editName, setEditName] = useState<string>(currentItem?.name ?? "网文标准");
  const [draft, setDraft] = useState<FormatOptions>(() => ({ ...currentItem.options }));
  const [dirty, setDirty] = useState(false);

  const [sourceKind, setSourceKind] = useState<"sample" | "chapter">("sample");
  const [viewMode, setViewMode] = useState<"formatted" | "compare">("formatted");
  const [showInvisibles, setShowInvisibles] = useState(true);
  const [chapterText, setChapterText] = useState<string | null>(null);
  const [loadingChapter, setLoadingChapter] = useState(false);

  useEffect(() => {
    if (sourceKind !== "chapter" || !activeChapterPath) return;
    let alive = true;
    setLoadingChapter(true);
    api
      .readFileWindow(activeChapterPath, 1, 40)
      .then((win) => {
        if (!alive) return;
        const sliced = win.text.replace(/\r\n/g, "\n").split("\n").slice(0, 36).join("\n");
        setChapterText(sliced);
      })
      .catch(() => {
        if (alive) setChapterText(null);
      })
      .finally(() => {
        if (alive) setLoadingChapter(false);
      });
    return () => {
      alive = false;
    };
  }, [sourceKind, activeChapterPath]);

  const selectPreset = (item: FormatPresetItem) => {
    setSelectedId(item.id);
    setEditName(item.name);
    setDraft({ ...item.options });
    setDirty(false);
  };

  const updateField = <K extends keyof FormatOptions>(key: K, val: FormatOptions[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
    setDirty(true);
  };

  const buildUpdatedList = (): FormatPresetItem[] => {
    const trimmedName = editName.trim() || currentItem.name;
    return presets.map((p) =>
      p.id === currentItem.id
        ? {
            ...p,
            name: trimmedName,
            description: summarizeOptions(draft),
            options: { ...draft },
          }
        : p
    );
  };

  const handleSaveCurrent = async () => {
    setSaving(true);
    try {
      const nextPresets = buildUpdatedList();
      setPresets(nextPresets);
      setDirty(false);
      await onSaveStore(
        {
          active_id: currentItem.id,
          presets: nextPresets,
          file_path: store.file_path,
        },
        `已保存预设「${editName.trim() || currentItem.name}」`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAsNew = async () => {
    const baseName = editName.trim() || "自定义预设";
    const suggested = presets.some((p) => p.name === baseName) ? `${baseName}（副本）` : baseName;
    const input = window.prompt("请输入新预设的名称：", suggested);
    if (!input || !input.trim()) return;
    const newItem: FormatPresetItem = {
      id: `custom_${Date.now()}`,
      name: input.trim(),
      description: summarizeOptions(draft),
      builtin: false,
      options: { ...draft },
    };
    const nextPresets = [...presets, newItem];
    setSaving(true);
    try {
      setPresets(nextPresets);
      setSelectedId(newItem.id);
      setEditName(newItem.name);
      setDirty(false);
      await onSaveStore(
        {
          active_id: newItem.id,
          presets: nextPresets,
          file_path: store.file_path,
        },
        `已新建并保存预设「${newItem.name}」`
      );
    } finally {
      setSaving(false);
    }
  };

  const [pendingConfirm, setPendingConfirm] = useState<
    | { kind: "delete"; item: FormatPresetItem }
    | { kind: "reset" }
    | null
  >(null);

  const handleDeletePreset = (item: FormatPresetItem) => {
    if (presets.length <= 1) return;
    setPendingConfirm({ kind: "delete", item });
  };

  const executeDeletePreset = async (item: FormatPresetItem) => {
    setPendingConfirm(null);
    const nextPresets = presets.filter((p) => p.id !== item.id);
    const nextActive = selectedId === item.id ? nextPresets[0] : presets.find((p) => p.id === selectedId) ?? nextPresets[0];
    setSaving(true);
    try {
      setPresets(nextPresets);
      setSelectedId(nextActive.id);
      setEditName(nextActive.name);
      setDraft({ ...nextActive.options });
      setDirty(false);
      await onSaveStore(
        {
          active_id: nextActive.id,
          presets: nextPresets,
          file_path: store.file_path,
        },
        `已删除预设「${item.name}」`
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = () => {
    setPendingConfirm({ kind: "reset" });
  };

  const executeResetAll = async () => {
    setPendingConfirm(null);
    setSaving(true);
    try {
      const fresh = await onResetDefaults();
      if (fresh) {
        setPresets(fresh.presets.map((p) => ({ ...p, options: { ...p.options } })));
        const first = fresh.presets.find((p) => p.id === fresh.active_id) ?? fresh.presets[0];
        setSelectedId(first.id);
        setEditName(first.name);
        setDraft({ ...first.options });
        setDirty(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleApplyAndClose = async () => {
    setSaving(true);
    try {
      const nextPresets = dirty ? buildUpdatedList() : presets;
      await onSaveStore(
        {
          active_id: currentItem.id,
          presets: nextPresets,
          file_path: store.file_path,
        },
        `已应用格式预设「${(dirty ? editName.trim() : currentItem.name) || currentItem.name}」`
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const rawText = sourceKind === "chapter" && chapterText ? chapterText : SAMPLE_TEXT;
  const rawLines = useMemo(() => rawText.replace(/\r\n/g, "\n").split("\n"), [rawText]);
  const formattedLines = useMemo(() => formatPreviewLines(rawText, draft), [rawText, draft]);

  const eolLabel = draft.line_ending === "crlf" ? "CRLF" : "LF";
  const encodingLabel =
    draft.encoding === "utf8"
      ? "UTF-8"
      : draft.encoding === "utf8_bom"
      ? "UTF-8 BOM"
      : "GB18030";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal preset-studio-modal" onClick={(e) => e.stopPropagation()}>
        {/* 顶栏 */}
        <div className="modal-header">
          <div>
            <div className="row" style={{ gap: 8 }}>
              <Sparkles size={17} style={{ color: "var(--accent)" }} />
              <strong style={{ fontSize: 15.5 }}>格式预设与实时效果预览</strong>
            </div>
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
              支持新建、编辑、删除并自动保存到程序目录；右侧即时预览排版效果
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn btn-sm btn-ghost"
              disabled={saving}
              onClick={handleResetAll}
              title="重置为内置默认预设"
            >
              <RotateCcw size={13} /> 恢复默认预设
            </button>
            <button className="btn btn-sm btn-ghost" onClick={onClose} title="关闭">
              <X size={15} />
            </button>
          </div>
        </div>

        {/* 主体左右双栏 */}
        <div className="preset-studio-body">
          {/* 左栏：已保存预设列表 + 名称与保存操作 + 逐项规则 */}
          <div className="preset-studio-controls">
            {/* 一、已保存预设列表 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>已保存预设（{presets.length}）</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={saving}
                  onClick={handleSaveAsNew}
                  title="以当前规则另存为一条新预设"
                >
                  <Plus size={13} /> 新建预设
                </button>
              </div>
              <div className="preset-cards-grid">
                {presets.map((p) => {
                  const active = p.id === currentItem.id;
                  return (
                    <div
                      key={p.id}
                      className={`preset-card ${active ? "active" : ""}`}
                      onClick={() => selectPreset(p)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") selectPreset(p);
                      }}
                    >
                      <div className="preset-card-top">
                        <span className="preset-card-name">{p.name}</span>
                        {presets.length > 1 && (
                          <button
                            type="button"
                            className="preset-delete-btn"
                            title={`删除预设「${p.name}」`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeletePreset(p);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                      <div className="preset-card-desc">{p.description}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 二、当前预设名称与保存条 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>编辑当前预设</span>
                {dirty && <span className="badge badge-warn">有未保存修改</span>}
              </div>
              <div className="preset-name-bar">
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 0 }}
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="输入预设名称…"
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={saving || !dirty}
                  onClick={handleSaveCurrent}
                  title="将当前名称和规则保存回本地配置文件"
                >
                  <Save size={13} /> 保存修改
                </button>
              </div>
            </div>

            {/* 三、引号风格 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>引号风格</span>
                <span className="studio-section-hint">自动保护 Don&apos;t 等英文撇号</span>
              </div>
              <div className="option-tile-grid cols-2">
                {(
                  [
                    { val: "curly", glyph: "“”‘’", title: "中文弯引号", sub: "网文与出版标准" },
                    { val: "corner", glyph: "「」『』", title: "中文直角引号", sub: "日轻 / 台版风格" },
                    { val: "straight", glyph: '"" \'\'', title: "英文直引号", sub: "纯 ASCII 引号" },
                    { val: "keep", glyph: "原样", title: "保持原引号", sub: "不转换引号样式" },
                  ] as { val: QuoteStyle; glyph: string; title: string; sub: string }[]
                ).map((item) => (
                  <button
                    key={item.val}
                    type="button"
                    className={`option-tile ${draft.quote_style === item.val ? "active" : ""}`}
                    onClick={() => updateField("quote_style", item.val)}
                  >
                    <span className="option-tile-glyph">{item.glyph}</span>
                    <div className="option-tile-text">
                      <span className="option-tile-title">{item.title}</span>
                      <span className="option-tile-sub">{item.sub}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* 四、段首缩进 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>段首缩进</span>
                <span className="studio-section-hint">统一每段正文开头留白</span>
              </div>
              <div className="option-tile-grid cols-2">
                {(
                  [
                    {
                      val: "two_full_width",
                      glyph: (
                        <span className="glyph-full-boxes" aria-hidden="true">
                          <span className="glyph-full-box" />
                          <span className="glyph-full-box" />
                        </span>
                      ),
                      title: "2 全角空格",
                      sub: "标准中文首行缩进",
                    },
                    { val: "four_spaces", glyph: "····", title: "4 半角空格", sub: "通用 TXT 兼容好" },
                    { val: "none", glyph: "顶格", title: "无缩进", sub: "适合现代网页阅读" },
                    { val: "keep", glyph: "原样", title: "保持原缩进", sub: "不改动行首空格" },
                  ] as { val: IndentStyle; glyph: React.ReactNode; title: string; sub: string }[]
                ).map((item) => (
                  <button
                    key={item.val}
                    type="button"
                    className={`option-tile ${draft.indent === item.val ? "active" : ""}`}
                    onClick={() => updateField("indent", item.val)}
                  >
                    <span className="option-tile-glyph">{item.glyph}</span>
                    <div className="option-tile-text">
                      <span className="option-tile-title">{item.title}</span>
                      <span className="option-tile-sub">{item.sub}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* 五、段落间距 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>段落间距</span>
              </div>
              <div className="option-tile-grid cols-3">
                {(
                  [
                    { val: "one_blank", title: "段间空一行", sub: "阅读更舒展" },
                    { val: "compact", title: "紧凑不空行", sub: "传统实体书感" },
                    { val: "keep", title: "保持原空行", sub: "保留原有空行" },
                  ] as { val: ParagraphGap; title: string; sub: string }[]
                ).map((item) => (
                  <button
                    key={item.val}
                    type="button"
                    className={`option-tile compact ${draft.paragraph_gap === item.val ? "active" : ""}`}
                    onClick={() => updateField("paragraph_gap", item.val)}
                  >
                    <span className="option-tile-title">{item.title}</span>
                    <span className="option-tile-sub">{item.sub}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 六、标点规范与细节开关 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>标点规范与细节</span>
              </div>
              <div className="switch-list">
                <label className="switch-row">
                  <div>
                    <div className="switch-title">统一中文省略号</div>
                    <div className="switch-sub">将 ... / 。。。 规范为标准六点 ……</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={draft.normalize_ellipsis}
                    onChange={(e) => updateField("normalize_ellipsis", e.target.checked)}
                  />
                </label>

                <label className="switch-row">
                  <div>
                    <div className="switch-title">统一中文破折号</div>
                    <div className="switch-sub">将 -- / ——— 规范为双破折号 ——</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={draft.normalize_dash}
                    onChange={(e) => updateField("normalize_dash", e.target.checked)}
                  />
                </label>

                <label className="switch-row">
                  <div>
                    <div className="switch-title">清理不可见零宽字符</div>
                    <div className="switch-sub">去除复制网页/文档残留的隐藏字符</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={draft.strip_zero_width}
                    onChange={(e) => updateField("strip_zero_width", e.target.checked)}
                  />
                </label>

                <label className="switch-row">
                  <div>
                    <div className="switch-title">允许跨段长对话</div>
                    <div className="switch-sub">多人长独白仅末段闭合引号时不误报错误</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={draft.allow_multiline_dialogue}
                    onChange={(e) => updateField("allow_multiline_dialogue", e.target.checked)}
                  />
                </label>

                <label className="switch-row">
                  <div>
                    <div className="switch-title">单章章名后空一行</div>
                    <div className="switch-sub">仅作用于单章格式化；合并导出整本时会自动在章名前后留空行</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={draft.blank_line_after_heading}
                    onChange={(e) => updateField("blank_line_after_heading", e.target.checked)}
                  />
                </label>

                <label className="switch-row">
                  <div>
                    <div className="switch-title">单章文末保留一个空行</div>
                    <div className="switch-sub">仅作用于单章文件结尾，默认关闭以避免多余空行</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={draft.trailing_blank_line}
                    onChange={(e) => updateField("trailing_blank_line", e.target.checked)}
                  />
                </label>

                <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
                  <div className="switch-title">章节内章名策略</div>
                  <SegmentedControl
                    style={{ alignSelf: "flex-start" }}
                    value={draft.heading_policy ?? "keep"}
                    onChange={(val) => updateField("heading_policy", val)}
                    options={[
                      { value: "keep", label: "保留原章名（仅保护首行）" },
                      { value: "normalize", label: "按规范统一章名" },
                      { value: "plain_body", label: "纯正文（无章名）" },
                    ]}
                  />
                  {draft.heading_policy === "normalize" && (
                    <div className="row" style={{ gap: 8, flexWrap: "wrap", paddingTop: 2 }}>
                      <select
                        className="select"
                        value={draft.heading_separator ?? "keep"}
                        onChange={(e) =>
                          updateField("heading_separator", e.target.value === "keep" ? null : e.target.value)
                        }
                      >
                        <option value="keep">分隔符：保持原分隔符</option>
                        <option value=" ">分隔符：空格（第1章 标题）</option>
                        <option value="·">分隔符：中点（第1章·标题）</option>
                        <option value="：">分隔符：冒号（第1章：标题）</option>
                      </select>
                      <select
                        className="select"
                        value={draft.pad_chapter_digits}
                        onChange={(e) => updateField("pad_chapter_digits", Number(e.target.value))}
                      >
                        <option value={0}>章号：不补零（第1章）</option>
                        <option value={2}>章号：2位（第01章）</option>
                        <option value={3}>章号：3位（第001章）</option>
                        <option value={4}>章号：4位（第0001章）</option>
                      </select>
                    </div>
                  )}
                </div>

                <label className="switch-row">
                  <div>
                    <div className="switch-title">单章缺章名时用文件名自动补全</div>
                    <div className="switch-sub">未识别出首行章名时，整理单文件自动补到第 1 行；默认关闭以尊重纯正文原稿</div>
                  </div>
                  <input
                    type="checkbox"
                    className="toggle-input"
                    checked={Boolean(draft.insert_missing_heading)}
                    onChange={(e) => updateField("insert_missing_heading", e.target.checked)}
                  />
                </label>
              </div>
            </div>

            {/* 七、文件编码与换行符 */}
            <div className="studio-section">
              <div className="studio-section-title">
                <span>输出编码与换行符</span>
              </div>
              <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
                <SegmentedControl<OutputEncoding>
                  value={draft.encoding}
                  onChange={(val) => updateField("encoding", val)}
                  options={[
                    { value: "utf8", label: "UTF-8" },
                    { value: "utf8_bom", label: "UTF-8 BOM" },
                    { value: "gb18030", label: "GB18030" },
                  ]}
                />

                <SegmentedControl<LineEnding>
                  value={draft.line_ending}
                  onChange={(val) => updateField("line_ending", val)}
                  options={[
                    { value: "crlf", label: "Windows CRLF" },
                    { value: "lf", label: "Unix LF" },
                  ]}
                />
              </div>
            </div>
          </div>

          {/* 右栏：实时排版预览舞台 */}
          <div className="preset-studio-preview">
            <div className="preview-toolbar">
              <SegmentedControl
                value={sourceKind}
                onChange={setSourceKind}
                options={[
                  { value: "sample", label: "示例样文" },
                  {
                    value: "chapter",
                    label: "当前章节",
                    disabled: !activeChapterPath,
                    title: activeChapterPath
                      ? `预览当前选中章节：${activeChapterTitle ?? ""}`
                      : "先在工作台打开并选中章节后可预览真实章节",
                  },
                ]}
              />

              <div className="row" style={{ gap: 6 }}>
                <SegmentedControl
                  value={viewMode}
                  onChange={setViewMode}
                  options={[
                    { value: "formatted", label: "实时效果" },
                    { value: "compare", label: "前后对比" },
                  ]}
                />

                <ModernTooltip
                  placement="bottom-right"
                  width={200}
                  content={
                    <div>
                      <div style={{ fontWeight: 600, marginBottom: 2 }}>
                        {showInvisibles ? "隐藏排版符号" : "显示排版符号"}
                      </div>
                      <div style={{ color: "var(--muted)", fontSize: 11.5 }}>
                        可视化查看空格、全角缩进、空行、换行符与零宽字符
                      </div>
                    </div>
                  }
                >
                  <button
                    type="button"
                    className={`preview-toggle-btn ${showInvisibles ? "is-active" : ""}`}
                    aria-pressed={showInvisibles}
                    aria-label={showInvisibles ? "隐藏排版符号" : "显示排版符号"}
                    onClick={() => setShowInvisibles((v) => !v)}
                  >
                    <Pilcrow size={15} />
                  </button>
                </ModernTooltip>
              </div>
            </div>

            {sourceKind === "chapter" && activeChapterTitle && (
              <div style={{ fontSize: 12, color: "var(--muted)", padding: "0 2px" }}>
                当前预览章节：{activeChapterTitle}（展示前 36 行）
              </div>
            )}

            {loadingChapter ? (
              <div className="preview-paper-shell">
                <div className="preview-paper" style={{ color: "var(--muted)" }}>
                  正在读取当前章节…
                </div>
              </div>
            ) : viewMode === "formatted" ? (
              <div className="preview-paper-shell">
                <div className="preview-paper">
                  {formattedLines.map((line, idx) => (
                    <div key={idx} className={`preview-paper-line ${line === "" ? "is-blank" : ""}`}>
                      {renderVisibleLine(line, showInvisibles, eolLabel, idx === 0)}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="preview-compare-stack">
                <div className="preview-compare-card">
                  <div className="preview-compare-label">整理前（原稿）</div>
                  <div className="preview-paper-shell compact">
                    <div className="preview-paper compact">
                      {rawLines.map((line, idx) => (
                        <div key={idx} className={`preview-paper-line ${line === "" ? "is-blank" : ""}`}>
                          {renderVisibleLine(line, showInvisibles, "原", idx === 0)}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="preview-compare-card after">
                  <div className="preview-compare-label">整理后（当前规则效果）</div>
                  <div className="preview-paper-shell compact">
                    <div className="preview-paper compact">
                      {formattedLines.map((line, idx) => (
                        <div key={idx} className={`preview-paper-line ${line === "" ? "is-blank" : ""}`}>
                          {renderVisibleLine(line, showInvisibles, eolLabel, idx === 0)}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 底部实时规则摘要条 */}
            <div className="preview-statusbar">
              <span className="meta-chip">当前：{editName.trim() || currentItem.name}</span>
              <span className="meta-chip">编码：{encodingLabel}</span>
              <span className="meta-chip">换行：{eolLabel}</span>
              {showInvisibles && (
                <span className="meta-chip meta-chip-legend" title="可视化图例">
                  <span>图例：</span>
                  <span className="legend-token">
                    <span className="legend-dot" aria-hidden="true">·</span>
                    <span>半角空格</span>
                  </span>
                  <span className="legend-sep" aria-hidden="true">/</span>
                  <span className="legend-token">
                    <span className="legend-full-box" aria-hidden="true" />
                    <span>全角空格</span>
                  </span>
                  <span className="legend-sep" aria-hidden="true">/</span>
                  <span className="legend-token">
                    <CornerDownLeft size={10} strokeWidth={2.2} aria-hidden="true" />
                    <span>空行</span>
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 底栏 */}
        <div className="modal-footer" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div
            style={{
              fontSize: 11.5,
              color: "var(--muted)",
              maxWidth: "56%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={store.file_path || "程序目录 novelforge_presets.json"}
          >
            配置文件：{store.file_path || "novelforge_presets.json"}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn" onClick={onClose}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={saving}
              onClick={handleApplyAndClose}
            >
              <Check size={14} /> {dirty ? "保存并应用" : "使用此预设"}
            </button>
          </div>
        </div>
      </div>
      <ConfirmModal
        open={pendingConfirm !== null}
        title={pendingConfirm?.kind === "delete" ? "确认删除格式预设？" : "恢复内置默认预设？"}
        description={
          pendingConfirm?.kind === "delete"
            ? `确认删除格式预设「${pendingConfirm.item.name}」？删除后会立即更新本地配置文件。`
            : "确认恢复为内置默认预设（网文标准 / 中文宽松标准 / 紧凑阅读版）？当前自定义预设将被覆盖。"
        }
        confirmText={pendingConfirm?.kind === "delete" ? "确认删除" : "确认恢复"}
        danger={pendingConfirm?.kind === "delete"}
        busy={saving}
        onConfirm={() => {
          if (pendingConfirm?.kind === "delete") executeDeletePreset(pendingConfirm.item);
          else if (pendingConfirm?.kind === "reset") executeResetAll();
        }}
        onCancel={() => setPendingConfirm(null)}
      />
    </div>
  );
};
