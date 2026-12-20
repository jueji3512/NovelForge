use crate::formatter::{compile_single_chapter_bytes, normalize_heading_text};
use crate::models::{BatchResult, ChapterReport, FormatOptions, RenamePlanItem, ScanMode};
use crate::parser::{inspect_chapter, sha256_hex};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;
use tempfile::Builder;

fn clear_readonly_if_needed(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
}

fn direct_overwrite_fallback(target: &Path, data: &[u8]) -> Result<(), String> {
    clear_readonly_if_needed(target);
    let delays_ms = [0u64, 30, 80, 160];
    let mut last_err: Option<std::io::Error> = None;

    for delay in delays_ms {
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        match OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(target)
        {
            Ok(mut file) => {
                file.write_all(data)
                    .map_err(|e| format!("直接写入目标文件失败：{e}"))?;
                file.sync_all()
                    .map_err(|e| format!("刷新磁盘缓冲区失败：{e}"))?;
                return Ok(());
            }
            Err(e) => {
                let retryable =
                    matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::WouldBlock);
                last_err = Some(e);
                if !retryable {
                    break;
                }
            }
        }
    }

    let err_msg = last_err
        .map(|e| e.to_string())
        .unwrap_or_else(|| "未知写入错误".to_string());
    Err(format!(
        "写入文件失败（拒绝访问/被占用）：{err_msg}。常见原因：1) 杀毒软件或 Windows Defender「受控文件夹访问」拦截了写入；2) 文件或目录为只读/缺少写权限；3) 文件正被编辑器、阅读器或网盘同步程序占用。"
    ))
}

/// 临时文件 + fsync + 原子替换 + 回读校验（针对 Windows 杀软/同步盘瞬时锁带退避重试与安全降级）
pub fn atomic_write_bytes(target: &Path, data: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("无效的目标路径：{}", target.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    clear_readonly_if_needed(target);

    // 1. 优先在同目录创建临时文件并原子替换（带短暂退避重试，兼容 Windows 杀软/同步盘瞬时扫描锁）
    let retry_delays_ms = [0u64, 25, 60, 120, 200];
    let mut tmp_opt = None;
    let mut create_err: Option<std::io::Error> = None;

    for delay in retry_delays_ms {
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        match Builder::new()
            .prefix("novelforge_tmp_")
            .suffix(".tmp")
            .tempfile_in(parent)
        {
            Ok(f) => {
                tmp_opt = Some(f);
                break;
            }
            Err(e) => {
                let retryable =
                    matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::WouldBlock);
                create_err = Some(e);
                if !retryable {
                    break;
                }
            }
        }
    }

    if let Some(mut tmp) = tmp_opt {
        tmp.write_all(data)
            .map_err(|e| format!("写入临时文件失败：{e}"))?;
        tmp.as_file()
            .sync_all()
            .map_err(|e| format!("刷新磁盘缓冲区失败：{e}"))?;

        let mut pending = Some(tmp);
        let mut persist_err: Option<std::io::Error> = None;

        for delay in retry_delays_ms {
            if delay > 0 {
                thread::sleep(Duration::from_millis(delay));
                clear_readonly_if_needed(target);
            }
            let current = match pending.take() {
                Some(f) => f,
                None => break,
            };
            match current.persist(target) {
                Ok(_) => {
                    break;
                }
                Err(pe) => {
                    let retryable = matches!(
                        pe.error.kind(),
                        ErrorKind::PermissionDenied | ErrorKind::WouldBlock
                    );
                    persist_err = Some(pe.error);
                    pending = Some(pe.file);
                    if !retryable {
                        break;
                    }
                }
            }
        }

        if let Some(leftover) = pending {
            drop(leftover);
            if let Err(fallback_err) = direct_overwrite_fallback(target, data) {
                let orig = persist_err
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "未知错误".to_string());
                return Err(format!(
                    "原子替换目标文件失败（{orig}），且降级写入失败：{fallback_err}"
                ));
            }
        }
    } else if matches!(
        create_err.as_ref().map(|e| e.kind()),
        Some(ErrorKind::PermissionDenied)
    ) {
        // 同目录无法创建临时文件（常见于 Windows Defender/杀软拦截新建 .tmp 文件或目录 ACL 限制），降级为直接覆写
        direct_overwrite_fallback(target, data)?;
    } else {
        let e = create_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "未知错误".to_string());
        return Err(format!("创建临时文件失败：{e}"));
    }

    let verify = fs::read(target).map_err(|e| format!("写入后回读校验失败：{e}"))?;
    if verify != data {
        return Err(format!("文件写入后回读内容不一致：{}", target.display()));
    }
    Ok(())
}

