pub mod cleanup;
pub mod convert;
pub mod encoding;
pub mod formatter;
pub mod merger;
pub mod models;
pub mod parser;
pub mod quotes;
pub mod replace;
pub mod safety;
pub mod splitter;

use crate::encoding::{decode_bytes, encode_text};
use crate::models::{FileTextWindow, OutputEncoding};
use crate::safety::atomic_write_bytes;
use std::fs;
use std::path::Path;

/// 超过 1 MB 的单文件自动启用窗口切片编辑模式，避免 WebView textarea 卡死或爆内存
pub const LARGE_FILE_WINDOW_BYTES: u64 = 1024 * 1024;
pub const DEFAULT_WINDOW_RADIUS: usize = 200;

/// 读取指定文件的纯文本内容（供内置单行快速修复编辑器使用）
pub fn read_file_text(path: &Path) -> Result<(String, String), String> {
    let raw = fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    Ok((decoded.text, decoded.encoding_name))
}

/// 读取文件文本或大文件窗口切片（普通文件 <= 1 MB 返回全文；大文件仅加载目标行前后各 radius 行）
pub fn read_file_window(
    path: &Path,
    center_line: Option<usize>,
    radius: Option<usize>,
) -> Result<FileTextWindow, String> {
    let total_bytes = fs::metadata(path)
        .map_err(|e| format!("读取文件信息失败：{e}"))?
        .len();
    let raw = fs::read(path).map_err(|e| format!("读取文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    drop(raw);

    let normalized = decoded.text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let total_lines = lines.len().max(1);

    if total_bytes <= LARGE_FILE_WINDOW_BYTES {
        return Ok(FileTextWindow {
            text: normalized,
            encoding_name: decoded.encoding_name,
            total_lines,
            total_bytes,
            start_line: 1,
            end_line: total_lines,
            windowed: false,
        });
    }

    let r = radius.unwrap_or(DEFAULT_WINDOW_RADIUS).clamp(50, 500);
    let center = center_line.unwrap_or(1).clamp(1, total_lines);
    let start_idx = center.saturating_sub(1).saturating_sub(r);
    let end_idx = (center.saturating_sub(1) + r).min(total_lines.saturating_sub(1));
    let slice_text = lines[start_idx..=end_idx].join("\n");

    Ok(FileTextWindow {
        text: slice_text,
        encoding_name: decoded.encoding_name,
        total_lines,
        total_bytes,
        start_line: start_idx + 1,
        end_line: end_idx + 1,
        windowed: true,
    })
}

/// 保存单章快速修复后的文本（保持原编码并原子写入）
pub fn save_file_text(path: &Path, new_text: &str, encoding_name: &str) -> Result<(), String> {
    let enc = match encoding_name {
        "UTF-8 BOM" => OutputEncoding::Utf8Bom,
        "GB18030/GBK" => OutputEncoding::Gb18030,
        _ => OutputEncoding::Utf8,
    };
    let bytes = encode_text(new_text, enc);
    atomic_write_bytes(path, &bytes)
}

/// 保存大文件窗口切片修改：仅原地替换 [start_line..=end_line] 行段并保留原换行符与编码
pub fn save_file_window(
    path: &Path,
    start_line: usize,
    end_line: usize,
    replacement: &str,
    encoding_name: &str,
) -> Result<(), String> {
    let raw = fs::read(path).map_err(|e| format!("读取原文件失败：{e}"))?;
    let decoded = decode_bytes(&raw).map_err(|e| e.to_string())?;
    drop(raw);

    let eol = if decoded.text.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let normalized = decoded.text.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<&str> = normalized.split('\n').collect();
    let total = lines.len();
    if start_line == 0 || start_line > end_line || start_line > total {
        return Err(format!("无效的行范围：{start_line}..={end_line}（共 {total} 行）"));
    }
    let s_idx = start_line - 1;
    let e_idx = end_line.min(total) - 1;

    let rep_norm = replacement.replace("\r\n", "\n").replace('\r', "\n");
    let rep_lines: Vec<&str> = rep_norm.split('\n').collect();
    lines.splice(s_idx..=e_idx, rep_lines);
    let merged = lines.join(eol);

    save_file_text(path, &merged, encoding_name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::*;
    use tempfile::TempDir;

    fn make_test_tempdir() -> TempDir {
        let base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("target")
            .join("test_tmp");
        std::fs::create_dir_all(&base).unwrap();
        TempDir::new_in(&base).unwrap()
    }

    #[test]
    fn test_quotes_inner_curly_and_apostrophe() {
        let lines = vec![
            (1, "第1章·测试".to_string()),
            (3, "    “他说：‘I don’t know.’然后笑了。”".to_string()),
        ];
        let (out, issues) = quotes::normalize_quotes_lines(&lines, QuoteStyle::Corner, true);
        assert!(issues.iter().all(|i| i.level != IssueLevel::Error));
        assert_eq!(out[1], "    「他说：『I don’t know.』然后笑了。」");
    }

    #[test]
    fn test_multiline_dialogue_tolerance() {
        let lines = vec![
            (1, "第1章·长对话".to_string()),
            (3, "    “第一段话还没说完。".to_string()),
            (5, "    “第二段继续说，这里才闭合。”".to_string()),
        ];
        let (out, issues) = quotes::normalize_quotes_lines(&lines, QuoteStyle::Corner, true);
        assert!(issues.iter().all(|i| i.level != IssueLevel::Error));
        assert_eq!(out[1], "    「第一段话还没说完。");
        assert_eq!(out[2], "    「第二段继续说，这里才闭合。」");
    }

    #[test]
    fn test_unbalanced_paragraph_isolated_and_non_blocking() {
        let lines = vec![
            (1, "第1章·容错".to_string()),
            (3, "    “这一段忘了闭合。".to_string()),
            (5, "    旁白段落。".to_string()),
            (7, "    “下一段正常对话。”".to_string()),
            (9, "    孤立的右引号”在这里。".to_string()),
        ];
        let (out, issues) = quotes::normalize_quotes_lines(&lines, QuoteStyle::Corner, true);
        assert!(issues.iter().all(|i| i.level != IssueLevel::Error));
        assert_eq!(out[1], "    “这一段忘了闭合。");
        assert_eq!(out[3], "    「下一段正常对话。」");
        assert_eq!(out[4], "    孤立的右引号”在这里。");
        let warn = issues.iter().find(|i| i.code == "unbalanced_quotes").unwrap();
        assert_eq!(warn.level, IssueLevel::Warning);
        assert_eq!(warn.line, Some(3));
    }

    #[test]
    fn test_quotes_keep_skips_validation() {
        let lines = vec![(3, "    “未闭合引号".to_string())];
        let (out, issues) = quotes::normalize_quotes_lines(&lines, QuoteStyle::Keep, true);
        assert!(issues.is_empty());
        assert_eq!(out[0], "    “未闭合引号");
    }

    #[test]
    fn test_chapter_number_not_fooled_by_subtitle() {
        assert_eq!(parser::parse_chapter_number("番外：回到第一章", "番外.txt"), None);
        assert_eq!(parser::parse_chapter_number("第十二章 拂晓", "第十二章.txt"), Some(12));
        assert_eq!(parser::parse_chapter_number("第一百零五章·归途", "x.txt"), Some(105));
        assert_eq!(parser::parse_chapter_number("Chapter 08 Storm", "c8.txt"), Some(8));
    }

    #[test]
    fn test_inplace_format_updates_files() {
        let tmp = make_test_tempdir();
        let ch1 = tmp.path().join("第1章·测试.txt");
        let ch2 = tmp.path().join("第2章·测试.txt");
        std::fs::write(&ch1, "第1章·测试\n“你好”\n").unwrap();
        std::fs::write(&ch2, "第2章·测试\n“世界”\n").unwrap();

        let mut opts = FormatOptions::default();
        opts.quote_style = QuoteStyle::Corner;
        let res = safety::apply_format_in_place(
            &[ch1.clone(), ch2.clone()],
            ScanMode::Auto,
            &opts,
        )
        .unwrap();
        assert_eq!(res.changed_count, 2);
        assert!(std::fs::read_to_string(&ch1).unwrap().contains("「你好」"));
        assert!(std::fs::read_to_string(&ch2).unwrap().contains("「世界」"));
    }

    #[test]
    fn test_splitter_and_replace() {
        let tmp = make_test_tempdir();
        let big = tmp.path().join("整本.txt");
        std::fs::write(
            &big,
            "序言\n\n第1章·初遇\n\n张三走进了屋子。\n\n第2章·离别\n\n张三挥手告别。\n",
        )
        .unwrap();

        let out_dir = tmp.path().join("split_out");
        let sp = splitter::execute_split_file(&big, &out_dir, None, &FormatOptions::default()).unwrap();
        assert_eq!(sp.written_count, 3);

        let q = ReplaceQuery {
            find: "张三".to_string(),
            replace_with: "李四".to_string(),
            use_regex: false,
            case_sensitive: true,
            include_heading: false,
        };
        let prev = replace::preview_batch_replace(&sp.files, &q).unwrap();
        assert_eq!(prev.total_matches, 2);
    }
}
