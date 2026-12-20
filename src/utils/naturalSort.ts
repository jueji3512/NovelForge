const zhNaturalCollator = new Intl.Collator("zh-Hans-CN", {
  numeric: true,
  sensitivity: "base",
});

const DIGIT_MAP: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const UNIT_MAP: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
};

/** 将中文数字串解析为阿拉伯整数（支持「六十四」「一百零八」「二〇二五」等） */
export function parseChineseNumeral(raw: string): number | null {
  if (!raw) return null;

  // 纯逐位数字写法（如「一零五」「二〇二五」）
  const hasUnit = /[十百千万]/.test(raw);
  if (!hasUnit) {
    let val = 0;
    for (const ch of raw) {
      const d = DIGIT_MAP[ch];
      if (d === undefined) return null;
      val = val * 10 + d;
    }
    return val;
  }

  let total = 0;
  let section = 0;
  let currentDigit = 0;
  let hasDigit = false;

  for (const ch of raw) {
    if (ch in DIGIT_MAP) {
      currentDigit = DIGIT_MAP[ch];
      hasDigit = true;
    } else if (ch in UNIT_MAP) {
      const unit = UNIT_MAP[ch];
      if (unit === 10000) {
        section = (section + (hasDigit ? currentDigit : section === 0 ? 1 : 0)) * unit;
        total += section;
        section = 0;
        currentDigit = 0;
        hasDigit = false;
      } else {
        const factor = hasDigit ? currentDigit : unit === 10 ? 1 : 0;
        section += factor * unit;
        currentDigit = 0;
        hasDigit = false;
      }
    } else {
      return null;
    }
  }

  return total + section + (hasDigit ? currentDigit : 0);
}

const CN_NUM = "[零〇一二两三四五六七八九十百千万]+";
const DI_NUM_RE = new RegExp(`第(${CN_NUM})`, "g");
const PREFIX_NUM_RE = new RegExp(
  `(卷|部|篇|集|册|辑|季|幕|回|章|节|番外|外传|前传|小剧场|彩蛋|特典|特别篇|间章|幕间|附录|附篇)(\\s*)(${CN_NUM})(?=$|[\\s·:：\\-—_、.）\\)】\\]])`,
  "g"
);
const LEADING_NUM_RE = new RegExp(`^(${CN_NUM})(?=[\\s·:：\\-—_、.])`);

/** 仅在明确编号语境中将文件名里的中文数字转为阿拉伯数字，避免误伤「一生」「万象」等普通词汇 */
export function normalizeChineseFilenameForSort(name: string): string {
  let out = name.replace(DI_NUM_RE, (full, numStr: string) => {
    const n = parseChineseNumeral(numStr);
    return n === null ? full : `第${n}`;
  });
  out = out.replace(PREFIX_NUM_RE, (full, prefix: string, sp: string, numStr: string) => {
    const n = parseChineseNumeral(numStr);
    return n === null ? full : `${prefix}${sp}${n}`;
  });
  out = out.replace(LEADING_NUM_RE, (full, numStr: string) => {
    const n = parseChineseNumeral(numStr);
    return n === null ? full : String(n);
  });
  return out;
}

/** 支持中文数字的文件名自然排序（如 第六章 < 第三十二章 < 第六十四章、番外一 < 番外十） */
export function compareChineseNatural(a: string, b: string): number {
  const na = normalizeChineseFilenameForSort(a);
  const nb = normalizeChineseFilenameForSort(b);
  const cmp = zhNaturalCollator.compare(na, nb);
  if (cmp !== 0) return cmp;
  return zhNaturalCollator.compare(a, b);
}
