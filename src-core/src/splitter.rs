use crate::encoding::{decode_bytes, encode_text};
use crate::formatter::line_ending_str;
use crate::models::{
    FormatOptions, SplitChapterContentPage, SplitChapterPreview, SplitPreview, SplitResult,
};
use crate::parser::count_text_chars;
use crate::safety::{atomic_write_bytes, sanitize_filename};
use regex::Regex;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

pub const DEFAULT_SPLIT_PATTERN: &str = r"^\s*(?:第\s*(?:[0-9０-９]+|[一二两三四五六七八九十百千万〇零]+)\s*[章回节卷部篇](?:[·・•、：:\s].*)?|(?:序章|序言|楔子|引子|前言|尾声|后记|番外)(?:[\s：:·・].*)?)\s*$";

pub fn preview_split_file(
    source_path: &Path,
    custom_regex: Option<&str>,
) -> Result<SplitPreview, String> {
    let raw = fs::read(source_path).map_err(|e| format!("读取大文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    let norm = decoded.text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = norm.split('\n').collect();

    let pat = custom_regex
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_SPLIT_PATTERN);
    let re = Regex::new(pat).map_err(|e| format!("拆章正则表达式无效：{e}"))?;

    let mut heading_indices: Vec<usize> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && trimmed.chars().count() <= 60 && re.is_match(trimmed) {
            heading_indices.push(idx);
        }
    }

    let preamble_lines = heading_indices.first().copied().unwrap_or(lines.len());
    let mut chapters = Vec::with_capacity(heading_indices.len());
    let mut used_names: HashSet<String> = HashSet::new();

    for (i, &start_idx) in heading_indices.iter().enumerate() {
        let end_idx = heading_indices
            .get(i + 1)
            .copied()
            .unwrap_or(lines.len());
        let heading = lines[start_idx].trim().to_string();
        let body_lines: Vec<String> = lines[start_idx + 1..end_idx]
            .iter()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();

        let counts = count_text_chars(&body_lines);

        let base = sanitize_filename(&heading);
        let mut fname = format!("{base}.txt");
        let mut seq = 2usize;
        while !used_names.insert(fname.to_lowercase()) {
            fname = format!("{base}_{seq}.txt");
            seq += 1;
        }

        chapters.push(SplitChapterPreview {
            index: i + 1,
            heading,
            suggested_filename: fname,
            start_line: start_idx + 1,
            end_line: end_idx,
            chars_with_punct: counts.with_punct,
        });
    }

    Ok(SplitPreview {
        source_path: source_path.to_path_buf(),
        source_encoding: decoded.encoding_name,
        total_lines: lines.len(),
        preamble_lines,
        chapters,
    })
}

pub fn execute_split_file(
    source_path: &Path,
    output_dir: &Path,
    custom_regex: Option<&str>,
    options: &FormatOptions,
) -> Result<SplitResult, String> {
    let preview = preview_split_file(source_path, custom_regex)?;
    if preview.chapters.is_empty() {
        return Err("未在文件中识别到任何章节标题，请调整拆章正则后重试".to_string());
    }

    let raw = fs::read(source_path).map_err(|e| format!("读取大文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    let norm = decoded.text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = norm.split('\n').collect();

    fs::create_dir_all(output_dir).map_err(|e| format!("创建输出目录失败：{e}"))?;

    let eol = line_ending_str(options.line_ending);
    let prefix = match options.indent {
        crate::models::IndentStyle::FourSpaces => "    ",
        crate::models::IndentStyle::TwoFullWidth => "　　",
        crate::models::IndentStyle::None | crate::models::IndentStyle::Keep => "",
    };

    let mut written = Vec::with_capacity(preview.chapters.len());
    for ch in &preview.chapters {
        let start_idx = ch.start_line - 1;
        let end_idx = ch.end_line.min(lines.len());
        let mut body_paras: Vec<String> = Vec::new();
        for &l in &lines[start_idx + 1..end_idx] {
            let trimmed = l.trim();
            if trimmed.is_empty() {
                continue;
            }
            if options.indent == crate::models::IndentStyle::Keep {
                body_paras.push(l.trim_end().to_string());
            } else {
                body_paras.push(format!("{prefix}{trimmed}"));
            }
        }

        let mut text = String::new();
        text.push_str(&ch.heading);
        text.push_str(eol);
        text.push_str(eol);
        match options.paragraph_gap {
            crate::models::ParagraphGap::Compact => {
                text.push_str(&body_paras.join(eol));
            }
            _ => {
                text.push_str(&body_paras.join(&format!("{eol}{eol}")));
            }
        }
        text.push_str(eol);
        if options.trailing_blank_line {
            text.push_str(eol);
        }

        let target = output_dir.join(&ch.suggested_filename);
        let bytes = encode_text(&text, options.encoding);
        atomic_write_bytes(&target, &bytes)?;
        written.push(target);
    }

    Ok(SplitResult {
        output_dir: output_dir.to_path_buf(),
        written_count: written.len(),
        files: written,
    })
}

/// 按原大文件的 1-indexed 行范围 [start_line..=end_line] 分页读取单个待拆章节正文，
/// 避免超长章节或误匹配导致前端一次性渲染过多内容。
pub fn preview_split_chapter(
    source_path: &Path,
    start_line: usize,
    end_line: usize,
    page: usize,
    page_size: usize,
) -> Result<SplitChapterContentPage, String> {
    let raw = fs::read(source_path).map_err(|e| format!("读取大文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    drop(raw);

    let norm = decoded.text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = norm.split('\n').collect();
    let file_total = lines.len();
    if file_total == 0 || start_line == 0 || start_line > file_total {
        return Ok(SplitChapterContentPage {
            page: 1,
            total_pages: 1,
            total_lines: 0,
            start_line: 0,
            end_line: 0,
            text: String::new(),
        });
    }

    let s_idx = start_line - 1;
    let e_idx = end_line.max(start_line).min(file_total);
    let slice = &lines[s_idx..e_idx];
    let total_lines = slice.len();

    let per_page = page_size.clamp(80, 600);
    let total_pages = (total_lines.max(1) + per_page - 1) / per_page;
    let cur_page = page.clamp(1, total_pages);
    let offset = (cur_page - 1) * per_page;
    let page_end = (offset + per_page).min(total_lines);
    let text = if offset < page_end {
        slice[offset..page_end].join("\n")
    } else {
        String::new()
    };

    Ok(SplitChapterContentPage {
        page: cur_page,
        total_pages,
        total_lines,
        start_line: start_line + offset,
        end_line: if page_end > offset {
            start_line + page_end - 1
        } else {
            start_line
        },
        text,
    })
}
