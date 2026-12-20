use crate::encoding::{decode_bytes, encode_text};
use crate::models::{
    BatchResult, CleanupContextLine, CleanupContextPreview, CleanupFilePreview, CleanupHit,
    CleanupInlineStrip, CleanupOptions, CleanupPreview, CleanupScope, OutputEncoding,
};
use crate::parser::sha256_hex;
use crate::safety::{atomic_write_bytes, execute_batch_writes};
use crate::splitter::DEFAULT_SPLIT_PATTERN;
use rayon::prelude::*;
use regex::{Regex, RegexBuilder};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Instant, SystemTime};

const HEAD_PARAS: usize = 3;
const TAIL_PARAS: usize = 5;
const MAX_HITS_PER_SEGMENT: usize = 200;

struct CachedCleanupFile {
    path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    encoding_name: String,
    eol: &'static str,
    text: String,
    /// 每行在 text 中的字节起止偏移 (start, end)，不含换行符，避免全量 .replace() 拷贝
    line_ranges: Vec<(usize, usize)>,
}

impl CachedCleanupFile {
    #[inline]
    fn line(&self, idx: usize) -> &str {
        let (s, e) = self.line_ranges[idx];
        &self.text[s..e]
    }
}

fn cleanup_file_cache() -> &'static Mutex<Option<Arc<CachedCleanupFile>>> {
    static CACHE: OnceLock<Mutex<Option<Arc<CachedCleanupFile>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn compute_line_ranges(text: &str) -> (Vec<(usize, usize)>, &'static str) {
    let bytes = text.as_bytes();
    let mut ranges = Vec::with_capacity(bytes.len() / 48 + 16);
    let mut line_start = 0usize;
    let mut i = 0usize;
    let mut has_crlf = false;

    while i < bytes.len() {
        match bytes[i] {
            b'\r' => {
                ranges.push((line_start, i));
                if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                    has_crlf = true;
                    i += 2;
                } else {
                    i += 1;
                }
                line_start = i;
            }
            b'\n' => {
                ranges.push((line_start, i));
                i += 1;
                line_start = i;
            }
            _ => {
                i += 1;
            }
        }
    }
    ranges.push((line_start, bytes.len()));
    (ranges, if has_crlf { "\r\n" } else { "\n" })
}

fn load_cached_file(source_path: &Path) -> Result<Arc<CachedCleanupFile>, String> {
    let meta = fs::metadata(source_path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    let file_len = meta.len();
    let modified = meta.modified().ok();

    if let Ok(guard) = cleanup_file_cache().lock() {
        if let Some(ref cached) = *guard {
            if cached.path == source_path
                && cached.file_len == file_len
                && cached.modified == modified
            {
                return Ok(Arc::clone(cached));
            }
        }
    }

    let raw = fs::read(source_path).map_err(|e| format!("读取整本文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    drop(raw);

    let (line_ranges, eol) = compute_line_ranges(&decoded.text);
    let entry = Arc::new(CachedCleanupFile {
        path: source_path.to_path_buf(),
        file_len,
        modified,
        encoding_name: decoded.encoding_name,
        eol,
        text: decoded.text,
        line_ranges,
    });

    if let Ok(mut guard) = cleanup_file_cache().lock() {
        *guard = Some(Arc::clone(&entry));
    }

    Ok(entry)
}

fn invalidate_cache_if_matches(path: &Path) {
    if let Ok(mut guard) = cleanup_file_cache().lock() {
        if guard.as_ref().is_some_and(|c| c.path == path) {
            *guard = None;
        }
    }
}

/// 主动释放整本净化的单文件热缓存，立即归还大文件解码文本与行索引占用的内存
pub fn clear_cleanup_cache() {
    if let Ok(mut guard) = cleanup_file_cache().lock() {
        *guard = None;
    }
}

fn default_heading_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(DEFAULT_SPLIT_PATTERN).expect("invalid default split regex"))
}

fn site_watermark_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        RegexBuilder::new(
            r"(?:https?://\S+|www\.[a-z0-9\-]+\.[a-z]{2,}|(?:\bm|[a-z0-9\-]+)\.(?:com|net|org|cc|cn|vip|xyz|la|info|top)\b|天才一秒记住|最新章节请访问|记住本站域名|请收藏本站|无弹窗小说|无弹窗全文|感谢使用.{0,8}手机阅读|手机阅读(?:请访问|地址|本站|更方便|无弹窗|免费|网)|本书首发|防盗章节|正版订阅|请支持正版|更新最快|免费全文阅读)",
        )
        .case_insensitive(true)
        .build()
        .expect("invalid builtin site_watermark regex")
    })
}

