# DEC-026 — Share Card 采用本地、显式导出的完整渲染卡片

Decision ID: DEC-026
Status: Accepted
Updated: 2026-12-28
Authority: 用户于 2026-08-04 授权审查、设计、开发与测试，于 2026-08-05 明确选择内容/媒体方案 C（完整渲染保真）及 capture runtime 方案 A（SnapDOM 窄例外），于 2026-08-06 修订 Action Ring 入口、来源优先级、品牌、字体、标签、布局与分页字号，并于 2026-08-07 明确以当前 `master` 行为作为最终规则；2026-09-17 确认预览与操作的可见性边界及点击放大查看；2026-09-18 允许可悬停端 Ring 默认只显示图标，悬停时显示文字；2026-10-15 确认分享者署名预览并授权实现默认 by + EZ SVG、自定义名字替换及清空恢复，同日批准脚注在整组卡片末尾完整分页，并明确允许独立完整图表整体等比缩小入页
Work item: B-124

> [!note] Owner amendment 2026-12-28 — 夜松墨旧书页
> 用户选定深色对照的第三款，采用优化后的 Markdown 排版和旧书页透印，保留原折痕纸面
> 的 25%。中文改用与浅色相同的默认楷体和思源宋体回退。深色保留米白文字、圆角、
> 枝叶和署名，复印强度见 [DEC-036](dec-036-share-card-print-styles.md)。
> 这项选择取代下文早先的深色保留约定，浅色外观不变。

> [!note] Owner amendment 2026-12-28 — 浅色笔记排版
> 用户要求收紧普通笔记的段间留白，并优化 `Notes` 等 Markdown 行内代码偏大的问题。
> 浅色卡的段落依原文顺序成组居中，取消恰好两段时分摊剩余高度的规则。
> 保留正文自动字号、Markdown 层级和预览导出一致性，深色不变。

> [!note] Owner amendment 2026-12-28 — 浅色可选本机马善政
> 用户确认马善政只作为本机可选字体，不内嵌。浅色默认仍用系统楷体，深色不变。
> 实现复用本次分享的外观菜单，本机不可用时禁选。此项扩展 12 月 27 日的浅色选择范围，
> 原有纸面、段距、自动字号和导出尺寸保持不变。

> [!note] Owner amendment 2026-12-27 — 浅色旧书页
> 用户选定第一款「旧书页 · 楷体」直接替换浅色纸灰，深色保持不变。浅色使用暖灰米纸、
> 朦胧透印、近黑楷体和舒展的短段间距，取消十字折痕、圆角框和枝叶角饰，弱化并
> 保留页脚品牌、来源、页码与署名。示例编号与文句只属于原文。此修订只覆盖浅色视觉，
> 不增加选项。按用户后续选择，浅色优先系统楷体，缺少时回退现有思源宋体，不再内嵌
> 霞鹜文楷。保留无损纸面、整批字号及导出契约。深色沿用夜松墨、
> 思源宋体和既有复印效果。见 [DEC-036](dec-036-share-card-print-styles.md)。

