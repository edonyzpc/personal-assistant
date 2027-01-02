# Product 文档

本目录只保存长期有效的产品标准与当前 Product Spec。实现进度、验证日志和已经完成的开发计划不放在这里。

## 顶层标准

- [PA Product North Star](./pa-product-north-star.md) — 所有产品、UX、SDD 与 Pagelet/Memory 行为的最高标准。
- [Active Decision Register](./active-decisions.md) — repo-local 的当前产品/架构/延期决策摘要。
- [Decision Index](./decisions/README.md) — 需要完整 Context、Options、Consequences 与 Revisit trigger 的正式决策记录。
- [Low-Burden Review Principles](./pa-low-burden-review-product-principles.md) — 低管理负担与渐进信任原则。
- [Product Information Architecture](./pa-product-information-architecture-spec.md) — 当前信息架构与 surface 分工。
- [Pagelet Product Design](./pagelet-product-design.md) — Pagelet 当前产品模型。

## Capture、Recall 与 Context

- [Membase 笔记共享与目录同步](./specs/pa-membase-note-sharing-product-spec.md) — B-207 多库写入、授权边界和 Share、Find、Remove 验收标准。
- [Chat 面板内通知](./specs/pa-chat-notifications-product-spec.md) — B-205：视图归属、双端布局、Memory 状态与进度。
- [Chat 输入区与上下文用量交互](./specs/pa-chat-composer-controls-product-spec.md) — B-204：工具栏排列、发送与停止、常驻用量圆环和菜单。
- [Chat 模型窗口与用量提示](./specs/pa-chat-model-context-window-product-spec.md) — B-200：模型容量自动识别、连接高级设置和主请求用量计量。
- [PA Agent 历史回顾与洞察记忆](./specs/pa-agent-insight-memory-product-spec.md) — B-199：从共同经历形成可修正的认识，在相关判断中按需提醒。
- [PA Agent 前台性能](./specs/pa-agent-foreground-performance-product-spec.md) — B-104：首个有用文字、完整交付的计时与质量，以及各任务的可比验收。
- [Chat Mermaid 自动开启](./specs/pa-chat-mermaid-auto-enable-product-spec.md) — B-188：在原生绘图前开启宿主本 vault 设置，保留交互；[历史验收](../archive/2026/b188-chat-mermaid-auto-enable-validation.md)。

- [Chat Canvas 预览与原生打开](./specs/pa-chat-canvas-preview-product-spec.md) — B-184：生成时 JSON 快照、可修改保存路径与原生 Canvas 文件/tab 复用；[当前架构](../architecture/chat-canvas-preview.md)。
- [PA UI 状态与局部刷新](./specs/pa-ui-state-rendering-product-spec.md) — B-181：交互连续性、设备本地恢复和共享双端组件；[实现契约](../architecture/pa-ui-state-rendering.md)、[最终验证与后置边界](../archive/2026/b181-ui-state-rendering-validation.md)。

