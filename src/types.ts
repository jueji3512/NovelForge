export type ScanMode = "auto" | "first_line" | "file_name" | "strict";
export type IndentStyle = "four_spaces" | "two_full_width" | "none" | "keep";
export type ParagraphGap = "one_blank" | "compact" | "keep";
export type QuoteStyle = "corner" | "curly" | "straight" | "keep";
export type LineEnding = "crlf" | "lf";
export type OutputEncoding = "utf8" | "utf8_bom" | "gb18030";
export type IssueLevel = "error" | "warning" | "info";
export type HeadingPolicy = "keep" | "normalize" | "plain_body";
export type HeadingStatus = "ok" | "needs_normalize" | "from_file_name" | "unrecognized";

export interface FormatOptions {
  indent: IndentStyle;
  paragraph_gap: ParagraphGap;
  quote_style: QuoteStyle;
  allow_multiline_dialogue: boolean;
  normalize_ellipsis: boolean;
  normalize_dash: boolean;
  strip_zero_width: boolean;
  line_ending: LineEnding;
  encoding: OutputEncoding;
  heading_policy: HeadingPolicy;
  blank_line_after_heading: boolean;
  trailing_blank_line: boolean;
  heading_separator: string | null;
  pad_chapter_digits: number;
  insert_missing_heading: boolean;
}

export interface FormatPresetItem {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  options: FormatOptions;
}

export interface PresetStore {
  active_id: string;
  presets: FormatPresetItem[];
  file_path: string;
}

export const DEFAULT_PRESETS: FormatPresetItem[] = [
  {
    id: "webnovel_cn",
    name: "网文标准",
    description: "2全角空格 · 段间空行 · “”‘’中文弯引号 · 规范省略号/破折号 · UTF-8 CRLF",
    builtin: true,
    options: {
      indent: "two_full_width",
      paragraph_gap: "one_blank",
      quote_style: "curly",
      allow_multiline_dialogue: true,
      normalize_ellipsis: true,
      normalize_dash: true,
      strip_zero_width: true,
      line_ending: "crlf",
      encoding: "utf8",
      heading_policy: "keep",
      blank_line_after_heading: false,
      trailing_blank_line: false,
      heading_separator: null,
      pad_chapter_digits: 0,
      insert_missing_heading: false,
    },
  },
  {
    id: "webnovel_relaxed",
    name: "中文宽松标准",
    description: "按网文标准宽松化 · 保留原缩进与空行 · “”‘’中文弯引号 · 仅清理隐藏字符",
    builtin: true,
    options: {
      indent: "keep",
      paragraph_gap: "keep",
      quote_style: "curly",
      allow_multiline_dialogue: true,
      normalize_ellipsis: false,
      normalize_dash: false,
      strip_zero_width: true,
      line_ending: "crlf",
      encoding: "utf8",
      heading_policy: "keep",
      blank_line_after_heading: false,
      trailing_blank_line: false,
      heading_separator: null,
      pad_chapter_digits: 0,
      insert_missing_heading: false,
    },
  },
  {
    id: "compact_reader",
    name: "紧凑阅读版",
    description: "2全角空格 · 段间不空行 · “”‘’中文弯引号 · UTF-8 LF",
    builtin: true,
    options: {
      indent: "two_full_width",
      paragraph_gap: "compact",
      quote_style: "curly",
      allow_multiline_dialogue: true,
      normalize_ellipsis: false,
      normalize_dash: false,
      strip_zero_width: true,
      line_ending: "lf",
      encoding: "utf8",
      heading_policy: "keep",
      blank_line_after_heading: false,
      trailing_blank_line: false,
      heading_separator: null,
      pad_chapter_digits: 0,
      insert_missing_heading: false,
    },
  },
];

export interface Issue {
  level: IssueLevel;
  code: string;
  message: string;
  line: number | null;
  related_lines?: number[];
}

export interface ChapterCounts {
  with_punct: number;
  pure_han: number;
  visible_no_punct: number;
}

export interface ChapterReport {
  path: string;
  file_name: string;
  chapter_no: number | null;
  title: string;
  heading: string | null;
  heading_status?: HeadingStatus;
  extra_heading_count?: number;
  paragraph_count: number;
  counts: ChapterCounts;
  issues: Issue[];
  mode: ScanMode;
  source_sha256: string;
  source_encoding: string;
  modified_ts?: number;
  mergeable: boolean;
  would_change: boolean;
  error_count: number;
  warning_count: number;
  info_count: number;
}

export interface DuplicateChapter {
  chapter_no: number;
  files: string[];
}

export interface BookAudit {
  missing_chapters: number[];
  duplicate_chapters: DuplicateChapter[];
  abnormal_length_notes: string[];
}

export interface ScanResult {
  reports: ChapterReport[];
  audit: BookAudit;
  total_chapters: number;
  mergeable_count: number;
  blocked_count: number;
  total_chars_with_punct: number;
  total_pure_han: number;
  elapsed_ms: number;
}

export interface DiffLine {
  tag: "equal" | "delete" | "insert";
  old_line: number | null;
  new_line: number | null;
  content: string;
}

export interface DiffPreview {
  path: string;
  file_name: string;
  changed: boolean;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  truncated: boolean;
  sampled_lines?: number | null;
}

export interface DiffRow {
  kind: "line" | "separator";
  tag?: "equal" | "delete" | "insert" | "";
  old_line?: number | null;
  new_line?: number | null;
  content?: string;
  skipped?: number | null;
}

