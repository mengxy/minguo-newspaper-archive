import * as OpenCC from 'opencc-js';

let converter = null;

function getConverter() {
  if (!converter) {
    converter = OpenCC.Converter({ from: 't', to: 'cn' });
  }
  return converter;
}

/**
 * 繁体/异体中文转标准简体（基于 OpenCC t->cn 词典）。
 * 仅用于实体归一化、关键词与 FTS 检索索引，绝不改写原报 raw_text。
 */
export function toSimplifiedZh(text) {
  const s = String(text ?? '');
  if (!s) return '';
  return getConverter()(s);
}

/**
 * 规范化人名/机构/地名/关键词：繁转简、压缩空白、剔除首尾残留标点。
 */
export function normalizeEntityName(raw) {
  const cleaned = toSimplifiedZh(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .replace(/^[\s《》「」『』【】()（）·•、,，。;；:："'“”‘’]+|[\s《》「」『』【】()（）·•、,，。;；:："'“”‘’]+$/g, '')
    .trim();
  return cleaned;
}

export function normalizeEntityList(list, maxItems = 12) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const val = normalizeEntityName(raw);
    if (!val || val.length > 48) continue;
    if (seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxItems) break;
  }
  return out;
}
