use crate::encoding::{decode_bytes, encode_text};
use crate::models::{
    BatchResult, ConvertDiffPair, ConvertFilePage, ConvertFilePreview, ConvertOptions,
    ConvertPreset, ConvertPreview, OutputEncoding,
};
use crate::parser::sha256_hex;
use crate::safety::{atomic_write_bytes, execute_batch_writes};
use ferrous_opencc::config::BuiltinConfig;
use ferrous_opencc::OpenCC;
use rayon::prelude::*;
use rayon::{ThreadPool, ThreadPoolBuilder};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, UNIX_EPOCH};

/// 单文件全量分页预览缓存：只保留当前正在查看的那 1 个文件，翻页零延迟且不占批量内存
struct CachedConvertPreview {
    cache_key: String,
    file_name: String,
    pairs: Vec<ConvertDiffPair>,
}

fn preview_cache() -> &'static Mutex<Option<CachedConvertPreview>> {
    static CACHE: OnceLock<Mutex<Option<CachedConvertPreview>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn clear_convert_preview_cache() {
    if let Ok(mut guard) = preview_cache().lock() {
        *guard = None;
    }
}

/// 有界并发线程池（1..=4 线程），提速同时克制 CPU 与磁盘占用
fn convert_pool() -> &'static ThreadPool {
    static POOL: OnceLock<ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(1, 4);
        ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|i| format!("nf-convert-{i}"))
            .build()
            .unwrap_or_else(|_| {
                ThreadPoolBuilder::new()
                    .num_threads(1)
                    .build()
                    .expect("failed to build fallback convert thread pool")
            })
    })
}

fn to_builtin_config(preset: ConvertPreset) -> BuiltinConfig {
    match preset {
        ConvertPreset::T2s => BuiltinConfig::T2s,
        ConvertPreset::Tw2sp => BuiltinConfig::Tw2sp,
        ConvertPreset::Hk2s => BuiltinConfig::Hk2s,
        ConvertPreset::S2t => BuiltinConfig::S2t,
        ConvertPreset::S2twp => BuiltinConfig::S2twp,
        ConvertPreset::S2hk => BuiltinConfig::S2hk,
    }
}

fn preset_export_suffix(preset: ConvertPreset) -> &'static str {
    match preset {
        ConvertPreset::T2s => "_简体",
        ConvertPreset::Tw2sp => "_大陆简体",
        ConvertPreset::Hk2s => "_大陆简体",
        ConvertPreset::S2t => "_繁体",
        ConvertPreset::S2twp => "_台湾正体",
        ConvertPreset::S2hk => "_香港繁体",
    }
}

fn append_preset_suffix(file_name: &str, preset: ConvertPreset) -> String {
    let suffix = preset_export_suffix(preset);
    let p = Path::new(file_name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(file_name);
    let ext = p.extension().and_then(|s| s.to_str());
    let next_stem = if stem.ends_with(suffix) {
        stem.to_string()
    } else {
        format!("{stem}{suffix}")
    };
    match ext {
        Some(e) if !e.is_empty() => format!("{next_stem}.{e}"),
        _ => next_stem,
    }
}

fn normalize_preserve_terms(raw_terms: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut terms: Vec<String> = raw_terms
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .filter(|s| seen.insert((*s).to_string()))
        .map(|s| s.to_string())
        .collect();
    // 长词优先，防止短词把包含它的长专有名词截断
    terms.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()).then_with(|| a.cmp(b)));
    terms
}

/// 挑选一个在待转换文本中绝不冲突的私有区占位符前缀
fn pick_sentinel_prefix(text: &str) -> String {
    let mut candidate = "\u{E000}NFK".to_string();
    while text.contains(&candidate) {
        candidate.push('X');
    }
    candidate
}

/// 带专有名词白名单保护的单段文本转换
pub fn convert_segment(opencc: &OpenCC, text: &str, preserve_terms: &[String]) -> String {
    if text.is_empty() {
        return String::new();
    }
    if preserve_terms.is_empty() {
        return opencc.convert(text);
    }

    let mut active_terms: Vec<&str> = Vec::new();
    for term in preserve_terms {
        if text.contains(term.as_str()) {
            active_terms.push(term.as_str());
        }
    }
    if active_terms.is_empty() {
        return opencc.convert(text);
    }

    let prefix = pick_sentinel_prefix(text);
    let mut masked = text.to_string();
    let mut placeholders: Vec<(String, &str)> = Vec::with_capacity(active_terms.len());
    for (idx, term) in active_terms.iter().enumerate() {
        let token = format!("{prefix}{idx}\u{E001}");
        masked = masked.replace(term, &token);
        placeholders.push((token, *term));
    }

    let mut converted = opencc.convert(&masked);
    for (token, original) in placeholders {
        converted = converted.replace(&token, original);
    }
    converted
}

