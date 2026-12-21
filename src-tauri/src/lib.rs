use novelforge_core::cleanup::{
    clear_cleanup_cache, execute_cleanup_single_file, preview_cleanup_context,
    preview_cleanup_single_file,
};
use novelforge_core::convert::{
    clear_convert_preview_cache, execute_batch_convert, preview_batch_convert,
    preview_convert_file_page,
};
use novelforge_core::formatter::{
    clear_diff_preview_cache, preview_chapter_diff, preview_chapter_diff_page,
};
use novelforge_core::merger::{build_compendium_from_paths, default_output_path, preview_compendium_page};
use novelforge_core::models::{
    BatchResult, BuildResult, CleanupContextPreview, CleanupInlineStrip,
    CleanupOptions, CleanupPreview, CompendiumPreviewPage, ConvertFilePage, ConvertOptions,
    ConvertPreview,
    DiffPreview, DiffPreviewPage, FileTextWindow, FormatOptions, FormatPresetItem,
    IndentStyle, LineEnding, MergeOptions, OutputEncoding, ParagraphGap, PresetStore,
    PreviewChapterInput, QuoteStyle, RenamePlanItem, ReplacePreview, ReplaceQuery, ScanMode,
    ScanResult, SplitChapterContentPage, SplitPreview, SplitResult,
};
use novelforge_core::parser::{scan_directory, scan_paths};
use novelforge_core::replace::{execute_batch_replace, preview_batch_replace};
use novelforge_core::safety::{
    apply_batch_rename, apply_format_in_place, atomic_write_bytes, preview_batch_rename,
};
use novelforge_core::splitter::{execute_split_file, preview_split_chapter, preview_split_file};
use novelforge_core::{read_file_text, read_file_window, save_file_text, save_file_window};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[tauri::command]
async fn cmd_scan_directory(
    dir: String,
    mode: ScanMode,
    options: FormatOptions,
    exclude_output: Option<String>,
) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir_path = PathBuf::from(&dir);
        if !dir_path.is_dir() {
            return Err(format!("目录不存在：{dir}"));
        }
        let ex = exclude_output.map(PathBuf::from);
        let mut res = scan_directory(&dir_path, mode, &options, ex.as_deref());
        // 列表返回时清空 normalized_lines 减少 IPC 传输体积
        for r in &mut res.reports {
            r.normalized_lines.clear();
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("后台扫描任务异常：{e}"))?
}

#[tauri::command]
async fn cmd_scan_files(
    paths: Vec<String>,
    mode: ScanMode,
    options: FormatOptions,
) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let mut res = scan_paths(&path_bufs, mode, &options);
        for r in &mut res.reports {
            r.normalized_lines.clear();
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("后台扫描任务异常：{e}"))?
}

#[tauri::command]
fn cmd_default_output_path(dir: String) -> String {
    default_output_path(&PathBuf::from(dir))
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
async fn cmd_preview_diff(
    path: String,
    mode: ScanMode,
    options: FormatOptions,
) -> Result<DiffPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_chapter_diff(&PathBuf::from(path), mode, &options, 400)
    })
    .await
    .map_err(|e| format!("后台对比任务异常：{e}"))?
}

#[tauri::command]
async fn cmd_preview_diff_page(
    path: String,
    mode: ScanMode,
    options: FormatOptions,
    page: usize,
    page_size: usize,
) -> Result<DiffPreviewPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_chapter_diff_page(&PathBuf::from(path), mode, &options, page, page_size)
    })
    .await
    .map_err(|e| format!("后台分页对比任务异常：{e}"))?
}

#[tauri::command]
fn cmd_read_file_text(path: String) -> Result<(String, String), String> {
    read_file_text(&PathBuf::from(path))
}

#[tauri::command]
async fn cmd_read_file_window(
    path: String,
    center_line: Option<usize>,
    radius: Option<usize>,
) -> Result<FileTextWindow, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_file_window(&PathBuf::from(path), center_line, radius)
    })
    .await
    .map_err(|e| format!("后台读取任务异常：{e}"))?
}

