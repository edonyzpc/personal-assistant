# B-198 架构收敛与兼容验收

Document status: Archived
Delivery status: Closed
Updated: 2026-11-29
Work item: B-198
Closed triggers: T-008

本轮在隔离分支 `codex/architecture-convergence` 上从 `d5f5ebeb` 开始。当前实现的入口、状态与接口见[模块所有权地图](../../architecture/module-ownership.md)，工程决策见 [GOV-009](../../development/governance/gov-009-architecture-convergence.md)。下列记录用于复核这批迁移及其停止条件。

## 迁移与行为证据

| 迁移 | 调用方与实测 |
| --- | --- |
| 上下文调度、依赖检查 | generator 的同步完成和协作执行从消息克隆模块移入已有调度器，所有调用方完成迁移。旧版唯一同步环经过序列化、克隆与 vault 证据模块；迁移前后四套 134 项相同，编译后协作验证 55 项通过。检查以所有源码为入口；旧 ESM 环和顶层 CommonJS 环均被拒绝，纯类型与动态边的反例通过。 |
| Agent、Chat、画像 | Loop 与 Dispatcher 共用 preflight 分类，活体回执仍按对象身份核验。普通工具与 Web Search 共用参数修复数据与类型，旧 registry/barrel 入口保留（Host 工具 100 项通过）。历史复制保留损坏证据标记与来源准入，模型和存储共用深拷贝的 trace；Profile 快照由存储层拥有，调度器和治理端口复用。原三域 213 项基线与迁移后 235 项通过，后续 trace 三套 123 项通过。 |
| 图计算与 Memory 治理 | Graph 快照与 PageRank 共用稳定的可中断原地排序，比较器、每次写入或回拷的 checkpoint 及失败值逐项相同，三套 33 项通过。治理迁移、最终确认和回滚共用旧投影指纹，准入和治理以相同事务时点撤销旧 Undo。复制 partition、claim、来源列表只在语义相同处归一。五套治理加依赖检查共 140 项通过。 |
| 设备持久身份 | 七个设备入口共用 adapter 路径读取，Chat/VSS/Profile 还共用四字段输入。保留八种结果、各库前缀、Unicode、空白、FNV/DJB2 和失败回退。实测 12 类 × 8 种输出与旧提交完全相同。首版把方法属性 getter 的异常探测挪出 try，两个异常样本捕获到回归；修复后样本全等，四套存储 127 项通过。 |
| Pagelet、Stats、Ghost | 两处路由卡片共用渲染；Panel/Tab 共用展开区 DOM 恢复，保留按 ID 与位置的不同输入；Review 两条写路径共用建目录。设备统计有一致的新鲜度比较、同步状态复制与文件错误处理。Ghost 共用物理行扫描及文本 SHA-256；混合 CRLF/CR/LF 输入的行起点为 0、3、5、7，各摘要仍使用原序列化及截断。首轮 191 项、后一轮 258 项迁移前后相同。 |
| 配置与 UI | 连接用途来自同一只读元组，五套 84 项通过。旧 provider 预设与显示选择从设置界面抽出，现代连接保留自己的模型默认值；两套 256 项通过。SettingsPersistence 的七对私有转发和 13 个对应兼容方法删除，真实队列、订阅、epoch 与公开设置 setter 保留。五个延迟场景改用真实队列，仍覆盖发布、写后失败、卸载与补偿；两套 443 项迁移前后相同。 |
| 构建、分发、静态图像 | 本地发布工具复用七个包装路径，CI 工作流保留独立受信清单；五套 143 项通过。notices 共用 lockfile 拓扑遍历，真实 44 个包、19 项资源的声明字节不变；人工期望的嵌套、提升、重复/环和缺项图通过。冻结纸纹按组拼接后，默认 ESLint 消除解析栈溢出，两张 PNG 分别为 680,727 和 534,809 字节，压缩模块 1,620,836 字节逐字节一致。 |

## 扫描口径与取舍

基线有 566 个 `src` TS/TSX 文件，其中 7 个为声明，559 个非声明文件，1,711 条去重的内部静态运行时边。插件主入口沿同步边仅能到达 496 个文件。Worker/guest 的源码嵌入、动态模块、类型、外部包与宿主注册分别核对。可通过 `npm run --silent check:architecture -- --json` 导出当前树每个入口的原始导入事实与检查结果。

基线另扫描 559 个源码文件的 17,952 个函数体与 66 个 JS/TS 工具脚本的 2,672 个函数体。按 ≥40 个 AST 叶 token 的跨文件完整函数体归组，源码 33 组、工具 6 组。标识符改名与仅部分重合需要人工识别。中间扫描的 32 组已按职责逐项处置：

| 组数 | 结果 |
| --- | --- |
| 4 + 3 | 图稳定排序、ContextTrace、回滚指纹、Undo 失效，以及 claim/来源复制（含内层回调）归入其所有者。显式来源白名单仍单独投影。 |
| 7 + 3 | Pagelet 布局与建目录、Ghost 文本摘要、Stats 读/列/解析与同步复制，以及 adapter 路径、FNV、旧库名派生完成迁移。 |
| 3 | 图 checkpoint、Bubble/Panel 卸载、Profile/VSS 打开超时各自持有不同的截止条件、timer 或数据库连接。 |
| 7 | 本地 stat、错误码、Notice 样式、Share Card 转义位置、完成的 Memory 文档诊断、双消息目录插值与 XML 转义保留在原调用语境。缺少同一领域状态或一次修改必须联动的证据。 |
| 5 | retrieval runner/verifier 的规范 JSON、desktop/iOS receipt 的 case ID 校验，以及独立研究探针的 SQLite 版本、去重和摘要保持各自可运行性与独立验算。 |

