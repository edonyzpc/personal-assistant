# PA Share Card Print Styles Product Spec

Document status: Approved
Updated: 2026-12-28
Work item: B-137
Decision: [DEC-036 — Share Card 本次导出印刷样式](../decisions/dec-036-share-card-print-styles.md)
Authority: 用户于 2026-12-28 先后选定浅色、深色均使用 2026-10-07 版 Xerox 的 75% 强度。保留主题切换与自动字号。

## Problem And Product Outcome

- User problem: 浅色旧书页初版失去了文字的复印质感。
- Product outcome: 深浅色复印强度均为 75%，预览与 PNG 一致。
- North Star fit: 分享动作直接、安静，不增加配置和持久状态，不修改源笔记。

## Scope

### In Scope

- B-137/REQ-01: 所有外观（含浅色本机马善政）共用 75% 强度。将 REQ-02 的标题与正文位移幅度、复影偏移和透明度、墨迹扩张及缺墨强度乘以 `0.75`，保留原频率、octave、种子和边界。不提供印刷样式选择器，不写入设置、历史或跨设备状态。
- B-137/REQ-02: 原版 Xerox 的基准参数中，H1–H3 使用 `scale 5/1.4`、`-3/-3px` 套印偏移和 `0.28` 原位残影，正文使用 `scale 1.6/1.25`、`1.3/0.9px` 复影偏移和 `0.25` 透明度。两套低频频率为 `0.01 0.02`，高频频率分别为标题 `1`、正文 `0.6`，所有 octave 为 `2`、seed 为 `6`。末尾均应用 `0.05px` 墨迹扩张和 `0.05` 缺墨强度。按 REQ-01 缩放后，没有 H1–H3 的卡片也需在常规预览和 PNG 中显现复印质感并保持可读。
- B-137/REQ-03: `code`、`pre`、`kbd`、`samp`、图片、picture、SVG、canvas、视觉占位/视觉块、品牌、来源、页码、装饰和纸张纹理不受文字滤镜影响。强调、链接、列表、引用和表格中的普通文字仍按所在标题/正文档位处理。
- B-137/REQ-04: 分页、批次字号、预览、当前页 Copy 和整批 Save 使用同一主题效果。失败、关闭/重开或并发 Modal 不产生 stale preview、错误导出或滤镜串用。
- B-137/REQ-05: 两种外观只使用本机字体和随包宋体，不新增网络、远程字体、runtime style element、HTML 注入、设置或 provider 调用。两种外观均使用卡片内确定性 SVG filter。滤镜 ID 对每张卡片唯一，cleanup 一并移除定义。导出时将同一卡片滤镜定义编码为本地 `data:image/svg+xml` 引用，通过 SnapDOM 的 `foreignObject` 栅格化。PNG 完成或失败后恢复原引用，解析失败不得静默输出无滤镜的图片。
- B-137/REQ-06: 中英文、light/dark、桌面和移动布局均直接显示卡片，保持导航、放大预览、Copy/Save 和关闭可操作，不改变宿主主题或 Obsidian chrome。

### Non-goals

- 不提供自定义参数、颜色、纸张、字体、比例、模板或持久默认值。
- 不把滤镜用于代码、图片、图表、品牌、页码或整个 Modal/Obsidian 容器。
- 字号与笔记菜单入口由 [Share Card Product Spec](./pa-share-card-product-spec.md) 承接；资源权限、SnapDOM、目录和显式导出语义保持现有约定。

## User Flow And States

从任一获准入口打开卡片，直接查看当前主题预览。多页导航沿用整批字号与效果。Copy 当前页或 Save 全部页只在用户点击时执行。关闭取消后不回写 UI，不修改源笔记。

## Acceptance Criteria

- B-137/AC-01: 新 Modal 与重开均直接按主题显示，无三档选择器，无持久字段。
- B-137/AC-02: 中英文标题、无标题正文的预览和 PNG 在两种主题下均使用 REQ-01 的 75% 强度，文字清晰可读。
- B-137/AC-03: 代码、视觉内容、品牌/来源/页码和装饰不受文字滤镜影响；普通文字无丢失、重排或裁切。
- B-137/AC-04: 单页和多页完整、非空、顺序/末句正确，preview/Copy/Save 共享字号、页面和主题效果，重复导出确定。
- B-137/AC-05: 并发卡片滤镜 ID 唯一；capture 引用可解析且成功/失败后恢复；close/unload 释放 defs、wrapper、离屏 host、listener 和 operation state；宿主与网络边界不变。
- B-137/AC-06: 受影响 focused tests 与本地部署门通过；当前构建部署到 `test/` 后观察桌面和移动模拟器的默认效果、放大、关闭/重开与 Save。移动模拟器证据不等于 iPhone 实机证据。

## Evidence Boundary

旧三档样式及 2026-10-06 参数的历史验收不证明本次印迹增强。2026-09-17 曾观察到原纸/复印正文 PNG 像素相同，因此本次需独立核对实际 PNG 效果。浅色/32px 等 HTML 预览元信息不改变主题与整批自动字号规则。当前技术契约见 [Share Card Architecture](../../architecture/share-card-architecture.md)；commit、push 和 release 仍为独立授权。