fn author_note_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        RegexBuilder::new(
            r"(?:^\s*(?:p\.?s\.?[\s:：]|作者(?:有话说|的话|菌|君|注|提示)|作家的话|编者注)|(?:^|[\s（(\[【])(?:本章完|未完待续|全书完|本卷完)(?:[\s）)\]】。！!]*$)|书友群|读者群|交流群|粉丝群|官方群|VIP群|讨论群|QQ群|企鹅群|加群|进群|群号[\s:：]*\d{5,}|微信公众号|公众号[\s:：]|推一本|推书|新书已发|请假一天|请假条|明天补更)",
        )
        .case_insensitive(true)
        .build()
        .expect("invalid builtin author_note regex")
    })
}

fn ticket_beg_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        RegexBuilder::new(
            r"(?:求月票|求推荐票|求订阅|求全订|求首订|求追读|求收藏|求打赏|求支持|求票|投月票|投推荐票|月票加更|推荐票加更|打赏加更|加更规则|感谢.{0,24}(?:打赏|月票|推荐票|盟主|白银盟|舵主|堂主)|双倍月票|最后几天月票)",
        )
        .case_insensitive(true)
        .build()
        .expect("invalid builtin ticket_beg regex")
    })
}

fn divider_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*([=\-\*—~～·•_#◆★☆═─━]{4,})\s*$")
            .expect("invalid builtin divider_line regex")
    })
}

fn heading_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^\s*(?:第\s*(?:[0-9０-９]+|[一二两三四五六七八九十百千万〇零]+)\s*[章回节卷部篇]|(?:序章|序言|楔子|引子|前言|尾声|后记|番外))",
        )
        .expect("invalid builtin heading_prefix regex")
    })
}

/// 剥离章节标题末尾成对的括号尾注（如 `()`、`（）`、`（求推荐）`、`[1/2]`、`【精校】`）。
fn strip_trailing_bracket_suffix(input: &str) -> &str {
    let mut s = input.trim();
    loop {
        let close_open = if s.ends_with(')') {
            Some(('(', ')'))
        } else if s.ends_with('）') {
            Some(('（', '）'))
        } else if s.ends_with(']') {
            Some(('[', ']'))
        } else if s.ends_with('】') {
            Some(('【', '】'))
        } else {
            None
        };
        let Some((open_ch, close_ch)) = close_open else {
            break;
        };
        let mut depth = 0usize;
        let mut match_start: Option<usize> = None;
        for (byte_idx, ch) in s.char_indices().rev() {
            if ch == close_ch {
                depth += 1;
            } else if ch == open_ch {
                depth -= 1;
                if depth == 0 {
                    match_start = Some(byte_idx);
                    break;
                }
            }
        }
        match match_start {
            Some(pos) if pos > 0 => {
                let candidate = s[..pos].trim_end();
                if candidate.is_empty() {
                    break;
                }
                s = candidate;
            }
            _ => break,
        }
    }
    s
}

fn canonical_title_text(input: &str) -> String {
    let stripped = strip_trailing_bracket_suffix(input);
    stripped
        .chars()
        .filter(|c| {
            !c.is_whitespace()
                && !matches!(
                    *c,
                    '·' | '・' | '•' | '、' | '：' | ':' | '-' | '_' | '—' | '~' | '～' | '.' | '。'
                )
        })
        .flat_map(|c| c.to_lowercase())
        .collect()
}

#[derive(Clone)]
struct HeadingMeta {
    chapter_no: Option<u32>,
    core_title: String,
    full_canonical: String,
    has_trailing_brackets: bool,
}