export interface DiffPreviewPage {
  path: string;
  file_name: string;
  changed: boolean;
  total_additions: number;
  total_deletions: number;
  total_hunks: number;
  total_rows: number;
  page: number;
  page_size: number;
  total_pages: number;
  rows: DiffRow[];
}

export interface MergeOptions {
  book_title: string | null;
  author: string | null;
  synopsis: string | null;
  include_toc: boolean;
  chapter_divider: string | null;
  auto_insert_heading: boolean;
  heading_after_blank_lines: number;
  chapter_gap_blank_lines: number;
}

export interface BuildResult {
  output_path: string;
  chapter_count: number;
  byte_size: number;
  chars_with_punct: number;
  pure_han: number;
  visible_no_punct: number;
}

export interface BatchResult {
  kind: string;
  changed_count: number;
  unchanged_count: number;
}

export interface RenamePlanItem {
  source: string;
  old_name: string;
  new_name: string;
  target: string;
  new_heading: string;
  heading_changed: boolean;
  filename_changed: boolean;
  unrecognized?: boolean;
  conflict: string | null;
}

export interface SplitChapterPreview {
  index: number;
  heading: string;
  suggested_filename: string;
  start_line: number;
  end_line: number;
  chars_with_punct: number;
}

export interface SplitPreview {
  source_path: string;
  source_encoding: string;
  total_lines: number;
  preamble_lines: number;
  chapters: SplitChapterPreview[];
}

export interface SplitChapterContentPage {
  page: number;
  total_pages: number;
  total_lines: number;
  start_line: number;
  end_line: number;
  text: string;
}

export interface SplitResult {
  output_dir: string;
  written_count: number;
  files: string[];
}

export interface ReplaceQuery {
  find: string;
  replace_with: string;
  use_regex: boolean;
  case_sensitive: boolean;
  include_heading: boolean;
}

export interface ReplaceFilePreview {
  path: string;
  file_name: string;
  match_count: number;
  diff: DiffPreview;
}

export interface ReplacePreview {
  total_files_matched: number;
  total_matches: number;
  files: ReplaceFilePreview[];
}

export interface FileTextWindow {
  text: string;
  encoding_name: string;
  total_lines: number;
  total_bytes: number;
  start_line: number;
  end_line: number;
  windowed: boolean;
}

export interface PreviewChapterInput {
  path: string;
  file_name: string;
  title: string;
  heading: string | null;
  heading_status?: HeadingStatus;
}

export interface PreviewChapterAnchor {
  index: number;
  title: string;
  file_name: string;
  start_line: number;
  page: number;
}

export interface CompendiumPreviewPage {
  page: number;
  total_pages: number;
  page_size: number;
  total_lines: number;
  start_line: number;
  end_line: number;
  text: string;
  chapter_anchors: PreviewChapterAnchor[];
}

export type CleanupScope = "tail_only" | "head_and_tail" | "anywhere";

export interface CustomCleanupRule {
  id: string;
  name: string;
  pattern: string;
  scope: CleanupScope;
  use_regex: boolean;
  exclude?: boolean;
  enabled: boolean;
}

export interface CleanupOptions {
  site_watermark: boolean;
  author_note: boolean;
  ticket_beg: boolean;
  divider_tail: boolean;
  duplicate_heading: boolean;
  preamble_before_first_chapter: boolean;
  custom_rules: CustomCleanupRule[];
}

export interface CleanupHit {
  line_no: number;
  end_line_no?: number;
  position: string;
  rule_label: string;
  matched_keyword: string;
  text: string;
  inline_fragment?: string;
}

export interface CleanupInlineStrip {
  line_no: number;
  fragment: string;
}

export interface CleanupFilePreview {
  path: string;
  file_name: string;
  hits: CleanupHit[];
}

export interface CleanupPreview {
  total_files_scanned: number;
  matched_files: number;
  total_hits: number;
  files: CleanupFilePreview[];
  elapsed_ms: number;
}

export interface CleanupContextLine {
  line_no: number;
  text: string;
  is_blank: boolean;
  is_target: boolean;
}

export interface CleanupContextPreview {
  target_line_no: number;
  total_lines: number;
  lines: CleanupContextLine[];
}

export type ConvertPreset = "t2s" | "tw2sp" | "hk2s" | "s2t" | "s2twp" | "s2hk";

export interface ConvertOptions {
  preset: ConvertPreset;
  include_heading: boolean;
  convert_filename: boolean;
  preserve_terms: string[];
}

export interface ConvertFilePreview {
  path: string;
  file_name: string;
  new_file_name?: string;
  changed_lines: number;
  changed_chars: number;
}

export interface ConvertPreview {
  total_files_scanned: number;
  matched_files: number;
  total_changed_lines: number;
  total_changed_chars: number;
  rename_count: number;
  elapsed_ms: number;
  files: ConvertFilePreview[];
}

export interface ConvertDiffPair {
  line_no: number;
  old_text: string;
  new_text: string;
}

export interface ConvertFilePage {
  path: string;
  file_name: string;
  total_changed_lines: number;
  page: number;
  total_pages: number;
  page_size: number;
  items: ConvertDiffPair[];
}

export type RecentSourceKind = "dir" | "files";

export interface RecentSourceItem {
  kind: RecentSourceKind;
  title: string;
  path: string | null;
  files: string[];
  chapter_count: number | null;
  total_chars: number | null;
  opened_at: number;
  exists: boolean;
}

export interface AppStateStore {
  version: number;
  recent_sources: RecentSourceItem[];
  file_path: string;
}
