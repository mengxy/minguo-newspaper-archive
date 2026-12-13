---
name: 双数据源覆盖与页次识别
description: 解释馆藏回退、横版副刊过滤和 IIIF 图片尺寸限制。
type: reference
---

# 双数据源覆盖与页次识别

默认 `LIBRARY_SOURCE=auto` 路由策略：
- **《益世报》《华北日报》《新华日报》《大刚报》**：优先尝试国家图书馆 `read.nlc.cn` 获取超高清扫描原图；若该日期国图未收录，自动无缝回退至 `modernhistory.org.cn`。
- **《申报》《大公报》《中央日报》《晨报》等 1,200 余种报刊**：通过 `modernhistory.org.cn` 解析 `fileCode`、日期目录与 IIIF 2.0 Manifest。

关键实测保障：
1. **精准锁定页次**：`modernhistory.org.cn` 优先读取 IIIF Manifest `sequences[0].canvases`；`read.nlc.cn` 自动过滤横版副刊（`Z01.jpg`）并按纯数字编号排序锁定 `001.jpg`、`002.jpg` 等。
2. **IIIF 限额自适应**：自动读取目标页 `info.json` 的 `width`、`height` 与 `maxArea`，按最大不触发 HTTP 403 的合法宽度下载原图。
3. **馆藏缺失快速跳过 (`ArchiveNotFoundError`)**：未创刊、休刊或平台未收录时立即记录 `unavailable_papers` 并继续同日其他报纸。
4. **扩展配置**：可在 [config/selectors.js](../config/selectors.js) 的 `modernhistory.paperAliases` 中补充报纸 `fileCode` 或调整 DOM 选择器。
