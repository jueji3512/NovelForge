use crate::encoding::{decode_bytes, encode_text};
use crate::models::{
    DiffLine, DiffPreview, DiffPreviewPage, DiffRow, FormatOptions, HeadingPolicy, IndentStyle,
    Issue, LineEnding, ScanMode,
};
use crate::parser::inspect_chapter;
use crate::splitter::DEFAULT_SPLIT_PATTERN;
use regex::Regex;
use similar::{ChangeTag, TextDiff};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

fn heading_parts_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*第\s*0*([0-9]+)\s*章(\s*[·・•、：:\-\s]*\s*)(.+?)\s*$").unwrap()
    })
}

fn ellipsis_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:\.{3,}|。{3,}|…{3,})").unwrap())
}

fn dash_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:--+|—{3,})").unwrap())
}

fn internal_heading_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(DEFAULT_SPLIT_PATTERN).expect("invalid default split regex"))
}

fn is_internal_heading_line(trimmed: &str) -> bool {
    !trimmed.is_empty()
        && trimmed.len() <= 180
        && trimmed.chars().count() <= 60
        && internal_heading_re().is_match(trimmed)
}

fn strip_zero_width_chars(s: &str) -> (String, usize) {
    let mut removed = 0usize;
    let out: String = s
        .chars()
        .filter(|&c| {
            let is_zw = matches!(
                c,
                '\u{200B}' | '\u{200C}' | '\u{200D}' | '\u{FEFF}' | '\u{2060}' | '\u{00AD}'
            );
            if is_zw {
                removed += 1;
                false
            } else {
                true
            }
        })
        .collect();
    (out, removed)
}

pub fn normalize_heading_text(raw_heading: &str, options: &FormatOptions) -> String {
    let mut h = raw_heading.trim().to_string();
    if options.strip_zero_width {
        let (clean, _) = strip_zero_width_chars(&h);
        h = clean;
    }

    if options.heading_separator.is_none() && options.pad_chapter_digits == 0 {
        return h;
    }

    if let Some(caps) = heading_parts_re().captures(&h) {
        let num_str = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let orig_sep = caps.get(2).map(|m| m.as_str()).unwrap_or("");
        let subtitle = caps.get(3).map(|m| m.as_str()).unwrap_or("");
        if let Ok(num) = num_str.parse::<u32>() {
            let formatted_num = if options.pad_chapter_digits > 0 {
                format!("{:0width$}", num, width = options.pad_chapter_digits)
            } else {
                num.to_string()
            };
            let sep = options.heading_separator.as_deref().unwrap_or(orig_sep);
            return format!("第{formatted_num}章{sep}{subtitle}");
        }
    }

    h
}

