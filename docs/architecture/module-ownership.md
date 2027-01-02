# 从维护任务定位模块与状态

修改一项行为时，先找到产生事实的模块，再沿调用链检查谁消费结果。例如，调整工具取消后的显示，要分别找到执行结果和显示状态的所有者；变更一条旧设置的读取规则，则要从持久化入口跟踪到实际消费者。这张地图用于定位当前代码。产品取舍见[产品北极星](../product/pa-product-north-star.md)，各领域的完整约束由[架构索引](README.md)指向。

## 从用户操作跟到副作用

下图的箭头表示主要调用或委托方向。一个组件可以服务多条路径，型别引用、事件回流和后台监听没有逐条画出。

```mermaid
flowchart TD
    O["Obsidian 命令、视图、Vault 事件"] --> P["PluginManager 与各功能 integration"]
    P --> C["ChatView / ChatHost"]
    P --> L["PageletOrchestrator"]
    P --> Q["QuickCaptureService"]
    P --> S["StatsManager"]
    P --> M["MemoryManager"]
    C --> H["ConversationPersistence / ChatHistoryManager"]
    H --> CH["ChatHistoryStore"]
    C --> R["ChatService / PaAgentRuntime"]
    L --> LD["Pagelet 分析、发现与交付"]
    R --> A["PaAgentLoop"]
    A --> D["ToolExecutionDispatcher"]
    D --> K["运行时工具执行器与 CapabilityRegistry"]
    K --> X["领域工具、Operations 和宿主绑定"]
    X --> G["GhostPublishingService / GhostClient"]
    K --> T["MemorySearchTool"]
    A --> B["语言模型适配器"]
    M --> V["VSS / VSSCore"]
    V --> W["SqliteVectorIndex → SQLite Worker / OPFS"]
    Q --> F["Vault Markdown"]
    S --> I["StatsRepository"]
```

**插件装配。** Obsidian 加载默认导出的 `PluginManager`。插件注册命令和视图，把真实的 app、设置与服务交给功能 integration。宿主 Vault 的变更由事件桥转交订阅方。修改某条命令时，可先按注册 ID 查入口，再由相应 integration 或 Host 接口找到实际执行者。[插件入口](../../src/main.ts) · [装配与生命周期](../../src/plugin.ts) · [注册帮助函数](../../src/plugin/obsidian-registration.ts) · [Vault 事件桥](../../src/plugin/vault-event-bridge.ts)

## 修改对话、命令与服务调用