pub fn write_json_atomic<T: serde::Serialize>(target: &Path, payload: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(payload).map_err(|e| format!("序列化 JSON 失败：{e}"))?;
    atomic_write_bytes(target, &bytes)
}

/// 批量原子写入原文件（写入前做 SHA-256 防外部并发篡改校验）
pub(crate) fn execute_batch_writes(
    kind: &str,
    plans: Vec<(PathBuf, String, Vec<u8>)>, // (path, expected_before_sha, new_bytes)
    unchanged_count: usize,
) -> Result<BatchResult, String> {
    if plans.is_empty() {
        return Ok(BatchResult {
            kind: kind.to_string(),
            changed_count: 0,
            unchanged_count,
        });
    }

    for (path, expected_sha, new_bytes) in &plans {
        let current = fs::read(path).map_err(|e| format!("读取原稿失败：{e}"))?;
        if sha256_hex(&current) != *expected_sha {
            return Err(format!(
                "文件在检测后被外部修改，请重新检测：{}",
                path.display()
            ));
        }
        atomic_write_bytes(path, new_bytes)?;
    }

    Ok(BatchResult {
        kind: kind.to_string(),
        changed_count: plans.len(),
        unchanged_count,
    })
}

/// 批量原地格式化所选章节文件
pub fn apply_format_in_place(
    paths: &[PathBuf],
    mode: ScanMode,
    options: &FormatOptions,
) -> Result<BatchResult, String> {
    if paths.is_empty() {
        return Err("没有选中任何文件".to_string());
    }
    let reports: Vec<ChapterReport> = paths
        .iter()
        .map(|p| inspect_chapter(p, mode, options))
        .collect();
    if let Some(bad) = reports.iter().find(|r| !r.mergeable) {
        let reason = bad
            .issues
            .iter()
            .find(|i| i.level == crate::models::IssueLevel::Error)
            .map(|i| i.message.as_str())
            .unwrap_or("存在格式错误");
        return Err(format!("文件《{}》存在阻断错误：{reason}", bad.file_name));
    }

    let mut plans = Vec::new();
    let mut unchanged = 0usize;
    for r in &reports {
        let raw = fs::read(&r.path).map_err(|e| format!("读取原稿失败：{e}"))?;
        let before = sha256_hex(&raw);
        if before != r.source_sha256 {
            return Err(format!("文件在检测后被外部修改，请重新检测：{}", r.file_name));
        }
        let fallback_title = if r.extra_heading_count > 0 { "" } else { &r.title };
        let new_bytes = compile_single_chapter_bytes(
            r.heading.as_deref(),
            fallback_title,
            &r.normalized_lines,
            options,
        );
        if raw == new_bytes {
            unchanged += 1;
            continue;
        }
        plans.push((r.path.clone(), before, new_bytes));
    }

    execute_batch_writes("in_place", plans, unchanged)
}

