use crate::encoding::decode_bytes;
use crate::formatter::{compile_single_chapter_bytes, format_chapter_lines, normalize_heading_text};
use crate::models::{
    BookAudit, ChapterCounts, ChapterReport, DuplicateChapter, FormatOptions, Issue, ScanMode,
    ScanResult,
};
use crate::quotes::normalize_quotes_lines;
use rayon::prelude::*;
use rayon::{ThreadPool, ThreadPoolBuilder};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Instant;

fn strict_filename_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^第0*([1-9]\d*)章·(.+)\.txt$").unwrap())
}

fn leading_chapter_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // 仅匹配开头的章号，避免把“番外：回到第一章”误识别为第1章
    RE.get_or_init(|| {
        Regex::new(r"^\s*第\s*([0-9０-９]+|[一二两三四五六七八九十百千万〇零]+)\s*[章回节卷部篇]")
            .unwrap()
    })
}

fn chapter_en_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^\s*chapter\s*0*(\d+)\b").unwrap())
}

fn leading_digits_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*0*(\d+)(?:[_\-\.\s·、]|$)").unwrap())
}

fn stray_heading_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^(?:第\s*(?:[0-9０-９]+|[一二两三四五六七八九十百千万〇零]+)\s*[章回节卷部篇](?:[·・•、：:\s]|$)|(?:序章|楔子|引子|前言|尾声|后记|番外)(?:[\s：:·・]|$))",
        )
        .unwrap()
    })
}

fn prologue_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:序章|序言|序幕|序|楔子|引子|前言)").unwrap())
}

fn epilogue_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:尾声|后记|番外|终章|结语|附录)").unwrap())
}

pub fn chinese_number_to_u32(text: &str) -> Option<u32> {
    if text.is_empty() {
        return None;
    }
    let digit = |c: char| -> Option<u32> {
        match c {
            '零' | '〇' => Some(0),
            '一' => Some(1),
            '二' | '两' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        }
    };
    let unit = |c: char| -> Option<u32> {
        match c {
            '十' => Some(10),
            '百' => Some(100),
            '千' => Some(1000),
            '万' => Some(10000),
            _ => None,
        }
    };

    if text.chars().all(|c| digit(c).is_some()) {
        let mut val: u32 = 0;
        for c in text.chars() {
            val = val.checked_mul(10)?.checked_add(digit(c)?)?;
        }
        return Some(val);
    }

    let mut total: u32 = 0;
    let mut section: u32 = 0;
    let mut number: u32 = 0;
    let mut seen_digit = false;

    for c in text.chars() {
        if let Some(d) = digit(c) {
            number = d;
            seen_digit = true;
        } else if let Some(u) = unit(c) {
            if u == 10000 {
                let sec = section.checked_add(number)?;
                let sec_val = if sec == 0 { 1 } else { sec };
                total = total.checked_add(sec_val.checked_mul(u)?)?;
                section = 0;
                number = 0;
                seen_digit = false;
            } else {
                let n = if !seen_digit && number == 0 { 1 } else { number };
                section = section.checked_add(n.checked_mul(u)?)?;
                number = 0;
                seen_digit = false;
            }
        } else {
            return None;
        }
    }

    total.checked_add(section)?.checked_add(number)
}

fn fullwidth_to_ascii_digits(s: &str) -> String {
    s.chars()
        .map(|c| {
            if ('０'..='９').contains(&c) {
                char::from_u32(c as u32 - '０' as u32 + '0' as u32).unwrap_or(c)
            } else {
                c
            }
        })
        .collect()
}

pub fn parse_chapter_number(title: &str, filename: &str) -> Option<u32> {
    let candidates = [title, Path::new(filename).file_stem().and_then(|s| s.to_str()).unwrap_or("")];
    for text in candidates {
        if text.is_empty() {
            continue;
        }
        if let Some(caps) = leading_chapter_re().captures(text) {
            let token = caps.get(1)?.as_str();
            let ascii = fullwidth_to_ascii_digits(token);
            if ascii.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(n) = ascii.parse::<u32>() {
                    return Some(n);
                }
            }
            if let Some(n) = chinese_number_to_u32(token) {
                return Some(n);
            }
        }
        if let Some(caps) = chapter_en_re().captures(text) {
            if let Ok(n) = caps.get(1)?.as_str().parse::<u32>() {
                return Some(n);
            }
        }
    }
    let stem = Path::new(filename).file_stem().and_then(|s| s.to_str()).unwrap_or("");
    if let Some(caps) = leading_digits_re().captures(stem) {
        if let Ok(n) = caps.get(1)?.as_str().parse::<u32>() {
            return Some(n);
        }
    }
    None
}