#[tauri::command]
fn cmd_save_file_text(path: String, content: String, encoding_name: String) -> Result<(), String> {
    save_file_text(&PathBuf::from(path), &content, &encoding_name)
}

#[tauri::command]
fn cmd_save_file_window(
    path: String,
    start_line: usize,
    end_line: usize,
    content: String,
    encoding_name: String,
) -> Result<(), String> {
    save_file_window(&PathBuf::from(path), start_line, end_line, &content, &encoding_name)
}

#[tauri::command]
fn cmd_open_file_with(path: String, choose_app: bool) -> Result<(), String> {
    let pb = PathBuf::from(&path);
    if !pb.exists() {
        return Err(format!("文件不存在：{path}"));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if choose_app {
            std::process::Command::new("rundll32.exe")
                .arg("shell32.dll,OpenAs_RunDLL")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("调起系统「打开方式」失败：{e}"))?;
        } else {
            std::process::Command::new("cmd")
                .args(["/C", "start", "", &path])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("调用默认应用打开失败：{e}"))?;
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = choose_app;
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        std::process::Command::new(opener)
            .arg(&path)
            .spawn()
            .map_err(|e| format!("外部打开失败：{e}"))?;
        Ok(())
    }
}

#[tauri::command]
fn cmd_apply_in_place(
    paths: Vec<String>,
    mode: ScanMode,
    options: FormatOptions,
) -> Result<BatchResult, String> {
    let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    apply_format_in_place(&pbs, mode, &options)
}

#[tauri::command]
fn cmd_build_compendium(
    ordered_paths: Vec<String>,
    mode: ScanMode,
    format_options: FormatOptions,
    merge_options: MergeOptions,
    output_path: String,
) -> Result<BuildResult, String> {
    let pbs: Vec<PathBuf> = ordered_paths.into_iter().map(PathBuf::from).collect();
    build_compendium_from_paths(
        &pbs,
        mode,
        &format_options,
        &merge_options,
        &PathBuf::from(output_path),
    )
}

#[tauri::command]
fn cmd_preview_compendium_page(
    chapters: Vec<PreviewChapterInput>,
    merge_options: MergeOptions,
    page: usize,
    page_size: usize,
) -> CompendiumPreviewPage {
    preview_compendium_page(&chapters, &merge_options, page, page_size)
}

#[tauri::command]
fn cmd_preview_rename(
    paths: Vec<String>,
    mode: ScanMode,
    options: FormatOptions,
    sync_filename: bool,
) -> Vec<RenamePlanItem> {
    let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    preview_batch_rename(&pbs, mode, &options, sync_filename)
}

#[tauri::command]
fn cmd_apply_rename(
    paths: Vec<String>,
    mode: ScanMode,
    options: FormatOptions,
    sync_filename: bool,
) -> Result<BatchResult, String> {
    let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    apply_batch_rename(&pbs, mode, &options, sync_filename)
}

#[tauri::command]
async fn cmd_preview_split(
    source_path: String,
    custom_regex: Option<String>,
) -> Result<SplitPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_split_file(&PathBuf::from(source_path), custom_regex.as_deref())
    })
    .await
    .map_err(|e| format!("后台拆章预览异常：{e}"))?
}

#[tauri::command]
async fn cmd_preview_split_chapter(
    source_path: String,
    start_line: usize,
    end_line: usize,
    page: usize,
    page_size: usize,
) -> Result<SplitChapterContentPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_split_chapter(
            &PathBuf::from(source_path),
            start_line,
            end_line,
            page,
            page_size,
        )
    })
    .await
    .map_err(|e| format!("后台读取章节异常：{e}"))?
}

#[tauri::command]
fn cmd_execute_split(
    source_path: String,
    output_dir: String,
    custom_regex: Option<String>,
    options: FormatOptions,
) -> Result<SplitResult, String> {
    execute_split_file(
        &PathBuf::from(source_path),
        &PathBuf::from(output_dir),
        custom_regex.as_deref(),
        &options,
    )
}

