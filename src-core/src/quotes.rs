use crate::models::{Issue, QuoteStyle};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum QuoteKind {
    CornerOuter, // 「」
    CornerInner, // 『』
    CurlyOuter,  // “”
    CurlyInner,  // ‘’
    Straight,    // ""
}

impl QuoteKind {
    fn label(self) -> &'static str {
        match self {
            QuoteKind::CornerOuter => "「」角引号",
            QuoteKind::CornerInner => "『』嵌套角引号",
            QuoteKind::CurlyOuter => "“”弯引号",
            QuoteKind::CurlyInner => "‘’弯单引号",
            QuoteKind::Straight => "\"\"英文双引号",
        }
    }

    fn is_outer_kind(self) -> bool {
        matches!(
            self,
            QuoteKind::CornerOuter | QuoteKind::CurlyOuter | QuoteKind::Straight
        )
    }
}

fn target_char(style: QuoteStyle, is_inner: bool, is_open: bool) -> char {
    match (style, is_inner, is_open) {
        (QuoteStyle::Corner, false, true) => '「',
        (QuoteStyle::Corner, false, false) => '」',
        (QuoteStyle::Corner, true, true) => '『',
        (QuoteStyle::Corner, true, false) => '』',
        (QuoteStyle::Curly, false, true) => '“',
        (QuoteStyle::Curly, false, false) => '”',
        (QuoteStyle::Curly, true, true) => '‘',
        (QuoteStyle::Curly, true, false) => '’',
        (QuoteStyle::Straight, false, _) => '"',
        (QuoteStyle::Straight, true, _) => '\'',
        (QuoteStyle::Keep, _, _) => unreachable!(),
    }
}

fn target_label(style: QuoteStyle) -> &'static str {
    match style {
        QuoteStyle::Corner => "「」角引号",
        QuoteStyle::Curly => "“”弯引号",
        QuoteStyle::Straight => "\"\"英文双引号",
        QuoteStyle::Keep => "保持原样",
    }
}

/// 判断弯右单引号 `’` 是否可能是英文撇号（如 don’t / it’s / dogs’）。
fn is_english_apostrophe(chars: &[char], idx: usize) -> bool {
    let prev_ascii = idx > 0 && chars[idx - 1].is_ascii_alphabetic();
    let next_ascii = idx + 1 < chars.len() && chars[idx + 1].is_ascii_alphabetic();
    prev_ascii && next_ascii
}

fn contains_quote(line: &str) -> bool {
    line.chars()
        .any(|c| matches!(c, '「' | '」' | '『' | '』' | '“' | '”' | '‘' | '’' | '"'))
}

fn next_paragraph_starts_outer_open(lines: &[(usize, String)], vec_idx: usize) -> bool {
    for (_, next_line) in &lines[vec_idx + 1..] {
        if let Some(first_non_ws) = next_line.chars().find(|c| !c.is_whitespace()) {
            return matches!(first_non_ws, '「' | '“' | '"');
        }
    }
    false
}

