use crate::encoding::{decode_bytes, encode_text};
use crate::formatter::line_ending_str;
use crate::models::{
    BuildResult, ChapterReport, CompendiumPreviewPage, FormatOptions, HeadingStatus, MergeOptions,
    PreviewChapterAnchor, PreviewChapterInput, ScanMode,
};
use crate::parser::inspect_chapter;
use crate::safety::atomic_write_bytes;
use std::fs;
use std::path::{Path, PathBuf};

pub fn default_output_path(book_dir: &Path) -> PathBuf {
    let name = book_dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("小说");
    book_dir.join(format!("{name}合订本.txt"))
}

pub fn validate_selection(
    reports: &[ChapterReport],
    output_path: Option<&Path>,
) -> Vec<String> {
    let mut problems = Vec::new();
    if reports.is_empty() {
        problems.push("没有选中任何章节文件".to_string());
        return problems;
    }

    for r in reports {
        for issue in &r.issues {
            if issue.level == crate::models::IssueLevel::Error
                && matches!(issue.code.as_str(), "read_failed" | "encoding" | "empty")
            {
                problems.push(format!("{}：{}", r.file_name, issue.message));
            }
        }
    }

    if let Some(out) = output_path {
        let out_canon = fs::canonicalize(out).unwrap_or_else(|_| out.to_path_buf());
        for r in reports {
            let src_canon = fs::canonicalize(&r.path).unwrap_or_else(|_| r.path.clone());
            if src_canon == out_canon {
                problems.push("输出文件路径不能与所选章节原稿相同，以免覆盖正文".to_string());
                break;
            }
        }
    }

    problems
}

pub fn compile_compendium_text(
    reports: &[ChapterReport],
    format_opts: &FormatOptions,
    merge_opts: &MergeOptions,
) -> String {
    let eol = line_ending_str(format_opts.line_ending);
    let heading_after = eol.repeat(merge_opts.heading_after_blank_lines.min(3) + 1);
    let chapter_gap = eol.repeat(merge_opts.chapter_gap_blank_lines.clamp(1, 5) + 1);
    let front_sep = format!("{eol}{eol}");
    let mut sections: Vec<String> = Vec::new();

    // 可选书名 / 作者 / 简介卷首
    let mut front = Vec::new();
    if let Some(ref title) = merge_opts.book_title {
        if !title.trim().is_empty() {
            front.push(format!("《{}》", title.trim()));
        }
    }
    if let Some(ref author) = merge_opts.author {
        if !author.trim().is_empty() {
            front.push(format!("作者：{}", author.trim()));
        }
    }
    if let Some(ref syn) = merge_opts.synopsis {
        if !syn.trim().is_empty() {
            front.push(format!("简介：{}{}", eol, syn.trim()));
        }
    }
    if !front.is_empty() {
        sections.push(front.join(eol));
    }

    // 可选自动目录
    if merge_opts.include_toc {
        let mut toc = Vec::with_capacity(reports.len() + 1);
        toc.push("目录".to_string());
        for (i, r) in reports.iter().enumerate() {
            toc.push(format!("{:03}. {}", i + 1, r.title));
        }
        sections.push(toc.join(eol));
    }

    // 正文章节：严格按调用方传入的顺序，保持各文件当前正文原样直接拼接（不擅自格式化正文）
    let mut chapter_blocks: Vec<String> = Vec::with_capacity(reports.len());
    for (i, r) in reports.iter().enumerate() {
        let mut block = String::new();
        if i > 0 {
            if let Some(ref div) = merge_opts.chapter_divider {
                if !div.trim().is_empty() {
                    block.push_str(div.trim());
                    block.push_str(&chapter_gap);
                }
            }
        }

        // 读取原文件原始正文，保留原缩进、引号与段落空行
        let raw_decoded = fs::read(&r.path)
            .ok()
            .and_then(|b| decode_bytes(&b).ok())
            .map(|d| d.text.replace("\r\n", "\n").replace('\r', "\n"));

        if let Some(raw_text) = raw_decoded {
            let lines: Vec<&str> = raw_text.split('\n').collect();
            let start = lines.iter().position(|l| !l.trim().is_empty()).unwrap_or(0);
            let end = lines
                .iter()
                .rposition(|l| !l.trim().is_empty())
                .map(|idx| idx + 1)
                .unwrap_or(start);
            let trimmed_lines = &lines[start..end];

            let first_line_is_heading =
                r.heading.is_some() && r.heading_status != HeadingStatus::FromFileName;
            if first_line_is_heading && !trimmed_lines.is_empty() {
                // 原文件首行已有章名：保留原首行 + 设定的章名后空行 + 原样正文
                let raw_heading = trimmed_lines[0].trim_end();
                let body_start = trimmed_lines[1..]
                    .iter()
                    .position(|l| !l.trim().is_empty())
                    .map(|off| off + 1)
                    .unwrap_or(trimmed_lines.len());
                let raw_body = trimmed_lines[body_start..].join(eol);
                block.push_str(raw_heading);
                if !raw_body.is_empty() {
                    block.push_str(&heading_after);
                    block.push_str(&raw_body);
                }
            } else {
                // 原文件无首行章名（或仅从文件名推断）：按用户选择决定是否补章名，正文原样保留
                let raw_body = trimmed_lines.join(eol);
                if merge_opts.auto_insert_heading && r.extra_heading_count == 0 {
                    let fallback_heading = r.heading.as_deref().unwrap_or(&r.title);
                    block.push_str(fallback_heading);
                    if !raw_body.is_empty() {
                        block.push_str(&heading_after);
                    }
                }
                block.push_str(&raw_body);
            }
        } else {
            // 兜底（如单元测试直接传内存 ChapterReport）
            if r.heading.is_some() || merge_opts.auto_insert_heading {
                block.push_str(&r.title);
                block.push_str(&heading_after);
            }
            block.push_str(&r.normalized_lines.join(eol));
        }
        chapter_blocks.push(block);
    }

    let body_text = chapter_blocks.join(&chapter_gap);
    let mut out = if sections.is_empty() {
        body_text
    } else if body_text.is_empty() {
        sections.join(&front_sep)
    } else {
        format!("{}{}{}", sections.join(&front_sep), chapter_gap, body_text)
    };
    out.push_str(eol);
    if format_opts.trailing_blank_line {
        out.push_str(eol);
    }
    out
}

