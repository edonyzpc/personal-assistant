# B-198 架构收敛 Tracker

Document status: Current
Delivery status: Implementing
Updated: 2026-11-29
Work item: B-198
Authority: 本任务的唯一执行状态、候选取舍、验收证据与交接记录。
Governance contract: [GOV-009 架构收敛与依赖约束](../../governance/gov-009-architecture-convergence.md)

## Current Snapshot

- 隔离分支 `codex/architecture-convergence`，起点为本地 `master` 的 `d5f5ebeb`。用户授权在本分支持续推进、每批独立提交。产品或破坏性迁移的选择另记。
- 架构地图与首轮检查已提交 `7a5abf3e`。独立审阅补正了 Ghost 凭据所有者、写作及 Canvas 保存入口，并按 `3ca94244` 的删除记录订正 VSS 旧后端说明。
- GLM 的生成器迁移已在完整树独立审查并提交 `cda2d139`。后续已提交依赖约束、图排序、历史及回执投影、存储身份、Pagelet/Stats/Ghost 和工具链迁移。当前在收束设置私有桥与服务对设置 UI 的反向依赖，统一全量门禁与桌面测试库验证安排在冻结输入后。

## Work

| 批次 | 对应要求 | 交付边界 | 状态及证据 |
| --- | --- | --- | --- |
| 架构与扫描基线 | B-198/REQ-01 / B-198/AC-01 | 核对调用图、数据与技术所有者，建立可查的地图和候选清单 | [x] 地图、源码及历史核对完成；docs:check 和 57 项文档契约通过。 |
| 解除上下文依赖环 | B-198/REQ-02 / B-198/AC-02，B-198/REQ-04 / B-198/AC-04 | 两种 generator 消费方式移到已有调度模块，迁移所有源码与测试调用方 | [x] 14 个路径完成迁移并独立复审。1,710 条内部静态边，SCC 从 1 降至 0。定向基线与真实 bundle 通过。 |
| 共用 npm lockfile 遍历 | B-198/REQ-02 / B-198/AC-02，B-198/REQ-04 / B-198/AC-04 | 生成与校验复用依赖路径解析，保留声明合规的独立验算 | [x] 真实清单 44 包、19 资源，重新生成字节相同。修正测试 CJS/ESM 接线并通过定向 fixture。 |
| 运行时同步环约束 | B-198/REQ-03 / B-198/AC-03 | 从已有 esbuild 的多入口导入事实检测实际的同步依赖环 | [x] `npm run check:architecture` 接入既有 CI lint；真实旧环被拒绝，ESM/CJS 两种 fixture 验证，类型擦除与动态边单列。 |
| 后续批次和交付 | B-198/REQ-01 / B-198/AC-01，B-198/REQ-04 / B-198/AC-04 | 处理任务池、复审每批、在真实检查结果上完成提交 | [~] 源码已冻结在 `84417124`；定向、语义等价、原触发负例和复核已完成，正在执行全量门禁与桌面验证。 |

## 基线与覆盖

扫描对象为 `d5f5ebeb` 的 Git 跟踪 `src` 源码。566 个 TS/TSX 文件中有 7 个声明文件，559 个非声明文件可用作扫描入口，包含 `src/tests` 和源码旁测试。使用 TypeScript 的解析与 esbuild 的导入保留语义，识别到 1,711 条仓内静态运行时边、3 条动态源码导入，以及 2 条 Worker、1 条 guest 的源码内嵌边。类型依赖、外部包、静态资产另计。从 `main.ts` 沿同步源码边可达 496 个文件，故只查插件主入口会遗漏其余入口。图反映可解析模块引用，宿主事件、注册 ID、运行时身份和外部调用须对照相关代码检查。

首轮静态图仅有一个多节点同步强连通分量，即 `PaAgentContextSerialization → clone-utils → vault-observation-evidence → PaAgentContextSerialization`。下表描述各面的检查深度；文件扫描不能证明每一条业务分支、外部账号条件或 app 交互都已验证。