pub fn format_chapter_lines(
    body_with_lines: &[(usize, String)],
    _raw_after_heading: &[&str],
    options: &FormatOptions,
    preserve_internal_headings: bool,
) -> (Vec<(usize, String)>, Vec<Issue>) {
    let mut result = Vec::with_capacity(body_with_lines.len());
    let mut issues = Vec::new();
    let mut indent_changed = 0usize;
    let mut zw_removed_total = 0usize;
    let mut ellipsis_changed = 0usize;
    let mut dash_changed = 0usize;

    let prefix = match options.indent {
        IndentStyle::FourSpaces => Some("    "),
        IndentStyle::TwoFullWidth => Some("　　"),
        IndentStyle::None => Some(""),
        IndentStyle::Keep => None,
    };

    for (line_no, raw_line) in body_with_lines {
        let mut line = raw_line.trim_end().to_string();

        if options.strip_zero_width {
            let (clean, removed) = strip_zero_width_chars(&line);
            zw_removed_total += removed;
            line = clean;
        }

        let formatted = if preserve_internal_headings && is_internal_heading_line(line.trim()) {
            if options.heading_policy == HeadingPolicy::Normalize {
                normalize_heading_text(&line, options)
            } else {
                line.trim().to_string()
            }
        } else if let Some(pfx) = prefix {
            let core = line.trim_start_matches(|c: char| c.is_whitespace());
            format!("{pfx}{core}")
        } else {
            line
        };

        let mut final_line = formatted;

        if options.normalize_ellipsis {
            let replaced = ellipsis_re().replace_all(&final_line, "……").into_owned();
            if replaced != final_line {
                ellipsis_changed += 1;
                final_line = replaced;
            }
        }

        if options.normalize_dash {
            let replaced = dash_re().replace_all(&final_line, "——").into_owned();
            if replaced != final_line {
                dash_changed += 1;
                final_line = replaced;
            }
        }

        if &final_line != raw_line {
            indent_changed += 1;
        }

        result.push((*line_no, final_line));
    }

    if zw_removed_total > 0 {
        issues.push(Issue::warning(
            "zero_width",
            format!("检测到 {zw_removed_total} 个不可见零宽字符，将自动清理"),
            None,
        ));
    }
    if indent_changed > 0 {
        issues.push(Issue::warning(
            "layout_format",
            format!("将规范 {indent_changed} 行正文的缩进、空白或标点排版"),
            None,
        ));
    }
    if ellipsis_changed > 0 {
        issues.push(Issue::info(
            "ellipsis_norm",
            format!("已规范 {ellipsis_changed} 行中的省略号为 ……"),
            None,
        ));
    }
    if dash_changed > 0 {
        issues.push(Issue::info(
            "dash_norm",
            format!("已规范 {dash_changed} 行中的破折号为 ——"),
            None,
        ));
    }

    (result, issues)
}

pub fn line_ending_str(le: LineEnding) -> &'static str {
    match le {
        LineEnding::Crlf => "\r\n",
        LineEnding::Lf => "\n",
    }
}

pub fn compile_single_chapter_text(
    heading: Option<&str>,
    fallback_title: &str,
    normalized_lines: &[String],
    options: &FormatOptions,
) -> String {
    let eol = line_ending_str(options.line_ending);
    let mut out = String::new();
    let effective_heading = match heading {
        Some(h) => Some(h),
        None if options.insert_missing_heading && !fallback_title.is_empty() => Some(fallback_title),
        None => None,
    };
    if let Some(h) = effective_heading {
        out.push_str(h);
        out.push_str(eol);
        if options.blank_line_after_heading {
            out.push_str(eol);
        }
    }
    out.push_str(&normalized_lines.join(eol));
    out.push_str(eol);
    if options.trailing_blank_line {
        out.push_str(eol);
    }
    out
}

pub fn compile_single_chapter_bytes(
    heading: Option<&str>,
    fallback_title: &str,
    normalized_lines: &[String],
    options: &FormatOptions,
) -> Vec<u8> {
    let text = compile_single_chapter_text(heading, fallback_title, normalized_lines, options);
    encode_text(&text, options.encoding)
}

pub fn build_text_diff(
    path: &Path,
    old_text: &str,
    new_text: &str,
    max_lines: usize,
) -> DiffPreview {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    // 超大文件（> 2 MB）仅截取前 max_lines * 3 行参与 LCS 对比，避免整本几千万字文本卡死或吃爆内存
    const LARGE_DIFF_BYTES: usize = 2 * 1024 * 1024;
    let is_huge = old_text.len() > LARGE_DIFF_BYTES || new_text.len() > LARGE_DIFF_BYTES;
    let take_prefix_lines = |src: &str, limit: usize| -> String {
        let mut out = String::new();
        for (i, line) in src.split('\n').enumerate() {
            if i >= limit {
                break;
            }
            if i > 0 {
                out.push('\n');
            }
            out.push_str(line.strip_suffix('\r').unwrap_or(line));
        }
        out
    };

    let sampled_lines = if is_huge {
        Some((max_lines * 3).max(600))
    } else {
        None
    };
    let (old_norm, new_norm) = if let Some(cap) = sampled_lines {
        (take_prefix_lines(old_text, cap), take_prefix_lines(new_text, cap))
    } else {
        (
            old_text.replace("\r\n", "\n").replace('\r', "\n"),
            new_text.replace("\r\n", "\n").replace('\r', "\n"),
        )
    };

    let diff = TextDiff::from_lines(&old_norm, &new_norm);
    let mut lines = Vec::new();
    let mut additions = 0usize;
    let mut deletions = 0usize;
    let mut truncated = is_huge;

    for change in diff.iter_all_changes() {
        let tag = match change.tag() {
            ChangeTag::Equal => "equal",
            ChangeTag::Delete => {
                deletions += 1;
                "delete"
            }
            ChangeTag::Insert => {
                additions += 1;
                "insert"
            }
        };
        if lines.len() < max_lines {
            let content = change.value().trim_end_matches('\n').to_string();
            lines.push(DiffLine {
                tag: tag.to_string(),
                old_line: change.old_index().map(|i| i + 1),
                new_line: change.new_index().map(|i| i + 1),
                content,
            });
        } else {
            truncated = true;
        }
    }

    DiffPreview {
        path: path.to_path_buf(),
        file_name,
        changed: old_text != new_text,
        additions,
        deletions,
        lines,
        truncated,
        sampled_lines,
    }
}