#[tauri::command]
fn cmd_preview_replace(
    paths: Vec<String>,
    query: ReplaceQuery,
) -> Result<ReplacePreview, String> {
    let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    preview_batch_replace(&pbs, &query)
}

#[tauri::command]
fn cmd_execute_replace(
    paths: Vec<String>,
    query: ReplaceQuery,
) -> Result<BatchResult, String> {
    let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    execute_batch_replace(&pbs, &query)
}

#[tauri::command]
async fn cmd_preview_convert(
    paths: Vec<String>,
    options: ConvertOptions,
) -> Result<ConvertPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        preview_batch_convert(&pbs, &options)
    })
    .await
    .map_err(|e| format!("后台简繁转换预览异常：{e}"))?
}

#[tauri::command]
async fn cmd_preview_convert_file_page(
    path: String,
    options: ConvertOptions,
    page: usize,
    page_size: usize,
) -> Result<ConvertFilePage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_convert_file_page(&PathBuf::from(path), &options, page, page_size)
    })
    .await
    .map_err(|e| format!("后台读取简繁转换分页异常：{e}"))?
}

#[tauri::command]
async fn cmd_execute_convert(
    paths: Vec<String>,
    options: ConvertOptions,
    output_dir: Option<String>,
) -> Result<BatchResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pbs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let out = output_dir.map(PathBuf::from);
        execute_batch_convert(&pbs, &options, out.as_deref())
    })
    .await
    .map_err(|e| format!("后台简繁转换执行异常：{e}"))?
}

#[tauri::command]
async fn cmd_preview_cleanup_single_file(
    source_path: String,
    options: CleanupOptions,
) -> Result<CleanupPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_cleanup_single_file(&PathBuf::from(source_path), &options)
    })
    .await
    .map_err(|e| format!("后台广告扫描异常：{e}"))?
}

#[tauri::command]
async fn cmd_execute_cleanup_single_file(
    source_path: String,
    output_path: String,
    line_nos: Vec<usize>,
    inline_strips: Vec<CleanupInlineStrip>,
    max_consecutive_blank_lines: Option<usize>,
) -> Result<BatchResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        execute_cleanup_single_file(
            &PathBuf::from(source_path),
            &PathBuf::from(output_path),
            &line_nos,
            &inline_strips,
            max_consecutive_blank_lines,
        )
    })
    .await
    .map_err(|e| format!("后台广告清理异常：{e}"))?
}

#[tauri::command]
async fn cmd_preview_cleanup_context(
    source_path: String,
    line_no: usize,
    radius: usize,
) -> Result<CleanupContextPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preview_cleanup_context(&PathBuf::from(source_path), line_no, radius)
    })
    .await
    .map_err(|e| format!("后台读取上下文异常：{e}"))?
}

#[tauri::command]
fn cmd_clear_cleanup_cache() {
    clear_cleanup_cache();
}

fn probe_dir_writable(dir: &std::path::Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".novelforge_probe_{}", std::process::id()));
    if std::fs::write(&probe, b"ok").is_ok() {
        let _ = std::fs::remove_file(&probe);
        true
    } else {
        false
    }
}

fn has_portable_marker(dir: &std::path::Path) -> bool {
    dir.join("portable").is_file()
        || dir.join("portable.flag").is_file()
        || dir.join("portable.txt").is_file()
}

fn env_dir(var: &str) -> Option<PathBuf> {
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn system_config_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        env_dir("APPDATA")
            .or_else(|| env_dir("LOCALAPPDATA"))
            .map(|p| p.join("NovelForge"))
    }
    #[cfg(target_os = "macos")]
    {
        env_dir("HOME").map(|p| p.join("Library/Application Support/NovelForge"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        env_dir("XDG_CONFIG_HOME")
            .or_else(|| env_dir("HOME").map(|p| p.join(".config")))
            .map(|p| p.join("NovelForge"))
    }
}

fn system_local_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        env_dir("LOCALAPPDATA")
            .or_else(|| env_dir("APPDATA"))
            .map(|p| p.join("NovelForge"))
    }
    #[cfg(target_os = "macos")]
    {
        env_dir("HOME").map(|p| p.join("Library/Caches/NovelForge"))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        env_dir("XDG_DATA_HOME")
            .or_else(|| env_dir("HOME").map(|p| p.join(".local/share")))
            .map(|p| p.join("NovelForge"))
    }
}

