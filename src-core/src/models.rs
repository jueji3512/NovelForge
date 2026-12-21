use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanMode {
    /// 自动识别首行是否为章名；未识别出时暂按文件名作为章名并给出温和提醒
    #[serde(alias = "relaxed")]
    Auto,
    /// 固定将第 1 个非空行视为章名（适合自定义特殊章名格式）
    FirstLine,
    /// 固定将文件名视为章名，文件内全部内容均作为正文
    FileName,
    /// 兼容严格校验（文件名与首行章名严格一致）
    Strict,
}

impl Default for ScanMode {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IndentStyle {
    FourSpaces,
    TwoFullWidth,
    None,
    Keep,
}

impl Default for IndentStyle {
    fn default() -> Self {
        Self::FourSpaces
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParagraphGap {
    OneBlank,
    Compact,
    Keep,
}

impl Default for ParagraphGap {
    fn default() -> Self {
        Self::OneBlank
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuoteStyle {
    Corner,
    Curly,
    Straight,
    Keep,
}

impl Default for QuoteStyle {
    fn default() -> Self {
        Self::Corner
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LineEnding {
    Crlf,
    Lf,
}

impl Default for LineEnding {
    fn default() -> Self {
        Self::Crlf
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputEncoding {
    Utf8,
    Utf8Bom,
    Gb18030,
}

impl Default for OutputEncoding {
    fn default() -> Self {
        Self::Utf8
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HeadingPolicy {
    /// 保留原章名（仅识别并保护首行不缩进，不改写标题格式）
    Keep,
    /// 按预设的分隔符和章号补零规则统一规范章名
    Normalize,
    /// 纯正文模式（无首行章名，首行按正文段落正常排版）
    PlainBody,
}

impl Default for HeadingPolicy {
    fn default() -> Self {
        Self::Keep
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HeadingStatus {
    /// 已识别且符合规范（或序章/番外等特殊章名豁免、或纯正文模式）
    Ok,
    /// 已识别章名，但与预设规范不同（可一键统一）
    NeedsNormalize,
    /// 正文首行未识别到章名，但文件名可识别
    FromFileName,
    /// 正文首行与文件名均未识别出章名，需用户辨别
    Unrecognized,
}

impl Default for HeadingStatus {
    fn default() -> Self {
        Self::Ok
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct FormatOptions {
    pub indent: IndentStyle,
    pub paragraph_gap: ParagraphGap,
    pub quote_style: QuoteStyle,
    pub allow_multiline_dialogue: bool,
    pub normalize_ellipsis: bool,
    pub normalize_dash: bool,
    pub strip_zero_width: bool,
    pub line_ending: LineEnding,
    pub encoding: OutputEncoding,
    /// 章节内章名处理策略：保留原章名 / 按规范统一 / 纯正文无章名
    pub heading_policy: HeadingPolicy,
    /// 单章格式化时是否在章名后额外空一行（合并导出整本时会自动留空行分隔）
    pub blank_line_after_heading: bool,
    /// 单章格式化时是否在文件末尾额外保留一个空行
    pub trailing_blank_line: bool,
    /// 单章格式化时，若未识别出首行章名，是否自动将文件名补到第 1 行作为章名
    pub insert_missing_heading: bool,
    /// 可选：统一章名分隔符，例如 Some("·") 或 Some(" ")
    pub heading_separator: Option<String>,
    /// 可选：章号数字补零宽度（0 表示不补零，3 表示 第001章）
    pub pad_chapter_digits: usize,
}

impl Default for FormatOptions {
    fn default() -> Self {
        Self {
            indent: IndentStyle::TwoFullWidth,
            paragraph_gap: ParagraphGap::OneBlank,
            quote_style: QuoteStyle::Curly,
            allow_multiline_dialogue: true,
            normalize_ellipsis: true,
            normalize_dash: true,
            strip_zero_width: true,
            line_ending: LineEnding::Crlf,
            encoding: OutputEncoding::Utf8,
            heading_policy: HeadingPolicy::Keep,
            blank_line_after_heading: false,
            trailing_blank_line: false,
            insert_missing_heading: false,
            heading_separator: None,
            pad_chapter_digits: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FormatPresetItem {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub builtin: bool,
    pub options: FormatOptions,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresetStore {
    pub active_id: String,
    pub presets: Vec<FormatPresetItem>,
    #[serde(default)]
    pub file_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueLevel {
    Error,
    Warning,
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Issue {
    pub level: IssueLevel,
    pub code: String,
    pub message: String,
    pub line: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub related_lines: Vec<usize>,
}

impl Issue {
    pub fn error(code: impl Into<String>, message: impl Into<String>, line: Option<usize>) -> Self {
        Self {
            level: IssueLevel::Error,
            code: code.into(),
            message: message.into(),
            line,
            related_lines: Vec::new(),
        }
    }

    pub fn warning(code: impl Into<String>, message: impl Into<String>, line: Option<usize>) -> Self {
        Self {
            level: IssueLevel::Warning,
            code: code.into(),
            message: message.into(),
            line,
            related_lines: Vec::new(),
        }
    }

    pub fn info(code: impl Into<String>, message: impl Into<String>, line: Option<usize>) -> Self {
        Self {
            level: IssueLevel::Info,
            code: code.into(),
            message: message.into(),
            line,
            related_lines: Vec::new(),
        }
    }

    pub fn with_related_lines(mut self, related_lines: Vec<usize>) -> Self {
        self.related_lines = related_lines;
        self
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterCounts {
    pub with_punct: usize,
    pub pure_han: usize,
    pub visible_no_punct: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterReport {
    pub path: PathBuf,
    pub file_name: String,
    pub chapter_no: Option<u32>,
    pub title: String,
    pub heading: Option<String>,
    #[serde(default)]
    pub heading_status: HeadingStatus,
    /// 文件内检测到的额外章节标题数（> 0 表示疑似合订本/多章合并文件，不硬拦截）
    #[serde(default)]
    pub extra_heading_count: usize,
    pub paragraph_count: usize,
    pub counts: ChapterCounts,
    pub issues: Vec<Issue>,
    pub mode: ScanMode,
    pub source_sha256: String,
    pub source_encoding: String,
    #[serde(default)]
    pub modified_ts: u64,
    pub mergeable: bool,
    pub would_change: bool,
    pub error_count: usize,
    pub warning_count: usize,
    pub info_count: usize,
    /// 内部用于合并和输出的规范化段落（不传给前端表格列表时可省略或保留）
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub normalized_lines: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BookAudit {
    pub missing_chapters: Vec<u32>,
    pub duplicate_chapters: Vec<DuplicateChapter>,
    pub abnormal_length_notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateChapter {
    pub chapter_no: u32,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    pub reports: Vec<ChapterReport>,
    pub audit: BookAudit,
    pub total_chapters: usize,
    pub mergeable_count: usize,
    pub blocked_count: usize,
    pub total_chars_with_punct: usize,
    pub total_pure_han: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffLine {
    pub tag: String, // "equal" | "delete" | "insert"
    pub old_line: Option<usize>,
    pub new_line: Option<usize>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffPreview {
    pub path: PathBuf,
    pub file_name: String,
    pub changed: bool,
    pub additions: usize,
    pub deletions: usize,
    pub lines: Vec<DiffLine>,
    pub truncated: bool,
    #[serde(default)]
    pub sampled_lines: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffRow {
    pub kind: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub old_line: Option<usize>,
    #[serde(default)]
    pub new_line: Option<usize>,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub skipped: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffPreviewPage {
    pub path: PathBuf,
    pub file_name: String,
    pub changed: bool,
    pub total_additions: usize,
    pub total_deletions: usize,
    pub total_hunks: usize,
    pub total_rows: usize,
    pub page: usize,
    pub page_size: usize,
    pub total_pages: usize,
    pub rows: Vec<DiffRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MergeOptions {
    pub book_title: Option<String>,
    pub author: Option<String>,
    pub synopsis: Option<String>,
    pub include_toc: bool,
    pub chapter_divider: Option<String>,
    /// 无首行章名的章节，合并导出整本时自动用文件名插入章名（默认开启）
    pub auto_insert_heading: bool,
    /// 合并导出时，章名与正文之间的空行数（默认 1）
    pub heading_after_blank_lines: usize,
    /// 合并导出时，章与章之间的空行数（默认 2）
    pub chapter_gap_blank_lines: usize,
}

impl Default for MergeOptions {
    fn default() -> Self {
        Self {
            book_title: None,
            author: None,
            synopsis: None,
            include_toc: false,
            chapter_divider: None,
            auto_insert_heading: true,
            heading_after_blank_lines: 1,
            chapter_gap_blank_lines: 2,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuildResult {
    pub output_path: PathBuf,
    pub chapter_count: usize,
    pub byte_size: usize,
    pub chars_with_punct: usize,
    pub pure_han: usize,
    pub visible_no_punct: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchResult {
    pub kind: String,
    pub changed_count: usize,
    pub unchanged_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenamePlanItem {
    pub source: PathBuf,
    pub old_name: String,
    pub new_name: String,
    pub target: PathBuf,
    pub new_heading: String,
    pub heading_changed: bool,
    pub filename_changed: bool,
    #[serde(default)]
    pub unrecognized: bool,
    pub conflict: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitChapterPreview {
    pub index: usize,
    pub heading: String,
    pub suggested_filename: String,
    pub start_line: usize,
    pub end_line: usize,
    pub chars_with_punct: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitPreview {
    pub source_path: PathBuf,
    pub source_encoding: String,
    pub total_lines: usize,
    pub preamble_lines: usize,
    pub chapters: Vec<SplitChapterPreview>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitChapterContentPage {
    pub page: usize,
    pub total_pages: usize,
    pub total_lines: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitResult {
    pub output_dir: PathBuf,
    pub written_count: usize,
    pub files: Vec<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaceQuery {
    pub find: String,
    pub replace_with: String,
    pub use_regex: bool,
    pub case_sensitive: bool,
    pub include_heading: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplaceFilePreview {
    pub path: PathBuf,
    pub file_name: String,
    pub match_count: usize,
    pub diff: DiffPreview,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplacePreview {
    pub total_files_matched: usize,
    pub total_matches: usize,
    pub files: Vec<ReplaceFilePreview>,
}

/// 供内置编辑器使用的文件窗口（普通文件返回全文；超大文件仅返回目标行附近切片，避免卡死与爆内存）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileTextWindow {
    pub text: String,
    pub encoding_name: String,
    pub total_lines: usize,
    pub total_bytes: u64,
    pub start_line: usize,
    pub end_line: usize,
    pub windowed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewChapterInput {
    pub path: PathBuf,
    pub file_name: String,
    pub title: String,
    pub heading: Option<String>,
    #[serde(default)]
    pub heading_status: HeadingStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewChapterAnchor {
    pub index: usize,
    pub title: String,
    pub file_name: String,
    pub start_line: usize,
    pub page: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompendiumPreviewPage {
    pub page: usize,
    pub total_pages: usize,
    pub page_size: usize,
    pub total_lines: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub text: String,
    pub chapter_anchors: Vec<PreviewChapterAnchor>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CleanupScope {
    TailOnly,
    HeadAndTail,
    Anywhere,
}

impl Default for CleanupScope {
    fn default() -> Self {
        Self::TailOnly
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomCleanupRule {
    pub id: String,
    pub name: String,
    /// 用户友好模式：多个关键词（逗号或换行分隔）；高级模式：正则表达式
    pub pattern: String,
    #[serde(default)]
    pub scope: CleanupScope,
    #[serde(default)]
    pub use_regex: bool,
    /// true 表示白名单/排除规则（命中的段落不算广告，强制保留）
    #[serde(default)]
    pub exclude: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CleanupOptions {
    /// 网站水印与网址广告（全章扫描）
    pub site_watermark: bool,
    /// 章首/章末作者的话（PS / 作者有话说 / 书友群等）
    pub author_note: bool,
    /// 章末求月票 / 推荐票 / 订阅 / 打赏感谢
    pub ticket_beg: bool,
    /// 章末纯分隔线及紧随短尾注
    pub divider_tail: bool,
    /// 章首紧邻重复章节名（含空括号/尾注/章号变体与裸副标题重复）
    pub duplicate_heading: bool,
    /// 正文前内容（首个章节/序章/楔子/引子/前言之前的非空行，默认关闭）
    pub preamble_before_first_chapter: bool,
    /// 用户自定义规则列表
    pub custom_rules: Vec<CustomCleanupRule>,
}

impl Default for CleanupOptions {
    fn default() -> Self {
        Self {
            site_watermark: true,
            author_note: true,
            ticket_beg: true,
            divider_tail: true,
            duplicate_heading: true,
            preamble_before_first_chapter: false,
            custom_rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupHit {
    pub line_no: usize,
    /// 若为 Some，表示块级命中（从 line_no 到 end_line_no 含两端整块删除，如首章前卷首内容）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_line_no: Option<usize>,
    pub position: String,
    pub rule_label: String,
    pub matched_keyword: String,
    pub text: String,
    /// 若为 Some，表示广告夹杂在正文同行括号内，清理时仅剥离该片段而保留同行正文；None 表示整行删除
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inline_fragment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupInlineStrip {
    pub line_no: usize,
    pub fragment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupFilePreview {
    pub path: PathBuf,
    pub file_name: String,
    pub hits: Vec<CleanupHit>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupPreview {
    pub total_files_scanned: usize,
    pub matched_files: usize,
    pub total_hits: usize,
    pub files: Vec<CleanupFilePreview>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupContextLine {
    pub line_no: usize,
    pub text: String,
    pub is_blank: bool,
    pub is_target: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanupContextPreview {
    pub target_line_no: usize,
    pub total_lines: usize,
    pub lines: Vec<CleanupContextLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConvertPreset {
    T2s,
    Tw2sp,
    Hk2s,
    S2t,
    S2twp,
    S2hk,
}

impl Default for ConvertPreset {
    fn default() -> Self {
        Self::T2s
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ConvertOptions {
    pub preset: ConvertPreset,
    /// 是否同时转换首行章名（默认开启）
    pub include_heading: bool,
    /// 是否同步转换文件名（默认关闭，防止破坏外部命名约定）
    pub convert_filename: bool,
    /// 专有名词保留白名单：命中的词在转换期间锁定原样
    pub preserve_terms: Vec<String>,
}

impl Default for ConvertOptions {
    fn default() -> Self {
        Self {
            preset: ConvertPreset::T2s,
            include_heading: true,
            convert_filename: false,
            preserve_terms: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertFilePreview {
    pub path: PathBuf,
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_file_name: Option<String>,
    pub changed_lines: usize,
    pub changed_chars: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertPreview {
    pub total_files_scanned: usize,
    pub matched_files: usize,
    pub total_changed_lines: usize,
    pub total_changed_chars: usize,
    pub rename_count: usize,
    pub elapsed_ms: u64,
    pub files: Vec<ConvertFilePreview>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertDiffPair {
    pub line_no: usize,
    pub old_text: String,
    pub new_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertFilePage {
    pub path: PathBuf,
    pub file_name: String,
    pub total_changed_lines: usize,
    pub page: usize,
    pub total_pages: usize,
    pub page_size: usize,
    pub items: Vec<ConvertDiffPair>,
}
