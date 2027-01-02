# Active Decision Register

Document status: Current
Updated: 2027-01-02
Authority: PA 跨 feature 的当前产品、架构和延期决策 repo-local 摘要。

本文件与 [Decision index](./decisions/README.md) 是仓库内权威。Chat、Issue、Claude/Codex Memory 或其他外部工具只能提供输入；若外部记录与本文件、Accepted Decision 或当前 Product Spec 冲突，必须先在仓库内完成 Decision/Spec 校准。

## 使用规则

- `DEC-xxx` 是稳定搜索 ID，不因文件移动而改变。
- 需要保留 Context、备选方案、后果或重启条件的决定，必须有独立 Decision Record。
- 小型长期约束可以只保留在本 register，但仍需 repo-local 依据。
- 已完成计划不属于 active decision；历史证据进入 Archive。
- Product Spec 对具体 feature 行为更详细；本 register 不复制完整设计。

## Active Product Decisions

| ID | Decision | Boundary / rationale | Current evidence | Revisit trigger |
| --- | --- | --- | --- | --- |
| DEC-090 | 拾页统一详情 | 双端共用 Detail 和速记、发现、分享。发现逐份交付，提醒跟随笔记，本机保留最近一轮成果及阅读位置 | [Decision](./decisions/dec-090-pagelet-detail.md) · [Spec](./specs/pagelet-detail-product-spec.md) · [验收](../archive/2027/b209-pagelet-detail-validation.md) | 入口不可达、来源越权、跨笔记串读或有效成果丢失 |
| DEC-089 | PA 设置按功能导航 | 方案 B 接续 DEC-029/033/076/079 的首页折叠与入口归属。Memory、拾页直接进入详情，简单开关直接操作。保留能力、权限和已有配置 | [Decision](./decisions/dec-089-settings-by-feature.md) · [Spec](./specs/pa-settings-by-feature-product-spec.md) | 功能不可达、摘要与生效状态不符、返回丢失草稿或操作范围改变 |
| DEC-088 | Membase 笔记共享 | 整篇共享与目录授权。多库写入跟随 Writes go to，先传后清理同库旧版。主动移除一次确认同一库内的同源副本 | [Decision](./decisions/dec-088-membase-note-sharing.md), [Spec](./specs/pa-membase-note-sharing-product-spec.md) | 目标路由、Files 查找能力或删除授权语义改变 |
| DEC-087 | Chat 通知跟随发起视图 | 双端通知按 Chat 面板布局，其他入口不变 | [Decision](./decisions/dec-087-chat-notifications.md), [Spec](./specs/pa-chat-notifications-product-spec.md) | 展示调整涉及其他入口、取消权限或告知条件 |
| DEC-086 | Chat 输入区常驻用量入口 | 图片与「更多」相邻，圆环常驻且唯一，发送与停止按草稿和回合状态出现 | [Decision](./decisions/dec-086-chat-composer-controls.md), [Spec](./specs/pa-chat-composer-controls-product-spec.md) | 调整布局需要改变现有工具的可达性或用量披露规则 |
| DEC-085 | 第二轮社区复查目标 | 继承 B-201 的产品兼容性边界，分别核验约 50 条的目标和 Review 评级 | [Decision](./decisions/dec-085-community-review-warning-target.md), [Spec](./specs/pa-community-review-warning-target-product-spec.md) | 修复需改变产品能力，或达到数量目标后公开评分卡仍提示 Caution |
| DEC-084 | 社区告警修复兼容性 | 分批修复 175 处，保留 20 处标签配色 `:has()` 和 2 处分享卡冻结动效的 `!important`，本次回归证据临时保存 | [Decision](./decisions/dec-084-community-warning-compatibility.md), [Spec](./specs/pa-community-warning-compatibility-product-spec.md) | 消警要求改变现有行为，或维护者另行要求评估保留项 |
| DEC-083 | Chat 模型窗口与用量提示 | 连接自动识别、未知统一按 200k 规划，手动可恢复；有可靠分母才显示占比 | [Decision](./decisions/dec-083-chat-model-context-window.md), [Spec](./specs/pa-chat-model-context-window-product-spec.md) | 部署限额与目录出现可复现差异，或需改变元数据查询边界 |
| DEC-082 | PA 自主归纳与洞察记忆 | 过去的洞察可以辅助眼前判断；长期默认需明确意图，聊天与记忆分别删除 | [Decision](./decisions/dec-082-pa-agent-insight-memory.md), [Spec](./specs/pa-agent-insight-memory-product-spec.md) | 用户纠正后仍沿用旧归因、提醒打扰当前任务，或需要扩大历史来源与后台学习范围 |
| DEC-081 | PA Agent 前台性能 | 按有效交付和恢复提交衡量性能，允许正文查询显式返回原句与出处 | [Decision](./decisions/dec-081-pa-agent-foreground-performance.md), [Spec](./specs/pa-agent-foreground-performance-product-spec.md) | D3 暂缓，待实测能量化首条合格引文可提前的秒数后由维护者决定排期 |
| DEC-080 | Chat 确认后后台准备 Memory | 准备与检索期限分离、真实取消和进度恢复；不扩展Pagelet/任务框架 | [Decision](./decisions/dec-080-memory-preparation-lifecycle.md), [Spec](./specs/pa-memory-preparation-lifecycle-product-spec.md) | 必须改变来源/成本/生命周期边界 |
| DEC-079 | Settings AI 配置分层与一致导航 | 保留直接模型编辑、连接与用途草稿分离、统一图标和六项补充。总览摘要和导航按 DEC-089 | [Decision](./decisions/dec-079-settings-ai-configuration-ux.md), [Spec](./specs/pa-settings-ai-configuration-ux-product-spec.md) | 现有 owner 无法实现路径，或必须改变有效能力／数据／成本／权限边界 |
| DEC-078 | SDK协议复用与Agent边界 | OpenAI统一Responses、Custom固定Chat Completions、其它服务复用SDK；PA拥有结果与harness，无存量模型迁移 | [Decision](./decisions/dec-078-sdk-protocol-and-agent-boundary.md), [Spec](./specs/pa-sdk-protocol-agent-boundary-product-spec.md) | SDK无法兑现已选协议／数据契约，或需要新的provider、Custom Responses及远端会话 |
| DEC-077 | 多服务连接与Memory保留 | 一项默认、三用途可独立；按需准备、各profile保留；OpenAI三类图片，禁止隐式fallback | [Decision](./decisions/dec-077-multi-provider-connections.md), [Spec](./specs/pa-multi-provider-connections-product-spec.md) | 实际接口迫使能力/数据/费用偏差，或新增自动清理/设备独立选择需求 |
| DEC-076 | Settings 按任务分层与图谱初始自适应 | 四组导航由 DEC-089 接续。保留 Policy model 和有效偏好，内部详情保护草稿，旧图谱宽高退出，兼顾双语双端 | [Decision](./decisions/dec-076-settings-ux-and-adaptive-graph.md), [Spec](./specs/pa-settings-ux-product-spec.md) | 有效配置不可达、草稿丢失、来源范围漂移，或图谱／窄屏操作越界 |
| DEC-075 | 第一批旧入口与保留代码清理 | 仅退役指定七命令、无效设置/跳转、旧 Operations 设置链与 Pagelet 专用关联；热键兼容取舍已批准，历史数据和共享能力保持 | [Decision](./decisions/dec-075-legacy-surface-cleanup.md), [Spec](./specs/pa-bounded-code-cleanup-product-spec.md) | 发现有效生产/历史消费者，或用户明确需要恢复某个已退役入口 |
| DEC-074 | Chat 原生 Mermaid 自动开启 | 渲染前确保当前设备当前 vault 的宿主开关开启；保留原生渲染，无后台或新设置 | [Decision](./decisions/dec-074-chat-mermaid-auto-enable.md), [Spec](./specs/pa-chat-mermaid-auto-enable-product-spec.md) | 宿主配置接口变化、Allow 回归或需要 Chat 独立信任范围 |
| DEC-073 | Chat Canvas 生成时预览与原生打开 | Chat 保留生成时 JSON；默认路径可改，显式保存并在原生 tab 交互；后续打开最新文件 | [Decision](./decisions/dec-073-chat-canvas-preview-native-open.md), [Spec](./specs/pa-chat-canvas-preview-product-spec.md), [Architecture](../architecture/chat-canvas-preview.md) | 需要预览随文件更新、改变媒体/数据边界，或公共宿主接线无法兑现原生打开 |
| DEC-072 | 从 Pagelet 的发现继续思考 | 来源直达和继续输入为核心，附件全文稳定可读，原页查看为次级便利 | [Decision](./decisions/dec-072-pagelet-chat-continuation.md), [Spec](./specs/pagelet-chat-continuation-product-spec.md) | 真实使用证明附件全文与原生导航不足以支持继续思考 |
| DEC-071 | PA UI 状态与局部刷新 | 稳定组件、原生正文、交互暂停及本地恢复已交付；两项恢复策略由Owner后置 | [Decision](./decisions/dec-071-pa-ui-state-rendering.md), [Spec](./specs/pa-ui-state-rendering-product-spec.md), [Architecture](../architecture/pa-ui-state-rendering.md), [验证](../archive/2026/b181-ui-state-rendering-validation.md) | B-182/B-183恢复策略重新选择，交互暂停仍无法保护必要操作，或原生单次构建继续主导卡顿 |
| DEC-070 | Chat 渲染复用与生命周期性能优化 | 保留原生和完整内容，减少历史重建、分批恢复与无关观察；不含表格流式增量 | [Decision](./decisions/dec-070-chat-rendering-lifecycle-performance.md), [Spec](./specs/pa-chat-rendering-performance-product-spec.md), [验证](../archive/2026/b180-chat-rendering-performance-validation.md) | 需要改变内容/媒体/权限边界，或优化后仍由单条原生构建主导卡顿 |
| DEC-069 | Chat 表格显示兼容 | 结构识别后仅补显示副本的必要空行，保留原文、原生 renderer 与现有调度；稳定 DOM 为后续候选 | [Decision](./decisions/dec-069-chat-markdown-table-display-compatibility.md), [Spec](./specs/pa-chat-markdown-table-display-product-spec.md), [验证](../archive/2026/b179-chat-markdown-table-display-validation.md) | 新边界复现、兼容成本成为主要阶段或真实 Chat 大表格卡顿 |
| DEC-068 | Chat 本次修改单卡汇总 | 同一用户请求跨批次/SDK 汇总完整变化，整次「撤销 / Undo」保留原恢复保护；中英文、无持久历史或新事务系统 | [Decision](./decisions/dec-068-chat-request-change-summary.md), [Spec](./specs/pa-chat-request-change-summary-product-spec.md), [验证](../archive/2026/b178-chat-request-change-summary-validation.md) | 跨请求/持久恢复、局部 Undo 或现有 owner 无法兑现真实效果与恢复时另议 |
| DEC-067 | Pagelet 按笔记独立 Detail 与阅读布局 | Pet 直接打开或定位当前笔记；A/B 独立保留，提示跟随笔记；全 view/graph 保留，顶部导航与宽窄布局优化；必要洞察调用沿原准入，不新增生成或持久化体系 | [Decision](./decisions/dec-067-pagelet-note-detail-tabs.md), [Spec](./specs/pagelet-note-detail-tabs-product-spec.md), [验证](../archive/2026/b177-pagelet-note-detail-tabs-validation.md) | 标签覆盖、提示错位、阅读现场丢失或窄容器不可操作 |
| DEC-066 | Pagelet 入口与阅读闭环 | 短点阅读、长按快捷操作；已看可复访、新结果不打断正文；选中完整成果经来源准入实际交给 Agent；第二轮已交付，不扩大 B-175 | [Decision](./decisions/dec-066-pagelet-reading-loop.md), [Product Spec](./specs/pagelet-reading-loop-product-spec.md), [Architecture](../architecture/pa-agent-architecture-plan.md#pagelet-deep-insight-recovery), [历史验收](../archive/2026/b176-pagelet-reading-loop-validation.md) | 复访丢失、阅读跳动、交接内容或来源与实际入模不一致；更宽持久化/修改能力另行决定 |
| DEC-065 | Pagelet 自主发现闭环 | Agent 决定探索、深度与交付；可选完整文本暂存与检索恢复解耦，保留来源/权限和真实终态；第一轮已交付，后续阅读闭环由 DEC-066 接续 | [Decision](./decisions/dec-065-pagelet-autonomous-discovery.md), [Product Spec](./specs/pagelet-autonomous-discovery-product-spec.md), [历史验收](../archive/2026/b175-pagelet-autonomous-discovery-validation.md) | 有效成果丢失、来源或撤销失效、真实资源或交付阻断；不因个别答案不符偏好恢复语义规则 |
| DEC-064 | Obsidian 内部通用执行与资源 SDK | QuickJS Worker、广泛资源SDK、Agent自主及既有来源/Operations；Owner选A，第三方插件不作为本轮验收目标 | [Decision](./decisions/dec-064-obsidian-resource-sdk.md), [Product Spec](./specs/pa-obsidian-resource-sdk-product-spec.md), [Architecture](../architecture/obsidian-resource-sdk.md), [验证](../archive/2026/b174-obsidian-resource-sdk-validation.md) | 原生能力不能兑现既定范围，或需要插件服务、二进制写入、媒体理解及权限/兼容性变化 |
| DEC-063 | 单次 Operations 写入与原生移动 | 直接写入、review/现有 Undo、结果连续性和能力收敛；移动及移回调用宿主 API，引用维护由 Obsidian 负责，PA 不自建引用逻辑 | [Decision](./decisions/dec-063-direct-operations-and-native-move.md), [Product Spec](./specs/pa-direct-operations-product-spec.md), [验证与边界](../archive/2026/b173-direct-operations-validation.md) | 真实宿主接线不满足已定行为，或需要非 Markdown、跨 vault、持久恢复等新范围 |
| DEC-062 | PA Agent 工具混合披露 | 基础直供、完整短目录与批量加载已实现；真实绑定预披露；权限与效果事实独立于披露状态 | [Decision](./decisions/dec-062-agent-hybrid-tool-disclosure.md), [Product Spec](./specs/pa-agent-tool-disclosure-product-spec.md), [验证与边界](../archive/2026/b172-agent-tool-disclosure-validation.md) | 具体任务证明按需往返不划算、选择困难或目录规模成为主要负担 |
| DEC-061 | Agent 独立通用计算 | 独立计算工具，Agent 自主组合；固定 Pi/QuickJS 浏览器 Worker，无脚本内 PA 工具桥接 | [Decision](./decisions/dec-061-independent-agent-computation.md), [Product Spec](./specs/pa-independent-computation-product-spec.md), [验证与边界](../archive/2026/b170-independent-computation-validation.md) | 需要脚本 I/O、持久运行、新平台承诺或实际资源证据要求改变边界 |
| DEC-060 | PA prompt 精简与渐进披露 | 复用原生工具与 Skill/reference；Agent 自主选择；说明精简已交付，保留来源、完整查询和执行事实；M3 答复缺口按用户决定延期 | [Decision](./decisions/dec-060-agent-prompt-progressive-disclosure.md), [Product Spec](./specs/pa-agent-prompt-disclosure-product-spec.md), [验证与延期证据](../archive/2026/b171-agent-prompt-disclosure-validation.md) | 证据要求动态工具发现、能力可见性或产品边界变化；B-159 答复缺口在真实使用中遇到时再讨论 |
| DEC-059 | 条件查询完整笔记列表 | 一次查询完整许可范围，默认全部轻量结果；正文按需、官方 API、无候选截断补查流程 | [Decision](./decisions/dec-059-complete-note-query-results.md), [Product Spec](./specs/pa-complete-note-query-product-spec.md), [历史验收](../archive/2026/b169-complete-note-query-validation.md) | 真实资源或模型上下文容量阻止完整结果交付 |
| DEC-058 | Chat 内可解释的 THINKING 过程 | 细轨道、整轮耗时终态保留、Debug off 当前 reasoning、轻量历史；中英文随系统，不改变执行语义 | [Decision](./decisions/dec-058-chat-thinking-process.md), [Product Spec](./specs/pa-chat-thinking-process-product-spec.md), [Architecture](../architecture/pa-agent-debug-view.md#chat-thinking-投影与持久化), [B-168 validation](../archive/2026/b168-chat-thinking-process-validation.md) | 全文额外持久化/同步、新框架、独立后台任务或执行动作 |
| DEC-057 | Agent Debug 完整轨迹与双端查看 | 全Run树与统一时间轴，聚焦展开＋节点定位搜索；宽容器右侧详情、窄容器详情页；保留既有本地有界数据与执行隔离 | [Decision](./decisions/dec-057-agent-debug-explorer.md), [Product Spec](./specs/pa-agent-debug-explorer-product-spec.md), [Architecture](../architecture/pa-agent-debug-view.md), [B-167 validation](../archive/2026/b167-agent-debug-explorer-validation.md) | 全文/跨Run搜索、独立后台记录或现有预算内可操作性无法满足 |
| DEC-056 | 默认关闭的 PA 标签外观 | 用户主动开启后完整标签名称固定九色，父子独立；保留原生交互，关闭恢复当前主题/snippets；不扩大至通用 chip 或标签导航列表 | [Decision](./decisions/dec-056-opt-in-tag-appearance.md), [Product Spec](./specs/pa-tag-appearance-product-spec.md) | 需要扩大表面、改变名称映射、默认启用或新增逐标签配置 |
| DEC-055 | PA Agent 快照执行与完整 Debug | 当前生成及重试沿用快照，配置变化下一 loop 收起受影响旧材料；完整文本/reasoning/工具历史本地保存，媒体仅引用指纹 | [Decision](./decisions/dec-055-agent-snapshot-execution-and-debug-history.md), [Product Spec](./specs/pa-agent-snapshot-execution-product-spec.md), [Architecture](../architecture/pa-agent-architecture-plan.md#source-and-trust-boundaries), [Validation](../archive/2026/b165-agent-snapshot-execution-validation.md) | 新增媒体副本、同步、独立动作权限或紧急撤销能力 |
| DEC-054 | Memory marker 异常优先复用本地数据 | marker/设备 ID 异常不单独触发全量重建；复用当前 scope 的兼容数据和既有 Update，不扩展一般恢复或授权 | [Decision](./decisions/dec-054-memory-marker-recovery.md), [Product Spec](./specs/pa-memory-marker-recovery-product-spec.md) | 实施发现必须改变持久化格式、维护授权或 guard 语义 |
| DEC-053 | 精简 Ghost 同步与人工上线 | note 唯一内容源、人工上线；可选站点图片限额，草稿未知先核实、仍未知可顺序重试并接受重复资源；无持久恢复 | [Decision](./decisions/dec-053-lean-ghost-publishing.md), [Product Spec](./specs/pa-ghost-blog-publishing-product-spec.md) | Ghost 提供请求幂等／状态查询，或用户改变恢复与重复草稿取舍 |
| DEC-052 | Open prepared review 沿用深度发现 | 2026-10-06 接受兼容路由与可能的 API 调用；该 ID 的保留由 DEC-075 接续并退役，Open Pagelet 零调用仍保留；原批准及证据不回写 | [Decision](./decisions/dec-052-prepared-review-deep-discover-route.md), [Pagelet guide](../guides/pagelet-user-guide.md) | 用户明确需要恢复该入口或独立缓存查看能力 |
| DEC-051 | 必要确认与合同接续 | 明确请求不重复确认；手动无累计额度；自动12/36默认；旧合同按真实入口接续；Writing/Ghost/来源边界保留 | [Decision](./decisions/dec-051-proportionate-confirmation-and-contract-alignment.md), [Product Spec](./specs/pa-contract-alignment-product-spec.md) | 实际成本/资源证据支持调整，或需要扩大数据/发布/恢复范围 |
| DEC-050 | 笔记图片联合删除与一键撤销 | 共享引用阻止联合删除并提示；当前 Undo 窗口恢复原附件与笔记，不增持久恢复目录 | [Decision](./decisions/dec-050-note-image-removal-and-undo.md), [Product Spec](./specs/pa-note-image-removal-product-spec.md) | 需要跨重载恢复、新引用核查权限或改变平台/删除设置边界 |
| DEC-049 | PA Agent command统一职责与交互 | command任务契约、Agent语义/纠错、Host harness、Tool领域事实；先设计/流程，再框架/领域，权限保持 | [Decision](./decisions/dec-049-command-agent-host-tool-contract.md), [Product Spec](./specs/pa-agent-command-contract-product-spec.md) | 需要改变领域权限、费用、数据、兼容或引入新运行/存储层 |
| DEC-048 | Context 保留合法执行事实 | 四域统一获准状态、现有会话最小落盘与压缩摘要；不扩大权限或新增 ledger | [Decision](./decisions/dec-048-action-facts-and-context-continuity.md), [Product Spec](./specs/pa-action-continuity-product-spec.md) | 需要新存储层、扩大来源或动作权限时先交 Owner 决定 |
| DEC-047 | Agent 非阻塞执行 | 原生 UI、编辑和保存优先；B-155 历史交付保持；动态来源复核目标由 DEC-055 局部接续 | [Decision](./decisions/dec-047-agent-responsive-execution.md), [Product Spec](./specs/pa-agent-responsive-execution-product-spec.md), [Successor](./decisions/dec-055-agent-snapshot-execution-and-debug-history.md) | 实际仍有不可分割纯计算阻塞 renderer 时，仅隔离该计算 |
| DEC-046 | 笔记最终差异与双入口审阅 | 按笔记初末态、Chat 紧凑差异与手动 tab、上下字词高亮；DEC-051 接续必要确认，当前明确修改无需整批二次确认，仅预览不执行。Operations 不再持久审计，不扫描或清理旧目录 | [Decision](./decisions/dec-046-note-change-review-and-audit-retirement.md), [DEC-051](./decisions/dec-051-proportionate-confirmation-and-contract-alignment.md), [Product Spec](./specs/pa-note-change-review-product-spec.md) | 审阅方式不足以核对改动，或 Owner 重新要求局部接受/持久历史 |
| DEC-045 | Ghost 内容转换与外发边界 | 转换、图片、渲染依赖和来源保护保留；历史流程/恢复由 DEC-053 局部接续，不以 B-153 历史验收证明精简目标已交付 | [Decision](./decisions/dec-045-ghost-blog-publishing.md), [Successor](./decisions/dec-053-lean-ghost-publishing.md) | 需要改变内容/媒体、外发或平台范围 |
| DEC-044 | 统一 Chat 生图与内容配图 | 单一 CreateImage、明确全文/选区、保留 Featured 专用调用；command 收敛为快捷入口，显式保存 | [Decision](./decisions/dec-044-unified-chat-image-creation.md), [Product Spec](./specs/pa-unified-chat-image-creation-product-spec.md) | 来源、专用描述质量或旧选项无法保全，或拟合并独立提炼调用 |
| DEC-043 | PA Agent 问答范围与 Runtime 演进 | B-149 已交付三种显式范围与 runtime；当前生成/重试不追溯撤销、配置下一 loop 更新由 DEC-055 局部接续；其余范围与预算保持 | [Decision](./decisions/dec-043-agent-runtime-evolution-and-source-scope.md), [Product Spec](./specs/pa-agent-runtime-evolution-product-spec.md), [验证记录](../archive/2026/b149-pa-agent-runtime-evolution-validation.md), [Successor](./decisions/dec-055-agent-snapshot-execution-and-debug-history.md) | 跨范围连续性阻断核心任务、无法证明实际输入边界，或真实资源证据要求改变预算 |
| DEC-042 | PA Agent 取材边界与可调整计划 | B-146 已本地验收并 closeout：Agent 自主取材并遵循自由语言限制；Host 不以模型声明硬拦普通读取，保留明确权限与高后果保护。显式范围已由 DEC-043/B-149 局部接续，不改写 B-146 交付事实 | [Decision](./decisions/dec-042-agent-task-source-boundary.md), [Product Spec](./specs/pa-agent-task-source-boundary-product-spec.md), [Architecture](../architecture/pa-agent-architecture-plan.md#task-source-and-writing-output), [Validation](../archive/2026/b146-agent-task-source-boundary-validation.md) | 受保护内容、额外外发或独立权限边界发生变化 |
| DEC-041 | Agent 可视化 Debug 与本机历史 | 期限/容量/显式清理保留；数据由 DEC-055 接续，查看布局/导航目标由 DEC-057 接续，媒体仍不复制 | [Decision](./decisions/dec-041-agent-debug-view-and-local-history.md), [历史基线规格](./specs/pa-agent-debug-view-product-spec.md), [Data successor](./decisions/dec-055-agent-snapshot-execution-and-debug-history.md), [UI successor](./decisions/dec-057-agent-debug-explorer.md) | 存储/性能无法满足边界，或需媒体本体、同步/导出及全后台覆盖 |
| DEC-040 | 以完成任务为目标的可恢复 Agent | B-144 已交付普通 Chat 已读版本、自主恢复、单次模型/同步远程尝试默认 30 分钟；前后台受控并发且不因后台身份减预算；领域交付、真实结果、重载后用户继续 | [Decision](./decisions/dec-040-recoverable-agent-execution.md), [Product Spec](./specs/pa-recoverable-agent-execution-product-spec.md), [Runtime lifecycle](../architecture/pa-agent-runtime-lifecycle-plan.md) | 真实能力不支持已确认边界，或 Owner 要求跨重载自动续跑/改变成本与授权策略 |
| DEC-039 | Plugin shell 行为保持重构与三项局部生命周期修复 | 正常功能/数据/权限/恢复不变，现有 Host 优先；先复现修复再迁移，不重排全局生命周期或追求启动提速 | [Decision](./decisions/dec-039-plugin-shell-refactor.md), [Product Spec](./specs/pa-plugin-shell-refactor-product-spec.md) | 真实证据要求扩大缺陷修复、改变行为/存储/权限/关键时序 |
| DEC-038 | Chat 内置图片生成与连续编辑 | 显式/自然语言入口、Wan、独立或复用的统一图片连接、原图和版本保留、后台任务及有依据恢复；不自主增加付费生成 | [Decision](./decisions/dec-038-chat-image-generation.md), [Product Spec](./specs/pa-chat-image-generation-product-spec.md) | 接口或平台不能满足验收，或需新增 provider/外发/费用/同步边界 |
| DEC-037 | PA Agent 基础能力与自主规划 | 取消 Operations/Memory 规划性开放门；日期由主 Agent 选择并说明，不确定时询问；保留来源、确认与治理规则 | [Decision](./decisions/dec-037-pa-agent-essential-capabilities.md), [Product Spec](./specs/pa-agent-essential-capabilities-product-spec.md) | 基础组合不足或必须改变权限/数据边界 |
| DEC-036 | Share Card 统一复印强度 | 深浅色均使用 75% Xerox 文字效果。预览和导出一致，无印刷选择器 | [Decision](./decisions/dec-036-share-card-print-styles.md), [Product Spec](./specs/pa-share-card-print-styles-product-spec.md), [Architecture](../architecture/share-card-architecture.md) | 小字号可读性、位移裁切或跨引擎结果不可接受，或需要持久默认/自定义参数 |
| DEC-035 | 有界清理与 Pagelet 旧范围控件退役 | 旧范围控件退役，活动笔记 anchor、跨笔记 Deep Discover、来源/上下文及外围功能保留；仅 DEC-075 所列七命令和专用链的保留约定被新决定接续 | [Decision](./decisions/dec-035-bounded-cleanup-and-pagelet-scope-retirement.md), [Product Spec](./specs/pa-bounded-code-cleanup-product-spec.md) | 实际需求要求手选范围，或候选清理发现有效消费者/兼容责任 |
| DEC-034 | 主 Agent 语义决策、个性化取材边界与默认学习 | 主 Agent 统一理解咨询、取材、创作与 Operations 提议；宿主逐次重验物理发送来源，作品由专用通道交付并保留 legacy reader、恢复和降级边界。旧 track 不重开 | [Decision](./decisions/dec-034-unified-agent-task-execution.md), [Product Spec](./specs/pa-unified-task-execution-product-spec.md), [B-135 validation](../archive/2026/b135-unified-task-execution-validation.md) | 来源、权限、默认迁移或可靠交付不能满足已确认边界 |
| DEC-033 | 设置面向普通用户，必要机制内置，废弃开关不再参与运行 | 2026-09-09 修订为长期提取与本地习惯学习分别默认开启、独立关闭/暂停和首次透明说明；不伪造用户确认，迁移不得复活真实停用。默认与旧值迁移已由 B-135 交付；清理仍仅限明确撤销项 | [Decision](./decisions/dec-033-simple-settings-and-unified-defaults.md), [Product Spec](./specs/pa-simple-settings-product-spec.md), [B-135 validation](../archive/2026/b135-unified-task-execution-validation.md) | 默认策略造成异常成本、功能缺失或权限扩大 |
| DEC-032 | Context 可靠性和长会话连续性分别验收，长期 Memory 保持独立 | 完整原文与可逆表示优先，超限时采用有来源的结构化会话/工具摘要；不引入工具归档或执行恢复 | [Decision](./decisions/dec-032-context-reliability-and-conversation-continuity.md), [Product Spec](./specs/pa-context-management-product-spec.md) | 摘要遗漏重要语义或递归漂移，或存在独立重启续跑需求 |
| DEC-002 | 产品北极星是“随手记下，需要时自然浮现”，设计约束是“安静且可信” | 优先用户真实笔记的轻量 Capture 与有证据的自然返回 | [North Star](./pa-product-north-star.md) | 用户明确选择新的产品方向 |
| DEC-003 | 保留“管理工具 + AI Chat/Memory”双产品线，不拆分插件；资源优先 AI 侧 | 管理能力仍是产品边界，AI 侧承担主要新增价值 | [Decision Record](./decisions/dec-003-dual-product-line.md), [Product IA](./pa-product-information-architecture-spec.md) | 用户明确批准拆分或产品定位改变 |
| DEC-004 | Quiet Recall 候选来自整个 vault，使用打开笔记、保存后自然间隙与快捷键等低打扰触发 | 回忆自己的内容，不制造待处理队列 | [Quiet Recall Spec](./specs/pa-quiet-recall-insight-timing-product-spec.md) | Dogfood 证明触发负担高于返回价值 |
| DEC-005 | 长期提取默认开启，Memory 按 effect/risk 自动处理并可检查、纠正、撤销 | DEC-033 的 2026-09-09 修订保留独立关闭/暂停与首次透明说明；不采用逐条 clickworker 确认，显式风格和高后果动作仍按原权限治理 | [Decision Record](./decisions/dec-005-memory-governance.md), [DEC-033](./decisions/dec-033-simple-settings-and-unified-defaults.md), [Memory Control Center](./specs/pa-memory-control-center-product-spec.md) | 真实安全事件或用户研究否定当前治理模型 |
| DEC-009 | Pagelet 保持安静、可忽略的 Pet/Bubble/Review delivery 模型 | 不把独立 AI 功能按钮和队列重新堆回 surface | [Pagelet Product Design](./pagelet-product-design.md) | 当前 delivery 无法满足真实 Capture/Recall 需求 |
| DEC-014 | Operations Agent 的有界 Chat / Pagelet 写入 | 共享 Chat 的当前明确修改、预览、真实结果与 Undo 保留；持久审计由 DEC-046 退役，旧设置链与 Pagelet 专用关联链由 DEC-075 退役；live availability、写权限、历史数据保持 | [Decision Record](./decisions/dec-014-defer-operations-agent.md), [DEC-050](./decisions/dec-050-note-image-removal-and-undo.md), [DEC-051](./decisions/dec-051-proportionate-confirmation-and-contract-alignment.md), [DEC-046](./decisions/dec-046-note-change-review-and-audit-retirement.md), [当前架构](../architecture/pa-agent-architecture-plan.md#operations-agent-providers) | 真实 dogfood/安全证据要求缩窄，或 owner 评估额外写入 |
| DEC-017 | 旧 Scope Recap 的有界后台准备合同 | 记录独立管线在 provider 配置后预先准备高意图 scope 的历史选择；[当前 Recap 命令与方法](../../src/pagelet/orchestrator.ts)均路由显式 Deep Discover，本条不证明旧 producer 仍运行，也不恢复旧额度或范围控件 | [Decision Record](./decisions/dec-017-default-background-recap-preparation.md), [Scope Recap Spec](./specs/pa-scope-recap-theme-summary-product-spec.md), [DEC-023](./decisions/dec-023-shared-pagelet-provider-first-use.md) | 成本、资源、隐私或低价值 dogfood 信号证明默认开启负担更高 |
| DEC-018 | 旧 Scope Recap 的高价值轻提示合同 | 原高价值门保留为历史取舍，不证明当前存在独立 producer；DEC-075 退役对应设置 UI 和指定命令，保留旧值读取与有效共享消费者，当前发现沿 Deep Discover | [Decision Record](./decisions/dec-018-quality-gated-scope-recap-hints.md), [Scope Recap Spec](./specs/pa-scope-recap-theme-summary-product-spec.md), [当前入口](../../src/pagelet/orchestrator.ts) | 提示干扰高于价值、质量门长期不触发或统一提示策略证明更优 |
| DEC-019 | 旧 Scope Recap 的分层降级合同 | 保留旧管线的 last-valid artifact 与本地 scope 说明设计；当前普通 Recap 已转显式 Deep Discover，按其来源、缓存与实际运行结果展示，本条不承诺旧 Prepared Scope Recap 界面仍可达 | [Decision Record](./decisions/dec-019-honest-layered-recap-fallback.md), [Scope Recap Spec](./specs/pa-scope-recap-theme-summary-product-spec.md), [当前入口](../../src/pagelet/orchestrator.ts) | 本地概览被误解为洞察、没有定向价值或 artifact freshness 产生误报 |
| DEC-020 | 旧 Quiet Recall 逐候选独立 AI 评估与后继适用性 | DEC-051 将 5 候选改为可调整默认，取消字符正则语言拒绝与重试；旧合法消费者的结构校验及 10/hour、50/day 实际调用预算保留。普通入口已转统一发现，本条不恢复旧 evaluator，也不把旧调用桶当作当前 Deep Discover 预算 | [Decision Record](./decisions/dec-020-independent-quiet-recall-evaluation.md), [DEC-024](./decisions/dec-024-quiet-recall-cold-semantic-retrieval.md), [DEC-051](./decisions/dec-051-proportionate-confirmation-and-contract-alignment.md), [Quiet Recall Spec](./specs/pa-quiet-recall-insight-timing-product-spec.md) | 真实成本/延迟频繁阻断高价值 Recall，或 batch 在质量与失败隔离上达到同等结果 |
| DEC-021 | Pagelet UI/UX 按真实界面证据分阶段修复 | 真机菜单触控、Recap 首屏价值、motion、状态、布局与可读性已按 B-118 完成实现和授权范围内验证；SG-01..07 均已有决定或 disposition，DEC-023/DEC-024 固定 provider trust 与 Quiet Recall semantic boundary。iPhone 浅横屏本轮为用户明确接受的 `NOT TESTED`，不冒充 PASS | [Decision Record](./decisions/dec-021-evidence-led-pagelet-ui-ux-hardening.md), [B-118 Product Spec](./specs/pagelet-ui-ux-hardening-product-spec.md), [DEC-023](./decisions/dec-023-shared-pagelet-provider-first-use.md), [DEC-024](./decisions/dec-024-quiet-recall-cold-semantic-retrieval.md) | 真机证据要求重构事件模型，或已定产品语义需要重新讨论 |
| DEC-022 | Graph、Pattern 与 Maintenance 使用有界、来源支持的 AI 增强；Writing Insight 延期 | 结构结果始终先行；标准 provider scope 默认开启并复用共享首次通知，broad/sensitive/costly 逐次确认；Maintenance AI 只预览，只有既有 move 可 confirm/apply/undo | [Decision Record](./decisions/dec-022-bounded-insight-enhancement-layer.md), [B-119 Product Spec](./specs/pa-insight-enhancement-layer-product-spec.md) | Dogfood 证明 Writing 有独立低负担价值、预算失配，或需要更宽写权限 |
| DEC-023 | Pagelet provider 路径共享首次非阻断通知 | 配置 provider 后的来源权限与必要外发告知继续适用。DEC-051 已撤销按来源篇数确认；旧 foreground Review / generic preload envelope 不覆盖当前统一发现入口，退役 producer 不因此恢复。必要确认依据真实歧义、超授权或超已接受费用范围；provider 信任不授予写权限 | [Decision Record](./decisions/dec-023-shared-pagelet-provider-first-use.md), [DEC-051](./decisions/dec-051-proportionate-confirmation-and-contract-alignment.md), [Data Boundary](./specs/pa-data-boundary-product-spec.md) | 隐私事件、opt-out 失效，或实际来源/preload envelope 无法控制风险与成本 |
| DEC-024 | 旧 Quiet Recall 冷语义检索的实际调用预算 | 记录旧 pure-semantic evaluator 的冷 query embedding、10/hour、50/day bucket 与 metadata 降级边界；与 DEC-020 同属旧消费者约束，不作为当前统一 Deep Discover 的预算或普通 Recall 入口说明 | [Decision Record](./decisions/dec-024-quiet-recall-cold-semantic-retrieval.md), [Quiet Recall Spec](./specs/pa-quiet-recall-insight-timing-product-spec.md), [当前入口](../../src/pagelet/orchestrator.ts) | 本地 query embedding 达到同等质量，或空检索持续挤压高价值 evaluator 预算 |
| DEC-025 | Pagelet 已看内容不再主动重复 | 设备本地 fingerprint 只抑制同类型同内容的主动重复，seen 不过滤显式查看。短点阅读与长按三项操作由 DEC-066、DEC-090 接续 | [Decision Record](./decisions/dec-025-consumption-aware-pagelet-delivery.md), [B-121 Product Spec](./specs/pagelet-attention-aware-delivery-product-spec.md), [DEC-066](./decisions/dec-066-pagelet-reading-loop.md), [DEC-090](./decisions/dec-090-pagelet-detail.md) | 主动重复或跨设备已看需求 |
| DEC-026 | Share Card 使用本地、显式导出的完整渲染卡片 | 各入口共享固定卡片和显式 Copy/Save。深浅色优先系统楷体，回退随包思源宋体。深色使用夜松墨旧书页，保留 25% 折痕。保留图片、Vault Embed 与图表。PA 本地化显式资源后使用 SnapDOM 2.23.2，禁用 proxy 和外部字体 | [Decision Record](./decisions/dec-026-local-share-card.md), [B-124 Product Spec](./specs/pa-share-card-product-spec.md), [Share Card Architecture](../architecture/share-card-architecture.md), [DEC-025](./decisions/dec-025-consumption-aware-pagelet-delivery.md) | 真实 compatibility/community/font/mobile gate 失败，或需改变来源优先级、媒体保真、资源权限、视觉身份、目录策略、字号或 capture runtime |
| DEC-027 | 检索采用有界、汇合感知的单次恢复 | 保留 SQLite FTS5 BM25 + RRF，并选择 index/query 同构、保持连续文字相邻关系的 `CHAR-PHRASE` CJK profile；多字段、AND/OR、pool/fusion 继续证据校准，暂不新增 semantic rewrite 或重型 sparse engine。policy model 已配置时用于 rerank，否则使用 Chat model；只有有效显式 `none_relevant` 可过滤，其他异常 fail open。有效 reranker 可自由混排 direct/graph；fail-open 是 direct hybrid 后接 graph cosine，不做跨 origin decay 或 graph reservation。Graph expansion 使用 additive Local / Deep Breadth / Convergence 三 lane；每条合格 lane 最多提名一个、overlap 不补债，余量按 cosine，graph 总量仍≤6。最多一个 excluded Markdown 可作零内容 opaque bridge。Chat/Pagelet retry 由各自 run-scoped Host owner 限制一次，Pagelet 每 run 返回 0–2 个独立验证 insights；OD-05A 已确认 same-query 恢复。B-125 implementation/validation 与四项 owner rollout disposition 已关闭；2026-09-04 起 DEC-031 作为 B-125 dated amendment 承接不改算法的 shipping-default | [Decision Record](./decisions/dec-027-bounded-retrieval-recovery.md), [Active Vault Indexer](./specs/pa-active-vault-indexer-product-spec.md#101-b-125-scoped-retrieval-optimization), [VSS Architecture](../architecture/vss-sqlite-wasm-architecture.md), [B-125 closeout evidence](../archive/2026/b-125-retrieval-optimization-closeout.md) | CHAR substring collision 在 hybrid/rerank 后仍不可接受、CJK/title/heading fixtures 仍漏召回、derived FTS 成本过高、lane 提名持续挤掉更强语义候选、opaque bridge 泄漏或漂移、第二 insight 重复且无新增价值，或预算持续截断高价值证据 |
| DEC-031 | B-125 四项检索能力在受支持平台默认开启 | 只有明确 macOS/Linux/iOS platform identity 时，`lexicalProfile`、`strictReranker`、`graphPpr`、`relaxedRecovery` 才使用独立版本化 build default `true`；Win32/Android 和无 allowlist signal 的 unknown/partial identity 通过 `windows` / `android` / `unsupported` mask 强制 all-false 并保留 direct/vector。Sparse raw boolean 保留显式 `false` 逐项回滚，缺失/invalid 使用 build default，不回填持久化。不增 Settings UI、Beta-only 特判或算法/provider/Data Boundary/预算变更 | [Decision Record](./decisions/dec-031-b125-retrieval-shipping-default.md), [B-125 Product Spec amendment](./specs/pa-active-vault-indexer-product-spec.md#102-b-125-shipping-default-amendment), [B-125 最终验证](../archive/2026/b125-retrieval-shipping-default-validation.md), [VSS Architecture](../architecture/vss-sqlite-wasm-architecture.md) | 受支持平台出现可重复 crash/hang、索引损坏/失控增长、cancel/late-result 越界、实质延迟/UI/质量回归，或需要扩大到 Android/Win32 |
| DEC-028 | 首次 Memory 构建采用静默后台准备 | Owner 于 2026-08-11 明确选择：首次 Chat 触发一个 whole eligible vault 后台 rebuild，跳过 Approval Modal 并立即 answer-now；同日后续选择 marker unknown 时 fail closed。Destructive rebuild 必须先 durable 保存 retry state 与原 recovery reason，并 hydrate/prove-absent 或 invalidate marker；失败时 old index/marker 保留且 reset/provider 为 0。Abort/total failure 保留原 reason，policy/lifecycle admission 失败补偿为 non-ready；只有完整 admitted durable usable success 才清 guard 并升级 auto-refresh。Recovery/manual/costly rebuild 仍阻断确认 | [Decision Record](./decisions/dec-028-silent-memory-auto-prepare.md), [B-126 Product Spec](./specs/pa-silent-first-use-memory-preparation-product-spec.md), [VSS Architecture](../architecture/vss-sqlite-wasm-architecture.md), [Local State](../architecture/vss-local-state-plan.md), [Embedding Refresh](../architecture/vss-embedding-refresh.md) | 隐私法规变化要求 explicit opt-in；用户反馈显示 silent build 造成意外成本或混淆；total failure 率过高需要 fallback 到确认流程 |
| DEC-029 | Chat 内完成常用 AI 配置，并让首次 Settings 聚焦 AI Provider | Owner 于 2026-08-23 选择保留 PR #378 的有界 inline setup：Qwen 中国/国际与 OpenAI preset、token-only 与 existing-token reuse、明确 user action 才探测未知 token、失败补偿且不虚假成功；首次设置按 DEC-089 固定 AI 首行并取消一级折叠。Custom/advanced 留在 Settings，不批准 Fresh Custom、wizard、Test Connection、PA Cloud 或新 consent | [Decision Record](./decisions/dec-029-inline-ai-setup-and-settings-focus.md), [B-126 Product Spec](./specs/pa-silent-first-use-memory-preparation-product-spec.md), [B-126 Product Spec](specs/pa-silent-first-use-memory-preparation-product-spec.md) | Inline setup 失败/误配或可访问性证据显著变差；iOS 实机证明显式 Keychain 探测不可接受；custom/provider 需求超出有界 preset surface |
| DEC-030 | 多模态 Chat 首版包含图片理解、个性化文案和显式图文保存 | 沿用当前 Chat 模型；原图可追溯保留、处理副本供聊天与发送；原图子目录排除三类同步，无法自动处理时提供通知和指南；同设备续聊；保存不等于风格认可，显式风格仅用于类似场景 | [Decision Record](./decisions/dec-030-multimodal-chat-image-copywriting.md), [B-129 Product Spec](./specs/pa-multimodal-chat-product-spec.md) | 兼容性、同步或资源证据要求改变原图/媒体边界，或用户要求图片生成、跨设备续聊和图库检索 |

DEC-027 rollout amendment（2026-08-13）：声明 floor 保持 iPhone 15 / iOS 17.0 /
Obsidian 1.11.4；B-125 接受已记录的较新软件 real-iOS 结果作为软件版本 proxy，
不声称 exact-floor PASS。Win32 仅从 B-125 runtime matrix 临时排除并强制四个
effective flags off，不改变 PA 的其他 Windows 支持。性能验收使用当前真实 iPhone、
同设备/同产物/同 synthetic input 的 all-flags-off standard direct/vector control、
control `1+5`、evaluated `3+10` standard、`3+10` retry 和 `1` cancel；control
仅作方向性对照且不声称 p95，仅比较其中实际存在的指标，
其他字段绝对记录并经 owner review。机器检查只能产出 review candidate，Tracker
记录 owner disposition 与理由后才可成为 performance PASS。process footprint 是已接受缺口下的可选诊断。原 Instruments、18-threshold、
47-episode certification 转入非阻塞 [B-127](../backlog.md#已延期的产品与工程工作)。
实际验证状态仍只见 Tracker。出现兼容事故、hang/OOM/OS termination、可重复的实质
延迟/UI/索引/内存回归、扩大默认/平台 rollout 或正式 floor-grade 性能声明时重开。

DEC-027 validation-efficiency amendment（2026-08-30）：supersede 上段把
`1+5 / 3+10 / 3+10 / 1`、p95 与 compact aggregate 作为 B-125 必需门禁的部分。
B-125 改为 independently finalizable deterministic、Desktop App、Darwin/Linux、
iOS targeted、current-device safety 与 runner-integrity slices；真实 iPhone 正常只跑
3 个 core canary（ordinary Provider、exact Recovery + graph safety、cancel/queue），
Pagelet first-use 仅在同产物证据缺失时追加，最多 4 个 product cases。iOS
normalization fingerprint 属于 setup probe，不增加交互 case。缺失证据只保持对应 flag
关闭；default-off candidate 与其他已完成切片不被全局阻塞或 poison。33/47 episodes、
p95、process footprint 与 profiler certification 统一转入 B-127。Runner-only 变化不
build/deploy/reload plugin；插件资产变化优先 plugin reload，完整 App restart 只用于
startup、OPFS、完整 unload 或已证明 reload 失效。

DEC-027 rollout closeout（2026-08-30）：同一 `1c93ef24…` production artifact 的
Darwin/Linux canonical aggregate、Desktop、OPFS 与三个 targeted real-iPhone core
slices 已闭合；owner 对 `lexicalProfile`、`strictReranker`、`graphPpr`、
`relaxedRecovery` 全部给出 approve-rollout disposition。当前源码仍 default-off，Win32
effective flags 仍强制 false；本决定不等于 shipping-default mutation 或 release 授权。

DEC-031 shipping-default decision（2026-09-04）：owner 后续确认将四项一起
build-default-on，作为 B-125 的日期明确 shipping-default continuation 执行。支持范围为
macOS/Linux/iOS；Win32/Android all-false mask 优先于 raw override，无明确
allowlist signal 的 unknown/partial identity 使用 `unsupported` all-false。Sparse
explicit `false` 继续逐项回滚，隐式 build default 不写入 settings。
该决定不改写 2026-08-30 closeout，不更改 B-125 算法/provider/Data
Boundary/预算，也不自动授权 commit、push、Beta branch、tag、publish
或 release。

## Active Architecture Decisions

| ID | Decision | Boundary / rationale | Current evidence | Revisit trigger |
| --- | --- | --- | --- | --- |
| DEC-001 | PA Agent 的内建远程 MCP-style WebSearch 使用窄 HTTP adapter，不引入通用 MCP SDK | 维持 allowlist、browser/mobile compatibility 与最小 capability surface | [Decision Record](./decisions/pa-agent-mcp-adapter-decision.md) | 多种远程 MCP capability 或标准 transport 成为已批准需求 |
| DEC-006 | Context 使用明确预算、Projector/Hygiene/Compactor 分层与受控 observation | 防止黑箱无限上下文并保持可诊断 | [PA Agent architecture](../architecture/pa-agent-architecture-plan.md), [runtime lifecycle](../architecture/pa-agent-runtime-lifecycle-plan.md) | Provider/context model 或可观测数据证明现有预算失配 |
| DEC-007 | SQLite/WASM 使用 `@sqlite.org/sqlite-wasm`，向量计算在 JS Worker 完成 | 官方 WASM 提供 durable storage/FTS；不依赖 sqlite-vector 扩展 | [VSS architecture](../architecture/vss-sqlite-wasm-architecture.md) | 移动端性能触发器或受支持扩展带来可验证收益 |
| DEC-008 | 保留 LangChain | 当前 runtime/structured-output 边界依赖已存在，bundle size 不是单独决策理由 | [Architecture overview](../architecture/architecture-overview.md) | 用户痛点或兼容性问题证明替换收益 |
| DEC-011 | 不为短期简化移除 CapabilityRegistry、PolicyEngine 或 capability kinds | 保留 read/network/action 安全边界与未来 Operations Agent gate | [Decision Record](./decisions/dec-011-capability-policy-boundary.md), [PA Agent architecture](../architecture/pa-agent-architecture-plan.md) | 新架构保留同等安全边界且通过批准 |
| DEC-012 | 保留 React；只在明确 compatibility trigger 下复议 Preact | 避免无用户价值的框架迁移 | [Backlog T-001](../backlog.md), [historical evaluation](../archive/sdd-react-preact-evaluation.md) | React-only 能力需求或 `preact/compat` 不兼容 |
| DEC-013 | Bundle size 不是独立重构驱动力 | 先解决可观察的冷启动、OOM 或兼容性问题 | [Backlog T-002](../backlog.md) | 已定义性能触发器命中 |

## Deferred Decisions

Deferred 的执行状态只在 Backlog 维护；本表记录为什么现在不做。

| ID | Decision | Current boundary | Restart authority |
| --- | --- | --- | --- |
| DEC-015 | 用户自定义 Skills 延期 | 产品价值、权限与 Settings UX 尚未批准 | [Backlog B-103](../backlog.md) |
| DEC-016 | Premium 托管层延期 | 先验证 Free/Lite BYOK；Terms、privacy、billing 与 entitlement 未就绪 | [Decision Record](./decisions/dec-016-defer-hosted-premium.md), [Backlog B-114](../backlog.md) |

## Change Protocol

1. 搜索现有 `DEC-xxx` 与相关 Product Spec，避免重复决策。
2. 重要变更先创建/更新 Decision Record，再修改本 register 与 Product Spec。
3. Superseded 决策必须链接 successor；Rejected/Cancelled 的执行结果进入 Closeout 或 Archive。
4. 改动后运行 `npm run docs:check`。