fn config_dir_path() -> PathBuf {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));

    if let Some(ref dir) = exe_dir {
        if (has_portable_marker(dir)
            || dir.join("novelforge_presets.json").is_file()
            || dir.join("novelforge_state.json").is_file())
            && probe_dir_writable(dir)
        {
            return dir.clone();
        }
    }

    let candidates = [system_config_dir(), system_local_data_dir(), exe_dir];
    for dir in candidates.into_iter().flatten() {
        if probe_dir_writable(&dir) {
            return dir;
        }
    }

    let fallback = std::env::temp_dir().join("NovelForge");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

fn presets_file_path() -> PathBuf {
    config_dir_path().join("novelforge_presets.json")
}

fn app_state_file_path() -> PathBuf {
    config_dir_path().join("novelforge_state.json")
}

fn default_preset_store(path: &std::path::Path) -> PresetStore {
    let webnovel_std = FormatPresetItem {
        id: "webnovel_cn".to_string(),
        name: "网文标准".to_string(),
        description: "2全角空格 · 段间空行 · “”‘’中文弯引号 · 规范省略号/破折号 · UTF-8 CRLF".to_string(),
        builtin: true,
        options: FormatOptions::default(),
    };

    let relaxed_cn = FormatPresetItem {
        id: "webnovel_relaxed".to_string(),
        name: "中文宽松标准".to_string(),
        description: "按网文标准宽松化 · 保留原缩进与空行 · “”‘’中文弯引号 · 仅清理隐藏字符".to_string(),
        builtin: true,
        options: FormatOptions {
            indent: IndentStyle::Keep,
            paragraph_gap: ParagraphGap::Keep,
            quote_style: QuoteStyle::Curly,
            allow_multiline_dialogue: true,
            normalize_ellipsis: false,
            normalize_dash: false,
            strip_zero_width: true,
            line_ending: LineEnding::Crlf,
            encoding: OutputEncoding::Utf8,
            heading_policy: novelforge_core::models::HeadingPolicy::Keep,
            blank_line_after_heading: false,
            trailing_blank_line: false,
            insert_missing_heading: false,
            heading_separator: None,
            pad_chapter_digits: 0,
        },
    };

    let compact = FormatPresetItem {
        id: "compact_reader".to_string(),
        name: "紧凑阅读版".to_string(),
        description: "2全角空格 · 段间不空行 · “”‘’中文弯引号 · UTF-8 LF".to_string(),
        builtin: true,
        options: FormatOptions {
            indent: IndentStyle::TwoFullWidth,
            paragraph_gap: ParagraphGap::Compact,
            quote_style: QuoteStyle::Curly,
            allow_multiline_dialogue: true,
            normalize_ellipsis: false,
            normalize_dash: false,
            strip_zero_width: true,
            line_ending: LineEnding::Lf,
            encoding: OutputEncoding::Utf8,
            heading_policy: novelforge_core::models::HeadingPolicy::Keep,
            blank_line_after_heading: false,
            trailing_blank_line: false,
            insert_missing_heading: false,
            heading_separator: None,
            pad_chapter_digits: 0,
        },
    };

    PresetStore {
        active_id: "webnovel_cn".to_string(),
        presets: vec![webnovel_std, relaxed_cn, compact],
        file_path: path.to_string_lossy().to_string(),
    }
}

fn write_preset_store(path: &std::path::Path, store: &PresetStore) -> Result<(), String> {
    let json = serde_json::to_string_pretty(store)
        .map_err(|e| format!("序列化预设配置失败：{e}"))?;
    atomic_write_bytes(path, json.as_bytes())
}