fn parse_heading_meta(heading: &str) -> HeadingMeta {
    let trimmed = heading.trim();
    let stripped = strip_trailing_bracket_suffix(trimmed);
    let has_trailing_brackets = stripped.len() < trimmed.len();
    let chapter_no = crate::parser::parse_chapter_number(trimmed, "");
    let after_prefix = heading_prefix_re()
        .find(trimmed)
        .map(|m| &trimmed[m.end()..])
        .unwrap_or("");
    HeadingMeta {
        chapter_no,
        core_title: canonical_title_text(after_prefix),
        full_canonical: canonical_title_text(trimmed),
        has_trailing_brackets,
    }
}

fn are_duplicate_headings(a: &HeadingMeta, b: &HeadingMeta) -> bool {
    if !a.full_canonical.is_empty() && a.full_canonical == b.full_canonical {
        return true;
    }
    if a.chapter_no.is_some()
        && a.chapter_no == b.chapter_no
        && (a.core_title == b.core_title || a.core_title.is_empty() || b.core_title.is_empty())
    {
        return true;
    }
    false
}

/// 返回 0 表示保留 a（删除 b），返回 1 表示保留 b（删除 a）：优先保留信息更完整、无末尾括号杂项的标题。
fn choose_preferred_heading(a: &HeadingMeta, b: &HeadingMeta) -> usize {
    if a.core_title.is_empty() && !b.core_title.is_empty() {
        return 1;
    }
    if !a.core_title.is_empty() && b.core_title.is_empty() {
        return 0;
    }
    if a.has_trailing_brackets && !b.has_trailing_brackets {
        return 1;
    }
    0
}

fn has_only_blank_lines(cached: &CachedCleanupFile, start: usize, end: usize) -> bool {
    for idx in start..end {
        if !cached.line(idx).trim().is_empty() {
            return false;
        }
    }
    true
}

fn is_bare_subtitle_repeat(line: &str, heading_meta: &HeadingMeta) -> bool {
    if heading_meta.core_title.chars().count() < 2 {
        return false;
    }
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 60 {
        return false;
    }
    if trimmed.starts_with(['“', '「', '‘', '『', '"']) {
        return false;
    }
    if trimmed.chars().any(|c| matches!(c, '。' | '！' | '？' | '…')) {
        return false;
    }
    canonical_title_text(trimmed) == heading_meta.core_title
}

struct CompiledCustomRule {
    label: String,
    scope: CleanupScope,
    exclude: bool,
    regex: Regex,
}

fn compile_custom_rules(options: &CleanupOptions) -> Result<Vec<CompiledCustomRule>, String> {
    let mut compiled = Vec::new();
    for rule in &options.custom_rules {
        if !rule.enabled {
            continue;
        }
        let raw = rule.pattern.trim();
        if raw.is_empty() {
            continue;
        }
        let label = if rule.name.trim().is_empty() {
            format!("自定义：{}", raw.chars().take(12).collect::<String>())
        } else {
            rule.name.trim().to_string()
        };

        let regex = if rule.use_regex {
            RegexBuilder::new(raw)
                .case_insensitive(true)
                .build()
                .map_err(|e| format!("自定义规则「{label}」的正则表达式无效：{e}"))?
        } else {
            let keywords: Vec<String> = raw
                .split(|c| c == ',' || c == '，' || c == '\n' || c == ';' || c == '；')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(regex::escape)
                .collect();
            if keywords.is_empty() {
                continue;
            }
            let pat = keywords.join("|");
            RegexBuilder::new(&pat)
                .case_insensitive(true)
                .build()
                .map_err(|e| format!("自定义规则「{label}」编译失败：{e}"))?
        };

        compiled.push(CompiledCustomRule {
            label,
            scope: rule.scope,
            exclude: rule.exclude,
            regex,
        });
    }
    Ok(compiled)
}

fn scope_matches(scope: CleanupScope, is_head: bool, is_tail: bool) -> bool {
    match scope {
        CleanupScope::TailOnly => is_tail,
        CleanupScope::HeadAndTail => is_head || is_tail,
        CleanupScope::Anywhere => true,
    }
}

#[inline]
fn bracket_group(ch: char) -> Option<(u8, bool)> {
    match ch {
        '(' | '（' => Some((1, true)),
        ')' | '）' => Some((1, false)),
        '【' => Some((2, true)),
        '】' => Some((2, false)),
        '[' => Some((3, true)),
        ']' => Some((3, false)),
        '『' => Some((4, true)),
        '』' => Some((4, false)),
        _ => None,
    }
}