/// 重新读盘复检后，按给定顺序生成合订本（原子写 + 回读校验）
pub fn build_compendium_from_paths(
    ordered_paths: &[PathBuf],
    mode: ScanMode,
    format_opts: &FormatOptions,
    merge_opts: &MergeOptions,
    output_path: &Path,
) -> Result<BuildResult, String> {
    let reports: Vec<ChapterReport> = ordered_paths
        .iter()
        .map(|p| inspect_chapter(p, mode, format_opts))
        .collect();

    let problems = validate_selection(&reports, Some(output_path));
    if !problems.is_empty() {
        return Err(format!("所选章节未通过检测：\n{}", problems.join("\n")));
    }

    if output_path.exists() && output_path.is_dir() {
        return Err("输出路径是一个文件夹，无法写入合订本文件".to_string());
    }

    let text = compile_compendium_text(&reports, format_opts, merge_opts);
    let data = encode_text(&text, format_opts.encoding);

    atomic_write_bytes(output_path, &data)?;

    let chars_with_punct = reports.iter().map(|r| r.counts.with_punct).sum();
    let pure_han = reports.iter().map(|r| r.counts.pure_han).sum();
    let visible_no_punct = reports.iter().map(|r| r.counts.visible_no_punct).sum();

    Ok(BuildResult {
        output_path: output_path.to_path_buf(),
        chapter_count: reports.len(),
        byte_size: data.len(),
        chars_with_punct,
        pure_han,
        visible_no_punct,
    })
}

fn push_preview_line(
    line: &str,
    line_cursor: &mut usize,
    target_start: usize,
    target_end: usize,
    page_lines: &mut Vec<String>,
) {
    if *line_cursor >= target_start && *line_cursor < target_end {
        page_lines.push(line.to_string());
    }
    *line_cursor += 1;
}