#[tauri::command]
fn cmd_load_presets() -> Result<PresetStore, String> {
    let path = presets_file_path();
    if path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(mut parsed) = serde_json::from_str::<PresetStore>(&raw) {
                if !parsed.presets.is_empty() {
                    if !parsed.presets.iter().any(|p| p.id == parsed.active_id) {
                        parsed.active_id = parsed.presets[0].id.clone();
                    }
                    parsed.file_path = path.to_string_lossy().to_string();
                    return Ok(parsed);
                }
            }
        }
    }
    let store = default_preset_store(&path);
    let _ = write_preset_store(&path, &store);
    Ok(store)
}

#[tauri::command]
fn cmd_save_presets(mut store: PresetStore) -> Result<PresetStore, String> {
    if store.presets.is_empty() {
        return Err("至少需要保留一个格式预设".to_string());
    }
    if !store.presets.iter().any(|p| p.id == store.active_id) {
        store.active_id = store.presets[0].id.clone();
    }
    let path = presets_file_path();
    store.file_path = path.to_string_lossy().to_string();
    write_preset_store(&path, &store)?;
    Ok(store)
}

#[tauri::command]
fn cmd_reset_presets() -> Result<PresetStore, String> {
    let path = presets_file_path();
    let store = default_preset_store(&path);
    write_preset_store(&path, &store)?;
    Ok(store)
}

const MAX_RECENT_SOURCES: usize = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RecentSourceKind {
    Dir,
    Files,
}

fn default_true() -> bool {
    true
}

fn default_state_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RecentSourceItem {
    kind: RecentSourceKind,
    title: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    chapter_count: Option<usize>,
    #[serde(default)]
    total_chars: Option<usize>,
    #[serde(default)]
    opened_at: u64,
    #[serde(default = "default_true")]
    exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AppStateStore {
    #[serde(default = "default_state_version")]
    version: u32,
    #[serde(default)]
    recent_sources: Vec<RecentSourceItem>,
    #[serde(default)]
    file_path: String,
}

impl Default for AppStateStore {
    fn default() -> Self {
        Self {
            version: default_state_version(),
            recent_sources: Vec::new(),
            file_path: String::new(),
        }
    }
}

fn recent_source_key(item: &RecentSourceItem) -> Option<String> {
    match item.kind {
        RecentSourceKind::Dir => {
            let raw = item.path.as_deref()?.trim();
            if raw.is_empty() {
                return None;
            }
            let normalized = raw.trim_end_matches(['\\', '/']).to_lowercase();
            if normalized.is_empty() {
                Some(format!("dir:{}", raw.to_lowercase()))
            } else {
                Some(format!("dir:{normalized}"))
            }
        }
        RecentSourceKind::Files => {
            let mut norm: Vec<String> = item
                .files
                .iter()
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            if norm.is_empty() {
                return None;
            }
            norm.sort();
            norm.dedup();
            Some(format!("files:{}", norm.join("\n")))
        }
    }
}

fn check_recent_source_exists(item: &RecentSourceItem) -> bool {
    match item.kind {
        RecentSourceKind::Dir => item
            .path
            .as_deref()
            .map(|p| Path::new(p).is_dir())
            .unwrap_or(false),
        RecentSourceKind::Files => {
            !item.files.is_empty() && item.files.iter().all(|f| Path::new(f).is_file())
        }
    }
}

fn sanitize_app_state(mut store: AppStateStore, file_path: &Path) -> AppStateStore {
    store.recent_sources.sort_by(|a, b| b.opened_at.cmp(&a.opened_at));
    let mut seen = HashSet::new();
    let mut cleaned = Vec::new();
    for mut item in store.recent_sources {
        let Some(key) = recent_source_key(&item) else {
            continue;
        };
        if !seen.insert(key) {
            continue;
        }
        item.exists = check_recent_source_exists(&item);
        cleaned.push(item);
        if cleaned.len() >= MAX_RECENT_SOURCES {
            break;
        }
    }
    AppStateStore {
        version: if store.version == 0 {
            default_state_version()
        } else {
            store.version
        },
        recent_sources: cleaned,
        file_path: file_path.to_string_lossy().to_string(),
    }
}

fn write_app_state_store(path: &Path, store: &AppStateStore) -> Result<(), String> {
    let json = serde_json::to_string_pretty(store)
        .map_err(|e| format!("序列化应用状态失败：{e}"))?;
    atomic_write_bytes(path, json.as_bytes())
}

#[tauri::command]
fn cmd_load_app_state() -> Result<AppStateStore, String> {
    let path = app_state_file_path();
    if path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<AppStateStore>(&raw) {
                return Ok(sanitize_app_state(parsed, &path));
            }
        }
    }
    Ok(sanitize_app_state(AppStateStore::default(), &path))
}

