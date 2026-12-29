# DEC-036 — Share Card 本次导出印刷样式

Decision ID: DEC-036
Status: Accepted
Updated: 2026-12-28
Authority: 用户于 2026-10-06 要求固定 Xerox；2026-10-07 在独立 HTML 预览后提供并批准下述文字印迹参数，同时明确保留当前主题和自动字号。本决定不授予 commit、push 或 release 权限。
Work item: B-137

> [!note] Owner amendment 2026-12-28
> 用户对比 0%、30%、50%、100% 样张后选定浅色复印强度 75%，随后在选定
> [深色旧书页](dec-026-local-share-card.md)时也将深色复印强度定为 75%。
> 此项取代 12 月 27 日[浅色旧书页](dec-026-local-share-card.md)初版的单层墨迹。
> 浅色默认字体和本机马善政共用该强度，保留纸面、字体、排版和自动字号。

> [!note] Owner follow-up 2026-10-07
> 用户后续要求仅将正文的“字形起伏”改为 `1.6px`，对应正文低频位移 `lowScale`。
> 这取代下述初次选定的正文低频位移 `5px`；其余参数、主题与自动字号保持不变。

> [!note] Owner amendment 2026-10-07
> 用户从独立 HTML 预览选定文字参数并要求落实到 Share Card：标题低/高频位移
> `5/1.4`、偏移 `-3/-3px`、原位残影 `0.28`；正文位移 `5/1.25`、复影偏移
> `1.3/0.9px`、透明度 `0.25`；两套纹理种子均为 `6`。低频频率维持
> `0.01 0.02`，标题/正文高频频率分别维持 `1/0.6`，所有噪声 octave 均为 `2`。
> 两套文字滤镜末尾均加入 `0.05px` 墨迹扩张和 `0.05` 缺墨强度，复用预览所选算法。
> 这取代下述 2026-10-06 的印迹强度；不新增生产参数控制或持久设置。
> 用户明确选择仅调整文字印迹，保留主题与自动字号；JSON 的浅色、32px 和
> `previewOnly` 等预览元信息不成为生产规则。代码、视觉资源、品牌和纸张仍不处理。

> [!note] Owner amendment 2026-10-06
> 用户明确要求增强 Xerox 文字效果，取消 Original、Light 选项，打开 Share Card
> 直接显示 Xerox。此修订取代下述旧三档选择、默认原纸与切换要求；不增加持久设置。
> 标题保留原始复印强度，正文增强可见起伏和淡复影，受保护内容保持原样。
> 用户同时要求增大卡片字号、增加移动端笔记右上菜单入口；入口与字号约定由
> Share Card Product Spec 承接。旧 Export image 入口已确认由独立插件注册，用户
> 后续选择暂不处理并保持该插件启用。

## Context

DEC-026 已固定 Share Card 的内容、尺寸、字体、品牌、分页、资源本地化和显式
Copy/Save 边界。已验证原型证明，本地 SVG 位移滤镜可在不加载 webfont 或图片的
前提下产生轻印和旧复印质感；原型也暴露过修改宿主 theme class 会令 Obsidian
chrome 透明的越界，因此生产方案需要明确限定效果范围和状态所有权。

## Options Considered

| 选择 | 收益与代价 | 结论 |
| --- | --- | --- |
| 只处理 H1–H3 | 正文最稳，但整张卡片的印刷质感不连续 | 用户未选择 |
| 标题分档，正文统一轻效果 | 标题有明确层次，正文可读性和整体质感兼顾 | 用户已选择 |
| 对全文使用复印原始强度 | 质感最强，但小字号正文更易模糊或裁切 | 不采用 |
| 记忆上次选择 | 重开更快，但增加持久设置和管理负担 | 用户明确不记忆 |

## Decision

1. 分享卡在所有外观下使用 75% 的 Xerox 文字效果。
   不增加印刷选择器、设置、历史或其他持久状态。
2. 以原版 Xerox 为基准，H1–H3 使用 `scale 5/1.4`、`-3/-3px` 套印偏移和 `0.28` 原位残影；正文使用
   `scale 1.6/1.25`、`1.3/0.9px` 复影偏移和 `0.25` 复影透明度。两套种子固定为 `6`，
   末尾均应用 `0.05px` 墨迹扩张和 `0.05` 缺墨强度，按用户选定预览的算法生成。
   两种主题均将位移幅度、复影偏移和透明度、墨迹扩张及缺墨强度乘以 `0.75`，保留频率、种子与滤镜边界。
   无标题卡片在常规预览和 PNG 中也须有可辨认的复印质感，且正文保持可读。
3. 代码、图片、图表、视觉占位、品牌、来源、页码、装饰和纸纹保持原样。效果只在
   Share Card 内容 DOM 内实现，不修改 Obsidian theme class、CSS variables 或设置。
4. 分页、预览、Copy 和 Save 共享所选主题的印迹。失败、关闭、重开及并发 Modal 不得产生
   stale preview、错误导出或跨卡片滤镜串用。
5. 效果完全本地、确定且自包含，不增加网络、外部字体、provider 调用、资源权限或
   SnapDOM 例外。

## Consequences

- 两种外观只处理文字印迹，纸张纹理保持原样。
- SnapDOM 的 SVG `foreignObject` 转成 PNG 时不解析卡片内 `url(#id)` 文字滤镜。
  导出时把相同的本地 SVG 定义改用自包含 `data:image/svg+xml` 引用，完成后恢复
  card-local 引用；不能静默导出看似原纸的图片。
- renderer 需要 card-local SVG defs、受保护文字遍历和导出引用生命周期。
- Share Card 入口和字号按本次用户修订由 Product Spec 承接；数据边界、目录、主题、
  字体、尺寸与资源语义保持不变。
- 真实 Obsidian 验收覆盖浅色旧书页、深色 Xerox、导出一致性和宿主透明回归。

## Revisit Trigger

若真实小字号正文可读性不足、原始复印位移发生裁切、不同渲染引擎结果不可接受，
或用户提出持久默认/自定义参数需求，则重新决定正文强度、滤镜边界或配置范围。

## Traceability

- Prior decision: [DEC-026](./dec-026-local-share-card.md)
- Product Spec: [PA Share Card Print Styles](../specs/pa-share-card-print-styles-product-spec.md)
- Architecture: [Share Card Architecture](../../architecture/share-card-architecture.md)