> [!note] Owner amendment 2026-12-25 — Lossless paper encoding
> 用户确认两张冻结纸面改用内嵌无损 WebP，取代 2026-10-16 指定的背景 PNG 编码。
> 两个主题各自解码后的 `540×720` RGBA 像素必须与原 PNG 完全一致。预览沿用同一纸面，
> 复制与保存仍输出 `1080×1440` PNG。原图指纹与编码方式见[纸面来源](../../architecture/share-card-architecture.md#paper-palette-and-frozen-provenance)。

> [!note] Owner amendment 2026-10-16 — Appearance control
> 用户要求在控制页增加外观配置，并注意设置区布局。兼容设计采用当前Modal内的
> “跟随Obsidian / 浅色 / 深色”原生选择框，默认跟随，置于Author/署名与保存目录
> 上方并复用共享字段列；不新增持久设置或模板。打开或切回跟随时读取所属窗口主题，
> 显式切换后按同一准备链更新卡片、分页、预览与导出；保留署名、目录和有效页位置。
> 更新、翻页渲染及导出期间禁用选择；失败后不混用旧主题导出结果，可重新选择恢复。
> 该新增要求取代此前只能在打开时采用宿主主题的控制边界；纸面、内容、固定尺寸、
> 资源与SnapDOM契约不变。对应验证范围见文末修订验收记录；本条产品决定不授予发布权限。

> [!note] Owner amendment 2026-10-16 — Paper folds
> 用户要求将本聊天最后的“纸灰 + 夜松墨”完整预览落实到设计文档和代码：深浅主题
> 均使用纤维纸纹和固定十字折痕，深色折痕按松墨明暗配色。采用冻结的本地 PNG
> 整张背景和独立正文/强调/细线配色，替代原平铺 noise；保留当前字号、Xerox、
> 内容、分页、角花、品牌、署名及 SnapDOM 路径，不引入运行时 Shader、调参或依赖。
> 具体配色、纸面身份与完整预览见 [纸面配色与冻结来源](../../architecture/share-card-architecture.md#paper-palette-and-frozen-provenance)。
> 当日先授权文档、实现和必要验证，随后明确要求“代码修改提交master”，追加本轮
> 本地 master commit 授权；当日授权不含 push、发布或 closeout。

> [!note] Owner amendment 2026-10-16 — Control UI
> 用户确认控制页预览方案并授权文档、开发和必要测试：署名标签为 `署名` /
> `Author`（用户随后明确要求由 `Name on card` 改名），低强调后缀为
> `（可选，默认 EZ）` / `(optional, default: EZ)`，
> 不再显示独立的“仅本次分享有效”说明。桌面署名、保存目录共享标签与输入列，
> 窄屏标签移至输入上方；目录保留原始可编辑值，`/` 另显示根目录说明。
> 单张按钮显示“保存图片”，多张显示“保存 N 张图片”（英文对应 `Save image` /
> `Save N images`），数量来自实际生成页数。保持现有同屏预览缩放、点击放大、
> 临时输入、目录建议、导出冻结与资源边界，样式沿用宿主主题；不新增持久设置。
> 对应验证范围见文末修订验收记录，产品决定本身不等于 Git 交付授权。

> [!note] Owner amendment 2026-10-15 — Independent diagrams
> 用户明确选择“继续：允许独立图表整体等比缩小”，已知本次高 941px 的独立图表
> 需要缩到 585px，比例约 62%，图内 24px 文字相应约为 15px。正文和脚注仍保持
> 原批次字号，多页仍为 24px。本轮只对最终静态 DOM 的单顶层 TABLE 完整图表适配，
> 包括其内部嵌套树图：按可用宽高整体等比缩小，scale 不大于 1，保持全部节点与
> 关系，不裁剪、不混缩外部正文、不拆关系，也不以 overflow hidden 冒充完整适配。
> 该决定不泛化到所有 HTML，不改变内容投影、资源权限、固定尺寸或 SnapDOM。
> 这是图表适配例外；实际整篇与定向 PNG 证据分别由修订验收记录承接。

> [!note] Owner amendment 2026-10-15 — Footnotes
> 原完整渲染选择未定义脚注应放在每页、每段还是整组末尾；不能把宿主的局部渲染
> 结果当作既有脚注位置决定。用户现明确选择：正文保留全批统一的可见编号，
> 脚注正文统一置于整组卡片末尾，并继续使用现有完整分页；同一脚注多次引用只输出
> 一份正文，保留全部正文、脚注内容、Markdown 和顺序。仅在本地分享准备阶段投影，
> 不写原笔记。普通链接/图片引用、代码字面量、显式资源与导出边界继续保持。
> 无法解析、重复冲突或不支持的结构不得静默删除、覆盖或冒充完整成功。
> 本条记录当日新增的用户决定；对应实现与验证范围见修订验收记录。
> 兼容设计采用普通可见 `[n]`，不依赖宿主逐段生成的上标与脚注列表；这是实现设计，
> 不将该字形细节表述为用户逐项指定。

> [!note] Owner amendment 2026-10-15
> 用户确认当前署名预览并授权实现：左侧保留 PA 图形 logo + `Personal Assistant`，
> 右下角默认显示低强调斜体 `by` + EZ SVG；EZ 的确认尺寸为 `32×24` CSS px，保持
> 原始比例与字形。填写自定义名字后改为 `by` + 名字，清空或仅空白时恢复 EZ。
> 名字在当前 Modal 内编辑，不持久化、不增加全局设置。署名与多页页码共同占据
> 页脚右侧且互不遮挡，preview、Copy、Save 共享当前整批署名；导出期间不可修改。
> Light 保持 EZ 原色 `#233A34`，Dark 使用同一几何的可读墨色。此修订不改变正文、
> 来源、字号、分页规则、纸张、装饰、资源或 SnapDOM 边界；对应验证范围见
> [B-124 修订验收记录](../../development/validation/pagelet-smoke-checklist.md#2026-10-24--b-124-sharer-interaction-closeout)。

> [!note] Owner amendment 2026-10-06
> 用户要求放大正文并增加移动端笔记右上三点 Share Card 入口。当前正文基准为 24px，
> 多页不缩小，短单页在 26/28/30/32px 中选最大可完整容纳字号；标题保持相对层级。
> 笔记菜单采用对应笔记的非空选区优先/正文回退，复用有效 frontmatter 与 basename
> 投影；取代下述旧字号和仅四类入口约定。当前具体行为与验收由
> [Share Card Product Spec](../specs/pa-share-card-product-spec.md) 承接；本地字体、
> 固定尺寸、内容完整性、资源与显式导出边界不因本次修订扩大。

> [!note] Owner decision 2026-08-05
> 用户选择完整渲染保真：尽量保留 Obsidian 实际渲染结果，包括远程图片、Vault Embed
> 与图表，并接受由显式内容引用触发的网络、额外读取和失败恢复边界。用户随后选择
> capture runtime 方案 A：精确锁定 SnapDOM 2.23.2，批准仅限离屏图片文档的 runtime
> style/已审计 dependency 模式；PA 必须预本地化显式资源，不启用 proxy，并以实际
> community/release gate 约束发布。F-15/F-16 均已关闭。

> [!note] Owner amendment 2026-08-06
> 用户把 Pagelet Action Ring 的第四项定为 Share，并要求该入口优先分享当前编辑器的
> 非空选区，否则分享当前 Markdown 笔记；同时锁定 selection/note 投影、图形 logo、
> `Personal Assistant` 品牌文字、Action Ring 可见中英本地化标签、仅以本地 data URL 加载的
> Source Han Serif、端侧 Ring 几何及 `16 → 15 → 14px` 的整批字号规则。本修订是当前
> 产品权威；2026-08-05 的三入口验证不能替代本修订的实现与验证。

> [!note] Owner amendment 2026-08-07
> 用户明确选择以当前 `master` 为准：单页短内容可在 `18 / 20 / 22px` 中选择仍保持
> 单页的最大字号；多页内容继续从 `16px` 出发，仅在减少页数时接受 `15 / 14px`，
> 且同一 batch 的 preview、copy 与 save 始终使用同一字号。保存目录在每次 Modal 内
> 可选、不持久化，默认使用有效的 Vault attachment folder，否则回退 `PA-Cards`；
> Desktop/iPad Ring 优先内向弧，标签空间不足时整组降级为紧凑横排或竖排。

> [!note] Owner amendment 2026-09-17
> 常见窗口中，Share Card Modal 应同时呈现完整卡片缩略图、保存路径和主要操作，
> 不要求先滚动发现按钮。极小窗口优先保证操作可见，预览可以滚动；点击预览可只读
> 放大查看细节。此变更只影响 Modal 展示，不改变固定卡片、分页或 PNG 导出尺寸。

> [!note] Owner amendment 2026-09-18
> 为缩小过大的 Action Ring，用户允许可悬停设备的按钮默认只显示图标，悬停时显示
> 完整名称。键盘聚焦显示同一名称并保留 `aria-label`；无悬停能力的触控界面继续
> 显示完整标签，iPhone 保持整行或整列布局。此修订取代先前“所有设备始终显示文字”
> 的要求，不改变四个动作、顺序、触控目标或分享数据边界。

## Context

PA 的 Chat 回复与 Pagelet 洞察已经可以复制或保存回 Vault，但当用户希望把一段
有价值的内容带到 Obsidian 之外时，仍需手工排版或依赖通用截图工具。已有
`share-card-implementation-spec.md` 提出了固定尺寸品牌卡、Chat / Pagelet / 编辑器
选区三个入口和 DOM-to-image 导出，但其中的字符数分页、失败后自动写入 Vault、多页
复用同一 DOM、固定宽度移动端预览及同名文件处理都不能直接作为实现契约。

该能力不应成为新的内容队列、自动推广或外部发布通道。它只在用户主动触发时，把
当前可见或明确选中的渲染内容整理为图片。

## Options Considered

| Option | Benefits | Costs / risks | Why selected or rejected |
| --- | --- | --- | --- |
| Text-first：移除图片、Embed 与运行型内容 | 输出可预测、无资源加载 | 丢失原始视觉内容；把 Agent 推导变成产品缩窄 | Rejected by user, 2026-08-05 |
| Full-fidelity（对话确认的内容/媒体方案 C）：尽量保留明确内容的实际渲染结果 | 符合原始视觉分享意图；图片、Embed、图表可进入卡片 | 允许相关资源请求/读取；需要明确失败、隐私和兼容性边界 | Selected by user, 2026-08-05 |
| Current-DOM screenshot：直接截图当前 Chat / Panel / 编辑器 DOM | 实现较少 | 会把 UI chrome、私密路径和主题差异带入图片；与通用截图插件重叠 | Rejected |
| External sharing：直接接入系统分享、上传或社媒发布 | 操作步数少 | 引入外部状态、账号、隐私和失败恢复边界 | Rejected；不在本工作项授权范围 |

### Capture Runtime

| Option | Benefits | Costs / risks | Why selected or rejected |
| --- | --- | --- | --- |
| A. 精确锁定 `@zumer/snapdom@2.23.2`，资源由 PA 预本地化 | 完整 CSS/伪元素/SVG/Canvas capture；恢复原 spec 选型 | dependency 内含已审计 runtime style/HTML/fetch；需窄例外、完整性报告与真实全端 gate | Selected by user, 2026-08-05 |
| B. 继续扩展 plugin-owned capture engine | 可完全控制源码模式 | 相当于长期维护 DOM-to-image engine，完整保真/WebKit/CORS 成本高 | Rejected by user, 2026-08-05 |

## Decision

选择 Full-fidelity（对话确认的内容/媒体方案 C），并规定：

1. Share Card 由四个显式入口触发：已完成的 PA assistant Chat 回复、Pagelet Panel
   当前可分享 findings、编辑器非空选区命令，以及 Pagelet Action Ring 的第四项
   `Share`。前三个入口的既有 eligibility 不变；用户消息、生成中回复、空内容、Prepared
   read-only Panel 与隐藏/已 dismiss 的 Pagelet finding 不获得分享动作。Ring Share
   在触发时读取当前 active Markdown editor：trim 后非空的 selection 优先，payload 保留
   selection 原始字符、换行、空白与 Markdown，且不显示文件名或 Vault path；否则读取
   当前 Markdown note，只在 Obsidian 能识别 frontmatter 且其 YAML 语法有效时剥离该段，
   其余正文原样进入卡片，并显示 `file.basename`（不含目录与 `.md`）。无 active Markdown
   note 或剥离后正文为空时不打开 Modal，只给出可恢复的本地化提示。
2. v1 使用固定 `540×720` CSS card 和 2× raster density，输出 `1080×1440` PNG。卡片
   默认在打开时读取当前 light/dark 主题，用户可在本次Modal的外观配置中切换，
   每次准备及导出使用同一确定主题；预览按可用宽度和高度缩放，常见窗口中与路径、
   主要操作同屏，极小窗口优先保留操作可见。点击预览只读放大当前页以查看细节；
   导出仍必须来自独立、未缩放的固定尺寸 DOM。品牌区固定为左侧 PA 图形 logo +
   `Personal Assistant`，右下角提供 `by` + 分享者署名，默认 EZ SVG；当前 Modal 自定义
   名字替换 EZ，trim 后为空恢复默认，不加入营销 CTA。Chat/Pagelet 保留稳定产品来源文案；Ring note 显示 basename，Ring selection
   不显示文件名或路径。深浅色中文均默认优先系统楷体，缺字或缺少楷体时回退到随包思源宋体。
   仅显式选择浅色马善政时先尝试本机马善政，缺字仍按默认顺序回退。
   英文和数字可使用系统西文字体。唯一随包字体从本地字节生成
   `data:` URL，加载失败时不能导出。其余未收录字形沿用同字号设备回退，不允许
   外部字体发现、字体 CDN 或字体网络请求。
3. 卡片追求明确分享内容的完整渲染保真。除文字、Markdown 结构和 CSS 外，远程图片、
   Vault 图片与 Markdown note embed、Mermaid/Canvas/SVG 图表及浏览器可捕获的静态视觉
   结果均应尽量保留。Markdown note embed 支持整篇、heading 与 block anchor，只沿嵌入
   内容中的显式 embed 有界递归，并以去重缓存、resource/byte/time/depth budget、cycle
   guard、32 MiB localized-output budget 与取消信号限制读取。只解析输入明确引用的资源，
   不扫描无关 Vault 内容；资源
   失败不得被静默删除或冒充完整成功。脚注按 2026-10-15 新决定投影：正文保持全批
   统一编号，脚注正文在整组末尾仅输出一次并继续完整分页，不复制到每个引用段后。
   是否使用 CORS proxy 不在本决定中授权。
4. 分页以与最终卡片相同 CSS 和宽度进行实际 DOM 高度测量，优先在语义块边界分页；
   超高单块再按保持 Markdown 有效的行/词边界拆分；独立完整图表适用 2026-10-15
   批准的整图等比缩小例外，正文和脚注字号不随图改变。不得依赖固定字符数估算，不得
   静默截断，也不得把 YAML/thematic break 误判后删除。超出明确安全上限时应拒绝
   导出并提示缩短内容，不能截去尾部。分页先以 `16px` 建立有效 baseline；多页内容仅当
   完整重分页能减少总页数时才依次考虑 `15px`、`14px`，并选择第一个也就是最大的有效
   较小字号。若结果为单页，则依次评估 `18px`、`20px`、`22px`，选择仍能保持单页的
   最大字号。所有候选都须满足同一套 no-loss、overflow 与 24-page 安全门；候选失败保留
   最近的有效结果。一次 batch 的所有页面、预览、复制和保存必须使用同一选定字号。
5. 复制只复制当前预览页。复制不可用或失败时只给出可恢复提示，不自动改为写 Vault。
   保存由用户单独点击触发：单页保存当前页，多页一次保存全部页。Modal 每次打开时，
   保存目录默认采用 Vault 中有效的 attachment folder；不可用、为空或为以 `.` 开头的
   相对路径配置时回退 `PA-Cards`。用户可在本次 Modal 内选择已有目录、输入新目录或选择
   Vault 根目录，该选择不写入插件设置。文件名必须避让已有文件，不能覆盖；部分写入
   失败时明确报告已保存数量、实际目录与可重试状态。
6. 导出期间按钮和名字输入进入 busy/disabled 状态并阻止并发操作；关闭 Modal、切页和异步
   Markdown 渲染不得产生 stale DOM 写入。所有 render `Component`、离屏节点、事件与
   异步 owner 在关闭后清理。
7. Share Card 不调用 AI provider、不上传、不新增设置或持久状态。渲染明确引用的远程
   资源可以产生直接网络请求，Vault Embed 可以读取其引用内容，但不得扩展为无关 Vault
   搜索。唯一 durable effect 是用户明确点击保存后创建 PNG；复制与预览不修改 Vault。
8. Capture 使用精确锁定的 `@zumer/snapdom@2.23.2`，固定 `scale:2`、`dpr:1`、
   `type:"png"`、`useProxy:""`、`embedFonts:false`、`reconcile:false`、
   `outerShadows:false`、`resolvePicturePlaceholders:false`、`cache:"disabled"`。PA 在
   capture 前用 Obsidian/Vault API 将获准的显式资源转换为本地 data URL，并单独报告
   资源完整性；SnapDOM 只接收离屏 card DOM。其内部 cache 禁用不影响 PA 每 Modal 的
   显式资源去重缓存。用户批准其离屏图片生成所必需的 runtime style 与已审计 dependency
   模式，但未批准向 Obsidian live UI 注入 style、直接扫描无关资源或绕过后续
   community/release gate。
9. Action Ring 保持独立瞬时命令面。顺序固定为 `Capture / Review / Discover / Share`，
   前三项 callback、route 与 provider/data/write 边界不变。Desktop 与 iPad 优先从 Pet
   朝内容区形成内向弧；按钮无法在可用空间内无重叠容纳时，整组降级为紧凑横排或
   竖排，不允许部分混排。iPhone 在可用宽度能完整容纳四项时横向排列，否则整组切换为
   纵向排列。四项均为至少 `44×44px` 的真实 button。在非 phone-toolbar 的可悬停设备
   上，默认仅显示图标，hover 和键盘 focus-visible 显示当前 locale 的完整标签；
   无悬停能力的触控界面及 iPhone toolbar 直接显示完整标签：
   英文 `Capture / Review / Discover / Share as card`，中文 `随手记下 / 审阅 / 发现关联 /
   分享为卡片`。视觉方向不得改变逻辑、键盘或焦点顺序。

## Consequences

- Product behavior: PA 多一个低打扰的内容复用出口；Chat 动作保持完成后出现，Pagelet
  只分享当前可见且非 Prepared read-only 的 findings，编辑器选区入口仍由用户主动控制；
  Action Ring 增加第四项 Share，并以 selection-first、current-note fallback 保持一步可达。
- Architecture / data / safety: 新增共享 card renderer/paginator/exporter；PA-owned resolver
  限定显式资源并在 capture 前本地化，SnapDOM 只负责稳定 DOM → 固定像素 PNG。依赖的
  窄例外、固定版本和真实 community/mobile gate 由当前 Architecture、tests 与验证清单约束。
- Compatibility / migration: 无 setting 或 persisted-state migration；Modal 内目录选择与分享者名字均不持久化；桌面和移动端共享
  数据契约，移动端 clipboard 不可用时仍可显式保存。只随包提供思源宋体子集，
  不新增外部字体依赖或网络权限。
- Work created or removed: B-124 原交付已完成实现、验证与显式 closeout，稳定行为吸收到
  当前契约与验证清单。2026-10-15 起的署名、脚注、独立图表与后续控制页、纸面、外观
  修订复用 B-124；稳定产品边界由本决定、Product Spec 和 Architecture 承接，
  [修订验收记录](../../development/validation/pagelet-smoke-checklist.md#2026-10-24--b-124-sharer-interaction-closeout)
  单独记录本轮交互、复用证据及收尾范围，不以原交付证据冒充本次修订完成。

## Revisit Trigger

- 真实使用证明 `1080×1440` 不适合主要分享目的，需要新的比例/模板选择。
- 用户需要持久保存目录或分享者名字偏好，或替换产品品牌、上传自定义 logo、修改颜色、
  字体、来源标签或无品牌导出。
- 第三方插件视图、交互组件或嵌套资源无法以可接受的失败语义捕获。
- 用户明确要求系统 share sheet 或外部发布，并接受对应账号、权限与失败恢复设计。

## Traceability

- Product Spec: [B-124 Share Card Product Spec](../specs/pa-share-card-product-spec.md)
- Current Architecture: [Share Card Architecture](../../architecture/share-card-architecture.md)
- Validation evidence: [Pagelet and Share Card smoke checklist](../../development/validation/pagelet-smoke-checklist.md)
- Source request: User request 2026-08-04；content/media option C and capture runtime option A selected 2026-08-05；Action Ring/source/visual/font/layout/pagination amendment approved 2026-08-06；current `master` behavior selected as final authority 2026-08-07；Modal visibility and inspect-only zoom confirmed 2026-09-17；default EZ/custom-name/clear-to-restore preview confirmed and implementation authorized 2026-10-15
- Footnote placement: User request 2026-10-15 explicitly selects one complete end-of-batch footnote section with stable body numbering; earlier full-fidelity approval did not specify footnote placement.
- Independent diagram fitting: User request 2026-10-15 explicitly permits proportional whole-diagram shrinking after the approximately 62% / 24px-to-15px readability tradeoff was disclosed; applies to the admitted complete TABLE diagram, not mixed prose or arbitrary HTML.
- Supersedes / superseded by: supersedes the design assumptions in the removed original implementation draft; none otherwise