pub fn count_text_chars(paragraphs: &[String]) -> ChapterCounts {
    let mut with_punct = 0usize;
    let mut pure_han = 0usize;
    let mut visible_no_punct = 0usize;

    for line in paragraphs {
        for ch in line.chars() {
            if ch.is_whitespace() {
                continue;
            }
            with_punct += 1;
            let cp = ch as u32;
            if (0x4E00..=0x9FFF).contains(&cp) || (0x3400..=0x4DBF).contains(&cp) {
                pure_han += 1;
            }
            if !is_punctuation(ch) {
                visible_no_punct += 1;
            }
        }
    }

    ChapterCounts {
        with_punct,
        pure_han,
        visible_no_punct,
    }
}

fn is_punctuation(ch: char) -> bool {
    ch.is_ascii_punctuation()
        || matches!(
            ch,
            '，' | '。'
                | '！'
                | '？'
                | '、'
                | '；'
                | '：'
                | '…'
                | '—'
                | '「'
                | '」'
                | '『'
                | '』'
                | '（'
                | '）'
                | '《'
                | '》'
                | '〈'
                | '〉'
                | '【'
                | '】'
                | '“'
                | '”'
                | '‘'
                | '’'
                | '·'
                | '～'
                | '♥'
                | '♡'
        )
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

pub fn chapter_sort_key(r: &ChapterReport) -> (i8, u32, String, String) {
    if let Some(no) = r.chapter_no {
        return (0, no, r.title.clone(), r.file_name.clone());
    }
    if prologue_re().is_match(&r.title) {
        return (-1, 0, r.title.clone(), r.file_name.clone());
    }
    if epilogue_re().is_match(&r.title) {
        return (2, 0, r.title.clone(), r.file_name.clone());
    }
    (1, 0, r.title.clone(), r.file_name.clone())
}

pub fn discover_chapter_files(dir: &Path, exclude_output: Option<&Path>) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let excluded_canon = exclude_output.and_then(|p| fs::canonicalize(p).ok());
    let mut paths = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let lower = name.to_lowercase();
        if !lower.ends_with(".txt") {
            continue;
        }
        if name.starts_with('.') || name.starts_with("~$") || name.starts_with("_novelforge") {
            continue;
        }
        if lower.contains("合订本") {
            continue;
        }
        if let Some(ref ex) = excluded_canon {
            if let Ok(canon) = fs::canonicalize(&path) {
                if &canon == ex {
                    continue;
                }
            }
        }
        paths.push(path);
    }

    paths.sort();
    paths
}