| 检查面 | 已观察的所有者或调用方 | 处置或尚需证据 |
| --- | --- | --- |
| UI 与设计 | [渲染契约](../../../architecture/pa-ui-state-rendering.md)、Chat/Pagelet 独立的 view store、原生正文宿主、Tailwind 样式源 | 保留视图状态与正文节点所有权；本轮未逐屏视觉验收。 |
| 业务与领域模型 | [Agent 命令契约](../../../architecture/pa-agent-architecture-plan.md#command-architecture-contract)、Operations、Memory、Pagelet、Ghost、捕获和统计 | 命令语义、宿主准入、领域操作和回执各归其主；重复判定候选见下。 |
| API 与数据契约 | [协议结果](../../../../src/ai-services/provider-result.ts)、Chat 工具类型、能力定义与适配器 | 两份参数修复类型与一对同义 builder 可归一；各工具自身验证继续分别负责。 |
| 状态与数据流 | [会话持久化](../../../../src/chat/ConversationPersistence.ts)、历史管理器与 store、领域任务回执 | 两处 Chat 历史元数据投影逐项相同；模型历史对来源另有处理。 |
| 数据访问与缓存 | VSS 的 SQLite/OPFS 索引、IDB marker 与本地历史、统计、画像治理各库 | 多处 vault 本地路径派生相同；库名与 fallback 需要逐个核对兼容样本。 |
| 配置与环境 | [设置持久化](../../../../src/plugin/settings-persistence.ts)、AI 连接绑定、构建 env 与 release 脚本 | 已区分新建默认与旧 preset 的模型差异；不修改既有持久配置。 |
| 错误与重试 | [Provider 退避](../../../../src/ai-services/provider-retry-policy.ts)、原操作恢复、来源变化后的工具分类 | 物理请求与可能已产生效果的业务操作分开；相同 preflight 判定进入候选。 |
| 日志与可观测性 | [Agent Debug](../../../architecture/pa-agent-debug-view.md)、生命周期事件与业务结果 | 诊断内容与权威业务回执用途不同；本轮未采集真实 provider 或私人日志。 |
| 权限与身份 | [策略](../../../../src/ai-services/policy-engine.ts)、[凭据事务](../../../../src/ai-services/plugin-configuration.ts)、Ghost 站点连接 | 保留 secret、lease、作用域以及已有模拟权益边界。 |
| 命名、目录与依赖 | [模块所有权地图](../../../architecture/module-ownership.md)与全入口扫描 | 已定位同步环。没有仅凭文件名或尺寸批准的目录搬迁。 |
| 公共基础设施 | [协作调度](../../../../src/ai-services/cooperative-task.ts)、存储路径推导与复制函数 | 先处理从克隆模块泄漏的 generator 执行机制；其余按调用方、状态及失败语义区分。 |
| 测试、构建与工具链 | Jest 分组、生产 esbuild、CI 和 notices 两入口 | 选择复用已安装工具。声明生成器与检查器共享遍历后，用独立 fixture 保护真实 lockfile 解析。 |

## 工程决策与优化任务池

同一行的方案比较记录本批选择。具体阈值、权限与重试规则沿用[当前架构契约](../../../architecture/README.md)。

| 次序 | 候选、依据与选择 | 验收依据与保留边界 |
| --- | --- | --- |
| 1 | 断开已确认的静态环。[clone-utils](../../../../src/ai-services/context/clone-utils.ts) 中的 `finishContextSteps`、`prepareContextSteps` 实际管理 generator 的完成与协作调度，与消息复制无关。迁到[已有调度模块](../../../../src/ai-services/cooperative-task.ts)，删除旧导出。新建中转模块仍会增加一次跳转。 | 对比函数体与全部调用者，检查同步图、协作让步/取消、历史序列化和证据复制。此切片只改执行帮手的归属，保留 Agent、Host 和工具的准入与业务结果。 |
| 2 | [声明生成器](../../../../scripts/generate-third-party-notices.mjs)和[检查器](../../../../scripts/check-third-party-notices.mjs)各实现嵌套/提升包定位、遍历和去重。共用纯遍历，调用者各自处理缺包、许可内容、排序与资源校验。共享整套清单判断会令同一错误同时通过生成与检查。 | 手写有嵌套、提升、重复/环与缺项的小图并独立指定预期；真实 lockfile 验证产物同一性和检查器诊断。 |
| 3 | 约束同步运行时依赖图。单入口覆盖不足；新增第三方分析依赖会引入另一套解析规则。优先复用 esbuild 的多入口 metafile，按同一次模块装载中的源码边判断。 | 以真实旧环和有环、无环 fixture 验证失败与通过；区分类型擦除、动态导入、Worker/guest 源码资源。 |
| 4 | [历史管理器](../../../../src/chat/chat-history-manager.ts)与[数据存储](../../../../src/chat/chat-history-store.ts)重复 `cloneMemoryMetadata`、证据失效和 contextTrace 投影。两者都处理 `ChatTurnMemoryMetadata`；可由 Chat 历史层暴露一个持久化投影。 | 对照管理器的保存/恢复和两种 store 的根层证据、旧记录、缺损元数据。模型上下文另有保留来源的规则，不直接并入。 |
| 5 | [Agent Loop](../../../../src/ai-services/pa-agent-loop.ts)与[Dispatcher](../../../../src/ai-services/pa-agent-tool-dispatcher.ts)分别定义 `isPreflightOnlyToolResult`。二者对显式字段和 outcome 的判定相同，可归入现有 preflight facts 模块。 | 相同结果在生命周期事件和来源撤销后的分类必须一致。[活体回执](../../../../src/ai-services/pa-agent-preflight-facts.ts)另有 WeakSet 身份边界。 |
| 6 | [普通工具](../../../../src/ai-services/chat-tool-registry.ts)与[WebSearch](../../../../src/ai-services/builtin-web-search-provider.ts)各自生成相同的参数修复记录。复用同一 helper、结果契约与数据形状，保留域内 schema 验证。 | 用实际 `prepareAndValidate` 覆盖标准输入和别名输入，并核对既有调用及导出。 |
| 7 | 画像[调度器](../../../../src/ai-services/memory-extraction/extraction-scheduler.ts)、[治理端口](../../../../src/ai-services/memory-extraction/profile-governance-port.ts)与[存储](../../../../src/ai-services/memory-extraction/profile-store.ts)重复复制同一种 `UserProfileSnapshot`。已有快照类型可拥有复制规则。 | 核对嵌套证据、记录身份和数组隔离；持久化提交、准入撤销和本轮 prompt cache 的推进时机维持原契约。 |

**需产品或架构决定才可改变的范围。** [命令职责契约](../../../architecture/pa-agent-architecture-plan.md#roles-and-ownership)留有移除 Host 的讨论，现有所有权仍有效。[B-189 行为契约](../../../product/specs/pa-bounded-code-cleanup-product-spec.md)保留模拟权益；启用真实授权服务会改变当前能力。修改历史库名或同步范围涉及设备已有数据，须先提出兼容与回退方案。以上问题均不阻挡不改变其语义的工程迁移。

### 全库重复实现盘点

以 TypeScript AST 中完整函数体的有序 token 做跨文件比对，保留运算符、标识符和字面值，再人工检查调用者与数据语义。起点含 559 个源码文件的 17,952 个函数体和 66 个 JS/TS 工具脚本的 2,672 个函数体。以 40 tokens 为人工逐组核对下限，基线分别发现 33 组与 6 组。部分迁移后的独立复扫得到 27 组与 5 组。缩短到 20 tokens 则有 70 组源码、17 组工具和 1 组跨两者匹配。重命名、部分重叠、Shell/YAML、生成物和跨进程协议还需要结合调用图与专门检查。

| 复扫后 32 组的处置 | 涉及规则与依据 |
| --- | --- |
| 4 组算法和数据规则 | 图快照与 PageRank 的可中断稳定归并排序；Chat 模型历史与持久化历史的 trace 子对象复制；治理迁移、回滚与最终确认的旧格式投影指纹；准入和治理对同一 claim 旧 Undo 的失效。rollback 中另有一份指纹，仅变量名不同，经人工确认属于同一持久契约。 |
| 3 组治理复制 | 两个治理协调器复制来源数组的外层与内层各计一组，另有 admission 和治理协调器复制同种 claim。明确挑选可公开字段的投影仍由其域负责。 |
| 7 组较小的同域操作 | Pagelet Panel/Tab 展开状态恢复、Review 写入的目录创建、Ghost UTF-8 文本摘要、Stats 的安全读/列/JSON 解析与同步状态快照。核对调用时点、错误路径、截断与不同的生命周期。 |
| 3 组设备存储身份 | 可选 adapter 路径、共享 FNV 计算、旧库名的四段原始输入。Stats 的三段输入、Profile 的 DJB2 和 Pagelet 的路径空白有真实旧数据约束。 |
| 3 组各自拥有资源 | Graph checkpoint 捕获各自预算/epoch；Bubble/Panel 释放各自的卸载定时器；Profile/VSS 的 IDB timeout 关闭各自正在打开的库。共享控制器会跨越资源所有权。 |
| 7 组局部相似 | Note/Snippet 的宿主 stat、Memory/VSS 错误码、AI/Plugin Notice 样式、Share Card 转义位置、Chat/Pagelet 的 Memory 文档诊断、两个消息目录插值及 XML 属性转义。当前相同局部转换没有共同领域事务；对应模块变更时重查。 |
| 5 组独立工件 | 独立 retrieval runner/verifier 的 canonical JSON、desktop/iOS 校验的 case ID 集合，及研究脚本里的 SQLite 版本、去重断言、探针摘要。独立验证或独立运行环境需保留自身边界。 |

另按声明与生产入口核对 AI 连接用途、发布路径清单、工具回执身份以及嵌入资源。它们不一定构成同一完整函数体，故上表不包含这些迁移。静态循环、普通 lint 的纸纹解析栈溢出和原有文档的存储归属漂移分别由依赖图、原始命令与历史源码验证。

## Validation Log

| 日期 | 检查 | 结果与适用范围 |
| --- | --- | --- |
| 2026-11-29 | 全 `src` 多入口依赖扫描，TS 5.8.3、esbuild 0.28.1，基线 `d5f5ebeb` | 已观察到上述边与同步环。尚无最终无环结论，后续必须针对迁移后的树复验。 |
| 2026-11-29 | 迁移前协作调度、上下文摘要、协作上下文与 vault 观察四套现有 Jest | 主控留存的基线日志显示 4 suites、134 tests 通过。仅作迁移前的行为基线。 |
| 2026-11-29 | 基线 `npm run check:third-party-notices` | 44 个运行时包、19 个打包资源。此结果只证明迁移前的清单通过检查，产物一致性和独立负例仍需验证。 |
| 2026-11-29 | GLM 上下文迁移自查 | 限定材料的 worker 提交源码 diff，完整树检查由主控承接。 |
| 2026-11-29 | `cda2d139` 上下文迁移 | 迁移前后均为 4 suites / 134 tests；迁移后 B-157 真实 bundle 55 项通过。独立 reviewer 确认函数体、取消检查点和全部消费者，迁移后同步环数为零。 |
| 2026-11-29 | Agent 预检、Chat 历史和 Profile 三个独立切片 | 原接口 5 suites / 213 tests 通过，迁移后含来源准入与损坏观察证据共 7 suites / 235 tests 通过。独立复审逐项核对活体凭证、证据版本与来源、嵌套数组隔离。提交 `14589953`、`434413ed`、`76f79bf8`。 |
| 2026-11-29 | Pagelet、Stats、Ghost | 迁移前后相同 4 suites / 191 tests 通过，另外实测混合 CRLF / CR / LF 行起点为 0、3、5、7。独立审查确认 Pagelet 遗留一个无用类型导入，纳入修订。 |
| 2026-11-29 | 工具链与设置 | release 包装路径共用通过 5 suites / 143 tests；用途绑定通过 5 suites / 84 tests。notices 对实际 44 个包、19 个资源重新生成得到同一字节序列，嵌套、提升、循环和缺项 fixture 验算通过。提交 `817c5fbd`、`28ae9d40`、`a9cdb2f9`。 |
| 2026-11-29 | 第二轮重构前基线 | 9 suites / 245 tests 通过，覆盖图排序、Memory 治理的回滚/迁移/最终确认/Undo、Chat 模型与持久化历史。独立检查在首版路径归一中复现两类 adapter getter 的异常传播漂移，已退回修复。 |
| 2026-11-29 | Graph 与 ID 生成 | 图排序迁移后 3 suites / 33 tests，函数体、稳定性与逐步取消点相同；5 suites / 119 tests 覆盖图检查及既有 FNV 身份调用。提交 `69e544ab`、`a2769dfc`、`266d8531`。 |
| 2026-11-29 | 设备身份与 Chat trace | 从旧提交提取函数执行，12 类输入 × 8 个实际输出逐项相同，含缺失路径、Unicode、方法及属性 getter 抛错；Chat/VSS/Stats/Profile 四套 127 项通过。trace 深拷贝统一后 3 套 123 项通过。提交 `ee698495`、`90e186b1`。 |
| 2026-11-29 | Pagelet、Ghost、Stats 同域迁移 | 7 suites / 258 tests 迁移前后相同。目录不存在、目标已存在、摘要序列化/截断、按 ID 或位置恢复展开区、JSONL 行级错误与独立设备作用域均保留。提交 `5d54adb7`、`72140f44`、`263afbda`、`e4f88b55`。 |
| 2026-11-29 | 插件、回执与纸纹 | 参数修复在 registry 和原 barrel 均使用同一函数，既有 Host 工具 100 项通过；Pagelet 卡片迁移收回不用的类型导入。两张 540×720 PNG 的 680,727 / 534,809 字节完全一致，esbuild 压缩模块也逐字节相同，原版报错的默认 ESLint 通过。提交 `1c6dcb97`、`b9a4a4e1`、`6b7610e1`。 |
| 2026-11-29 | 治理状态与同步边 | rollback、migration、finalization 共用既有旧投影指纹；同一 claim 的 Undo 失效、partition 与来源数组复制已迁移。5 套治理测试与依赖图 fixture 共 140 项通过。顶层两文件 CommonJS 环已由原先通过变为退出 1。提交 `5937568c`、`aac67614`。 |
| 2026-11-29 | 服务到 UI 的依赖 | AI 凭据服务已由值导入整个 settings 改为直接引用旧 preset 所有者；原设置公开值与类型仍可用。两套既有 256 项通过。提交 `11f03128`。 |
| 2026-11-29 | Settings 状态及 Memory 边界 | 七对宿主私桥和 13 个仅为其服务的方法已移除。五处异步测试沿原写队列阻塞并释放，迁移失败/重试检查持久结果；两套 443 项迁移前后相同。Memory 计数回业务域，操作结果回 host adapter；4 套 232 项通过。ESLint 对两个服务的旧文件均报出被禁的设置值导入，最终文件通过定点检查。提交 `710d9baa`、`6dbdf4ad`、`84417124`。 |
| 2026-11-29 | 冻结输入复扫 | 562 个可执行源码、1,732 条去重内部静态运行时边，SCC 为零。AST 函数体复扫的 ≥40 tokens 跨文件组由源码 33 / 脚本 6 降至 10 / 5，剩余即上表相互独立的 3 + 7 + 5 组。全仓 1,064 个跟踪 JS/TS 中，排除 9 个 vendored 源与 2 个归档观察脚本，语法图含 1,053 个自有文件及 6,308 条出现记录。另列 22 条 vendored 引用、7 条计算引用、54 条测试/工具路径、23 个 npm scripts、12 个 Make targets 和 2 个 CI 工作流，已知本地路径均成功解析。 |

## Closeout Readiness

按批次在本 Tracker 添加实际提交、原始检查与独立复审结果。待运行时切片完成本地应用验证、工具链检查能够拒绝旧问题、其余可安全实施的高价值任务已处理或具体说明预算与重启条件后，再判定完成范围。收尾时按 GOV-009 处置当前地图、持续执行的约束及未解决事项。