冻结运行时代码为 `84417124`。产品图含 562 个非声明源码文件、1,732 条去重内部静态运行时边、3 条动态源码导入及 2 个 Worker / 1 个 guest 边，同步环为零。最终源码有 17,863 个函数体，工具脚本有 2,681 个；上述阈值下剩余源码 10 组、脚本 5 组，均落入已说明的独立资源、局部转换或独立工件。

全仓语法清单另核对 1,064 个跟踪 JS/TS 文件，其中 1,053 个自有文件纳入，9 个 vendored 源和 2 个归档脚本作为外部边界。6,308 处语法引用中有 4,966 条指向仓内自有源码，涉及 4,603 对文件。7 处计算引用保留位置，已知本地字面量路径全部解析。清单另含 54 条测试/工具文件引用、23 个 npm scripts、12 个 Make targets 和 2 个 Actions 工作流。类型、Jest mock、宿主注册与运行时边各自解释。

设备治理原先只为确认计数就加载设置 UI；计数的默认值与归一回到信任规则，Memory 的宿主操作结果也从 Pagelet 详情移到操作适配器。四套 232 项通过，原有回执七个可选字段与状态语义仍在。ESLint 对两个服务的旧源码真实文件都拒绝设置值导入，最终源码的类型引用通过。

## 集成与桌面验证

- 冻结生产输入执行 `make bin`，平台守卫覆盖 562 个 TS 文件，完整 lint（含依赖检查）、TypeScript、Tailwind 和生产 esbuild 构建通过。完整 Jest 407 suites / 9,955 tests 通过，343.723 秒。原始两张完整纸纹 data URI 在最终 `dist/main.js` 各出现一次。
- 仓内运行时代码 DOM/style 注入检查无匹配，差异空白检查通过。
- Obsidian 1.15.1 的已注册 test 库从原 3.0.6 暂时装入 3.0.7。经正常命令打开 Chat，对话与输入区可见；本地上下文与历史探针六项通过。经命令打开 Maintenance Review（实际队列为 0），在该详情内用合成 Memory/Maintenance 数据核对两种卡片的真实 DOM 和 AI 标签差异。经正常命令打开 Statistics，经 Settings → Personal Assistant → AI configuration → By function 观察 Chat、Note retrieval (Memory)、Images。七个实际设备标识替换前后相同，开发控制台检查未捕获错误。恢复后四个原资产 SHA-256 均相同，原 3.0.6 已重新启用。9 个原 leaf 的顺序与选中项、Markdown 光标/滚动、Chat 路由、草稿与独立的活动会话、侧栏及 debug/mobile 状态均与部署前快照一致。未触发真实 AI、Ghost 或远程发布。
- 运行时代码冻结后的文档工具修订 `54f05d0a` 用现有 fixture 复现同一 T 项的缺失回执失败与终态回执通过。修订后的完整文档契约两套 58 项通过。包含终态回执的 `docs:check` 校验了 373 份 Markdown 与 4,935 条本地链接。

## 优化任务池与重启条件

| 事项 | 决策边界与重启条件 |
| --- | --- |
| Agent 与 Host 的长期分工 | 现行 Command Architecture Contract 继续负责推理、准入、事实和副作用。只有获准更改职责与生命周期，才重画此边界。 |
| 权益认证与设备存储迁移 | 模拟权益、旧数据身份与设备/同步范围均以既有产品契约为准。引入实际认证服务、重命名库或跨设备迁移，需要独立的行为、数据、兼容和回退决定。 |
| 大型宿主与界面模块 | PluginManager 的装配、ChatView 的工作区生命周期、PaAgentRuntime 的运行组合具有真实调用方。继续按已定位的领域接口分工；发现可复现的重复写入、跨层依赖或单一行为反复修改无关文件时，重开具体切片。 |
| B-105 编译边界 | 单独运行 `tsc --noEmit` 仍有 33 条声明诊断，32 条出现在 TypeScript DOM / WebWorker 声明，1 条出现在 vendored symbol-dispose 声明。生产构建采用已批准的 `-skipLibCheck`。测试直接加载 SQLite worker，拆分其编译环境涉及主程序、worker 与测试的编译契约，作为待审架构选择保留在 [Backlog](../../backlog.md)。 |

对账时还核实，旧 T-008 的 append 模块与 `__computeTargetPathForTest` 已由先前的 `58128d0b` 移除，故从未完成池撤下；当前 Quick Capture 的路径校验与 WithHost renderer 各有真实调用方。B-105 所指的只读能力分类器 `ChatPlanner.classifyRequiredCapabilities` 和对应 prompt 已在 `b4aed6bd` 退出，Chat 持久化和 VSS 队列均有独立所有者。
