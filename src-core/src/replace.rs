use crate::encoding::{decode_bytes, encode_text};
use crate::formatter::build_text_diff;
use crate::models::{
    BatchResult, DiffLine, DiffPreview, OutputEncoding, ReplaceFilePreview, ReplacePreview,
    ReplaceQuery,
};
use crate::parser::sha256_hex;
use crate::safety::execute_batch_writes;
use rayon::prelude::*;
use rayon::{ThreadPool, ThreadPoolBuilder};
use regex::{Regex, RegexBuilder};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;

/// 每个文件最多返回 200 处命中段落（每处含 delete + insert 共 2 行），避免超大文件预览撑爆内存
const MAX_PREVIEW_PAIRS_PER_FILE: usize = 200;

/// 专用有界线程池：最多使用 4 个线程（低配双核自动降为 2 线程），提速的同时避免 CPU 跑满和并发读盘爆内存
fn search_pool() -> &'static ThreadPool {
    static POOL: OnceLock<ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(1, 4);
        ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("nf-search-{i}"))
            .build()
            .unwrap_or_else(|_| {
                ThreadPoolBuilder::new()
                    .num_threads(1)
                    .build()
                    .expect("failed to build fallback search thread pool")
            })
    })
}

fn build_replace_regex(query: &ReplaceQuery) -> Result<Regex, String> {
    if query.find.is_empty() {
        return Err("查找内容不能为空".to_string());
    }
    let pattern = if query.use_regex {
        query.find.clone()
    } else {
        regex::escape(&query.find)
    };
    RegexBuilder::new(&pattern)
        .case_insensitive(!query.case_sensitive)
        .multi_line(true)
        .build()
        .map_err(|e| format!("正则表达式无效：{e}"))
}

fn is_multiline_query(query: &ReplaceQuery) -> bool {
    (query.use_regex
        && (query.find.contains("\\n")
            || query.find.contains("\\r")
            || query.find.contains('\n')))
        || query.replace_with.contains('\n')
}

fn apply_replace_to_text(text: &str, re: &Regex, query: &ReplaceQuery) -> (String, usize) {
    if query.include_heading {
        let count = re.find_iter(text).count();
        if count == 0 {
            return (text.to_string(), 0);
        }
        let replaced = if query.use_regex {
            re.replace_all(text, query.replace_with.as_str())
                .into_owned()
        } else {
            re.replace_all(text, regex::NoExpand(query.replace_with.as_str()))
                .into_owned()
        };
        return (replaced, count);
    }

    // 仅替换正文（保留第一个非空行即章名行不动）
    let mut out = String::with_capacity(text.len());
    let mut total = 0usize;
    let mut seen_heading = false;

    for segment in text.split_inclusive('\n') {
        if !seen_heading && !segment.trim().is_empty() {
            seen_heading = true;
            out.push_str(segment);
            continue;
        }
        let count = re.find_iter(segment).count();
        if count == 0 {
            out.push_str(segment);
        } else {
            total += count;
            let rep = if query.use_regex {
                re.replace_all(segment, query.replace_with.as_str())
            } else {
                re.replace_all(segment, regex::NoExpand(query.replace_with.as_str()))
            };
            out.push_str(&rep);
        }
    }

    (out, total)
}