pub fn preview_chapter_diff(
    path: &Path,
    mode: ScanMode,
    options: &FormatOptions,
    max_lines: usize,
) -> Result<DiffPreview, String> {
    let raw = fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    let report = inspect_chapter(path, mode, options);
    if !report.mergeable {
        return Err(format!(
            "该章节存在阻断错误，无法生成格式化预览：{}",
            report
                .issues
                .iter()
                .find(|i| i.level == crate::models::IssueLevel::Error)
                .map(|i| i.message.as_str())
                .unwrap_or("未知错误")
        ));
    }
    let fallback_title = if report.extra_heading_count > 0 { "" } else { &report.title };
    let new_text = compile_single_chapter_text(
        report.heading.as_deref(),
        fallback_title,
        &report.normalized_lines,
        options,
    );
    Ok(build_text_diff(path, &decoded.text, &new_text, max_lines))
}

struct CachedDiffDoc {
    cache_key: String,
    path: PathBuf,
    file_name: String,
    changed: bool,
    total_additions: usize,
    total_deletions: usize,
    total_hunks: usize,
    rows: Vec<DiffRow>,
}

fn diff_cache() -> &'static Mutex<Option<CachedDiffDoc>> {
    static CACHE: OnceLock<Mutex<Option<CachedDiffDoc>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn clear_diff_preview_cache() {
    if let Ok(mut guard) = diff_cache().lock() {
        *guard = None;
    }
}

fn split_norm_lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    text.split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect()
}