#[tauri::command]
fn cmd_save_app_state(store: AppStateStore) -> Result<AppStateStore, String> {
    let path = app_state_file_path();
    let sanitized = sanitize_app_state(store, &path);
    write_app_state_store(&path, &sanitized)?;
    Ok(sanitized)
}

fn pick_writable_webview_dir() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if has_portable_marker(exe_dir) {
                let portable_wv = exe_dir.join("NovelForge_Data").join("WebView2");
                if probe_dir_writable(&portable_wv) {
                    return portable_wv;
                }
            }
        }
    }

    let candidates = [
        system_local_data_dir().map(|p| p.join("WebView2")),
        system_config_dir().map(|p| p.join("WebView2")),
        Some(std::env::temp_dir().join("NovelForge_WebView2")),
    ];
    for cand in candidates.into_iter().flatten() {
        if probe_dir_writable(&cand) {
            return cand;
        }
    }
    std::env::temp_dir().join("NovelForge_WebView2")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let wv_dir = pick_writable_webview_dir();
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &wv_dir);

    let res = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let _win = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("NovelForge · 小说工坊")
            .inner_size(1340.0, 880.0)
            .min_inner_size(1020.0, 720.0)
            .resizable(true)
            .data_directory(wv_dir.clone())
            .build()?;
            Ok(())
        })
        .on_window_event(|_window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                clear_cleanup_cache();
                clear_convert_preview_cache();
                clear_diff_preview_cache();
            }
        })
        .invoke_handler(tauri::generate_handler![
            cmd_scan_directory,
            cmd_scan_files,
            cmd_default_output_path,
            cmd_preview_diff,
            cmd_preview_diff_page,
            cmd_read_file_text,
            cmd_read_file_window,
            cmd_save_file_text,
            cmd_save_file_window,
            cmd_open_file_with,
            cmd_apply_in_place,
            cmd_build_compendium,
            cmd_preview_compendium_page,
            cmd_preview_rename,
            cmd_apply_rename,
            cmd_preview_split,
            cmd_preview_split_chapter,
            cmd_execute_split,
            cmd_preview_replace,
            cmd_execute_replace,
            cmd_preview_convert,
            cmd_preview_convert_file_page,
            cmd_execute_convert,
            cmd_preview_cleanup_single_file,
            cmd_execute_cleanup_single_file,
            cmd_preview_cleanup_context,
            cmd_clear_cleanup_cache,
            cmd_load_presets,
            cmd_save_presets,
            cmd_reset_presets,
            cmd_load_app_state,
            cmd_save_app_state,
        ])
        .build(tauri::generate_context!());

    match res {
        Ok(app) => {
            app.run(|_app_handle, event| {
                if matches!(
                    event,
                    tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
                ) {
                    clear_cleanup_cache();
                }
            });
        }
        Err(err) => {
            let log_path = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.join("startup_error.log")))
                .unwrap_or_else(|| std::env::temp_dir().join("novelforge_startup_error.log"));
            let _ = std::fs::write(&log_path, format!("NovelForge startup error: {err:?}\n"));
            eprintln!("NovelForge startup error: {err:?}");
            std::process::exit(1);
        }
    }
}
