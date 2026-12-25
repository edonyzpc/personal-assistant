# Product Decision Index

Document status: Current
Updated: 2026-12-25
Authority: 需要完整 rationale 的 repo-local PA Decision Record 索引。

[Active Decision Register](../active-decisions.md) 提供跨 feature 摘要；本目录保存重要决定的 Context、Options、Decision、Consequences 与 Revisit trigger。新建记录使用 [Decision template](../../development/templates/decision.md)。

| ID | Decision | Status | Scope | Record |
| --- | --- | --- | --- | --- |
| DEC-089 | PA 设置按功能导航 | Accepted | 固定分区，Memory 与拾页一级摘要入口，Debug 直接操作，接续四组导航 | [Record](./dec-089-settings-by-feature.md) |
| DEC-088 | 从当前笔记共享和管理 Membase 副本 | Accepted | Share、Find、Remove，路径身份和目录持续授权，无独立管理页 | [Record](./dec-088-membase-note-sharing.md) |
| DEC-087 | Chat 通知跟随发起视图 | Accepted | 桌面与移动 Chat 内短通知、诊断及准备进度，其他入口保持原样 | [Record](./dec-087-chat-notifications.md) |
| DEC-086 | Chat 输入区常驻用量入口 | Accepted | 右组顺序、按状态发送／停止及用量单一入口 | [Record](./dec-086-chat-composer-controls.md) |
| DEC-085 | 第二轮社区复查目标 | Accepted | 从 3.1.3 的 134 条向约 50 条优化，分别验收数量、评级与现有功能 | [Record](./dec-085-community-review-warning-target.md) |
| DEC-084 | 社区告警修复兼容性 | Accepted | 分批修复 175 处，保留 20 处标签配色 `:has()` 和 2 处分享卡冻结动效的 `!important` | [Record](./dec-084-community-warning-compatibility.md) |
| DEC-083 | Chat 自动管理模型窗口 | Accepted | 模型规格跨重启复用、200k 兜底、手填与恢复、主请求发出时估算及成功后校正 | [Record](./dec-083-chat-model-context-window.md) |
| DEC-082 | PA 从历史中形成可修正的洞察 | Accepted | 同一工作自然接续、跨任务参考与默认的区别、独立删除聊天与记忆 | [Record](./dec-082-pa-agent-insight-memory.md) |
| DEC-081 | 按任务交付衡量 PA Agent 前台性能 | Accepted | 通用计时与质量、按需查询原句，以及提前交付获接纳引文的适用边界 | [Record](./dec-081-pa-agent-foreground-performance.md) |
| DEC-080 | Chat 确认后后台准备 Memory | Accepted | 准备与检索期限分离、真实取消、进度重看及准确终态；保留来源/配置准入 | [Record](./dec-080-memory-preparation-lifecycle.md) |
| DEC-079 | Settings AI 配置分层与一致导航 | Accepted | 总览摘要、AI 内部详情、直接模型编辑、去快速跳转及一致图标；六项审查补充见产品／开发设计 | [Record](./dec-079-settings-ai-configuration-ux.md) |
| DEC-078 | SDK 协议复用与 PA Agent 边界 | Accepted | OpenAI统一Responses、Custom固定Chat Completions；SDK实现协议，PA维护数据与执行契约 | [Record](./dec-078-sdk-protocol-and-agent-boundary.md) |
| DEC-077 | 多服务连接、默认继承与可复用的 Memory | Accepted | 三用途默认继承/按需独立；切换不自动准备且保留各配置Memory；OpenAI生成/参考/编辑 | [Record](./dec-077-multi-provider-connections.md) |
| DEC-076 | Settings 按任务分层与图谱初始自适应 | Accepted | 保留有效偏好与 Policy model；仅取消图谱手动宽高，采用已确认预览的分层和双语双端交互 | [Record](./dec-076-settings-ux-and-adaptive-graph.md) |
| DEC-075 | 第一批旧入口与保留代码清理 | Accepted | 退役指定 Pagelet 设置/七命令/每周跳转、旧 Operations 设置和专用关联；保留共享能力与历史数据，旧热键需重绑 | [Record](./dec-075-legacy-surface-cleanup.md) |
| DEC-074 | Chat 原生 Mermaid 渲染前自动开启 | Accepted | 当前设备当前 vault 开关；保持原生交互，已开启零写，手动关闭后下次绘图再开启 | [Record](./dec-074-chat-mermaid-auto-enable.md) |
| DEC-073 | Chat Canvas 生成时预览与原生打开 | Accepted | 可修改默认路径后显式保存；Chat 保留原始 JSON，打开文件最新内容及完整原生交互 | [Record](./dec-073-chat-canvas-preview-native-open.md) |
| DEC-072 | 从 Pagelet 的发现继续思考 | Accepted | 来源直达、内容线索与继续输入优先；原页查看为辅助，不扩展历史和恢复 | [Record](./dec-072-pagelet-chat-continuation.md) |
| DEC-071 | PA UI 状态、局部刷新与宿主生命周期 | Accepted | 共享组件、交互优先及本地恢复；两项恢复策略和物理设备证据明确后置 | [Record](./dec-071-pa-ui-state-rendering.md) |
| DEC-070 | Chat 渲染复用与生命周期性能优化 | Accepted | 未变历史整轮复用、分批显示、局部观察与稳定处理；保留原生能力及既有领域语义 | [Record](./dec-070-chat-rendering-lifecycle-performance.md) |
| DEC-069 | Chat Markdown 表格显示兼容 | Accepted | 顶层段落与表格边界只调整显示输入，保留原文与原生渲染；性能候选不自动进入实现 | [Record](./dec-069-chat-markdown-table-display-compatibility.md) |
| DEC-068 | Chat 本次修改单卡汇总与整次撤销 | Accepted | 当前请求跨批次结果、完整展开与整次「撤销 / Undo」；双语且保留来源/临时恢复边界 | [Record](./dec-068-chat-request-change-summary.md) |
| DEC-067 | Pagelet 按笔记独立 Detail 与阅读布局 | Accepted | Pet 直达当前笔记 Detail、独立阅读与提示；保留全部 view/graph，只优化已批准 UI/UX | [Record](./dec-067-pagelet-note-detail-tabs.md) |
| DEC-066 | Pagelet 入口与阅读闭环 | Accepted | 独立第二轮：短点内容、已看复访、稳定阅读及完整 Agent 交接；来源与权限保持，不扩大 B-175 | [Record](./dec-066-pagelet-reading-loop.md) |
| DEC-065 | Pagelet 自主发现闭环 | Accepted | 第一轮模型自主探索、可选完整暂存、来源/权限与真实交付；不将旧约束搬入提示词，不扩大后续轮次 | [Record](./dec-065-pagelet-autonomous-discovery.md) |
| DEC-064 | Obsidian 内部通用执行与资源 SDK | Accepted | QuickJS Worker、资源级桥接与既有执行链；核心SDK范围A，含明确批准的Undo限制；插件只保留接入方式 | [Record](./dec-064-obsidian-resource-sdk.md) |
| DEC-063 | 单次 Operations 写入与原生移动 | Accepted | 合并暂存/执行，去多余 Confirm、保留 review/Undo，修复结果连续性与能力不足收敛；移动及引用维护复用 Obsidian，PA 不自建引用逻辑 | [Record](./dec-063-direct-operations-and-native-move.md) |
| DEC-062 | PA Agent 工具混合披露 | Accepted | 基础直供、完整短目录、精确批量加载与真实绑定预披露；保持权限和独立计算，四项效果判定 | [Record](./dec-062-agent-hybrid-tool-disclosure.md) |
| DEC-061 | Agent 独立通用计算 | Accepted | 计算与现有工具独立，Agent 自主组合；Pi/QuickJS Worker，无脚本内工具桥接 | [Record](./dec-061-independent-agent-computation.md) |
| DEC-060 | PA prompt 精简与渐进披露 | Accepted | 常驻最小契约与原生工具，方法按需、事实解释随上下文，Agent 自主选择；B-170 独立 | [Record](./dec-060-agent-prompt-progressive-disclosure.md) |
| DEC-059 | 条件查询一次返回完整笔记列表 | Accepted | 默认完整匹配、轻量清单、正文按需；不让模型拆目录或分页补查 | [Record](./dec-059-complete-note-query-results.md) |
| DEC-058 | Chat 内可解释的 THINKING 过程 | Accepted | 原位细轨道、整轮计时、当前 reasoning 与轻量历史；全文沿用 Debug，数据和执行边界保持 | [Record](./dec-058-chat-thinking-process.md) |
| DEC-057 | Agent Debug 完整轨迹与双端查看 | Accepted | 完整Run、聚焦展开＋节点定位搜索；桌面树/时间轴与右侧详情、移动详情页；数据边界沿用DEC-055 | [Record](./dec-057-agent-debug-explorer.md) |
| DEC-056 | 可选的柔和标签外观与固定自动配色 | Accepted | 默认关闭；完整名称固定九色；正文、Properties tags 与 PA 真实标签一致，关闭恢复用户主题 | [Record](./dec-056-opt-in-tag-appearance.md) |
| DEC-055 | PA Agent 快照执行与完整 Debug | Accepted | 当前生成及重试固定快照、下一 loop 更新排除；完整文本历史与媒体引用指纹 | [Record](./dec-055-agent-snapshot-execution-and-debug-history.md) |
| DEC-054 | Memory marker 异常优先复用本地数据 | Accepted | 同 scope 不以设备 ID 单项否决；缺 marker 先恢复兼容 SQLite 状态，保留 dirty/guard/policy | [Record](./dec-054-memory-marker-recovery.md) |
| DEC-053 | 精简 Ghost 同步与人工上线 | Accepted | note 全量同步与人工上线；B-190 接续可选站点限额及先核实、仍未知可重试的草稿规则，不增持久恢复 | [Record](./dec-053-lean-ghost-publishing.md) |
| DEC-052 | Open prepared review 沿用深度发现 | Accepted | 2026-10-06 路由接受保留为历史；该 ID 由 DEC-075 局部接续并退役，Open Pagelet 零调用保持，不回填旧批准或验收 | [Record](./dec-052-prepared-review-deep-discover-route.md) |
| DEC-051 | 必要确认、前后台预算与合同接续 | Accepted | 局部接续旧确认/容量条款，保留来源、Writing与Ghost边界；设计不等于实现 | [Record](./dec-051-proportionate-confirmation-and-contract-alignment.md) |
| DEC-050 | 笔记图片联合删除与一键撤销 | Accepted | 共享引用阻止删除、临时快照一键撤销；不授予运行代码实施 | [Record](./dec-050-note-image-removal-and-undo.md) |
| DEC-049 | Command、Agent、Host、Tool 统一契约 | Accepted | 架构与工作流先行，再公共框架及领域迁移；既有权限保持 | [Record](./dec-049-command-agent-host-tool-contract.md) |
| DEC-048 | Context 保留合法执行事实 | Accepted | B-157 四域状态、来源准入与压缩摘要；不新增 Host 意图分类器 | [Record](./dec-048-action-facts-and-context-continuity.md) |
| DEC-047 | Agent 执行不能阻塞 Obsidian 原生操作 | Accepted | B-155 历史非阻塞交付；来源持续复核目标由 DEC-055 局部接续 | [Record](./dec-047-agent-responsive-execution.md) |
| DEC-046 | 笔记最终差异审阅与 Operations 审计退役 | Accepted | Chat 紧凑差异、手动完整审阅 tab；确认由 DEC-051 接续，停写审计且不处理旧目录 | [Record](./dec-046-note-change-review-and-audit-retirement.md) |
| DEC-045 | Ghost 预览确认发布 | Accepted | B-153 历史选择；转换/媒体边界保留，流程、字段与恢复由 DEC-053 局部接续 | [Record](./dec-045-ghost-blog-publishing.md) |
| DEC-044 | Unified Chat image creation | Accepted | 单一 CreateImage、明确文字来源、保留专用提炼；原 command 成为 Chat 快捷入口 | [Record](./dec-044-unified-chat-image-creation.md) |
| DEC-043 | PA Agent 问答范围硬约束与 Runtime 演进 | Accepted | B-149 已交付三种范围与 runtime；在途生成/重试及下一 loop 配置更新由 DEC-055 局部接续 | [Record](./dec-043-agent-runtime-evolution-and-source-scope.md) |
| DEC-042 | PA Agent task source boundary and revisable plan | Accepted | B-146 已本地验收：Agent 遵循自由语言取材限制、Host 不硬拦普通读取；独立权限和高后果保护保留 | [Record](./dec-042-agent-task-source-boundary.md) |
| DEC-041 | Agent Debug View and bounded local history | Accepted | 本机轨迹基线；数据规则由 DEC-055、查看布局与导航由 DEC-057 局部接续，期限/显式清理/媒体引用保持 | [Record](./dec-041-agent-debug-view-and-local-history.md) |
| DEC-040 | Recoverable Agent task execution | Accepted | B-144 已交付已读版本、自主纠错、单次尝试默认 30 分钟、前后台完成导向与受控并发、writing 领域化、真实交付及重载后用户继续 | [Record](./dec-040-recoverable-agent-execution.md) |
| DEC-039 | Behavior-preserving plugin shell refactor | Accepted | 保持完整正常功能，按状态/资源所有权逐片迁移；限定 Pagelet、metadata、Callout 生命周期修复，性能不设改进目标 | [Record](./dec-039-plugin-shell-refactor.md) |
| DEC-038 | Chat image generation and unified image connection | Accepted | Wan 创建/参考/编辑、后台恢复、确切版本与复制下载；Chat/Featured Image 统一连接；透明确认与删聊天仅留文件 | [Record](./dec-038-chat-image-generation.md) |
| DEC-037 | PA Agent essential capabilities | Accepted | 基础工具自主规划；日期口径由主 Agent 按上下文选择；官方 API 优先 | [Record](./dec-037-pa-agent-essential-capabilities.md) |
| DEC-036 | Share Card per-export print styles | Accepted | 每次 Modal 默认原纸且不记忆；轻印/复印分层处理标题与正文，保护代码、视觉、品牌和宿主主题，并保持 preview/Copy/Save 一致 | [Record](./dec-036-share-card-print-styles.md) |
| DEC-035 | Bounded cleanup and Pagelet scope retirement | Accepted | 旧 Panel 范围退役；Deep Discover、来源及外围功能保留，指定旧命令与专用链由 DEC-075 局部接续 | [Record](./dec-035-bounded-cleanup-and-pagelet-scope-retirement.md) |
| DEC-034 | Unified Agent task execution | Accepted | B-135 已交付的主 Agent 语义、个性化取材、来源准入、作品交付、恢复与兼容边界；历史验证已归档 | [Record](./dec-034-unified-agent-task-execution.md) |
| DEC-033 | Simple settings and unified defaults | Accepted | B-106 必要机制内置；2026-09-09 修订的长期提取与本地习惯学习默认开启、独立退出和旧值迁移已由 B-135 交付；废弃规则仍只限明确撤销项 | [Record](./dec-033-simple-settings-and-unified-defaults.md) |
| DEC-001 | PA Agent builtin MCP-style WebSearch adapter | Accepted | PA Agent network-read capability | [Record](./pa-agent-mcp-adapter-decision.md) |
| DEC-003 | Preserve the dual product line | Accepted | Product boundary and investment direction | [Record](./dec-003-dual-product-line.md) |
| DEC-005 | Transparent and reversible Memory governance | Accepted | Memory trust and permission model | [Record](./dec-005-memory-governance.md) |
| DEC-011 | Preserve capability and policy boundaries | Accepted | PA Agent/action safety architecture | [Record](./dec-011-capability-policy-boundary.md) |
| DEC-014 | Bound Operations Agent to explicit vault opt-in | Accepted | 历史开放方式及写入保护；旧设置与 Pagelet 专用关联由 DEC-075 接续，Chat 共享能力保留 | [Record](./dec-014-defer-operations-agent.md) |
| DEC-016 | Defer hosted Premium layer | Deferred | Hosted/commercial service | [Record](./dec-016-defer-hosted-premium.md) |
| DEC-017 | Default bounded background preparation for Scope Recap | Accepted | Pagelet Recap trigger, data and cost boundary | [Record](./dec-017-default-background-recap-preparation.md) |
| DEC-018 | Quality-gated proactive hints for Scope Recap | Accepted | Pagelet Recap visibility, attention and suppression boundary | [Record](./dec-018-quality-gated-scope-recap-hints.md) |
| DEC-019 | Honest layered fallback for failed Scope Recap preparation | Accepted | Pagelet Recap failure, last-valid artifact and local explanation boundary | [Record](./dec-019-honest-layered-recap-fallback.md) |
| DEC-020 | Independent AI evaluation for each Quiet Recall candidate | Accepted | Quiet Recall quality, failure isolation and provider-call budget boundary | [Record](./dec-020-independent-quiet-recall-evaluation.md) |
| DEC-021 | Evidence-led Pagelet UI/UX hardening | Accepted | Staged repair scope, evidence boundaries and resolved SG dispositions | [Record](./dec-021-evidence-led-pagelet-ui-ux-hardening.md) |
| DEC-022 | Bounded, source-backed Insight Enhancement Layer | Accepted | Graph、Pattern、Maintenance AI scope, provider budget and write boundary | [Record](./dec-022-bounded-insight-enhancement-layer.md) |
| DEC-023 | Shared non-blocking first-use notice for bounded Pagelet provider paths | Accepted | Pagelet provider trust, foreground Review actual-source classification, narrow background preload envelope, high-risk-first-call disclosure, and capability opt-out boundary | [Record](./dec-023-shared-pagelet-provider-first-use.md) |
| DEC-024 | Count cold Quiet Recall semantic retrieval in its existing actual-call budget | Accepted | Pure-semantic candidate discovery, zero-call boundary, and metadata fallback semantics | [Record](./dec-024-quiet-recall-cold-semantic-retrieval.md) |
| DEC-025 | Consumption-aware Pagelet delivery and empty-state Action Ring | Accepted | Device-local seen suppression；four-action Ring with visible EN/ZH localized labels；Desktop/iPad inward-arc-first with whole-group compact fallback；iPhone full-row/whole-column responsive layout | [Record](./dec-025-consumption-aware-pagelet-delivery.md) |
| DEC-026 | Local, explicit full-fidelity Share Card export | Accepted | Four entries including Ring selection-first/current-note fallback；valid-YAML/basename projection；graphic brand/local data-URL font；single-page enlarge and multi-page adaptive batch font；per-Modal output folder；exact SnapDOM 2.23.2；no proxy | [Record](./dec-026-local-share-card.md) |
| DEC-027 | Bounded, convergence-aware retrieval recovery | Accepted | Owner-selected `CHAR-PHRASE` profile；bounded rerank/PPR/retry；B-125 software proxy、Win32 scoped exclusion、independent evidence slices and 3–4 targeted current-iPhone canaries；implementation/validation and per-flag rollout disposition closed；DEC-031 now extends B-125 with the shipping default；33/47、p95/profiler certification remains in B-127 | [Record](./dec-027-bounded-retrieval-recovery.md) |
| DEC-028 | Silent Memory auto-prepare for first-use | Accepted | Owner-approved 2026-08-11 first-Chat exception plus same-day option 1: unknown IndexedDB marker truth blocks destructive reset/provider work; failed/cancelled rebuilds retain their original reason, failed admission rolls back to non-ready, and recovery/manual paths still block | [Record](./dec-028-silent-memory-auto-prepare.md) |
| DEC-029 | Inline AI setup and first Settings focus | Accepted | Owner-approved 2026-08-23 scoped B-126 slice: three built-in Chat presets, token-only/existing-token preservation, explicit token probe, compensated save, and first-Settings focus. DEC-089 replaces the expansion rule | [Record](./dec-029-inline-ai-setup-and-settings-focus.md) |
| DEC-030 | Multimodal Chat and image-based social copywriting | Accepted | B-129 用户已确认的产品边界；图片理解、文案与显式图文保存，原图保留、同设备续聊、类似场景风格参考；技术方案与实施授权分开 | [Record](./dec-030-multimodal-chat-image-copywriting.md) |
| DEC-031 | Platform-scoped B-125 retrieval shipping default | Accepted | Owner-approved 2026-09-04 all-four build-default-on for explicit macOS/Linux/iOS；Win32/Android and unknown/partial identity without an allowlist signal fail closed through `windows` / `android` / `unsupported` masks；sparse explicit false rollback without settings backfill；no UI、Beta-only special case or algorithm/provider/Data Boundary/budget change | [Record](./dec-031-b125-retrieval-shipping-default.md) |
| DEC-032 | Context reliability and conversation continuity | Accepted | Owner-approved 2026-09-05 deterministic reliability, truthful Context receipt and independent conversation-continuity evaluation; Memory remains separate | [Record](./dec-032-context-reliability-and-conversation-continuity.md) |

Accepted 记录必须出现在 Active Decision Register。Rejected/Superseded 记录如果只剩历史价值，应移动到年度 Archive 并在 successor/年度索引中可追溯。