pub fn inspect_chapter(path: &Path, mode: ScanMode, options: &FormatOptions) -> ChapterReport {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let modified_ts = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let raw = match fs::read(path) {
        Ok(b) => b,
        Err(err) => {
            return make_error_report(
                path,
                file_name,
                stem,
                mode,
                String::new(),
                "未知".to_string(),
                vec![Issue::error("read_failed", format!("无法读取文件：{err}"), None)],
            );
        }
    };

    let source_sha256 = sha256_hex(&raw);
    if raw.is_empty() {
        return make_error_report(
            path,
            file_name,
            stem,
            mode,
            source_sha256,
            "空文件".to_string(),
            vec![Issue::error("empty", "文件为空，缺少章名和正文", Some(1))],
        );
    }

    let decoded = match decode_bytes(&raw) {
        Ok(d) => d,
        Err(err) => {
            return make_error_report(
                path,
                file_name,
                stem,
                mode,
                source_sha256,
                "未知".to_string(),
                vec![Issue::error("encoding", err.to_string(), Some(1))],
            );
        }
    };

    let mut issues = decoded.notes;
    let source_encoding = decoded.encoding_name;
    let text = decoded.text;

    if text.trim().is_empty() {
        issues.push(Issue::error("empty", "文件只有空白，缺少章名和正文", Some(1)));
        return make_error_report(
            path,
            file_name,
            stem,
            mode,
            source_sha256,
            source_encoding,
            issues,
        );
    }

    // 检查换行符风格
    let crlf_count = text.matches("\r\n").count();
    let without_crlf = text.replace("\r\n", "");
    let lone_lf = without_crlf.matches('\n').count();
    let lone_cr = without_crlf.matches('\r').count();
    if (crlf_count > 0 && (lone_lf > 0 || lone_cr > 0)) || lone_cr > 0 {
        issues.push(Issue::warning(
            "newline",
            format!(
                "换行符不统一（CRLF {crlf_count}，LF {lone_lf}，CR {lone_cr}），输出时将统一"
            ),
            None,
        ));
    }

    let norm = text.replace("\r\n", "\n").replace('\r', "\n");

    // 检查不可见控制字符
    let mut bad_controls: Vec<(usize, u32)> = Vec::new();
    for (idx, line) in norm.split('\n').enumerate() {
        for ch in line.chars() {
            let cp = ch as u32;
            if ch != '\t' && (cp < 32 || cp == 127) {
                bad_controls.push((idx + 1, cp));
            }
        }
    }
    if !bad_controls.is_empty() {
        let first_line = bad_controls[0].0;
        let sample = bad_controls
            .iter()
            .take(4)
            .map(|(ln, cp)| format!("第{ln}行(U+{cp:04X})"))
            .collect::<Vec<_>>()
            .join("、");
        let more = if bad_controls.len() > 4 { "等" } else { "" };
        issues.push(Issue::error(
            "control_chars",
            format!("含有不可见控制字符：{sample}{more}"),
            Some(first_line),
        ));
    }

    let raw_lines: Vec<&str> = norm.split('\n').collect();

    // 严格模式额外检查文件名和首行一致性
    let mut strict_title_name = String::new();
    if mode == ScanMode::Strict {
        if let Some(caps) = strict_filename_re().captures(&file_name) {
            strict_title_name = caps.get(2).map(|m| m.as_str()).unwrap_or("").to_string();
        } else {
            issues.push(Issue::error(
                "filename",
                "严格模式：文件名不符合“第N章·章名.txt”",
                None,
            ));
        }
    }

    let first_idx = match raw_lines.iter().position(|l| !l.trim().is_empty()) {
        Some(i) => i,
        None => {
            issues.push(Issue::error("empty", "文件只有空白，缺少章名和正文", Some(1)));
            return make_error_report(
                path,
                file_name,
                stem,
                mode,
                source_sha256,
                source_encoding,
                issues,
            );
        }
    };

    let first_raw_line = raw_lines[first_idx];
    let first_trimmed = first_raw_line.trim();

    // 根据预设章名策略与识别模式判断首行是否为章名
    let is_plain_policy = options.heading_policy == crate::models::HeadingPolicy::PlainBody;
    let has_heading_line = if is_plain_policy {
        false
    } else {
        match mode {
            ScanMode::FileName => false,
            ScanMode::FirstLine | ScanMode::Strict => true,
            ScanMode::Auto => looks_like_heading_line(first_raw_line),
        }
    };

    let is_special = prologue_re().is_match(first_trimmed) || epilogue_re().is_match(first_trimmed);

    let (display_title, body_slice_start, chapter_no, heading_status) = if has_heading_line {
        let raw_heading = first_trimmed.to_string();
        if mode == ScanMode::Strict && raw_heading != stem {
            issues.push(Issue::error(
                "title_mismatch",
                format!("严格模式：第1行章名“{raw_heading}”与文件名“{stem}”不一致"),
                Some(first_idx + 1),
            ));
        }
        let no = parse_chapter_number(&raw_heading, &file_name);
        if options.heading_policy == crate::models::HeadingPolicy::Normalize && !is_special {
            let norm_h = normalize_heading_text(&raw_heading, options);
            let st = if norm_h != raw_heading {
                crate::models::HeadingStatus::NeedsNormalize
            } else {
                crate::models::HeadingStatus::Ok
            };
            (norm_h, first_idx + 1, no, st)
        } else {
            (raw_heading, first_idx + 1, no, crate::models::HeadingStatus::Ok)
        }
    } else {
        let no = parse_chapter_number(&stem, &file_name);
        let stem_recognizable = looks_like_heading_line(&stem) || no.is_some();
        let st = if is_plain_policy || mode == ScanMode::FileName {
            crate::models::HeadingStatus::Ok
        } else if stem_recognizable {
            crate::models::HeadingStatus::FromFileName
        } else {
            crate::models::HeadingStatus::Unrecognized
        };
        if mode == ScanMode::Auto && !is_plain_policy {
            issues.push(Issue::warning(
                "missing_heading",
                "未识别出首行章名，已暂按文件名作为章名（若首行实为自定义章名或按纯正文处理，可一键切换）",
                Some(first_idx + 1),
            ));
        }
        let title = if options.heading_policy == crate::models::HeadingPolicy::Normalize {
            normalize_heading_text(&stem, options)
        } else {
            stem.clone()
        };
        (title, first_idx, no, st)
    };

    // 收集带真实 1-based 行号的正文行
    let mut body_with_lines: Vec<(usize, String)> = Vec::new();
    let mut extra_heading_count = 0usize;
    let mut extra_heading_samples: Vec<String> = Vec::new();
    let mut extra_heading_lines: Vec<usize> = Vec::new();
    for (offset, &raw_line) in raw_lines[body_slice_start..].iter().enumerate() {
        let real_line = body_slice_start + 1 + offset;
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_extra_heading = if has_heading_line {
            stray_heading_re().is_match(trimmed)
        } else {
            offset > 0 && stray_heading_re().is_match(trimmed)
        };
        if is_extra_heading {
            extra_heading_count += 1;
            extra_heading_lines.push(real_line);
            if extra_heading_samples.len() < 3 {
                extra_heading_samples.push(trimmed.chars().take(20).collect());
            }
        } else if !strict_title_name.is_empty() && trimmed == strict_title_name {
            issues.push(Issue::error(
                "duplicate_title",
                format!("第{real_line}行正文里重复出现章名"),
                Some(real_line),
            ));
        }
        body_with_lines.push((real_line, raw_line.to_string()));
    }

    if extra_heading_count > 0 {
        // 合订本/多章文件属于结构提示而非阻断错误，合并为 1 条汇总提醒，且不误报首行缺章名
        issues.retain(|i| i.code != "missing_heading");
        let first_extra_heading_line = extra_heading_lines.first().copied();
        issues.push(
            Issue::warning(
                "multiple_headings",
                format!(
                    "正文中检测到 {extra_heading_count} 处额外章节标题（如：{}），疑似合订本/多章合并文件；可直接格式化（自动保护章内标题）或合并续章，也可在「智能拆章」拆分",
                    extra_heading_samples.join("、")
                ),
                first_extra_heading_line,
            )
            .with_related_lines(extra_heading_lines),
        );
    }

    if body_with_lines.is_empty() {
        issues.push(Issue::error(
            "no_body",
            "只有章名行，没有可处理的正文内容",
            Some(first_idx + 1),
        ));
        return make_error_report(
            path,
            file_name,
            display_title,
            mode,
            source_sha256,
            source_encoding,
            issues,
        );
    }

    // 1. 段落缩进、标点、零宽字符格式化（保留真实行号映射；合订本自动保护章内标题不缩进）
    let (formatted_body_with_lines, fmt_issues) = format_chapter_lines(
        &body_with_lines,
        &raw_lines[body_slice_start..],
        options,
        extra_heading_count > 0,
    );
    issues.extend(fmt_issues);

    // 2. 引号配对校验与转换（带真实行号，支持跨段长对话与内层单引号）
    let (final_heading, final_title, final_body_lines) = if has_heading_line {
        let mut quote_input = Vec::with_capacity(formatted_body_with_lines.len() + 1);
        quote_input.push((first_idx + 1, display_title.clone()));
        quote_input.extend(formatted_body_with_lines);
        let (quoted_lines, quote_issues) = normalize_quotes_lines(
            &quote_input,
            options.quote_style,
            options.allow_multiline_dialogue,
        );
        issues.extend(quote_issues);
        let h = quoted_lines[0].clone();
        (Some(h.clone()), h, quoted_lines[1..].to_vec())
    } else {
        let (quoted_lines, quote_issues) = normalize_quotes_lines(
            &formatted_body_with_lines,
            options.quote_style,
            options.allow_multiline_dialogue,
        );
        issues.extend(quote_issues);
        (None, display_title.clone(), quoted_lines)
    };

    // 组装段落与空行
    let mut normalized_lines: Vec<String> = Vec::new();
    match options.paragraph_gap {
        crate::models::ParagraphGap::OneBlank => {
            for (i, para) in final_body_lines.iter().enumerate() {
                if i > 0 {
                    normalized_lines.push(String::new());
                }
                normalized_lines.push(para.clone());
            }
        }
        crate::models::ParagraphGap::Compact => {
            normalized_lines.extend(final_body_lines.iter().cloned());
        }
        crate::models::ParagraphGap::Keep => {
            let mut body_iter = final_body_lines.iter();
            let mut started = false;
            for &raw_line in &raw_lines[body_slice_start..] {
                if raw_line.trim().is_empty() {
                    if started {
                        normalized_lines.push(String::new());
                    }
                } else if let Some(p) = body_iter.next() {
                    started = true;
                    normalized_lines.push(p.clone());
                }
            }
            while normalized_lines.last().is_some_and(|l| l.is_empty()) {
                normalized_lines.pop();
            }
        }
    }

    let counts = count_text_chars(&final_body_lines);
    let paragraph_count = final_body_lines.len();

    let error_count = issues
        .iter()
        .filter(|i| i.level == crate::models::IssueLevel::Error)
        .count();
    let warning_count = issues
        .iter()
        .filter(|i| i.level == crate::models::IssueLevel::Warning)
        .count();
    let info_count = issues
        .iter()
        .filter(|i| i.level == crate::models::IssueLevel::Info)
        .count();
    let mergeable = error_count == 0;

    let would_change = if mergeable {
        let fallback_title = if extra_heading_count > 0 { "" } else { &final_title };
        let rendered = compile_single_chapter_bytes(
            final_heading.as_deref(),
            fallback_title,
            &normalized_lines,
            options,
        );
        rendered != raw
    } else {
        false
    };

    ChapterReport {
        path: path.to_path_buf(),
        file_name,
        chapter_no,
        title: final_title,
        heading: final_heading,
        heading_status,
        extra_heading_count,
        paragraph_count,
        counts,
        issues,
        mode,
        source_sha256,
        source_encoding,
        modified_ts,
        mergeable,
        would_change,
        error_count,
        warning_count,
        info_count,
        normalized_lines,
    }
}