/// 统计两行文本中发生变化的字符数（按公共前后缀快速估算差异规模）
fn count_changed_chars(old_line: &str, new_line: &str) -> usize {
    if old_line == new_line {
        return 0;
    }
    let old_chars: Vec<char> = old_line.chars().collect();
    let new_chars: Vec<char> = new_line.chars().collect();
    if old_chars.len() == new_chars.len() {
        return old_chars
            .iter()
            .zip(new_chars.iter())
            .filter(|(a, b)| a != b)
            .count();
    }
    let min_len = old_chars.len().min(new_chars.len());
    let mut prefix = 0usize;
    while prefix < min_len && old_chars[prefix] == new_chars[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < min_len - prefix
        && old_chars[old_chars.len() - 1 - suffix] == new_chars[new_chars.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let old_mid = old_chars.len().saturating_sub(prefix + suffix);
    let new_mid = new_chars.len().saturating_sub(prefix + suffix);
    old_mid.max(new_mid).max(1)
}

fn convert_file_name_if_needed(
    path: &Path,
    opencc: &OpenCC,
    preserve_terms: &[String],
    enabled: bool,
) -> Option<String> {
    if !enabled {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    let ext = path.extension().and_then(|s| s.to_str());
    let new_stem = convert_segment(opencc, stem, preserve_terms);
    if new_stem == stem || new_stem.trim().is_empty() {
        return None;
    }
    let candidate = match ext {
        Some(e) if !e.is_empty() => format!("{new_stem}.{e}"),
        _ => new_stem,
    };
    let old_name = path.file_name()?.to_str()?;
    if candidate == old_name {
        None
    } else {
        Some(candidate)
    }
}

fn apply_convert_to_text(
    text: &str,
    opencc: &OpenCC,
    options: &ConvertOptions,
    preserve_terms: &[String],
) -> (String, usize) {
    if options.include_heading {
        let converted = convert_segment(opencc, text, preserve_terms);
        let changed = if converted == text { 0 } else { 1 };
        return (converted, changed);
    }

    // 跳过首个非空行（章名行），其余正文逐段转换
    let mut out = String::with_capacity(text.len());
    let mut changed_lines = 0usize;
    let mut seen_heading = false;

    for segment in text.split_inclusive('\n') {
        if !seen_heading && !segment.trim().is_empty() {
            seen_heading = true;
            out.push_str(segment);
            continue;
        }
        let converted = convert_segment(opencc, segment, preserve_terms);
        if converted != segment {
            changed_lines += 1;
        }
        out.push_str(&converted);
    }

    (out, changed_lines)
}

fn scan_single_file_summary(
    path: &PathBuf,
    opencc: &OpenCC,
    options: &ConvertOptions,
    preserve_terms: &[String],
) -> Option<ConvertFilePreview> {
    let raw = fs::read(path).ok()?;
    let decoded = decode_bytes(&raw).ok()?;
    drop(raw);

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    let new_file_name =
        convert_file_name_if_needed(path, opencc, preserve_terms, options.convert_filename);

    let mut changed_lines = 0usize;
    let mut changed_chars = 0usize;
    let mut seen_heading = false;

    for raw_line in decoded.text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if !options.include_heading && !seen_heading && !line.trim().is_empty() {
            seen_heading = true;
            continue;
        }
        if line.is_empty() {
            continue;
        }
        let converted = convert_segment(opencc, line, preserve_terms);
        if converted == line {
            continue;
        }
        changed_lines += 1;
        changed_chars += count_changed_chars(line, &converted);
    }

    if changed_lines == 0 && new_file_name.is_none() {
        return None;
    }

    Some(ConvertFilePreview {
        path: path.clone(),
        file_name,
        new_file_name,
        changed_lines,
        changed_chars,
    })
}

pub fn preview_batch_convert(
    paths: &[PathBuf],
    options: &ConvertOptions,
) -> Result<ConvertPreview, String> {
    let started = Instant::now();
    let cfg = to_builtin_config(options.preset);
    let _probe = OpenCC::from_config(cfg).map_err(|e| format!("初始化简繁转换词库失败：{e}"))?;
    drop(_probe);

    let preserve_terms = normalize_preserve_terms(&options.preserve_terms);
    let total_files_scanned = paths.len();

    let files: Vec<ConvertFilePreview> = convert_pool().install(|| {
        paths
            .par_iter()
            .map_init(
                || OpenCC::from_config(cfg).expect("OpenCC builtin config already validated"),
                |opencc, path| scan_single_file_summary(path, opencc, options, &preserve_terms),
            )
            .flatten()
            .collect()
    });

    let total_changed_lines = files.iter().map(|f| f.changed_lines).sum();
    let total_changed_chars = files.iter().map(|f| f.changed_chars).sum();
    let rename_count = files.iter().filter(|f| f.new_file_name.is_some()).count();

    Ok(ConvertPreview {
        total_files_scanned,
        matched_files: files.len(),
        total_changed_lines,
        total_changed_chars,
        rename_count,
        elapsed_ms: started.elapsed().as_millis() as u64,
        files,
    })
}

fn build_file_cache_key(
    path: &Path,
    options: &ConvertOptions,
    preserve_terms: &[String],
) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取文件信息失败：{e}"))?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Ok(format!(
        "{}|{}|{}|{:?}|{}|{}",
        path.display(),
        meta.len(),
        mtime,
        options.preset,
        options.include_heading,
        preserve_terms.join("\u{001F}")
    ))
}

