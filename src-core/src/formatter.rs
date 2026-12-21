use crate::encoding::{decode_bytes, encode_text};
use crate::models::{
    DiffLine, DiffPreview, FormatOptions, HeadingPolicy, IndentStyle, Issue, LineEnding, ScanMode,
};
use crate::parser::inspect_chapter;
use crate::splitter::DEFAULT_SPLIT_PATTERN;
use regex::Regex;
use similar::{ChangeTag, TextDiff};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;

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