fn looks_like_heading_line(raw_line: &str) -> bool {
    let trimmed = raw_line.trim();
    if trimmed.is_empty() {
        return false;
    }
    if stray_heading_re().is_match(trimmed)
        || prologue_re().is_match(trimmed)
        || epilogue_re().is_match(trimmed)
    {
        return true;
    }
    if raw_line.starts_with(' ') || raw_line.starts_with('\t') || raw_line.starts_with('\u{3000}') {
        return false;
    }
    let chars = trimmed.chars().count();
    if chars > 28 {
        return false;
    }
    if trimmed
        .chars()
        .next()
        .is_some_and(|c| "\"“「『‘'".contains(c))
    {
        return false;
    }
    if trimmed
        .chars()
        .last()
        .is_some_and(|c| "。！？；，…—”」』\"".contains(c))
    {
        return false;
    }
    true
}

fn make_error_report(
    path: &Path,
    file_name: String,
    title: String,
    mode: ScanMode,
    source_sha256: String,
    source_encoding: String,
    issues: Vec<Issue>,
) -> ChapterReport {
    let chapter_no = parse_chapter_number(&title, &file_name);
    let error_count = issues
        .iter()
        .filter(|i| i.level == crate::models::IssueLevel::Error)
        .count();
    let warning_count = issues
        .iter()
        .filter(|i| i.level == crate::models::IssueLevel::Warning)
        .count();
    let info_count = issues
        .iter()
        .filter(|i| i.level == crate::models::IssueLevel::Info)
        .count();
    ChapterReport {
        path: path.to_path_buf(),
        file_name,
        chapter_no,
        title,
        heading: None,
        heading_status: crate::models::HeadingStatus::Unrecognized,
        extra_heading_count: 0,
        paragraph_count: 0,
        counts: ChapterCounts::default(),
        issues,
        mode,
        source_sha256,
        source_encoding,
        modified_ts: 0,
        mergeable: false,
        would_change: false,
        error_count,
        warning_count,
        info_count,
        normalized_lines: Vec::new(),
    }
}