/// 连续流式生成合订本的分页预览（单次仅将当前页的行驻留内存，短章自然连续、长章自动跨页）
pub fn preview_compendium_page(
    chapters: &[PreviewChapterInput],
    merge_opts: &MergeOptions,
    page: usize,
    page_size: usize,
) -> CompendiumPreviewPage {
    let page_size = page_size.clamp(60, 600);
    let requested_page = page.max(1);
    let target_start = (requested_page - 1).saturating_mul(page_size);
    let target_end = target_start.saturating_add(page_size);

    let heading_after_blanks = merge_opts.heading_after_blank_lines.min(3);
    let chapter_gap_blanks = merge_opts.chapter_gap_blank_lines.clamp(1, 5);

    let mut line_cursor: usize = 0;
    let mut page_lines: Vec<String> = Vec::with_capacity(page_size.min(300));
    let mut chapter_anchors: Vec<PreviewChapterAnchor> = Vec::with_capacity(chapters.len());

    // 1. 书首信息（书名 / 作者 / 简介）
    let mut has_front = false;
    if let Some(ref title) = merge_opts.book_title {
        let t = title.trim();
        if !t.is_empty() {
            push_preview_line(&format!("《{t}》"), &mut line_cursor, target_start, target_end, &mut page_lines);
            has_front = true;
        }
    }
    if let Some(ref author) = merge_opts.author {
        let a = author.trim();
        if !a.is_empty() {
            push_preview_line(&format!("作者：{a}"), &mut line_cursor, target_start, target_end, &mut page_lines);
            has_front = true;
        }
    }
    if let Some(ref syn) = merge_opts.synopsis {
        let s = syn.trim();
        if !s.is_empty() {
            push_preview_line("简介：", &mut line_cursor, target_start, target_end, &mut page_lines);
            for l in s.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
                push_preview_line(l, &mut line_cursor, target_start, target_end, &mut page_lines);
            }
            has_front = true;
        }
    }

    // 2. 自动目录
    let mut has_sections = has_front;
    if merge_opts.include_toc {
        if has_front {
            push_preview_line("", &mut line_cursor, target_start, target_end, &mut page_lines);
        }
        push_preview_line("目录", &mut line_cursor, target_start, target_end, &mut page_lines);
        for (i, ch) in chapters.iter().enumerate() {
            push_preview_line(
                &format!("{:03}. {}", i + 1, ch.title),
                &mut line_cursor,
                target_start,
                target_end,
                &mut page_lines,
            );
        }
        has_sections = true;
    }

    if has_sections && !chapters.is_empty() {
        for _ in 0..chapter_gap_blanks {
            push_preview_line("", &mut line_cursor, target_start, target_end, &mut page_lines);
        }
    }

    // 3. 逐章流式连续拼接（每次仅解码 1 章，用完立即释放）
    for (i, ch) in chapters.iter().enumerate() {
        if i > 0 {
            for _ in 0..chapter_gap_blanks {
                push_preview_line("", &mut line_cursor, target_start, target_end, &mut page_lines);
            }
            if let Some(ref div) = merge_opts.chapter_divider {
                let d = div.trim();
                if !d.is_empty() {
                    push_preview_line(d, &mut line_cursor, target_start, target_end, &mut page_lines);
                    for _ in 0..chapter_gap_blanks {
                        push_preview_line("", &mut line_cursor, target_start, target_end, &mut page_lines);
                    }
                }
            }
        }

        let anchor_line = line_cursor + 1;
        let anchor_page = line_cursor / page_size + 1;
        chapter_anchors.push(PreviewChapterAnchor {
            index: i + 1,
            title: ch.heading.clone().unwrap_or_else(|| ch.title.clone()),
            file_name: ch.file_name.clone(),
            start_line: anchor_line,
            page: anchor_page,
        });

        let raw_decoded = fs::read(&ch.path)
            .ok()
            .and_then(|b| decode_bytes(&b).ok())
            .map(|d| d.text.replace("\r\n", "\n").replace('\r', "\n"));

        if let Some(raw_text) = raw_decoded {
            let lines: Vec<&str> = raw_text.split('\n').collect();
            let start = lines.iter().position(|l| !l.trim().is_empty()).unwrap_or(0);
            let end = lines
                .iter()
                .rposition(|l| !l.trim().is_empty())
                .map(|idx| idx + 1)
                .unwrap_or(start);
            let trimmed = &lines[start..end];

            let first_line_is_heading =
                ch.heading.is_some() && ch.heading_status != HeadingStatus::FromFileName;

            if first_line_is_heading && !trimmed.is_empty() {
                push_preview_line(trimmed[0].trim_end(), &mut line_cursor, target_start, target_end, &mut page_lines);
                let body_start = trimmed[1..]
                    .iter()
                    .position(|l| !l.trim().is_empty())
                    .map(|off| off + 1)
                    .unwrap_or(trimmed.len());
                if body_start < trimmed.len() {
                    for _ in 0..heading_after_blanks {
                        push_preview_line("", &mut line_cursor, target_start, target_end, &mut page_lines);
                    }
                    for l in &trimmed[body_start..] {
                        push_preview_line(l, &mut line_cursor, target_start, target_end, &mut page_lines);
                    }
                }
            } else {
                if merge_opts.auto_insert_heading {
                    let fallback = ch.heading.as_deref().unwrap_or(&ch.title);
                    push_preview_line(fallback, &mut line_cursor, target_start, target_end, &mut page_lines);
                    if !trimmed.is_empty() {
                        for _ in 0..heading_after_blanks {
                            push_preview_line("", &mut line_cursor, target_start, target_end, &mut page_lines);
                        }
                    }
                }
                for l in trimmed {
                    push_preview_line(l, &mut line_cursor, target_start, target_end, &mut page_lines);
                }
            }
        }
    }

    let total_lines = line_cursor;
    let total_pages = if total_lines == 0 {
        1
    } else {
        (total_lines + page_size - 1) / page_size
    };

    if requested_page > total_pages {
        return preview_compendium_page(chapters, merge_opts, total_pages, page_size);
    }

    let start_line = if page_lines.is_empty() {
        0
    } else {
        target_start + 1
    };
    let end_line = if page_lines.is_empty() {
        0
    } else {
        target_start + page_lines.len()
    };

    CompendiumPreviewPage {
        page: requested_page,
        total_pages,
        page_size,
        total_lines,
        start_line,
        end_line,
        text: page_lines.join("\n"),
        chapter_anchors,
    }
}