/// 全量分块 Diff：线性跳过相同行，对差异区域按局部窗口跑 LCS，兼顾全量精度与大文件速度
fn collect_chunked_diff_ops(old_lines: &[&str], new_lines: &[&str]) -> Vec<DiffLine> {
    const CHUNK_OLD: usize = 600;
    const CHUNK_NEW: usize = 900;
    const SMALL_LIMIT: usize = 1200;

    let mut all_ops: Vec<DiffLine> = Vec::new();
    let mut oi: usize = 0;
    let mut ni: usize = 0;
    let old_len = old_lines.len();
    let new_len = new_lines.len();

    while oi < old_len || ni < new_len {
        while oi < old_len && ni < new_len && old_lines[oi] == new_lines[ni] {
            all_ops.push(DiffLine {
                tag: "equal".to_string(),
                old_line: Some(oi + 1),
                new_line: Some(ni + 1),
                content: old_lines[oi].to_string(),
            });
            oi += 1;
            ni += 1;
        }
        if oi >= old_len && ni >= new_len {
            break;
        }
        if oi >= old_len {
            while ni < new_len {
                all_ops.push(DiffLine {
                    tag: "insert".to_string(),
                    old_line: None,
                    new_line: Some(ni + 1),
                    content: new_lines[ni].to_string(),
                });
                ni += 1;
            }
            break;
        }
        if ni >= new_len {
            while oi < old_len {
                all_ops.push(DiffLine {
                    tag: "delete".to_string(),
                    old_line: Some(oi + 1),
                    new_line: None,
                    content: old_lines[oi].to_string(),
                });
                oi += 1;
            }
            break;
        }

        let rem_old = old_len - oi;
        let rem_new = new_len - ni;
        let is_last = rem_old <= SMALL_LIMIT && rem_new <= SMALL_LIMIT;
        let o_end = if is_last {
            old_len
        } else {
            (oi + CHUNK_OLD).min(old_len)
        };
        let n_end = if is_last {
            new_len
        } else {
            (ni + CHUNK_NEW).min(new_len)
        };

        let mut old_chunk = old_lines[oi..o_end].join("\n");
        old_chunk.push('\n');
        let mut new_chunk = new_lines[ni..n_end].join("\n");
        new_chunk.push('\n');

        let diff = TextDiff::from_lines(&old_chunk, &new_chunk);
        let changes: Vec<_> = diff.iter_all_changes().collect();

        let stop_at = if !is_last && changes.len() > 8 {
            let half = changes.len() / 2;
            changes
                .iter()
                .enumerate()
                .skip(half)
                .rev()
                .find(|(_, c)| c.tag() == ChangeTag::Equal)
                .map(|(idx, _)| idx + 1)
                .unwrap_or(changes.len())
        } else {
            changes.len()
        };

        let mut consumed_old = 0usize;
        let mut consumed_new = 0usize;
        for change in &changes[..stop_at] {
            let content = change.value().trim_end_matches('\n').to_string();
            match change.tag() {
                ChangeTag::Equal => {
                    all_ops.push(DiffLine {
                        tag: "equal".to_string(),
                        old_line: Some(oi + consumed_old + 1),
                        new_line: Some(ni + consumed_new + 1),
                        content,
                    });
                    consumed_old += 1;
                    consumed_new += 1;
                }
                ChangeTag::Delete => {
                    all_ops.push(DiffLine {
                        tag: "delete".to_string(),
                        old_line: Some(oi + consumed_old + 1),
                        new_line: None,
                        content,
                    });
                    consumed_old += 1;
                }
                ChangeTag::Insert => {
                    all_ops.push(DiffLine {
                        tag: "insert".to_string(),
                        old_line: None,
                        new_line: Some(ni + consumed_new + 1),
                        content,
                    });
                    consumed_new += 1;
                }
            }
        }

        if consumed_old == 0 && consumed_new == 0 {
            all_ops.push(DiffLine {
                tag: "delete".to_string(),
                old_line: Some(oi + 1),
                new_line: None,
                content: old_lines[oi].to_string(),
            });
            all_ops.push(DiffLine {
                tag: "insert".to_string(),
                old_line: None,
                new_line: Some(ni + 1),
                content: new_lines[ni].to_string(),
            });
            oi += 1;
            ni += 1;
        } else {
            oi += consumed_old;
            ni += consumed_new;
        }
    }

    all_ops
}