/// 若命中点位于一对闭合括号（支持嵌套圆括号、方括号、【】、『』）内，且括号外仍有实质正文内容，
/// 返回最外层包裹命中点的括号片段，清理时仅剥离该片段而不影响同行正文。
fn extract_inline_bracket_fragment(
    trimmed: &str,
    match_start: usize,
    match_end: usize,
) -> Option<String> {
    let mut stack: Vec<(u8, usize)> = Vec::new();
    let mut enclosing: Option<(usize, usize)> = None;

    for (byte_idx, ch) in trimmed.char_indices() {
        let Some((group, is_open)) = bracket_group(ch) else {
            continue;
        };
        if is_open {
            stack.push((group, byte_idx));
        } else if let Some(pos) = stack.iter().rposition(|(g, _)| *g == group) {
            let (_, open_start) = stack.remove(pos);
            let close_end = byte_idx + ch.len_utf8();
            if open_start <= match_start && close_end >= match_end {
                enclosing = match enclosing {
                    None => Some((open_start, close_end)),
                    Some((prev_s, prev_e)) => {
                        if open_start <= prev_s && close_end >= prev_e {
                            Some((open_start, close_end))
                        } else {
                            Some((prev_s, prev_e))
                        }
                    }
                };
            }
        }
    }

    let (b_start, b_end) = enclosing?;
    let before = &trimmed[..b_start];
    let after = &trimmed[b_end..];
    let outside_story_chars = before
        .chars()
        .chain(after.chars())
        .filter(|c| {
            !c.is_whitespace()
                && !matches!(
                    c,
                    '(' | ')' | '（' | '）' | '【' | '】' | '[' | ']' | '『' | '』' | '-' | '=' | '*'
                )
        })
        .count();

    if outside_story_chars >= 4 {
        Some(trimmed[b_start..b_end].to_string())
    } else {
        None
    }
}