/// 对带真实行号的段落列表执行逐段独立的引号配对校验与转换。
///
/// 核心设计：
/// 1. 仅在 `target != QuoteStyle::Keep` 时执行校验与转换；
/// 2. 逐段独立建栈，单段漏引号/多引号不会污染后续段落或导致“越改越多”；
/// 3. 支持中文小说“跨段长对话续说”1 行前瞻（本段仅剩 1 个未闭合外层引号且下一段以左引号开头时放行）；
/// 4. 完整支持内层弯单引号 `‘’` 与 `『』` / `''` 的双向转换，同时保护英文撇号；
/// 5. 遇到未配对段落时仅跳过该段转换并保留原文，汇总为 1 条非阻塞 warning，不影响其余段落正常格式化。
pub fn normalize_quotes_lines(
    lines: &[(usize, String)],
    target: QuoteStyle,
    allow_multiline_dialogue: bool,
) -> (Vec<String>, Vec<Issue>) {
    if target == QuoteStyle::Keep {
        let original: Vec<String> = lines.iter().map(|(_, s)| s.clone()).collect();
        return (original, Vec::new());
    }

    struct QuoteRecord {
        char_idx: usize,
        old_ch: char,
        kind: QuoteKind,
        is_open: bool,
        depth: usize,
    }

    let mut out_lines: Vec<String> = Vec::with_capacity(lines.len());
    let mut changed_by_kind: HashMap<QuoteKind, usize> = HashMap::new();
    let mut total_changed = 0usize;
    let mut unbalanced_lines: Vec<usize> = Vec::new();

    let mut stack: Vec<QuoteKind> = Vec::new();
    let mut records: Vec<QuoteRecord> = Vec::new();

    for (vec_idx, (real_line_no, line)) in lines.iter().enumerate() {
        if !contains_quote(line) {
            out_lines.push(line.clone());
            continue;
        }

        let mut chars: Vec<char> = line.chars().collect();
        stack.clear();
        records.clear();
        let mut para_unbalanced = false;

        for (char_idx, &ch) in chars.iter().enumerate() {
            match ch {
                '「' | '『' | '“' | '‘' => {
                    let kind = match ch {
                        '「' => QuoteKind::CornerOuter,
                        '『' => QuoteKind::CornerInner,
                        '“' => QuoteKind::CurlyOuter,
                        '‘' => QuoteKind::CurlyInner,
                        _ => unreachable!(),
                    };
                    let depth = stack.len();
                    stack.push(kind);
                    records.push(QuoteRecord {
                        char_idx,
                        old_ch: ch,
                        kind,
                        is_open: true,
                        depth,
                    });
                }
                '」' | '』' | '”' | '’' => {
                    if ch == '’' && is_english_apostrophe(&chars, char_idx) {
                        continue;
                    }
                    let kind = match ch {
                        '」' => QuoteKind::CornerOuter,
                        '』' => QuoteKind::CornerInner,
                        '”' => QuoteKind::CurlyOuter,
                        '’' => QuoteKind::CurlyInner,
                        _ => unreachable!(),
                    };
                    if stack.last() == Some(&kind) {
                        stack.pop();
                        records.push(QuoteRecord {
                            char_idx,
                            old_ch: ch,
                            kind,
                            is_open: false,
                            depth: stack.len(),
                        });
                    } else {
                        para_unbalanced = true;
                        break;
                    }
                }
                '"' => {
                    if stack.last() == Some(&QuoteKind::Straight) {
                        stack.pop();
                        records.push(QuoteRecord {
                            char_idx,
                            old_ch: ch,
                            kind: QuoteKind::Straight,
                            is_open: false,
                            depth: stack.len(),
                        });
                    } else {
                        let depth = stack.len();
                        stack.push(QuoteKind::Straight);
                        records.push(QuoteRecord {
                            char_idx,
                            old_ch: ch,
                            kind: QuoteKind::Straight,
                            is_open: true,
                            depth,
                        });
                    }
                }
                _ => {}
            }
        }

        if !para_unbalanced && !stack.is_empty() {
            let is_valid_multiline_continuation = allow_multiline_dialogue
                && stack.len() == 1
                && stack[0].is_outer_kind()
                && next_paragraph_starts_outer_open(lines, vec_idx);
            if !is_valid_multiline_continuation {
                para_unbalanced = true;
            }
        }

        if para_unbalanced {
            unbalanced_lines.push(*real_line_no);
            out_lines.push(line.clone());
            continue;
        }

        let mut line_changed = false;
        for rec in &records {
            let is_inner = rec.depth > 0;
            let new_ch = target_char(target, is_inner, rec.is_open);
            if new_ch != rec.old_ch {
                chars[rec.char_idx] = new_ch;
                line_changed = true;
                total_changed += 1;
                *changed_by_kind.entry(rec.kind).or_insert(0) += 1;
            }
        }

        if line_changed {
            out_lines.push(chars.into_iter().collect());
        } else {
            out_lines.push(line.clone());
        }
    }

    let mut issues = Vec::new();

    if total_changed > 0 {
        let order = [
            QuoteKind::CurlyOuter,
            QuoteKind::CurlyInner,
            QuoteKind::Straight,
            QuoteKind::CornerOuter,
            QuoteKind::CornerInner,
        ];
        let mut parts = Vec::new();
        for kind in order {
            if let Some(&cnt) = changed_by_kind.get(&kind) {
                parts.push(format!("{} {} 处", kind.label(), cnt));
            }
        }
        let msg = format!(
            "引号可自动统一：检测到 {}，将转换为 {}（仅替换引号字符，不改文字）",
            parts.join("、"),
            target_label(target)
        );
        issues.push(Issue::warning("quotes_auto", msg, None));
    }

    if !unbalanced_lines.is_empty() {
        let sample: Vec<String> = unbalanced_lines
            .iter()
            .take(5)
            .map(|ln| format!("第{}行", ln))
            .collect();
        let suffix = if unbalanced_lines.len() > 5 {
            " 等"
        } else {
            ""
        };
        let msg = format!(
            "检测到 {} 处段落引号未配对（如：{}{}），已自动跳过这些段落的引号转换并保留原文",
            unbalanced_lines.len(),
            sample.join("、"),
            suffix,
        );
        let first_line = unbalanced_lines[0];
        issues.push(
            Issue::warning("unbalanced_quotes", msg, Some(first_line))
                .with_related_lines(unbalanced_lines),
        );
    }

    (out_lines, issues)
}
