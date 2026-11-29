# Development 文档

本目录服务于“需求澄清 → 产品或工程治理契约 → 开发 → 验证 → closeout”的执行过程。完整权威规则见 Documentation Workflow。

## 必读 workflow

- [Documentation Workflow](./documentation-workflow.md) — 文档创建、更新、归档与删除规则。
- [Templates](./templates/README.md) — Discovery、Decision、Product Spec、Governance Contract、Feature Home、Plan、SDD 与 Tracker 模板。
- [Reusable Refactor Workflow](./workflows/refactor-workflow.md) — repo-scale refactor 的 phase loop。
- [可复用测试审计与精简流程](./workflows/test-optimization-workflow.md) — 基线与职责地图、保护承接、小批复核、集中验收及周期续审。
- [GPT-6 / GLM Delivery Workflow](./workflows/gpt6-glm-delivery-workflow.md) — GPT-6 规划与验收、GLM 通过 Codex 开发测试的派工、校准与升级流程。
- [Pagelet SDD Guide](./workflows/pagelet-sdd-guide.md) — Pagelet feature 的设计与交付规范。
- [PM Needs Analysis Framework](./workflows/pm-needs-analysis-framework.md) — 产品需求讨论的分阶段分析与决策框架。
- [UI/UX Review Framework](./workflows/pa-ui-ux-review-framework.md) — 可复用 UI/UX 审计方法。
- [README 素材准备指南](./workflows/readme-media-production.md) — 已确认展示方案、拍摄分镜、示例入口、截图清单及双语占位替换方法。
- [PA 产品素材录制技能](../../.agents/skills/pa-product-media-capture/SKILL.md) — macOS Cap 录制、截图与后期执行，包含已验证限制和验收方法。

## 验证

- [Pagelet Manual Smoke Checklist](./validation/pagelet-smoke-checklist.md)
- [PA Agent empty-answer diagnosis, 2026-09-21](../archive/2026/pa-agent-empty-answer-diagnosis-2026-09-21.md) — 已归档的本地来源准入事故、修复验证与跨设备证据边界。

## Discovery 与 Decision

- [Discovery Registry](./discovery/README.md) — 需要跨会话讨论、研究或方案选择的活跃主题。
- [Decision Index](../product/decisions/README.md) — Accepted/Deferred/Rejected/Superseded 的 repo-local 决策入口。
- [Ghost 发布设计](./ghost-blog-publishing-design.md) — 当前同步、图片限额、重试与内容转换职责；[B-190 最终验证](../archive/2026/b190-ghost-publishing-reliability-validation.md)保留自动化及应用观察的证据边界。

## Engineering Governance

- [GOV-009 架构收敛与依赖约束](./governance/gov-009-architecture-convergence.md) — 按真实调用者归一职责，核对迁移与循环依赖。
- [GOV-008 PA 测试与防御联合审计能力](./governance/gov-008-pa-test-audit.md) — 测试真实性、独有价值、防御必要性与成本；通过专项 skill 与现有验证流程实施。
- [GOV-007 README 图文设计与交付契约](./governance/gov-007-readme-experience.md) — 产品展示、影响力、用户/开发分层、公开示例与双语验收；[原 B-193 历史验收](../archive/2026/b193-readme-validation.md)不代替新素材和展示效果验证。
- [GOV-006 Lean Delivery And Beta Validation](./governance/gov-006-lean-delivery-and-beta-validation.md) — 验证复用、GLM恢复与beta流水线规则；[最终验证](./governance/gov-006-lean-delivery-and-beta-validation.md#final-validation-and-limits)。
- [Governance Registry](./governance/README.md) — repo docs lifecycle、Agent workflow、checker、CI/release tooling 与工程授权边界；不定义 PA runtime 或用户产品行为。
- [GOV-002 Master-First Branch And Beta Packaging](./governance/gov-002-master-first-branch-and-beta-packaging.md) — 所有已接受工作先进入 `master`，BRAT beta 仅从精确 `master` 基线包装。
- [GOV-003 Proportionate Test Design](./governance/gov-003-proportionate-test-design.md) — 以真实回归保护为准精简测试，保持输入隔离、覆盖与发布门禁。
- [GOV-004 测试审计与质量保护设计](./governance/gov-004-test-audit-quality-preservation.md) — 风险分批审计、契约承接、独立复核与受限隔离变异验证。
- [GOV-005 质量优先的测试精简](./governance/gov-005-quality-first-test-reduction.md) — 重复执行的保护承接与 B-151 历史验收的覆盖率余量。

## Proposal

- [Proposal Registry](./proposals/README.md) — 保存 owner 保留的长期方向、边界或尚待最终验收的交付文档。

## Active

当前状态见 [Active Registry](./active/README.md)。新 Product feature 获得批准，或 L2G governance/tooling contract 进入跨会话执行后，在 `active/<feature>/` 创建最小包：

```text
docs/development/active/<feature>/
  README.md
  tracker.md
  plan.md     # 可选：多阶段、依赖、风险或回滚需要时
  sdd.md      # 可选：复杂设计或多模块/数据/生命周期变更时
```

Tracker 是唯一执行状态。完成或取消时，将稳定结论吸收到 Product/Governance/Architecture、Backlog 或 tests，再默认删除过程包；只有当前文档仍需引用的独有证据才放入 Archive。