/// 扫描单个章节行段 [seg_start_idx..seg_end_idx]（0-indexed），按该章自身的章首/章末位置识别广告与杂项。
fn scan_lines_segment(
    cached: &CachedCleanupFile,
    seg_start_idx: usize,
    seg_end_idx: usize,
    skip_first_non_empty: bool,
    options: &CleanupOptions,
    custom_rules: &[CompiledCustomRule],
) -> Vec<CleanupHit> {
    let total_lines = cached.line_ranges.len();
    let end = seg_end_idx.min(total_lines);
    let mut non_empty: Vec<usize> = Vec::new();
    for idx in seg_start_idx..end {
        if !cached.line(idx).trim().is_empty() {
            non_empty.push(idx);
        }
    }
    let body_indices: &[usize] = if skip_first_non_empty {
        if non_empty.len() <= 1 {
            return Vec::new();
        }
        &non_empty[1..]
    } else {
        if non_empty.is_empty() {
            return Vec::new();
        }
        &non_empty[..]
    };

    let body_count = body_indices.len();
    let tail_start = body_count.saturating_sub(TAIL_PARAS);

    let mut hits: Vec<CleanupHit> = Vec::new();
    let mut hit_lines: HashSet<usize> = HashSet::new();
    let mut seen_tail_divider = false;

    for (pos_idx, &line_idx) in body_indices.iter().enumerate() {
        if hits.len() >= MAX_HITS_PER_SEGMENT {
            break;
        }
        let line_no = line_idx + 1;
        let trimmed = cached.line(line_idx).trim();
        let is_head = pos_idx < HEAD_PARAS;
        let is_tail = pos_idx >= tail_start;
        let position = if is_tail {
            "章末"
        } else if is_head {
            "章首"
        } else {
            "正文"
        };

        // 白名单/排除规则优先：命中即不算广告，跳过后续所有识别规则
        let is_excluded = custom_rules.iter().any(|rule| {
            rule.exclude
                && scope_matches(rule.scope, is_head, is_tail)
                && rule.regex.is_match(trimmed)
        });
        if is_excluded {
            continue;
        }

        // (rule_label, matched_keyword, Option<(match_start, match_end)>)
        let mut matched: Option<(&str, String, Option<(usize, usize)>)> = None;

        if options.site_watermark {
            if let Some(m) = site_watermark_re().find(trimmed) {
                matched = Some(("网站水印广告", m.as_str().to_string(), Some((m.start(), m.end()))));
            }
        }

        if matched.is_none() && options.ticket_beg && is_tail {
            if let Some(m) = ticket_beg_re().find(trimmed) {
                matched = Some(("章末求票/打赏", m.as_str().to_string(), Some((m.start(), m.end()))));
            }
        }

        if matched.is_none() && options.author_note && (is_head || is_tail) {
            if let Some(m) = author_note_re().find(trimmed) {
                matched = Some(("作者的话/PS", m.as_str().to_string(), Some((m.start(), m.end()))));
            }
        }

        if matched.is_none() && options.divider_tail && is_tail {
            if divider_line_re().is_match(trimmed) {
                seen_tail_divider = true;
                matched = Some(("章末分隔线", trimmed.chars().take(16).collect(), None));
            } else if seen_tail_divider && trimmed.chars().count() <= 120 {
                matched = Some(("分隔线后尾注", "分隔线后尾注".to_string(), None));
            }
        }

        if matched.is_none() {
            for rule in custom_rules {
                if rule.exclude || !scope_matches(rule.scope, is_head, is_tail) {
                    continue;
                }
                if let Some(m) = rule.regex.find(trimmed) {
                    matched = Some((
                        rule.label.as_str(),
                        m.as_str().to_string(),
                        Some((m.start(), m.end())),
                    ));
                    break;
                }
            }
        }

        if let Some((rule_label, matched_keyword, match_span)) = matched {
            if hit_lines.insert(line_no) {
                let inline_fragment = match_span
                    .and_then(|(ms, me)| extract_inline_bracket_fragment(trimmed, ms, me));
                hits.push(CleanupHit {
                    line_no,
                    end_line_no: None,
                    position: position.to_string(),
                    rule_label: rule_label.to_string(),
                    matched_keyword,
                    text: trimmed.to_string(),
                    inline_fragment,
                });
            }
        }
    }

    hits
}

fn scan_preamble_segment(
    cached: &CachedCleanupFile,
    start_idx: usize,
    end_idx: usize,
    custom_rules: &[CompiledCustomRule],
) -> Vec<CleanupHit> {
    let mut non_blank_count = 0usize;
    let mut first_non_blank: Option<&str> = None;
    for idx in start_idx..end_idx {
        let trimmed = cached.line(idx).trim();
        if trimmed.is_empty() {
            continue;
        }
        if custom_rules.iter().any(|r| r.exclude && r.regex.is_match(trimmed)) {
            return Vec::new();
        }
        if first_non_blank.is_none() {
            first_non_blank = Some(trimmed);
        }
        non_blank_count += 1;
    }
    let Some(first_text) = first_non_blank else {
        return Vec::new();
    };
    let line_no = start_idx + 1;
    let end_line_no = end_idx;
    let summary = if non_blank_count > 1 {
        format!("共 {non_blank_count} 行非空内容：{first_text}")
    } else {
        first_text.to_string()
    };
    vec![CleanupHit {
        line_no,
        end_line_no: if end_line_no > line_no { Some(end_line_no) } else { None },
        position: "首章前".to_string(),
        rule_label: "首章前杂项".to_string(),
        matched_keyword: String::new(),
        text: summary,
        inline_fragment: None,
    }]
}

struct CleanupSegment {
    label: String,
    body_start_idx: usize,
    end_idx: usize,
    skip_first_non_empty: bool,
    is_preamble: bool,
    heading_meta: Option<HeadingMeta>,
    dup_heading_indices: Vec<usize>,
}

