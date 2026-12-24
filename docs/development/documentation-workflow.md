# Product Documentation Workflow

Document status: Current
Updated: 2026-12-24
Authority: PA 需求、决策、工程治理、开发状态、验证与历史证据的唯一文档治理规则。

## 目标

`docs/` 只保存跨会话仍有价值的契约、结论和证据。一个事实只有一个权威来源，索引只链接。
跨 track 采样由执行方 Tracker 保存命令、计时与产物明细，研究方只记问题、结论、限制和来源链接。
外部聊天、Issue、tracker 或本机 Memory 只提供输入。

## 自然语言入口与授权

按需使用 [`pa-docs-lifecycle-manager`](../../.agents/skills/pa-docs-lifecycle-manager/SKILL.md)
持久记录 idea、维护任务或权威文档、收尾或归档。普通讨论、查状态和局部修复直接沿用现有契约。

- “实现/修复”授权对应实现。“收尾/关闭/归档”才授权终态处置。commit、push、tag、publish、release 分别授权。
- review-only、analysis-only、read-only、no-file-changes 一律零写入。
- 用户已明确授权且仍适用的同一操作、目标与范围，无需因进入下一个 skill 或阶段重复
  询问；常规实现细节由 Agent 处理。未定产品取舍、material deviation 与新增 Git/release
  动作仍遵守各自授权边界，发布操作保留当前 turn 明确授权要求。
- 用户提供的 Spec 或 current authority 明确命名的 library、framework、API、architecture，
  以及明确的产品、数据或媒体边界，均是 binding constraint，直到新的显式决定完成
  supersede；同一草稿存在其他缺陷，不会把这些选择自动降级为实现建议。
- “分析/设计并实现”只授权与已确认契约兼容的修正，不授权静默替换技术选型、增加或
  删除用户可见能力、缩窄内容/媒体支持，或改变 data/network/privacy/storage/
  permission/compatibility/release 边界。
- 若证据支持 material deviation，Agent 必须在 production code 或权威 Decision/SDD
  变更前区分 explicit requirements、verified facts、inferences 与 open decisions，并提交
  原选择、证据、选项/取舍、建议和回滚方案；只有用户明确批准后才能继续。实施后补写
  的 Agent 文档、测试或代码不能追溯制造用户授权，Agent 自写的 `Accepted`/`Approved`
  状态也不是批准证据。事后发现未批准偏差时，必须如实标记并请用户选择恢复原约束或
  接受一个新的带日期决定，不得回填为“当初已批准”。

## Lane

按实际风险和交接需要选最轻路径。文件数量、普通行为变化和阶段名称都不单独触发新文档。

| Lane | 适用场景 | 最小持久证据 |
| --- | --- | --- |
| L0 Fast change | 同会话可完成、低风险可逆、符合现有承诺的功能、修复或维护 | 直接改动，按需更新已有契约，验证结果可在回复中说明 |
| L1 Discovery / Decision | 跨会话研究或产品取舍 | Backlog，按需 Discovery / Decision |
| L2G Governance | repo docs、Agent workflow、checker、CI/release tooling | 复用或更新 Current `GOV-xxx` |
| L2 Feature | 已确认范围的普通功能 | 复用或更新 Product Spec，沿用仍适用的 Accepted Decision |
| L3 Cross-cutting | 数据、隐私、权限、安全、迁移、共享 runtime 或关键跨模块契约变更，复杂或发布敏感的生命周期 | 产品契约、Active Package、关键 SDD、风险与回滚、对应门禁 |

L2/L2G 只有跨会话执行或需要独立交接时才建 Active Package。L2G 触及 PA runtime、数据/隐私、
Obsidian UI 或用户行为时切换到产品链。

## 权威地图

| 信息 | 唯一权威 | 说明 |
| --- | --- | --- |
| 产品方向 | `docs/development-roadmap.md` | 只记录方向与顺序 |
| 未开始/延期事项 | `docs/backlog.md` | 只保留 unresolved work |
| 跨会话研究 | Discovery Brief | 结论吸收后删除或保留独有证据 |
| 产品选择 | Decision Record | 长期 rationale |
| 用户行为 | Product Spec | 范围、非目标、REQ/AC |
| repo 工程规则 | Governance Contract | docs/checker/CI/release/Agent authority |
| 当前技术行为 | Architecture | 与代码同步 |
| 执行状态与验证 | Active Tracker | 唯一 delivery-status authority |
| 活跃入口 | Feature Home / Active Registry | 仅路由链接，不复制状态 |
| 历史证据 | Archive | 只读、按需保留，不驱动实现 |