/// 预览批量规范章名与同步重命名文件
pub fn preview_batch_rename(
    paths: &[PathBuf],
    mode: ScanMode,
    options: &FormatOptions,
    sync_filename_to_heading: bool,
) -> Vec<RenamePlanItem> {
    let mut plans = Vec::with_capacity(paths.len());
    let mut target_groups: std::collections::HashMap<String, Vec<usize>> =
        std::collections::HashMap::new();
    let mut renamed_away_sources: HashSet<String> = HashSet::new();

    // 第一遍：计算每个文件的目标路径并按（大小写不敏感的）目标路径归组
    for p in paths {
        let r = inspect_chapter(p, mode, options);
        let old_name = r.file_name.clone();
        let ext = p
            .extension()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("txt");

        let unrecognized = r.heading_status == crate::models::HeadingStatus::Unrecognized
            && r.heading.is_none()
            && r.chapter_no.is_none();

        if unrecognized {
            let key = p.to_string_lossy().to_lowercase();
            let idx = plans.len();
            target_groups.entry(key).or_default().push(idx);
            plans.push(RenamePlanItem {
                source: p.clone(),
                old_name: old_name.clone(),
                new_name: old_name,
                target: p.clone(),
                new_heading: r.title.clone(),
                heading_changed: false,
                filename_changed: false,
                unrecognized: true,
                conflict: None,
            });
            continue;
        }

        let raw_heading = r.heading.as_deref().unwrap_or(&r.title);
        let new_heading = normalize_heading_text(raw_heading, options);
        let heading_changed = new_heading != raw_heading;

        let new_name = if sync_filename_to_heading {
            let safe_stem = sanitize_filename(&new_heading);
            format!("{safe_stem}.{ext}")
        } else {
            old_name.clone()
        };

        let target = p
            .parent()
            .map(|dir| dir.join(&new_name))
            .unwrap_or_else(|| PathBuf::from(&new_name));
        let filename_changed = new_name != old_name;

        let src_key = p.to_string_lossy().to_lowercase();
        let tgt_key = target.to_string_lossy().to_lowercase();
        if filename_changed && src_key != tgt_key {
            renamed_away_sources.insert(src_key);
        }

        let idx = plans.len();
        target_groups.entry(tgt_key).or_default().push(idx);

        let initial_conflict = if !r.mergeable {
            Some("文件存在阻断错误，请先修复".to_string())
        } else {
            None
        };

        plans.push(RenamePlanItem {
            source: p.clone(),
            old_name,
            new_name,
            target,
            new_heading,
            heading_changed,
            filename_changed,
            unrecognized: false,
            conflict: initial_conflict,
        });
    }

    // 第二遍：标记所有会产生同名文件冲突的条目（批次内互相撞名 & 与磁盘已有文件撞名）
    for (tgt_key, indices) in &target_groups {
        if indices.len() >= 2 {
            for &idx in indices {
                if plans[idx].conflict.is_some() {
                    continue;
                }
                let others: Vec<String> = indices
                    .iter()
                    .filter(|&&o| o != idx)
                    .map(|&o| plans[o].old_name.clone())
                    .collect();
                plans[idx].conflict = Some(format!(
                    "与「{}」批量改名后都会变成「{}」，请先确认或排除冲突文件",
                    others.join("、"),
                    plans[idx].new_name
                ));
            }
        } else if let Some(&idx) = indices.first() {
            if plans[idx].conflict.is_none() && plans[idx].filename_changed {
                let src_key = plans[idx].source.to_string_lossy().to_lowercase();
                if tgt_key != &src_key
                    && plans[idx].target.exists()
                    && !renamed_away_sources.contains(tgt_key)
                {
                    plans[idx].conflict = Some(format!(
                        "批量改名后会与目录中已存在的「{}」同名，请先确认",
                        plans[idx].new_name
                    ));
                }
            }
        }
    }

    plans
}

pub fn sanitize_filename(name: &str) -> String {
    let invalid = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
    let cleaned: String = name
        .chars()
        .map(|c| if invalid.contains(&c) || (c as u32) < 32 { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "未命名章节".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 执行批量章名规范与同步重命名
pub fn apply_batch_rename(
    paths: &[PathBuf],
    mode: ScanMode,
    options: &FormatOptions,
    sync_filename_to_heading: bool,
) -> Result<BatchResult, String> {
    let plans = preview_batch_rename(paths, mode, options, sync_filename_to_heading);
    if let Some(c) = plans.iter().find(|p| p.conflict.is_some()) {
        return Err(format!(
            "重命名存在冲突（{}）：{}",
            c.old_name,
            c.conflict.as_deref().unwrap_or("")
        ));
    }

    let active_plans: Vec<_> = plans
        .into_iter()
        .filter(|p| p.heading_changed || p.filename_changed)
        .collect();
    let unchanged = paths.len().saturating_sub(active_plans.len());

    if active_plans.is_empty() {
        return Ok(BatchResult {
            kind: "rename".to_string(),
            changed_count: 0,
            unchanged_count: unchanged,
        });
    }

    let mut write_ops = Vec::with_capacity(active_plans.len());
    for plan in &active_plans {
        let new_bytes = if plan.heading_changed {
            let r = inspect_chapter(&plan.source, mode, options);
            Some(compile_single_chapter_bytes(
                Some(&plan.new_heading),
                &plan.new_heading,
                &r.normalized_lines,
                options,
            ))
        } else {
            None
        };
        write_ops.push((plan, new_bytes));
    }

    for (plan, new_bytes) in &write_ops {
        if let Some(bytes) = new_bytes {
            atomic_write_bytes(&plan.source, bytes)?;
        }
        if plan.filename_changed {
            fs::rename(&plan.source, &plan.target)
                .map_err(|e| format!("重命名 {} -> {} 失败：{e}", plan.old_name, plan.new_name))?;
        }
    }

    Ok(BatchResult {
        kind: "rename".to_string(),
        changed_count: active_plans.len(),
        unchanged_count: unchanged,
    })
}