/// 整本内容净化扫描：利用单文件热缓存 + 零拷贝行索引 + Rayon 多核并行按章节边界精准扫描
pub fn preview_cleanup_single_file(
    source_path: &Path,
    options: &CleanupOptions,
) -> Result<CleanupPreview, String> {
    let t0 = Instant::now();
    let custom_rules = compile_custom_rules(options)?;
    let has_any_rule = options.site_watermark
        || options.author_note
        || options.ticket_beg
        || options.divider_tail
        || options.duplicate_heading
        || options.preamble_before_first_chapter
        || custom_rules.iter().any(|r| !r.exclude);
    if !has_any_rule {
        return Err("请至少开启一条内置规则或添加一条屏蔽规则".to_string());
    }

    let cached = load_cached_file(source_path)?;
    let total_lines = cached.line_ranges.len();

    let heading_re = default_heading_re();
    let mut heading_indices: Vec<usize> = Vec::new();
    for idx in 0..total_lines {
        let trimmed = cached.line(idx).trim();
        if !trimmed.is_empty() && trimmed.len() <= 180 && trimmed.chars().count() <= 60 && heading_re.is_match(trimmed) {
            heading_indices.push(idx);
        }
    }

    let mut segments: Vec<CleanupSegment> = Vec::new();
    if heading_indices.is_empty() {
        let fallback_name = source_path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "整本全文".to_string());
        segments.push(CleanupSegment {
            label: fallback_name,
            body_start_idx: 0,
            end_idx: total_lines,
            skip_first_non_empty: false,
            is_preamble: false,
            heading_meta: None,
            dup_heading_indices: Vec::new(),
        });
    } else {
        if heading_indices[0] > 0 {
            segments.push(CleanupSegment {
                label: "卷首内容（首章前）".to_string(),
                body_start_idx: 0,
                end_idx: heading_indices[0],
                skip_first_non_empty: false,
                is_preamble: true,
                heading_meta: None,
                dup_heading_indices: Vec::new(),
            });
        }
        let mut i = 0usize;
        let mut chapter_seq = 0usize;
        while i < heading_indices.len() {
            chapter_seq += 1;
            let mut keeper_idx = heading_indices[i];
            let mut keeper_meta = parse_heading_meta(cached.line(keeper_idx).trim());
            let mut dup_indices: Vec<usize> = Vec::new();

            if options.duplicate_heading {
                while i + 1 < heading_indices.len() {
                    let prev_h = heading_indices[i];
                    let next_h = heading_indices[i + 1];
                    if has_only_blank_lines(&cached, prev_h + 1, next_h) {
                        let next_meta = parse_heading_meta(cached.line(next_h).trim());
                        if are_duplicate_headings(&keeper_meta, &next_meta) {
                            if choose_preferred_heading(&keeper_meta, &next_meta) == 1 {
                                dup_indices.push(keeper_idx);
                                keeper_idx = next_h;
                                keeper_meta = next_meta;
                            } else {
                                dup_indices.push(next_h);
                            }
                            i += 1;
                            continue;
                        }
                    }
                    break;
                }
            }

            let cluster_last_h = heading_indices[i];
            let end_idx = heading_indices.get(i + 1).copied().unwrap_or(total_lines);
            let title = cached.line(keeper_idx).trim().to_string();
            segments.push(CleanupSegment {
                label: format!("#{}. {}", chapter_seq, title),
                body_start_idx: cluster_last_h + 1,
                end_idx,
                skip_first_non_empty: false,
                is_preamble: false,
                heading_meta: Some(keeper_meta),
                dup_heading_indices: dup_indices,
            });
            i += 1;
        }
    }

    let total_segments = segments.len();
    let source_pb = source_path.to_path_buf();

    let threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, 4))
        .unwrap_or(2);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .build()
        .ok();

    let scan_all = || -> Vec<CleanupFilePreview> {
        segments
            .into_par_iter()
            .filter_map(|seg| {
                let mut hits = if seg.is_preamble && options.preamble_before_first_chapter {
                    scan_preamble_segment(&cached, seg.body_start_idx, seg.end_idx, &custom_rules)
                } else {
                    let mut seg_hits: Vec<CleanupHit> = Vec::new();
                    let mut body_start = seg.body_start_idx;

                    if options.duplicate_heading {
                        for &dup_idx in &seg.dup_heading_indices {
                            let trimmed = cached.line(dup_idx).trim();
                            let excluded = custom_rules.iter().any(|rule| {
                                rule.exclude
                                    && scope_matches(rule.scope, true, false)
                                    && rule.regex.is_match(trimmed)
                            });
                            if !excluded {
                                seg_hits.push(CleanupHit {
                                    line_no: dup_idx + 1,
                                    end_line_no: None,
                                    position: "章首".to_string(),
                                    rule_label: "重复章节名".to_string(),
                                    matched_keyword: trimmed.to_string(),
                                    text: trimmed.to_string(),
                                    inline_fragment: None,
                                });
                            }
                        }
                        // 紧跟主章名之后若出现裸副标题重复（如“第01章 神奇的任务”后紧跟“神奇的任务”）
                        if let Some(ref hmeta) = seg.heading_meta {
                            for idx in seg.body_start_idx..seg.end_idx {
                                let trimmed = cached.line(idx).trim();
                                if trimmed.is_empty() {
                                    continue;
                                }
                                if is_bare_subtitle_repeat(trimmed, hmeta) {
                                    let excluded = custom_rules.iter().any(|rule| {
                                        rule.exclude
                                            && scope_matches(rule.scope, true, false)
                                            && rule.regex.is_match(trimmed)
                                    });
                                    if !excluded {
                                        seg_hits.push(CleanupHit {
                                            line_no: idx + 1,
                                            end_line_no: None,
                                            position: "章首".to_string(),
                                            rule_label: "重复章节名".to_string(),
                                            matched_keyword: trimmed.to_string(),
                                            text: trimmed.to_string(),
                                            inline_fragment: None,
                                        });
                                        body_start = idx + 1;
                                    }
                                }
                                break;
                            }
                        }
                    }

                    seg_hits.extend(scan_lines_segment(
                        &cached,
                        body_start,
                        seg.end_idx,
                        seg.skip_first_non_empty,
                        options,
                        &custom_rules,
                    ));
                    seg_hits
                };
                if hits.len() > 1 {
                    hits.sort_by_key(|h| h.line_no);
                }
                if hits.is_empty() {
                    None
                } else {
                    Some(CleanupFilePreview {
                        path: source_pb.clone(),
                        file_name: seg.label,
                        hits,
                    })
                }
            })
            .collect()
    };

    let files = match pool {
        Some(p) => p.install(scan_all),
        None => scan_all(),
    };

    let matched_files = files.len();
    let total_hits = files.iter().map(|f| f.hits.len()).sum();

    Ok(CleanupPreview {
        total_files_scanned: total_segments,
        matched_files,
        total_hits,
        files,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

/// 整本大 TXT 清理写回：支持整行移除、同行括号广告片段精准剥离，以及仅针对被删广告上下紧邻空行的上限收拢（不影响正文其他位置的空行）
pub fn execute_cleanup_single_file(
    source_path: &Path,
    output_path: &Path,
    line_nos: &[usize],
    inline_strips: &[CleanupInlineStrip],
    max_consecutive_blank_lines: Option<usize>,
) -> Result<BatchResult, String> {
    if line_nos.is_empty() && inline_strips.is_empty() {
        return Ok(BatchResult {
            kind: "整本净化".to_string(),
            changed_count: 0,
            unchanged_count: 1,
        });
    }

    let remove_set: HashSet<usize> = line_nos.iter().copied().collect();
    let mut strip_map: HashMap<usize, Vec<&str>> = HashMap::new();
    for item in inline_strips {
        if !item.fragment.is_empty() {
            strip_map
                .entry(item.line_no)
                .or_default()
                .push(item.fragment.as_str());
        }
    }

    let raw = fs::read(source_path).map_err(|e| format!("读取整本文件失败：{e}"))?;
    let before_sha = sha256_hex(&raw);
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    drop(raw);

    let (line_ranges, eol) = compute_line_ranges(&decoded.text);
    let mut kept: Vec<String> = Vec::with_capacity(line_ranges.len());
    let mut modified_any = false;
    let mut pending_blanks: Vec<String> = Vec::new();
    let mut gap_touched_deleted = false;

    let flush_gap = |kept: &mut Vec<String>,
                     pending_blanks: &mut Vec<String>,
                     gap_touched_deleted: &mut bool| {
        if !pending_blanks.is_empty() {
            if *gap_touched_deleted {
                if !kept.is_empty() {
                    if let Some(max_blanks) = max_consecutive_blank_lines {
                        kept.extend(pending_blanks.drain(..).take(max_blanks));
                    } else {
                        kept.append(pending_blanks);
                    }
                }
            } else {
                kept.append(pending_blanks);
            }
            pending_blanks.clear();
        }
        *gap_touched_deleted = false;
    };

    for (idx, &(s, e)) in line_ranges.iter().enumerate() {
        let line_no = idx + 1;
        let orig_line = &decoded.text[s..e];

        if remove_set.contains(&line_no) {
            modified_any = true;
            gap_touched_deleted = true;
            continue;
        }

        let current_line: std::borrow::Cow<'_, str> = if let Some(frags) = strip_map.get(&line_no) {
            let mut edited = orig_line.to_string();
            let mut stripped_here = false;
            for frag in frags {
                if let Some(pos) = edited.find(frag) {
                    edited.replace_range(pos..pos + frag.len(), "");
                    stripped_here = true;
                }
            }
            if stripped_here {
                modified_any = true;
                let cleaned = edited.trim_end().to_string();
                if cleaned.trim().is_empty() {
                    gap_touched_deleted = true;
                    continue;
                }
                std::borrow::Cow::Owned(cleaned)
            } else {
                std::borrow::Cow::Borrowed(orig_line)
            }
        } else {
            std::borrow::Cow::Borrowed(orig_line)
        };

        if current_line.trim().is_empty() {
            pending_blanks.push(current_line.into_owned());
        } else {
            flush_gap(&mut kept, &mut pending_blanks, &mut gap_touched_deleted);
            kept.push(current_line.into_owned());
        }
    }
    flush_gap(&mut kept, &mut pending_blanks, &mut gap_touched_deleted);

    if !modified_any {
        return Ok(BatchResult {
            kind: "整本净化".to_string(),
            changed_count: 0,
            unchanged_count: 1,
        });
    }

    while kept.last().is_some_and(|l| l.trim().is_empty()) {
        kept.pop();
    }
    let mut new_text = kept.join(eol);
    if !new_text.is_empty() {
        new_text.push_str(eol);
    }

    let enc = match decoded.encoding_name.as_str() {
        "UTF-8 BOM" => OutputEncoding::Utf8Bom,
        "GB18030/GBK" => OutputEncoding::Gb18030,
        _ => OutputEncoding::Utf8,
    };
    let bytes = encode_text(&new_text, enc);

    if source_path == output_path {
        let res = execute_batch_writes(
            "整本净化",
            vec![(source_path.to_path_buf(), before_sha, bytes)],
            0,
        )?;
        invalidate_cache_if_matches(source_path);
        Ok(res)
    } else {
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败：{e}"))?;
            }
        }
        atomic_write_bytes(output_path, &bytes)?;
        Ok(BatchResult {
            kind: "整本净化".to_string(),
            changed_count: 1,
            unchanged_count: 0,
        })
    }
}

/// 读取命中行上下各 radius 行的真实原文（走热缓存 O(1) 切片，毫秒级响应）
pub fn preview_cleanup_context(
    source_path: &Path,
    line_no: usize,
    radius: usize,
) -> Result<CleanupContextPreview, String> {
    let cached = load_cached_file(source_path)?;
    let total_lines = cached.line_ranges.len();
    if total_lines == 0 {
        return Ok(CleanupContextPreview {
            target_line_no: line_no,
            total_lines: 0,
            lines: Vec::new(),
        });
    }

    let r = if radius == 0 { 6 } else { radius.min(80) };
    let target_idx = line_no.saturating_sub(1).min(total_lines - 1);
    let start_idx = target_idx.saturating_sub(r);
    let end_idx = (target_idx + r + 1).min(total_lines);

    let mut out = Vec::with_capacity(end_idx - start_idx);
    for idx in start_idx..end_idx {
        let text = cached.line(idx);
        out.push(CleanupContextLine {
            line_no: idx + 1,
            text: text.to_string(),
            is_blank: text.trim().is_empty(),
            is_target: idx + 1 == line_no,
        });
    }

    Ok(CleanupContextPreview {
        target_line_no: line_no,
        total_lines,
        lines: out,
    })
}