pub fn audit_book(reports: &[ChapterReport]) -> BookAudit {
    let mut by_no: BTreeMap<u32, Vec<String>> = BTreeMap::new();
    for r in reports {
        if let Some(no) = r.chapter_no {
            by_no.entry(no).or_default().push(r.file_name.clone());
        }
    }

    let mut duplicate_chapters = Vec::new();
    for (&no, files) in &by_no {
        if files.len() > 1 {
            duplicate_chapters.push(DuplicateChapter {
                chapter_no: no,
                files: files.clone(),
            });
        }
    }

    // 缺章检测：在最小和最大章号之间查找缺失（最多报 50 个，防止跨度过大）
    let mut missing_chapters = Vec::new();
    if let (Some(&min_no), Some(&max_no)) = (by_no.keys().next(), by_no.keys().next_back()) {
        if max_no > min_no && max_no - min_no <= 10_000 {
            for n in min_no..=max_no {
                if !by_no.contains_key(&n) {
                    missing_chapters.push(n);
                    if missing_chapters.len() >= 50 {
                        break;
                    }
                }
            }
        }
    }

    // 字数异常预警（至少 5 章时，对比中位数）
    let mut abnormal_length_notes = Vec::new();
    let mut valid_lengths: Vec<usize> = reports
        .iter()
        .filter(|r| r.mergeable && r.counts.with_punct > 0)
        .map(|r| r.counts.with_punct)
        .collect();
    if valid_lengths.len() >= 5 {
        valid_lengths.sort_unstable();
        let median = valid_lengths[valid_lengths.len() / 2];
        if median >= 500 {
            let low = median / 5;
            let high = median * 4;
            for r in reports.iter().filter(|r| r.mergeable) {
                let c = r.counts.with_punct;
                if c < low {
                    abnormal_length_notes.push(format!(
                        "《{}》仅 {} 字（明显低于中位数 {} 字，疑似残章）",
                        r.title, c, median
                    ));
                } else if c > high {
                    abnormal_length_notes.push(format!(
                        "《{}》高达 {} 字（明显高于中位数 {} 字，疑似含多章）",
                        r.title, c, median
                    ));
                }
            }
        }
    }

    BookAudit {
        missing_chapters,
        duplicate_chapters,
        abnormal_length_notes,
    }
}

