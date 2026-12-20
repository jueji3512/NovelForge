use clap::{Parser, Subcommand};
use novelforge_core::merger::{build_compendium_from_paths, default_output_path};
use novelforge_core::models::{
    FormatOptions, IndentStyle, MergeOptions, ParagraphGap, QuoteStyle, ScanMode,
};
use novelforge_core::parser::scan_directory;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "novelforge", about = "NovelForge 小说章节检测、批量格式化与合订本命令行工具")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// 检测目录内所有章节
    Check {
        dir: PathBuf,
        #[arg(long, default_value = "relaxed")]
        mode: String,
    },
    /// 生成 TXT 合订本
    Build {
        dir: PathBuf,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long, default_value = "corner")]
        quote: String,
        #[arg(long)]
        compact: bool,
        #[arg(long)]
        fullwidth_indent: bool,
        #[arg(long)]
        toc: bool,
    },
}

fn main() {
    let cli = Cli::parse();
    match cli.command {
        Commands::Check { dir, mode } => {
            let scan_mode = if mode == "strict" {
                ScanMode::Strict
            } else {
                ScanMode::Auto
            };
            let res = scan_directory(&dir, scan_mode, &FormatOptions::default(), None);
            println!(
                "扫描完成（{} ms）：共 {} 章，可合并 {}，阻断 {}，总字数 {}（纯汉字 {}）",
                res.elapsed_ms,
                res.total_chapters,
                res.mergeable_count,
                res.blocked_count,
                res.total_chars_with_punct,
                res.total_pure_han
            );
            for r in &res.reports {
                let tag = if !r.mergeable {
                    "✘"
                } else if r.warning_count > 0 {
                    "⚠"
                } else {
                    "✓"
                };
                println!(
                    "  [{}] {} | {} 段 | {} 字",
                    tag, r.file_name, r.paragraph_count, r.counts.with_punct
                );
                for issue in &r.issues {
                    if issue.level != novelforge_core::models::IssueLevel::Info {
                        println!("      - {}", issue.message);
                    }
                }
            }
            if !res.audit.missing_chapters.is_empty() {
                println!("提示：疑似缺章 {:?}", res.audit.missing_chapters);
            }
        }
        Commands::Build {
            dir,
            output,
            quote,
            compact,
            fullwidth_indent,
            toc,
        } => {
            let mut opts = FormatOptions::default();
            opts.quote_style = match quote.as_str() {
                "curly" => QuoteStyle::Curly,
                "straight" => QuoteStyle::Straight,
                "keep" => QuoteStyle::Keep,
                _ => QuoteStyle::Corner,
            };
            if compact {
                opts.paragraph_gap = ParagraphGap::Compact;
            }
            if fullwidth_indent {
                opts.indent = IndentStyle::TwoFullWidth;
            }
            let out = output.unwrap_or_else(|| default_output_path(&dir));
            let scan = scan_directory(&dir, ScanMode::Auto, &opts, Some(&out));
            let paths: Vec<PathBuf> = scan.reports.into_iter().map(|r| r.path).collect();
            let merge_opts = MergeOptions {
                include_toc: toc,
                ..Default::default()
            };
            match build_compendium_from_paths(&paths, ScanMode::Auto, &opts, &merge_opts, &out) {
                Ok(res) => {
                    println!(
                        "合订本生成成功：{}\n共 {} 章，正文 {} 字（纯汉字 {} 字），大小 {} 字节",
                        res.output_path.display(),
                        res.chapter_count,
                        res.chars_with_punct,
                        res.pure_han,
                        res.byte_size
                    );
                }
                Err(e) => {
                    eprintln!("生成失败：{e}");
                    std::process::exit(1);
                }
            }
        }
    }
}