- [Chat 渲染性能](./specs/pa-chat-rendering-performance-product-spec.md) — B-180：历史整轮视图复用、分批恢复、状态栏与 Mermaid 生命周期；[验证与性能边界](../archive/2026/b180-chat-rendering-performance-validation.md)。
- [Chat 表格显示兼容](./specs/pa-chat-markdown-table-display-product-spec.md) — B-179：显示副本结构兼容、原文保护与原生渲染；[验证与性能边界](../archive/2026/b179-chat-markdown-table-display-validation.md)。
- [Chat 本次修改单卡汇总](./specs/pa-chat-request-change-summary-product-spec.md) — B-178：本次请求的完整变化与整次「撤销 / Undo」、中英文 UI；[架构](../architecture/pa-agent-architecture-plan.md#operations-agent-providers)、[验证与边界](../archive/2026/b178-chat-request-change-summary-validation.md)。
- [Obsidian 内部通用执行与资源 SDK](./specs/pa-obsidian-resource-sdk-product-spec.md) — B-174：核心资源SDK、可组合执行与现有owner；[架构](../architecture/obsidian-resource-sdk.md)、[验证与边界](../archive/2026/b174-obsidian-resource-sdk-validation.md)。
- [单次写入与原生移动](./specs/pa-direct-operations-product-spec.md) — B-173：直接写入、review/现有 Undo、结果连续性与能力不足收敛；[验证与边界](../archive/2026/b173-direct-operations-validation.md)。
- [工具混合披露](./specs/pa-agent-tool-disclosure-product-spec.md) — B-172：基础直供、完整短目录与批量加载；[验证与边界](../archive/2026/b172-agent-tool-disclosure-validation.md)。
- [独立通用计算](./specs/pa-independent-computation-product-spec.md) — B-170：日期、数值与结构化数据计算，由 Agent 自主选择和组合工具；[验证与边界](../archive/2026/b170-independent-computation-validation.md)。
- [Prompt 精简与渐进披露](./specs/pa-agent-prompt-disclosure-product-spec.md) — B-171：常驻必要规则与能力，方法按需，Agent 自主选择；[验证与延期证据](../archive/2026/b171-agent-prompt-disclosure-validation.md)。
- [完整笔记查询](./specs/pa-complete-note-query-product-spec.md) — B-169：一次条件查询返回完整轻量列表，正文按需；[历史验收](../archive/2026/b169-complete-note-query-validation.md)。

- [Chat THINKING 可解释执行过程](./specs/pa-chat-thinking-process-product-spec.md) — B-168：原位细轨道、整轮耗时、当前 reasoning 与轻量历史；[当前接线](../architecture/pa-agent-debug-view.md#chat-thinking-投影与持久化)及[最终验证](../archive/2026/b168-chat-thinking-process-validation.md)。
- [Agent Debug 完整轨迹与双端查看](./specs/pa-agent-debug-explorer-product-spec.md) — B-167：聚焦展开、节点定位搜索、桌面右侧详情与移动独立详情页；[当前机制](../architecture/pa-agent-debug-view.md)与[最终验证](../archive/2026/b167-agent-debug-explorer-validation.md)。
- [PA Agent 快照执行与完整 Debug](./specs/pa-agent-snapshot-execution-product-spec.md) — B-165：当前生成快照、下一轮配置更新、完整文本历史；[当前机制](../architecture/pa-agent-architecture-plan.md#source-and-trust-boundaries)。
- [必要确认与合同接续](./specs/pa-contract-alignment-product-spec.md) — B-161：已完成本地对齐的直接执行、选源、预算、容量与旧合同接续；证据与限制见 [最终验证](../archive/2026/b161-contract-alignment-validation.md)。
- [PA Agent Command Contract](./specs/pa-agent-command-contract-product-spec.md) — B-158：统一职责、SDD/验收与公共框架后领域迁移。
- [执行事实连续性](./specs/pa-action-continuity-product-spec.md) — B-157：合法动作状态、保存重开与压缩摘要，历史验收与限制见 [最终验证](../archive/2026/b157-context-action-continuity-validation.md)。

- [Agent 响应性](./specs/pa-agent-responsive-execution-product-spec.md) — B-155 已交付非阻塞设计；持续来源复核目标由 B-165 局部接续。
- [Note Change Review](./specs/pa-note-change-review-product-spec.md) — B-154：按笔记最终差异、Chat/tab 审阅与 Operations 审计退役。
- [PA Agent 问答范围与 Runtime 演进](./specs/pa-agent-runtime-evolution-product-spec.md) — B-149 已交付：我的笔记 / 网络资料 / 综合模式、上下文硬边界与五项架构演进；产品决定见 DEC-043。
- [PA Agent Task Source Boundary](./specs/pa-agent-task-source-boundary-product-spec.md) — B-146 已按后续产品决定完成本地验收：Agent 自主取材、Host 保留明确运行保护；事实质量改进另见 B-148。
- [PA Agent Debug View 与本机历史设计](./specs/pa-agent-debug-view-product-spec.md)
- [Recoverable Agent Execution](./specs/pa-recoverable-agent-execution-product-spec.md) — B-144 已交付 DEC-040 的 30 分钟尝试、自主恢复、领域交付与受控并发行为。
- [PA Agent Essential Capabilities](./specs/pa-agent-essential-capabilities-product-spec.md)

- [Quick Capture and Micronote](./specs/pa-quick-capture-micronote-product-spec.md)
- [Quiet Recall and Insight Timing](./specs/pa-quiet-recall-insight-timing-product-spec.md)
- [Context Pager](./specs/pa-context-pager-product-spec.md)
- [Context Management and Conversation Continuity](./specs/pa-context-management-product-spec.md)
- [Multimodal Chat and Image Copywriting](./specs/pa-multimodal-chat-product-spec.md)
- [Chat Image Generation and Editing](./specs/pa-chat-image-generation-product-spec.md) — B-133 已确认产品范围；[当前架构](../architecture/chat-image-generation-architecture.md)与[历史验收](../archive/2026/b133-chat-image-generation-validation.md)承接设计及证据。
- [Unified Chat Image Creation](./specs/pa-unified-chat-image-creation-product-spec.md) — B-152：明确文字来源、专用配图提炼与 command 快捷入口。
- [Lightweight Graph Discovery](./specs/pa-lightweight-graph-discovery-product-spec.md)
- [Scope Recap and Theme Summary](./specs/pa-scope-recap-theme-summary-product-spec.md)
- [Retrieval Habit Profile](./specs/pa-retrieval-habit-profile-product-spec.md)

## Memory、Insight 与 Review

- [Memory Preparation Lifecycle](./specs/pa-memory-preparation-lifecycle-product-spec.md) — B-197：Chat 确认后后台准备、进度重看与准确终态。

- [Memory Marker Recovery](./specs/pa-memory-marker-recovery-product-spec.md) — B-164：marker 异常优先复用本地数据的稳定产品范围。
- [First-Run AI Setup and Silent Memory Preparation](./specs/pa-silent-first-use-memory-preparation-product-spec.md)
- [Memory Control Center](./specs/pa-memory-control-center-product-spec.md)
- [Memory Type Taxonomy](./specs/pa-memory-type-taxonomy-product-spec.md)
- [Saved Insight and Insight Ledger](./specs/pa-saved-insight-ledger-product-spec.md)
- [Insight Enhancement Layer](./specs/pa-insight-enhancement-layer-product-spec.md)

## Share And Reuse

- [Note Image Removal](./specs/pa-note-image-removal-product-spec.md) — B-160：联合移除笔记图片与附件、共享引用保护和临时一键撤销。
- [Ghost Blog Publishing](./specs/pa-ghost-blog-publishing-product-spec.md) — note 全量同步、人工上线；包含图片限额、失败事实、草稿重试与分隔线，见 [B-190 最终验证](../archive/2026/b190-ghost-publishing-reliability-validation.md)。
- [Share Card](./specs/pa-share-card-product-spec.md)
- [Share Card Print Styles](./specs/pa-share-card-print-styles-product-spec.md)

## Pagelet Delivery

- [拾页统一详情](./specs/pagelet-detail-product-spec.md) — B-209 将笔记阅读、发现图文与原有操作统一到桌面和手机的原生 Detail。
- [从 Pagelet 的发现继续思考](./specs/pagelet-chat-continuation-product-spec.md) — B-187：Chat 附件来源直达与继续输入；[历史验收](../archive/2026/b187-pagelet-chat-continuation-validation.md)。
- [按笔记独立 Detail 与阅读布局](./specs/pagelet-note-detail-tabs-product-spec.md) — B-177：Pet 直达所属笔记 Detail、提示归属、顶部导航及宽窄布局；全部 view 与 Discovery graph 保留，[历史验证](../archive/2026/b177-pagelet-note-detail-tabs-validation.md)。
- [入口与阅读闭环](./specs/pagelet-reading-loop-product-spec.md) — B-176：独立第二轮的短点内容、已看复访、稳定阅读与完整 Agent 交接；[历史验收](../archive/2026/b176-pagelet-reading-loop-validation.md)，不扩大 B-175。
- [Autonomous Discovery](./specs/pagelet-autonomous-discovery-product-spec.md) — B-175：第一轮自主探索、可选完整暂存、事实边界与可靠交付；实施状态见其 Tracker。
- [Attention-Aware Delivery and Action Ring](./specs/pagelet-attention-aware-delivery-product-spec.md)
- [Bubble Readiness and Recall](./specs/pagelet-bubble-readiness-and-recall-product-spec.md)
- [Delivery Preparation Consolidation](./specs/pagelet-delivery-preparation-consolidation-product-note.md)
- [Pagelet UI/UX Hardening](./specs/pagelet-ui-ux-hardening-product-spec.md)

## Shared Product Infrastructure

- [社区告警修复的行为与验收边界](./specs/pa-community-warning-compatibility-product-spec.md) — B-201 的宿主界面、定时器和错误处理兼容性。
- [第二轮社区复查目标](./specs/pa-community-review-warning-target-product-spec.md) — B-203 的正式版告警、Review 评级与功能验收。

- [PA Tag Appearance](./specs/pa-tag-appearance-product-spec.md) — B-166：默认关闭的标签外观、完整名称固定九色与当前主题恢复边界。
- [Plugin Shell Refactor](./specs/pa-plugin-shell-refactor-product-spec.md) — 保持现有功能、限定生命周期修复与模块所有权边界。
- [Bounded Code Cleanup](./specs/pa-bounded-code-cleanup-product-spec.md) — 有界清理、旧 Pagelet 范围控件退役及保留能力边界。
- [Unified Agent Task Execution](./specs/pa-unified-task-execution-product-spec.md)

- [PA 设置按功能导航](./specs/pa-settings-by-feature-product-spec.md) — B-208 固定分区首页、配置归属与详情导航，接续下列设置规格中的一级折叠和入口路径。
- [Simple Settings](./specs/pa-simple-settings-product-spec.md)
- [Settings UX](./specs/pa-settings-ux-product-spec.md) — B-191：已确认预览的配置分层、真实状态、内部详情、图谱初始自适应及双语双端要求。
- [Multi-provider Connections](./specs/pa-multi-provider-connections-product-spec.md) — B-192：默认服务与三用途独立选择、连接凭据保留、Memory多配置复用及OpenAI图片。
- [SDK Protocol And Agent Boundary](./specs/pa-sdk-protocol-agent-boundary-product-spec.md) — B-194：OpenAI统一Responses、Custom固定Chat Completions；SDK协议复用与PA结果／harness边界。
- [Settings AI Configuration UX](./specs/pa-settings-ai-configuration-ux-product-spec.md) — B-195：总览／AI 详情／连接编辑与六项审查补充；当前行为与验收见关联规格。
- [Active Vault Indexer](./specs/pa-active-vault-indexer-product-spec.md)
- [Data Boundary](./specs/pa-data-boundary-product-spec.md)
- [Eval Harness](./specs/pa-eval-harness-product-spec.md)
- [PA Agent MCP Adapter Decision (DEC-001)](./decisions/pa-agent-mcp-adapter-decision.md)

新 Product Spec 使用 [Product Spec template](../development/templates/product-spec.md)，Accepted Decision 使用 [Decision template](../development/templates/decision.md)。外部工具只能镜像，不得成为当前产品决策的 source of truth。

Weekly Review 的独立产品形态已经被拆解并移除；历史 Spec 保存在 [archive](../archive/pa-weekly-review-product-spec.md)，不能作为当前入口。

更宽的 Pagelet Trust Layer 与 Maintenance Review 仍是未激活 proposal，已归档到 [Trust Layer](../archive/pagelet-trust-layer-product-spec.md) / [Maintenance Review](../archive/pagelet-maintenance-review-product-spec.md)，重新启动条件见 [Backlog B-112](../backlog.md#已延期的产品与工程工作)。
