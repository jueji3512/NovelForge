use novelforge_core::merger::build_compendium_from_paths;
use novelforge_core::models::{
    FormatOptions, HeadingPolicy, HeadingStatus, IndentStyle, LineEnding, MergeOptions,
    ParagraphGap, QuoteStyle, ScanMode,
};
use novelforge_core::parser::{audit_book, inspect_chapter};
use novelforge_core::safety::apply_format_in_place;
use std::fs;
use std::path::PathBuf;
use tempfile::TempDir;

fn make_test_tempdir() -> TempDir {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("target")
        .join("test_tmp");
    fs::create_dir_all(&base).unwrap();
    TempDir::new_in(&base).unwrap()
}

fn write_file(dir: &TempDir, name: &str, content: &str) -> PathBuf {
    let p = dir.path().join(name);
    fs::write(&p, content).unwrap();
    p
}

fn standard_opts() -> FormatOptions {
    FormatOptions {
        indent: IndentStyle::TwoFullWidth,
        paragraph_gap: ParagraphGap::OneBlank,
        quote_style: QuoteStyle::Curly,
        heading_policy: HeadingPolicy::Keep,
        line_ending: LineEnding::Lf,
        trailing_blank_line: false,
        ..FormatOptions::default()
    }
}

#[test]
fn e2e_direct_merge_preserves_raw_body_verbatim() {
    let tmp = make_test_tempdir();

    let ch1 = write_file(
        &tmp,
        "第01章 初入江湖.txt",
        "第01章 初入江湖\n\n　　沈砚背着竹箱踏过石桥。\n",
    );
    let ch2 = write_file(
        &tmp,
        "第02章 未格式化.txt",
        "第02章 未格式化\n  \"这行故意未格式化。\"\n\n\n  第二段也保持原样。\n",
    );
    let ch3 = write_file(
        &tmp,
        "03_无章名纯正文.txt",
        "  第一行就是很长的正文，没有任何章名，以句号结尾。\n  第二段紧跟其后。\n",
    );

    let opts = standard_opts();
    let merge_opts = MergeOptions {
        book_title: Some("长安行".to_string()),
        author: Some("测试作者".to_string()),
        synopsis: None,
        include_toc: true,
        chapter_divider: Some("***".to_string()),
        auto_insert_heading: true,
        heading_after_blank_lines: 1,
        chapter_gap_blank_lines: 2,
    };

    let out_path = tmp.path().join("直接合订本.txt");
    let res = build_compendium_from_paths(&[ch1, ch2, ch3], ScanMode::Auto, &opts, &merge_opts, &out_path)
        .expect("直接合并应成功");

    assert_eq!(res.chapter_count, 3);
    let merged = fs::read_to_string(&out_path).unwrap();

    assert!(merged.contains("  \"这行故意未格式化。\"\n\n\n  第二段也保持原样。"));
    assert!(merged.contains("03_无章名纯正文\n\n  第一行就是很长的正文"));
    assert!(merged.contains("\n\n\n***\n\n\n"));
    assert!(merged.contains("《长安行》"));
    assert!(merged.contains("目录"));
}

