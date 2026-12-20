use crate::models::{Issue, OutputEncoding};
use encoding_rs::{GB18030, UTF_16BE, UTF_16LE, UTF_8};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DecodeError {
    #[error("无法解码为文本（已尝试 UTF-8、UTF-16、UTF-32、GB18030）")]
    UnsupportedEncoding,
}

pub struct DecodedText {
    pub text: String,
    pub encoding_name: String,
    pub had_bom: bool,
    pub notes: Vec<Issue>,
}

/// 智能解码：支持 UTF-8（含/不含 BOM）、UTF-32 LE/BE（带 BOM）、UTF-16 LE/BE（带 BOM）、GB18030/GBK。
pub fn decode_bytes(raw: &[u8]) -> Result<DecodedText, DecodeError> {
    let mut notes = Vec::new();

    // UTF-8 BOM
    if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
        if let Some(cow) = UTF_8.decode_without_bom_handling_and_without_replacement(&raw[3..]) {
            notes.push(Issue::info(
                "bom",
                "检测到 UTF-8 BOM，将按所选编码规则规范化",
                Some(1),
            ));
            return Ok(DecodedText {
                text: cow.into_owned(),
                encoding_name: "UTF-8 BOM".to_string(),
                had_bom: true,
                notes,
            });
        }
        return Err(DecodeError::UnsupportedEncoding);
    }

    // UTF-32 LE BOM
    if raw.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) && raw.len() % 4 == 0 {
        let mut s = String::with_capacity(raw.len() / 4);
        let mut ok = true;
        for chunk in raw[4..].chunks_exact(4) {
            let cp = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            if let Some(ch) = char::from_u32(cp) {
                s.push(ch);
            } else {
                ok = false;
                break;
            }
        }
        if ok {
            notes.push(Issue::info(
                "source_encoding",
                "检测到 UTF-32 LE 编码，输出时将转换为目标编码",
                Some(1),
            ));
            return Ok(DecodedText {
                text: s,
                encoding_name: "UTF-32 LE".to_string(),
                had_bom: true,
                notes,
            });
        }
    }

    // UTF-32 BE BOM
    if raw.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) && raw.len() % 4 == 0 {
        let mut s = String::with_capacity(raw.len() / 4);
        let mut ok = true;
        for chunk in raw[4..].chunks_exact(4) {
            let cp = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            if let Some(ch) = char::from_u32(cp) {
                s.push(ch);
            } else {
                ok = false;
                break;
            }
        }
        if ok {
            notes.push(Issue::info(
                "source_encoding",
                "检测到 UTF-32 BE 编码，输出时将转换为目标编码",
                Some(1),
            ));
            return Ok(DecodedText {
                text: s,
                encoding_name: "UTF-32 BE".to_string(),
                had_bom: true,
                notes,
            });
        }
    }

    // UTF-16 LE BOM
    if raw.starts_with(&[0xFF, 0xFE]) {
        if let Some(cow) = UTF_16LE.decode_without_bom_handling_and_without_replacement(&raw[2..]) {
            notes.push(Issue::info(
                "source_encoding",
                "检测到 UTF-16 LE 编码，输出时将转换为目标编码",
                Some(1),
            ));
            return Ok(DecodedText {
                text: cow.into_owned(),
                encoding_name: "UTF-16 LE".to_string(),
                had_bom: true,
                notes,
            });
        }
    }

    // UTF-16 BE BOM
    if raw.starts_with(&[0xFE, 0xFF]) {
        if let Some(cow) = UTF_16BE.decode_without_bom_handling_and_without_replacement(&raw[2..]) {
            notes.push(Issue::info(
                "source_encoding",
                "检测到 UTF-16 BE 编码，输出时将转换为目标编码",
                Some(1),
            ));
            return Ok(DecodedText {
                text: cow.into_owned(),
                encoding_name: "UTF-16 BE".to_string(),
                had_bom: true,
                notes,
            });
        }
    }

    // 纯 UTF-8
    if let Some(cow) = UTF_8.decode_without_bom_handling_and_without_replacement(raw) {
        return Ok(DecodedText {
            text: cow.into_owned(),
            encoding_name: "UTF-8".to_string(),
            had_bom: false,
            notes,
        });
    }

    // GB18030 / GBK 回退
    // 先排除明显的二进制文件（含 NUL 字节）
    if raw.contains(&0) {
        return Err(DecodeError::UnsupportedEncoding);
    }
    if let Some(cow) = GB18030.decode_without_bom_handling_and_without_replacement(raw) {
        notes.push(Issue::info(
            "source_encoding",
            "检测到 GB18030/GBK 编码，输出时将转换为目标编码",
            Some(1),
        ));
        return Ok(DecodedText {
            text: cow.into_owned(),
            encoding_name: "GB18030/GBK".to_string(),
            had_bom: false,
            notes,
        });
    }

    Err(DecodeError::UnsupportedEncoding)
}

pub fn encode_text(text: &str, encoding: OutputEncoding) -> Vec<u8> {
    match encoding {
        OutputEncoding::Utf8 => text.as_bytes().to_vec(),
        OutputEncoding::Utf8Bom => {
            let mut out = Vec::with_capacity(text.len() + 3);
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(text.as_bytes());
            out
        }
        OutputEncoding::Gb18030 => {
            let (cow, _, _) = GB18030.encode(text);
            cow.into_owned()
        }
    }
}