/// 针对小说格式化场景的确定性 O(N) 行对齐器：
/// 格式化只改变同行内容（缩进/引号/标点/章名）与段间空行数量，不重排段落顺序。
/// 非空行严格 1 对 1 对齐（含首行自动补章名情形），零 LCS 开销、零边界错位、千万字毫秒级。
fn try_deterministic_format_ops(
    old_lines: &[&str],
    new_lines: &[&str],
    inserted_heading: bool,
) -> Option<Vec<DiffLine>> {
    let old_nb: Vec<usize> = old_lines
        .iter()
        .enumerate()
        .filter_map(|(i, l)| if !l.trim().is_empty() { Some(i) } else { None })
        .collect();
    let new_nb: Vec<usize> = new_lines
        .iter()
        .enumerate()
        .filter_map(|(i, l)| if !l.trim().is_empty() { Some(i) } else { None })
        .collect();

    let new_offset = if inserted_heading && new_nb.len() == old_nb.len() + 1 {
        1
    } else if new_nb.len() == old_nb.len() {
        0
    } else {
        return None;
    };

    let mut ops = Vec::with_capacity(old_lines.len().max(new_lines.len()) + 16);
    let mut oi = 0usize;
    let mut ni = 0usize;

    let emit_blank_gap = |ops: &mut Vec<DiffLine>,
                          o_from: usize,
                          o_to: usize,
                          n_from: usize,
                          n_to: usize| {
        let o_cnt = o_to.saturating_sub(o_from);
        let n_cnt = n_to.saturating_sub(n_from);
        let common = o_cnt.min(n_cnt);
        for k in 0..common {
            let ol = old_lines[o_from + k];
            let nl = new_lines[n_from + k];
            if ol == nl {
                ops.push(DiffLine {
                    tag: "equal".to_string(),
                    old_line: Some(o_from + k + 1),
                    new_line: Some(n_from + k + 1),
                    content: ol.to_string(),
                });
            } else {
                ops.push(DiffLine {
                    tag: "delete".to_string(),
                    old_line: Some(o_from + k + 1),
                    new_line: None,
                    content: ol.to_string(),
                });
                ops.push(DiffLine {
                    tag: "insert".to_string(),
                    old_line: None,
                    new_line: Some(n_from + k + 1),
                    content: nl.to_string(),
                });
            }
        }
        for k in common..o_cnt {
            ops.push(DiffLine {
                tag: "delete".to_string(),
                old_line: Some(o_from + k + 1),
                new_line: None,
                content: old_lines[o_from + k].to_string(),
            });
        }
        for k in common..n_cnt {
            ops.push(DiffLine {
                tag: "insert".to_string(),
                old_line: None,
                new_line: Some(n_from + k + 1),
                content: new_lines[n_from + k].to_string(),
            });
        }
    };

    if new_offset == 1 {
        let heading_idx = new_nb[0];
        for k in 0..=heading_idx {
            ops.push(DiffLine {
                tag: "insert".to_string(),
                old_line: None,
                new_line: Some(k + 1),
                content: new_lines[k].to_string(),
            });
        }
        ni = heading_idx + 1;
    }

    for idx in 0..old_nb.len() {
        let o_pos = old_nb[idx];
        let n_pos = new_nb[idx + new_offset];
        emit_blank_gap(&mut ops, oi, o_pos, ni, n_pos);

        let ol = old_lines[o_pos];
        let nl = new_lines[n_pos];
        if ol == nl {
            ops.push(DiffLine {
                tag: "equal".to_string(),
                old_line: Some(o_pos + 1),
                new_line: Some(n_pos + 1),
                content: ol.to_string(),
            });
        } else {
            ops.push(DiffLine {
                tag: "delete".to_string(),
                old_line: Some(o_pos + 1),
                new_line: None,
                content: ol.to_string(),
            });
            ops.push(DiffLine {
                tag: "insert".to_string(),
                old_line: None,
                new_line: Some(n_pos + 1),
                content: nl.to_string(),
            });
        }
        oi = o_pos + 1;
        ni = n_pos + 1;
    }

    emit_blank_gap(&mut ops, oi, old_lines.len(), ni, new_lines.len());
    Some(ops)
}

/// 提取所有差异行（带前后 2 行上下文 + 折叠分隔条），并保留真实自然改动处数
fn build_diff_rows(all_ops: &[DiffLine], context: usize) -> (Vec<DiffRow>, usize, usize, usize) {
    let len = all_ops.len();
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < len {
        if all_ops[i].tag == "equal" {
            i += 1;
            continue;
        }
        let start = i;
        while i < len && all_ops[i].tag != "equal" {
            i += 1;
        }
        let end = i - 1;
        let ctx_start = start.saturating_sub(context);
        let ctx_end = (end + context).min(len - 1);
        if let Some(last) = ranges.last_mut() {
            if ctx_start <= last.1 + 1 {
                last.1 = last.1.max(ctx_end);
                continue;
            }
        }
        ranges.push((ctx_start, ctx_end));
    }

    let total_hunks = ranges.len();
    let mut rows: Vec<DiffRow> = Vec::new();
    let mut total_additions = 0usize;
    let mut total_deletions = 0usize;
    let mut prev_end: Option<usize> = None;

    for (from, to) in ranges {
        let skipped = match prev_end {
            None => from,
            Some(pe) => from.saturating_sub(pe + 1),
        };
        if skipped > 0 {
            rows.push(DiffRow {
                kind: "separator".to_string(),
                tag: String::new(),
                old_line: None,
                new_line: None,
                content: String::new(),
                skipped: Some(skipped),
            });
        }
        for l in &all_ops[from..=to] {
            if l.tag == "insert" {
                total_additions += 1;
            } else if l.tag == "delete" {
                total_deletions += 1;
            }
            rows.push(DiffRow {
                kind: "line".to_string(),
                tag: l.tag.clone(),
                old_line: l.old_line,
                new_line: l.new_line,
                content: l.content.clone(),
                skipped: None,
            });
        }
        prev_end = Some(to);
    }

    (rows, total_hunks, total_additions, total_deletions)
}