#[test]
fn e2e_format_then_merge_full_pipeline() {
    let tmp = make_test_tempdir();

    let pro = write_file(&tmp, "序章 落雪.txt", "序章 落雪\n\n　　长安大雪。\n");
    let ch1 = write_file(
        &tmp,
        "第01章 初遇.txt",
        "第01章 初遇\n  \"你好，江湖。\"   \n\n\n  风起青萍。\n",
    );
    let ch2 = write_file(
        &tmp,
        "第02章·重逢.txt",
        "第02章·重逢\n\n　　“三年不见。”\n",
    );
    let extra = write_file(&tmp, "番外 茶单.txt", "番外 茶单\n\n　　雨前龙井。\n");

    let opts = standard_opts();
    let all_paths = vec![pro.clone(), ch1.clone(), ch2.clone(), extra.clone()];

    let r_pro = inspect_chapter(&pro, ScanMode::Auto, &opts);
    let r_ch1 = inspect_chapter(&ch1, ScanMode::Auto, &opts);
    let r_extra = inspect_chapter(&extra, ScanMode::Auto, &opts);
    assert_eq!(r_pro.heading_status, HeadingStatus::Ok);
    assert_eq!(r_extra.heading_status, HeadingStatus::Ok);
    assert!(r_ch1.would_change, "ch1 应检测到格式待整理");

    let batch = apply_format_in_place(&all_paths, ScanMode::Auto, &opts)
        .expect("批量格式化应成功");
    assert!(batch.changed_count >= 1);

    for p in &all_paths {
        let rep = inspect_chapter(p, ScanMode::Auto, &opts);
        assert!(rep.mergeable, "{} 格式化后应可合并", rep.file_name);
        assert!(!rep.would_change, "{} 格式化后二次扫描不应再变更", rep.file_name);
    }

    let merge_opts = MergeOptions {
        book_title: None,
        author: None,
        synopsis: None,
        include_toc: false,
        chapter_divider: None,
        auto_insert_heading: true,
        heading_after_blank_lines: 1,
        chapter_gap_blank_lines: 2,
    };
    let out_path = tmp.path().join("先格式化再合订.txt");
    let built = build_compendium_from_paths(&all_paths, ScanMode::Auto, &opts, &merge_opts, &out_path)
        .expect("先格式化再导出应成功");
    assert_eq!(built.chapter_count, 4);

    let merged = fs::read_to_string(&out_path).unwrap();
    assert!(merged.contains("　　“你好，江湖。”"));
    assert!(merged.contains("第02章·重逢"));
    let p_pro = merged.find("序章 落雪").unwrap();
    let p_c1 = merged.find("第01章 初遇").unwrap();
    let p_c2 = merged.find("第02章·重逢").unwrap();
    let p_ex = merged.find("番外 茶单").unwrap();
    assert!(p_pro < p_c1 && p_c1 < p_c2 && p_c2 < p_ex);
}

#[test]
fn e2e_broken_suite_detection_and_merge_guard() {
    let tmp = make_test_tempdir();

    let empty = write_file(&tmp, "01_空文件.txt", "");
    let unclosed = write_file(
        &tmp,
        "第01章 漏闭引号.txt",
        "第01章 漏闭引号\n\n  “这句话漏了右引号\n",
    );
    let dup_a = write_file(&tmp, "第02章 重复A.txt", "第02章 重复A\n\n　　正文A。\n");
    let dup_b = write_file(&tmp, "第02章 重复B.txt", "第02章 重复B\n\n　　正文B。\n");
    let stray = write_file(
        &tmp,
        "第04章 含残留章名.txt",
        "第04章 含残留章名\n\n　　前段。\n\n第05章 误粘章名\n\n　　后段。\n",
    );

    let opts = standard_opts();
    let r_empty = inspect_chapter(&empty, ScanMode::Auto, &opts);
    let r_unclosed = inspect_chapter(&unclosed, ScanMode::Auto, &opts);
    let r_dup_a = inspect_chapter(&dup_a, ScanMode::Auto, &opts);
    let r_dup_b = inspect_chapter(&dup_b, ScanMode::Auto, &opts);
    let r_stray = inspect_chapter(&stray, ScanMode::Auto, &opts);

    assert!(!r_empty.mergeable, "空文件必须阻断");
    assert!(!r_unclosed.mergeable, "漏闭引号必须阻断");
    assert!(
        r_stray.issues.iter().any(|i| i.code == "multiple_headings"),
        "正文内残留章名应触发 multiple_headings 报错"
    );

    let audit = audit_book(&[r_empty, r_unclosed, r_dup_a, r_dup_b, r_stray]);
    assert!(
        audit.duplicate_chapters.iter().any(|d| d.chapter_no == 2),
        "应检出第2章重号"
    );
    assert!(audit.missing_chapters.contains(&3), "应检出第3章缺号");

    let merge_err = build_compendium_from_paths(
        &[dup_a, dup_b],
        ScanMode::Auto,
        &opts,
        &MergeOptions::default(),
        &tmp.path().join("dup.txt"),
    );
    assert!(merge_err.is_err(), "重复章号合并应被拦截");
}