/// 按页全量预览单个文件的所有变动行（无 200 行上限，翻页毫秒级响应）
pub fn preview_convert_file_page(
    path: &Path,
    options: &ConvertOptions,
    page: usize,
    page_size: usize,
) -> Result<ConvertFilePage, String> {
    let safe_size = page_size.clamp(10, 200);
    let preserve_terms = normalize_preserve_terms(&options.preserve_terms);
    let cache_key = build_file_cache_key(path, options, &preserve_terms)?;

    // 优先命中单文件内存缓存
    if let Ok(guard) = preview_cache().lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.cache_key == cache_key {
                let total = cached.pairs.len();
                let total_pages = total.div_ceil(safe_size).max(1);
                let safe_page = page.clamp(1, total_pages);
                let start = (safe_page - 1) * safe_size;
                let end = (start + safe_size).min(total);
                let items = if start < total {
                    cached.pairs[start..end].to_vec()
                } else {
                    Vec::new()
                };
                return Ok(ConvertFilePage {
                    path: path.to_path_buf(),
                    file_name: cached.file_name.clone(),
                    total_changed_lines: total,
                    page: safe_page,
                    total_pages,
                    page_size: safe_size,
                    items,
                });
            }
        }
    }

    let cfg = to_builtin_config(options.preset);
    let opencc = OpenCC::from_config(cfg).map_err(|e| format!("初始化简繁转换词库失败：{e}"))?;
    let raw = fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    drop(raw);

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    let mut pairs = Vec::new();
    let mut seen_heading = false;
    for (idx, raw_line) in decoded.text.split('\n').enumerate() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if !options.include_heading && !seen_heading && !line.trim().is_empty() {
            seen_heading = true;
            continue;
        }
        if line.is_empty() {
            continue;
        }
        let converted = convert_segment(&opencc, line, &preserve_terms);
        if converted != line {
            pairs.push(ConvertDiffPair {
                line_no: idx + 1,
                old_text: line.to_string(),
                new_text: converted,
            });
        }
    }

    let total = pairs.len();
    let total_pages = total.div_ceil(safe_size).max(1);
    let safe_page = page.clamp(1, total_pages);
    let start = (safe_page - 1) * safe_size;
    let end = (start + safe_size).min(total);
    let items = if start < total {
        pairs[start..end].to_vec()
    } else {
        Vec::new()
    };

    if let Ok(mut guard) = preview_cache().lock() {
        *guard = Some(CachedConvertPreview {
            cache_key,
            file_name: file_name.clone(),
            pairs,
        });
    }

    Ok(ConvertFilePage {
        path: path.to_path_buf(),
        file_name,
        total_changed_lines: total,
        page: safe_page,
        total_pages,
        page_size: safe_size,
        items,
    })
}