产品 authority：North Star → Accepted Decision → Product Spec → Current Architecture → Tracker/代码/验证。工程治理 authority：用户授权 → Current Governance Contract → Tracker/tooling/验证。

## 1. Capture 与 Backlog

随口 idea 留在对话。用户要求保存、需要产品决策、进入版本候选、跨会话研究或执行时，
查重后复用或创建最小 `B-xxx`，只写期望结果、边界、下一步或启动条件、来源。
范围外建议默认不追查、不汇报、不入库。用户明确要求或有具体触发条件和独立后续价值时才保留。
影响交付的已知重大风险仍须说明。
移出 Backlog 的 ID 须由同号 Active Package 或检查器认可的终态记录承接。
未建包的 `B-xxx` 完成并获准收尾时，可在[紧凑终态归档](#仅在以下情况-archive)中标明 `Work item: B-xxx` 和 `Delivery status: Closed`。

## 2. Discovery 与 Decision

只为跨会话研究创建 Discovery Brief，保留事实、推断、未知项、选项和待决策项。
沿用适用的决定。新增长期产品取舍、接受重大风险或替代原决定时才写 Decision Record。
纯 repo governance/tooling 选择写入 `GOV-xxx`。

产品范围获批后，Product Spec 使用 `B-xxx/REQ-xx` 与 `B-xxx/AC-xx`。Spec 只描述稳定行为，不记录阶段任务和测试日志。

## 3. Active Package

在 `docs/development/active/<feature>/` 维护 Feature Home（`README.md`）和 `tracker.md`。
[Active Registry](./active/README.md) 只登记 Work item 和这两个链接。Feature Home 只导航，
Tracker 独占 `Delivery status`、finding 和验证证据。

- 同一 Work item 的产品包关联 Accepted Decision 和 Approved/Current Product Spec，
  治理包关联 Current `GOV-xxx`。Tracker 和已有 SDD 映射契约全部带命名空间的 REQ/AC，
  可标明继承边界，无需因此重做未变部分。
- 仅当 Tracker 无法简明表达阶段依赖、风险或回滚时另建 `plan.md`。
- L3 或确需独立说明关键设计取舍时建 `sdd.md`。核实影响设计的源码事实，区分拟新增内容。
  说明关键风险及对应反例，局部实现细节留给执行者。
  有 SDD 时，实施前须为 `Approved`。
- Active WIP 上限为 `1 Now + 1 Next`：`Implementing | Validating | Blocked` 合计最多
  一条，`Planned` 最多一条。`Validated` 是待 closeout 状态，不占 Next；已有 full-lifecycle
  或 closeout 授权时继续收尾，否则立即提出一个简短的 closeout 决定，不能把它长期当作活跃执行。
- Tracker `Current Snapshot` 承担交接，包内不建独立 `handoff*.md` 或 `closeout.md`。

## 4. Delivery 与验证

实施前解决已确认的 P0/P1/P2 设计问题，或由用户明确延期。
按 [GOV-001](./governance/gov-001-agent-managed-project-lifecycle.md#validation-planning-and-reuse)
复用有效证据，只补变化和风险缺口。满足验收和适用门禁、已确认的阻塞项已解决或获准延期即可交付。

涉及 PA Agent/runtime/command 时，方案、SDD、派工与验收先遵守
[Command Architecture Contract](../architecture/pa-agent-architecture-plan.md#command-architecture-contract)。
在已有 SDD/任务记录映射关键决策、准入、状态和副作用的 owner、事实依据及输出；
职责符合性先于实现与绿测验收。定义不复制到各工作流，窄修不增必填 artifact。
按实际变化区分 harness 确定性、Agent 真实模型与 app 交互证据，不互相冒充。

应用验收按 AGENTS 部署并观察实际操作。Docs-only 不运行 Build 或 smoke。
`Validated` 只表示证据门通过，`Shipped` 需要真实 release 证据。

状态集合：

- `Document status`: `Draft | Approved | Current | Superseded | Archived`
- Tracker `Delivery status`: `Planned | Implementing | Validating | Validated | Blocked | Cancelled | Closed`

## 5. Closeout、Archive 与删除

显式 closeout 后按以下顺序执行：

1. 对齐实际行为、owning Product/Governance contract、Architecture 与 Tracker。
2. 已承诺但未完成的工作转回 Backlog，写明启动条件。范围外发现按第 1 节取舍。
   已解决的触发型评估可在同一终态归档用 `Closed triggers: T-xxx` 列出编号（逗号分隔）、原候选及完成依据。
3. 将最终决定、行为、迁移和验证证据吸收到当前 durable contract、focused test 或必要的操作文档。
4. 从 Active Registry 删除入口。
5. 对每份过程文档选择 `delete-after-absorption` 或 `archive`；默认删除。

处置结论直接记录在已有 Tracker，吸收后删除。

### 默认删除

- Feature Home、Tracker、已完成 Plan/SDD。
- 逐轮 review/verification 日志、handoff、临时 baseline、重复 checklist。
- 已被 Decision/Product Spec/Governance/Architecture 吸收的讨论和 research dump。

[Disposition Log](../archive/disposition-log.md) 只覆盖曾被当前文档入链/索引、带稳定
身份，或无法证明内容连续移动的 tracked Markdown。未入链、未索引、无稳定身份的
一次性分析/草稿可在 checker 确认 baseline 没有当前 Markdown 入链后直接删除，不为
清理本身新增记录。Archive 内历史噪声也无需逐文件补写；Git 历史承担恢复。

### 仅在以下情况 Archive

- 当前 Product/Architecture/Governance/Backlog/Roadmap 或源码注释仍直接引用的独有 rationale。
- 法务、迁移、回滚、事故、发布或最终验证证据，且当前契约无法合理容纳。
- 一份紧凑 closeout 比把证据拆回多个当前文档更清晰。

Archive 是 opt-in evidence store：

- 不要求完整 package、年度 README 或穷举总索引。
- 保留文件必须至少有一个当前源码或文档入链；没有当前入链即视为可清理噪声。
- 历史文件内部可能提及已清理 companion；checker 不沿 Archive 内部链接扩张保留集合。
- Archive 文件不得作为当前实现或状态 authority。
- 选择的目标已存在时 fail closed，不覆盖、合并或自动改名。

Closed governance 保持已交付 `GOV-xxx` Current。Cancelled/Superseded contract 只有仍有长期解释价值时才归档；Superseded 必须链接 Current successor，否则使用 Cancelled。

## 查找与更新顺序

1. `git status` + 稳定 ID/slug/concept 搜索。
2. 只读匹配的 Backlog、Decision/Spec/GOV、Tracker。
3. 进行涉及职责的设计、派工或实现时读相关 Architecture；code/tests 和实际存在的 Plan/SDD 按设计/实施需要读取。
4. 创建 artifact 时才读对应 template。
5. 当前 authority 明确引用历史，或 closeout 评估独有证据时才读 Archive。

不要为了“同步”改写无语义变化的 Roadmap、索引、Feature Home 或过程日志。

## 验证门

文档新增、移动、closeout 或删除后运行：

```bash
npm run docs:check
git diff --check
```

`docs:check` 验证当前文档链接/路径、当前索引可达性、最小 Active Package、
`1 Now + 1 Next`、Feature Home/Tracker 状态边界、无独立 handoff/closeout、
authority/traceability、当前文档删除连续性，以及 Archive 的当前源码/文档入链。
它不要求 Archive 自成完整链接图，也不要求为无入链、无稳定身份的过程草稿或历史
清理回填整套 package。

该门禁属于文档维护；常规 CI 也运行完整检查，但只作为 advisory warning。finding 必须
清晰可见并独立修复，但不得仅因 lifecycle finding 让 CI job 失败，也不得阻断后续
Test、Lint、Build 或 bundle audit。它不是 beta/stable 的发布资格门。发布流程只运行
`npm run docs:check:release`，校验公开/发布关键文档及其直接本地链接；Backlog、
Discovery、Active Package、Tracker、Decision/Spec/Governance 状态、WIP 数量、Archive
入链或跨 tag 删除连续性不得阻断版本发布。

当 Owner 明确要求当前变更不得触碰由其他并行 workstream 拥有的既有文档时，可在
`scripts/docs-check-known-findings.json` 暂存精确已知 finding。每组必须锁定完整 repo
路径、文件 SHA-256、逐字 finding、来源与移除条件；checker 仍完整执行所有规则，只将
路径、内容摘要和 finding 同时匹配的既有项降为可见 warning。任何文件漂移、glob/前缀、
重复条目、新 finding、已消失但未同步删除的基线或损坏配置都必须 fail closed。责任
workstream 修复对应文档时，必须在同一变更删除已经失效的基线，不得把该机制当作永久
豁免或替代 authority reconciliation。