fn preview_single_file(
    path: &PathBuf,
    re: &Regex,
    query: &ReplaceQuery,
    multiline: bool,
) -> Option<ReplaceFilePreview> {
    let raw = fs::read(path).ok()?;
    let decoded = decode_bytes(&raw).ok()?;
    drop(raw);

    // 快速通道：整文件无命中直接跳过，零字符串拷贝
    if !re.is_match(&decoded.text) {
        return None;
    }

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    // 跨行正则 / 含换行符替换：回退全量文本替换与行级 diff
    if multiline {
        let (new_text, count) = apply_replace_to_text(&decoded.text, re, query);
        if count == 0 || new_text == decoded.text {
            return None;
        }
        let diff = build_text_diff(path, &decoded.text, &new_text, MAX_PREVIEW_PAIRS_PER_FILE * 2);
        return Some(ReplaceFilePreview {
            path: path.clone(),
            file_name,
            match_count: count,
            diff,
        });
    }

    // 常规单行快速通道：逐行直接提取命中行与替换后对照，无需复制整篇文本，也不跑重型全文件 LCS diff
    let mut match_count = 0usize;
    let mut additions = 0usize;
    let mut deletions = 0usize;
    let mut diff_lines = Vec::new();
    let mut truncated = false;
    let mut seen_heading = false;

    for (idx, raw_line) in decoded.text.split('\n').enumerate() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if !query.include_heading && !seen_heading && !line.trim().is_empty() {
            seen_heading = true;
            continue;
        }
        let count = re.find_iter(line).count();
        if count == 0 {
            continue;
        }
        let replaced = if query.use_regex {
            re.replace_all(line, query.replace_with.as_str())
        } else {
            re.replace_all(line, regex::NoExpand(query.replace_with.as_str()))
        };
        if replaced == line {
            continue;
        }

        match_count += count;
        additions += 1;
        deletions += 1;

        if diff_lines.len() < MAX_PREVIEW_PAIRS_PER_FILE * 2 {
            let line_no = idx + 1;
            diff_lines.push(DiffLine {
                tag: "delete".to_string(),
                old_line: Some(line_no),
                new_line: None,
                content: line.to_string(),
            });
            diff_lines.push(DiffLine {
                tag: "insert".to_string(),
                old_line: None,
                new_line: Some(line_no),
                content: replaced.into_owned(),
            });
        } else {
            truncated = true;
        }
    }

    if match_count == 0 {
        return None;
    }

    let diff = DiffPreview {
        path: path.clone(),
        file_name: file_name.clone(),
        changed: true,
        additions,
        deletions,
        lines: diff_lines,
        truncated,
        sampled_lines: None,
    };

    Some(ReplaceFilePreview {
        path: path.clone(),
        file_name,
        match_count,
        diff,
    })
}

pub fn preview_batch_replace(
    paths: &[PathBuf],
    query: &ReplaceQuery,
) -> Result<ReplacePreview, String> {
    let re = build_replace_regex(query)?;
    let multiline = is_multiline_query(query);

    let files: Vec<ReplaceFilePreview> = search_pool().install(|| {
        paths
            .par_iter()
            .filter_map(|path| preview_single_file(path, &re, query, multiline))
            .collect()
    });

    let total_matches = files.iter().map(|f| f.match_count).sum();

    Ok(ReplacePreview {
        total_files_matched: files.len(),
        total_matches,
        files,
    })
}

pub fn execute_batch_replace(
    paths: &[PathBuf],
    query: &ReplaceQuery,
) -> Result<BatchResult, String> {
    let re = build_replace_regex(query)?;
    let mut plans = Vec::new();
    let mut unchanged = 0usize;

    for path in paths {
        let raw = fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
        let decoded = decode_bytes(&raw).map_err(|e| format!("{}：{e}", path.display()))?;
        if !re.is_match(&decoded.text) {
            unchanged += 1;
            continue;
        }
        let (new_text, count) = apply_replace_to_text(&decoded.text, &re, query);
        if count == 0 || new_text == decoded.text {
            unchanged += 1;
            continue;
        }
        let target_enc = match decoded.encoding_name.as_str() {
            "UTF-8 BOM" => OutputEncoding::Utf8Bom,
            "GB18030/GBK" => OutputEncoding::Gb18030,
            _ => OutputEncoding::Utf8,
        };
        let new_bytes = encode_text(&new_text, target_enc);
        let before_sha = sha256_hex(&raw);
        plans.push((path.clone(), before_sha, new_bytes));
    }

    execute_batch_writes("replace", plans, unchanged)
}