pub fn execute_batch_convert(
    paths: &[PathBuf],
    options: &ConvertOptions,
    output_dir: Option<&Path>,
) -> Result<BatchResult, String> {
    clear_convert_preview_cache();
    let cfg = to_builtin_config(options.preset);
    let opencc = OpenCC::from_config(cfg).map_err(|e| format!("初始化简繁转换词库失败：{e}"))?;
    let preserve_terms = normalize_preserve_terms(&options.preserve_terms);

    // 导出到新目录模式：完全不改动原文件
    if let Some(out_dir) = output_dir {
        fs::create_dir_all(out_dir).map_err(|e| format!("创建输出目录失败：{e}"))?;
        let mut changed_count = 0usize;
        let mut unchanged_count = 0usize;
        let mut used_names = HashSet::new();

        for path in paths {
            let raw = fs::read(path).map_err(|e| format!("读取文件失败（{}）：{e}", path.display()))?;
            let decoded = decode_bytes(&raw).map_err(|e| format!("{}：{e}", path.display()))?;
            let (new_text, changed_flag) =
                apply_convert_to_text(&decoded.text, &opencc, options, &preserve_terms);

            let orig_name = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| format!("无效文件名：{}", path.display()))?
                .to_string();
            let converted_name =
                convert_file_name_if_needed(path, &opencc, &preserve_terms, options.convert_filename);
            let base_name = converted_name.clone().unwrap_or_else(|| orig_name.clone());
            let mut target_name = append_preset_suffix(&base_name, options.preset);

            // 防止不同原文件转换后同名覆盖
            if !used_names.insert(target_name.to_lowercase()) {
                let stem = Path::new(&target_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("chapter");
                let ext = Path::new(&target_name)
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("txt");
                let mut seq = 2usize;
                loop {
                    let cand = format!("{stem}_{seq}.{ext}");
                    if used_names.insert(cand.to_lowercase()) {
                        target_name = cand;
                        break;
                    }
                    seq += 1;
                }
            }

            let target_enc = match decoded.encoding_name.as_str() {
                "UTF-8 BOM" => OutputEncoding::Utf8Bom,
                "GB18030/GBK" => OutputEncoding::Gb18030,
                _ => OutputEncoding::Utf8,
            };
            let new_bytes = encode_text(&new_text, target_enc);
            let dest = out_dir.join(&target_name);
            atomic_write_bytes(&dest, &new_bytes)?;

            if changed_flag > 0 || converted_name.is_some() {
                changed_count += 1;
            } else {
                unchanged_count += 1;
            }
        }

        return Ok(BatchResult {
            kind: "convert_export".to_string(),
            changed_count,
            unchanged_count,
        });
    }

    // 原地覆盖模式：走原子写入 + 安全校验
    let mut plans = Vec::new();
    let mut renames: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut unchanged = 0usize;

    for path in paths {
        let raw = fs::read(path).map_err(|e| format!("读取文件失败（{}）：{e}", path.display()))?;
        let decoded = decode_bytes(&raw).map_err(|e| format!("{}：{e}", path.display()))?;
        let (new_text, changed_flag) =
            apply_convert_to_text(&decoded.text, &opencc, options, &preserve_terms);
        let new_name =
            convert_file_name_if_needed(path, &opencc, &preserve_terms, options.convert_filename);

        let content_changed = changed_flag > 0 && new_text != decoded.text;
        if content_changed {
            let target_enc = match decoded.encoding_name.as_str() {
                "UTF-8 BOM" => OutputEncoding::Utf8Bom,
                "GB18030/GBK" => OutputEncoding::Gb18030,
                _ => OutputEncoding::Utf8,
            };
            let new_bytes = encode_text(&new_text, target_enc);
            let before_sha = sha256_hex(&raw);
            plans.push((path.clone(), before_sha, new_bytes));
        }

        if let Some(target_name) = new_name {
            if let Some(parent) = path.parent() {
                renames.push((path.clone(), parent.join(target_name)));
            }
        } else if !content_changed {
            unchanged += 1;
        }
    }

    let mut result = execute_batch_writes("convert", plans, unchanged)?;

    // 若开启同步转换文件名，在内容安全落盘后再执行不冲突的重命名
    let mut renamed_only = 0usize;
    for (old_path, new_path) in renames {
        if old_path == new_path {
            continue;
        }
        if new_path.exists() {
            return Err(format!(
                "目标文件名已存在，为防覆盖已中止重命名：{}",
                new_path.display()
            ));
        }
        fs::rename(&old_path, &new_path).map_err(|e| {
            format!(
                "重命名失败（{} → {}）：{e}",
                old_path.display(),
                new_path.display()
            )
        })?;
        renamed_only += 1;
    }

    if result.changed_count == 0 && renamed_only > 0 {
        result.changed_count = renamed_only;
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_traditional_to_simplified_with_whitelist() {
        let opencc = OpenCC::from_config(BuiltinConfig::T2s).unwrap();
        let terms = normalize_preserve_terms(&["乾坤".to_string(), "皇后".to_string()]);
        let out = convert_segment(&opencc, "這是一段繁體測試，乾坤未定，皇后在後宮。", &terms);
        assert!(out.contains("这是一段繁体测试"));
        assert!(out.contains("乾坤未定"));
        assert!(out.contains("皇后在后宫"));
    }

    #[test]
    fn converts_taiwan_regional_phrases_to_simplified() {
        let opencc = OpenCC::from_config(BuiltinConfig::Tw2sp).unwrap();
        let out = convert_segment(&opencc, "這個軟體的滑鼠操作很順手。", &[]);
        assert!(out.contains("软件"));
        assert!(out.contains("鼠标"));
    }
}