fn slice_diff_page(doc: &CachedDiffDoc, page: usize, page_size: usize) -> DiffPreviewPage {
    let safe_size = page_size.clamp(20, 500);
    let total_rows = doc.rows.len();
    let total_pages = if total_rows == 0 {
        1
    } else {
        (total_rows + safe_size - 1) / safe_size
    };
    let safe_page = page.clamp(1, total_pages);
    let start = (safe_page - 1) * safe_size;
    let end = (start + safe_size).min(total_rows);
    let rows = if start < end {
        doc.rows[start..end].to_vec()
    } else {
        Vec::new()
    };

    DiffPreviewPage {
        path: doc.path.clone(),
        file_name: doc.file_name.clone(),
        changed: doc.changed,
        total_additions: doc.total_additions,
        total_deletions: doc.total_deletions,
        total_hunks: doc.total_hunks,
        total_rows,
        page: safe_page,
        page_size: safe_size,
        total_pages,
        rows,
    }
}

pub fn preview_chapter_diff_page(
    path: &Path,
    mode: ScanMode,
    options: &FormatOptions,
    page: usize,
    page_size: usize,
) -> Result<DiffPreviewPage, String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let opts_sig = serde_json::to_string(&(mode, options)).unwrap_or_default();
    let cache_key = format!("{}|{}|{}|{}", path.to_string_lossy(), meta.len(), mtime_ns, opts_sig);

    if let Ok(guard) = diff_cache().lock() {
        if let Some(ref cached) = *guard {
            if cached.cache_key == cache_key {
                return Ok(slice_diff_page(cached, page, page_size));
            }
        }
    }

    let raw = fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    let report = inspect_chapter(path, mode, options);
    if !report.mergeable {
        return Err(format!(
            "该章节存在阻断错误，无法生成格式化预览：{}",
            report
                .issues
                .iter()
                .find(|i| i.level == crate::models::IssueLevel::Error)
                .map(|i| i.message.as_str())
                .unwrap_or("未知错误")
        ));
    }
    let fallback_title = if report.extra_heading_count > 0 {
        ""
    } else {
        &report.title
    };
    let new_text = compile_single_chapter_text(
        report.heading.as_deref(),
        fallback_title,
        &report.normalized_lines,
        options,
    );
    let changed = decoded.text != new_text;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    let inserted_heading = report.heading.is_none()
        && options.insert_missing_heading
        && !fallback_title.is_empty();
    let (rows, total_hunks, total_additions, total_deletions) = if changed {
        let old_lines = split_norm_lines(&decoded.text);
        let new_lines = split_norm_lines(&new_text);
        let all_ops = try_deterministic_format_ops(&old_lines, &new_lines, inserted_heading)
            .unwrap_or_else(|| collect_chunked_diff_ops(&old_lines, &new_lines));
        build_diff_rows(&all_ops, 2)
    } else {
        (Vec::new(), 0, 0, 0)
    };

    let doc = CachedDiffDoc {
        cache_key,
        path: path.to_path_buf(),
        file_name,
        changed,
        total_additions,
        total_deletions,
        total_hunks,
        rows,
    };
    let res = slice_diff_page(&doc, page, page_size);
    if let Ok(mut guard) = diff_cache().lock() {
        *guard = Some(doc);
    }
    Ok(res)
}