pub fn scan_paths(paths: &[PathBuf], mode: ScanMode, options: &FormatOptions) -> ScanResult {
    let start = Instant::now();
    // 去重
    let mut unique = Vec::new();
    let mut seen = HashSet::new();
    for p in paths {
        let key = p.to_string_lossy().to_lowercase();
        if seen.insert(key) {
            unique.push(p.clone());
        }
    }

    static SCAN_POOL: OnceLock<ThreadPool> = OnceLock::new();
    let pool = SCAN_POOL.get_or_init(|| {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(1, 4);
        ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("nf-scan-{i}"))
            .build()
            .unwrap_or_else(|_| {
                ThreadPoolBuilder::new()
                    .num_threads(1)
                    .build()
                    .expect("failed to build fallback scan thread pool")
            })
    });

    let mut reports: Vec<ChapterReport> = pool.install(|| {
        unique
            .par_iter()
            .map(|p| inspect_chapter(p, mode, options))
            .collect()
    });

    reports.sort_by_key(chapter_sort_key);

    let audit = audit_book(&reports);
    let total_chapters = reports.len();
    let mergeable_count = reports.iter().filter(|r| r.mergeable).count();
    let blocked_count = total_chapters - mergeable_count;
    let total_chars_with_punct = reports
        .iter()
        .map(|r| r.counts.with_punct)
        .sum();
    let total_pure_han = reports
        .iter()
        .map(|r| r.counts.pure_han)
        .sum();

    ScanResult {
        reports,
        audit,
        total_chapters,
        mergeable_count,
        blocked_count,
        total_chars_with_punct,
        total_pure_han,
        elapsed_ms: start.elapsed().as_millis() as u64,
    }
}

pub fn scan_directory(
    dir: &Path,
    mode: ScanMode,
    options: &FormatOptions,
    exclude_output: Option<&Path>,
) -> ScanResult {
    let paths = discover_chapter_files(dir, exclude_output);
    scan_paths(&paths, mode, options)
}