| 维护任务 | 接口、状态与权威 |
| --- | --- |
| 改 Chat 发起、流式回答或停止 | `LLMView` 通过 `ChatHost` 取得服务，调用 `ChatService.streamLLM`。`PaAgentRuntime` 组装一次运行需要的上下文、模型、工具与回调。`PaAgentLoop` 决定事件次序、预算、取消、最终文本及终态。`ToolExecutionDispatcher` 负责单批工具的验证、调度与配对结果。[Chat 接线](../../src/chat/plugin-integration.ts) · [服务入口](../../src/ai-services/chat-service.ts) · [运行时职责](pa-agent-architecture-plan.md#ownership) |
| 改命令可用工具、权限或来源 | 命令描述交付目标，Agent 解释用户意图。`CapabilityRegistry` 在准备、导出和执行时接入策略，`PolicyEngine` 判断权限和平台；`TaskSourceRun` 持有本轮来源范围及变更后的准入，`SourceAccess` 读取宿主实际可用来源。某次操作是否已产生效果由领域回执说明。运行、尝试、业务操作各有独立身份。[命令契约](pa-agent-architecture-plan.md#command-architecture-contract) · [能力注册](../../src/ai-services/capability-registry.ts) · [策略](../../src/ai-services/policy-engine.ts) · [本轮来源](../../src/ai-services/task-source-run.ts) · [宿主来源](../../src/plugin/source-access.ts) |
| 改上下文、历史、草稿或附件 | `PaAgentContextManager` 负责模型输入投影、压缩和预算。`ConversationPersistence` 维护活动会话、turn 归属、串行保存与来源选择修订；`ChatHistoryManager` 通过 `ChatHistoryStore` 恢复已保存历史。编辑中的输入由 `ComposerDraft` 持有，本机恢复层只保存可恢复字段。图片任务另有 provider task 身份与本地资产引用。[模型上下文](../../src/ai-services/context/PaAgentContextManager.ts) · [会话控制](../../src/chat/ConversationPersistence.ts) · [历史存储](../../src/chat/chat-history-store.ts) · [草稿及恢复](pa-ui-state-rendering.md) · [图片生成](chat-image-generation-architecture.md) |
| 改写作版本、保存或 Canvas | `WritingVersionService` 管理会话内写作版本及其父版本。`WritingSaveAction` 固定选定版本、笔记目标和附件，按 SaveReceipt 执行与恢复保存。`CanvasArtifactService` 管理原生 Canvas 的保存、打开和文件核验，原消息的持久关联经 Chat 历史层更新。[版本服务](../../src/chat/writing-versions.ts) · [保存动作](../../src/chat/writing-save-action.ts) · [写作与保存契约](multimodal-chat-architecture.md#固定保存与失败恢复) · [Canvas 文件服务](../../src/chat/canvas/canvas-artifact-service.ts) · [Canvas 契约](chat-canvas-preview.md#职责与入口) |
| 改连接、凭据、协议或退避 | `ProviderDefinition` 声明新建连接默认值和适配器。`resolveAIConnection` 解析已存的用途绑定。`PluginAIConfiguration` 管理配置事务、SecretStorage、凭据修订和失败补偿。`AIUtils` 创建模型；Chat Completions 和 Responses 在 provider 结果边界汇合。物理请求的错误分类、Retry-After 与再次调用条件集中在 provider retry policy。业务操作遇到未知效果时查询原操作，恢复入口归领域服务。[连接职责](settings-status.md) · [默认定义](../../src/ai-services/provider-definitions.ts) · [绑定解析](../../src/ai-services/ai-connection-resolver.ts) · [凭据事务](../../src/ai-services/plugin-configuration.ts) · [协议结果](../../src/ai-services/provider-result.ts) · [请求重试](../../src/ai-services/provider-retry-policy.ts) |
| 改运行诊断或界面上的执行事实 | Agent 生命周期事件供 UI 与持久化使用。结构化调试通过 `AgentDebugPort` 上报，由 `AgentDebugService` 接受观察、交给 collector 缓冲和本地 store 保存。调试开关、内容保留与清理按调试视图契约；UI 的完成或 Undo 状态依据业务结果。[诊断接口](../../src/ai-services/agent-debug-port.ts) · [调试服务](../../src/agent-debug/service.ts) · [调试契约](pa-agent-debug-view.md) |
| 改写入、Undo 或外部集成 | Operations 意图、域事务与 Undo 归其 controller、service 和 store；受限计算通过 Obsidian Resource SDK 获得已声明的资源能力。Ghost 调用经 Chat 的宿主绑定进入 `GhostPublishingController` 和 `GhostPublishingService`，远端操作由 `GhostClient` 执行。Ghost 配置通过桌面 Obsidian 的 SecretStorage 读写站点 Admin API key，插件设置只保留非密钥站点配置。WebSearch 通过单独的内置网络读取 provider。[Operations](obsidian-operations-agent-plan.md) · [Resource SDK](obsidian-resource-sdk.md) · [Ghost 配置](../../src/ghost-publishing/configuration.ts) · [Ghost 接线](../../src/ghost-publishing/host-integration.ts) · [Ghost 行为](../product/specs/pa-ghost-blog-publishing-product-spec.md) · [WebSearch](../../src/ai-services/builtin-web-search-provider.ts) |

## 修改笔记、记忆和视图

| 维护任务 | 接口、状态与权威 |
| --- | --- |
| 改记录、快捷捕获或分享卡片 | `QuickCapturePluginIntegration` 构造运行环境，`QuickCaptureService` 根据目的地提交 Markdown；保存后的 enrichment 单独处理。记录索引链接归 `linkRecordToIndex`。分享卡片从笔记来源快照渲染、分页并导出，模态窗口持有当次导出选择。[捕获接线](../../src/capture/plugin-integration.ts) · [捕获服务](../../src/quick-capture.ts) · [记录索引](../../src/plugin/record-index.ts) · [分享导出](share-card-architecture.md) |
| 改 Membase 共享或目录同步 | [宿主接线](../../src/plugin/membase-integration.ts)处理菜单、确认和生命周期。[本机配置](../../src/membase/settings.ts)管理 Vault 授权和 SecretStorage 凭据。[来源](../../src/membase/source.ts)生成整篇快照与文档身份。[调度](../../src/membase/scheduler.ts)按目录独立监听文件变化。[操作](../../src/membase/operations.ts)串行复核授权、来源和远端清单，再交给 [REST 客户端](../../src/membase/client.ts)执行。[产品边界](../product/specs/pa-membase-note-sharing-product-spec.md) |
| 改 Memory 准备、刷新或检索 | `MemoryManager` 决定准备计划、同意与用户可见状态；`VSSCore` 串行处理索引变更。领域消费者使用 Memory 搜索端口；索引实现服从 `VectorIndex` 契约。Markdown 是笔记来源，SQLite/WASM Worker 在 OPFS 保存可重建的检索索引。当前索引后端只有 `SqliteVectorIndex`。打开失败时返回不可用状态，显式手动操作可返回错误；已有可用索引上的词法检索可降级为仅向量检索。旧 vault JSON 缓存仅保留为历史文件。设备本地 IndexedDB 保存 marker 与 dirty journal。marker 的持久化状态参与重建准入。[MemoryManager](../../src/memory-manager.ts) · [搜索端口](../../src/memory/MemorySearchPort.ts) · [持久后端与回退](vss-sqlite-wasm-architecture.md#durable-and-fallback-behavior) · [刷新](vss-embedding-refresh.md) · [本地状态](vss-local-state-plan.md) |
| 改确认记忆、复核队列或用户画像 | `pa/contracts` 定义领域词汇、来源和数据边界；治理仓库存储 claims、revisions、queue items、操作等数据。提取调度器消费会话，画像经 `SerializedProfileGovernancePort` 串行变更。修改治理、投影或撤销时，依对应的记录身份、版本和存储边界处理。[领域契约](../../src/pa/contracts/index.ts) · [治理存储](../../src/pa/memory-governance-persistence.ts) · [画像变更](../../src/ai-services/memory-extraction/profile-governance-port.ts) · [Memory 控制中心](../product/specs/pa-memory-control-center-product-spec.md) |
| 改 Pagelet 的触发、发现、显示或保存 | `PageletOrchestrator` 对接 `PageletHost`，按笔记协调图标与详情提醒，委托分析会话和保存流程。深度发现由 Pagelet 的 scheduler/controller 持有当前请求和取消，注意力交付与 Saved Insight 的持久身份各有所有者。跨到 Chat 时使用明确的 handoff。[Pagelet 编排](../../src/pagelet/orchestrator.ts) · [发现调度](../../src/pagelet/agent/pagelet-deep-discover-scheduler.ts) · [注意力交付](../../src/pagelet/attention/AttentionAwareDeliveryStore.ts) · [Saved Insight](../../src/pa/saved-insight-store.ts) · [Chat 接续](../product/specs/pagelet-chat-continuation-product-spec.md) |
| 改书写统计或跨设备汇总 | 编辑器采集交给统计管理器，`StatsRepository` 隔离设备本地统计、可选同步快照和旧数据导入。默认本机 IndexedDB 与主动启用后的按日 JSONL 有不同的生命周期；统计视图消费仓库结果。[编辑采集](../../src/stats/editor-plugin.ts) · [统计管理器](../../src/stats/stats-manager.ts) · [仓库](../../src/stats/stats-repository.ts) · [统计契约](statistics-v3-plan.md) |
| 改设置、样式、多语言或宿主交互 | `PluginManagerSettings`、默认值和加载归一化位于 settings；`SettingsPersistence` 实施持久化与旧数据迁移。页面草稿和视图级 Zustand store 保管交互状态，宿主原生 Markdown bridge 管正文节点。PA 样式由 Tailwind 从 `src/custom.pcss` 生成。宿主语言检测共用，插件与 Pagelet 有各自消息目录。Callout 和局部图谱分别通过功能接线调用宿主。[设置](../../src/settings.ts) · [持久化](../../src/plugin/settings-persistence.ts) · [UI 生命周期](pa-ui-state-rendering.md) · [样式源](../../src/custom.pcss) · [语言检测](../../src/locales/language.ts) · [插件消息](../../src/locales/plugin/index.ts) · [Pagelet 消息](../../src/locales/pagelet/index.ts) · [Callout](../../src/plugin/callout-integration.ts) · [局部图谱](../../src/plugin/local-graph-integration.ts) |

## 查询模块的实际依赖

运行 `npm run check:architecture` 可检查所有 `src` 源码入口。仓内 ESM 导入、重导出或可静态解析的同步 CommonJS `require` 构成闭环时，命令打印完整环路并以非零状态退出。`npm run --silent check:architecture -- --json` 输出每个模块的导入、类别与最终路径，便于从维护目标反查调用者。`npm run lint` 会执行同一约束。构建器擦除的类型引用、延迟加载与单独启动的 Worker/guest 有各自生命周期。运行时的事件注册与注入身份仍需查装配及领域契约。[依赖检查](../../scripts/check-module-dependencies.mjs) · [构建入口](../../esbuild.config.mjs)

AI 凭据服务与 Memory 设备状态允许引用设置型别。旧预设值由连接域提供，确认记忆计数由[信任规则](../../src/pa/memory-trust-level.ts)读取；这两个服务从设置界面导入运行时值会在现有 ESLint 门禁失败。Settings 与 Pagelet 使用的记忆操作结果由[宿主操作适配器](../../src/memory/plugin-governance-actions.ts)提供，界面各自拥有提示文字的呈现和等待状态。

**分派并行修改。** 改模型历史或预算先从上下文管理器进入；改持久化投影从 Chat 历史层进入；组装这些服务的文件只在改变宿主接线时修改。图快照持有其预算和图版本，PageRank 持有求解状态。SQLite worker 是经源码嵌入启动的独立程序，统计其普通入边不能判断是否可删除。私有宿主字段也可能由生命周期测试制造延迟和失败，删除桥接时须保留这些可观察场景。[上下文](../../src/ai-services/context/PaAgentContextManager.ts) · [历史](../../src/chat/chat-history-store.ts) · [图快照](../../src/graph/graph-boundary-snapshot.ts) · [PageRank](../../src/graph/personalized-pagerank.ts) · [SQLite Worker](../../src/vss/sqlite-worker.ts)

## 共用规则的修改位置

| 要修改的行为 | 标准入口以及需要分别保留的规则 |
| --- | --- |
| 旧设备如何找到自己的数据 | [Obsidian 路径](../../src/obsidian-paths.ts)提供可用的宿主本地路径及 Chat/VSS/Profile 共用的四字段输入。各库拥有自己的前缀、编码与回退，Stats 仍用三字段，Profile 沿用旧 DJB2。通用 UTF-16 FNV 编码来自[已有哈希函数](../../src/pa/helpers.ts)。 |
| 历史元数据如何跨会话保存或进入模型 | [历史存储](../../src/chat/chat-history-store.ts)负责持久化投影，模型历史持有其来源准入。两者共用[持久 trace 契约](../../src/pa/contracts/context-trace.ts)复制可保存的嵌套数据及 reduction 回执。 |
| 确认的记忆变更、撤销与旧版本核验 | [治理状态](../../src/pa/memory-governance-persistence.ts)管理同一 claim 的旧 Undo 失效与状态复制。[回滚投影](../../src/pa/memory-governance-rollback.ts)生成迁移、最终核验与回滚共同使用的指纹。调用协调器分别决定事务开始、写入与恢复时点。 |
| 修改旧连接预设或设置保存时序 | [旧预设目录](../../src/ai-services/legacy-provider-presets.ts)管理旧字段及下拉选择的解释，新建连接由 [ProviderDefinition](../../src/ai-services/provider-definitions.ts)管理。[SettingsPersistence](../../src/plugin/settings-persistence.ts)拥有写入队列、订阅者、迁移和恢复状态；宿主通过读写接口取得已提交的结果。 |
| 修改共享 UI、文件 I/O 或计算机制 | Pagelet 详情共用[路由卡片](../../src/pagelet/tab/sections/routed-review-card.ts)与[详情布局](../../src/pagelet/tab/DetailLayouts.ts)，各 view 持有其阅读位置。Stats 的同步导入共用[读文件与错误收集](../../src/stats/stats-store.ts)，调用方提供带行号的诊断路径。图快照与求解器共用[稳定归并排序](../../src/graph/cooperative-sort.ts)，各自提供取消或预算检查。 |

## 判断哪些实现需要分别保留

- **相同数据库技术，不同数据寿命。** Chat 的会话历史、Memory 治理的确认记录、VSS 的索引准备标记、Statistics 的设备统计和 Agent Debug 的限期记录各有 schema、删除条件和恢复含义。调整共享的 IndexedDB 基础操作时，逐个核对库名派生、事务完成点和错误契约。[Chat 历史](../../src/chat/chat-history-store.ts) · [治理库](../../src/pa/memory-governance-persistence.ts) · [VSS 状态库](../../src/vss/local-state-store.ts) · [统计本地库](../../src/stats/stats-local-store.ts) · [调试库](../../src/agent-debug/store.ts)
- **同一服务地址，不同选择依据。** 新建连接按 provider 能力填入默认值；历史设置仍按旧 preset 和迁移规则解释。模型是否支持某个协议、账号是否具备权限、已有任务能否恢复分别需要各自的证据。[连接注册表](../../src/ai-services/provider-definitions.ts) · [设置兼容](settings-status.md) · [图像任务](../../src/chat/image-generation-service.ts)
- **同一屏幕，不同状态所有者。** 请求取消、效果已发生和数据已落盘是不同事实。业务域产生回执；会话持久化保存可恢复结果；页面 store 管展开或隐藏，关闭视图按其生命周期释放展示资源。[Agent 生命周期](pa-agent-runtime-lifecycle-plan.md) · [视图状态](pa-ui-state-rendering.md)

## 修改构建、测试、CI 或发布

| 维护任务 | 权威入口 |
| --- | --- |
| 改编译、依赖、CSS 或 Worker 资源 | `package.json` 声明受支持的工具版本与命令，锁文件固定实际依赖。生产构建先做类型检查与 CSS 编译，再由 esbuild 输出插件和必要的内嵌运行资源。改资源布局时同步核对部署与分发。[脚本](../../package.json) · [依赖锁](../../package-lock.json) · [打包](../../esbuild.config.mjs) · [部署目标](../../Makefile) |
| 改测试分组、静态约束或文档 | Jest 的 source、tooling、artifact 配置按公共分组选择输入；artifact 组需要已构建的产物。TS、ESLint、平台守卫及文档检查各有不同输入。`AGENTS.md` 说明如何按改动选验证和复用证据。[Jest 分组](../../scripts/lib/jest-test-groups.cjs) · [TS](../../tsconfig.json) · [ESLint](../../eslint.config.mjs) · [平台守卫](../../scripts/check-platform-guards.mjs) · [文档检查](../../scripts/check-docs.mjs) · [仓库工作规则](../../AGENTS.md) |
| 改 CI、环境变量或版本分发 | GitHub Actions 工作流决定触发事件和作业环境；本地 release 脚本解释发布选项；应用中的服务选择仍读插件设置及 SecretStorage。构建用环境、CI 凭据和插件用户凭据分别由对应入口管理。Beta/stable 的来源、资产与发布后检查见发布流程。[CI](../../.github/workflows/ci.yml) · [发布工作流](../../.github/workflows/release.yml) · [发布脚本](../../scripts/release.mjs) · [发布流程](../operations/release-process.md) |
