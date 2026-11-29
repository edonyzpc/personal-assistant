# Engineering Governance

Document status: Current
Updated: 2026-11-29
Authority: PA 仓库的 engineering governance/tooling contract 索引；不定义 PA runtime 或用户产品行为。

本目录保存跨文档生命周期、Agent 路由、repo checker、CI/release tooling 与工程授权边界的长期契约。它与 Product Decision/Product Spec 分离：只有改变 PA runtime、Obsidian UI 或用户可感知行为时，才进入 Product Decision/Spec 链。

## Current Contracts

| Governance ID | Contract | Status | Work item | Delivery authority |
| --- | --- | --- | --- | --- |
| GOV-001 | [Agent-Managed Project Lifecycle](./gov-001-agent-managed-project-lifecycle.md) | Current | B-115 | Documentation Workflow + Skills + focused contract tests |
| GOV-002 | [Master-First Branch And Beta Packaging](./gov-002-master-first-branch-and-beta-packaging.md) | Current | B-117 | Release tooling + operations docs + focused release tests |
| GOV-003 | [Proportionate Test Design](./gov-003-proportionate-test-design.md) | Current | B-142 | Focused tests + full Jest coverage gate |
| GOV-004 | [测试审计与质量保护设计](./gov-004-test-audit-quality-preservation.md) | Current | B-150 | Focused tests + full Jest coverage gate；[历史验收依据](../../archive/2026/b150-test-audit/final-report.md) |
| GOV-005 | [质量优先的测试精简](./gov-005-quality-first-test-reduction.md) | Current | B-151 | [B-151 最终验证](../../archive/2026/b151-test-reduction/final-report.md) |
| GOV-006 | [Lean Delivery And Beta Validation](./gov-006-lean-delivery-and-beta-validation.md) | Current | B-156 | Current rules + release tooling/tests；[最终验证](./gov-006-lean-delivery-and-beta-validation.md#final-validation-and-limits) |
| GOV-007 | [README 图文设计与交付契约](./gov-007-readme-experience.md) | Current | B-193 | 当前表达契约；[素材准备](../workflows/readme-media-production.md)；[原交付历史验收](../../archive/2026/b193-readme-validation.md) |
| GOV-008 | [PA 测试与防御联合审计能力](./gov-008-pa-test-audit.md) | Current | B-196 | [Skill](../../../.agents/skills/pa-test-audit/SKILL.md)、[统一验证范围](../workflows/test-optimization-workflow.md#6-冻结后集中完整验收)；[最终验收](../../archive/2026/b196-pa-test-audit-validation.md) |
| GOV-009 | [架构收敛与依赖约束](./gov-009-architecture-convergence.md) | Current | B-198 | [模块所有权地图](../../architecture/module-ownership.md)及对应工具约束 |

## Boundary

- Governance contract 可以约束 repo docs、Agent workflow、checker、CI 与 release tooling，但不自行批准产品能力。
- 若 governance/tooling 修改会改变 PA runtime、数据/隐私边界、Obsidian UI 或用户行为，必须另建 Accepted Product Decision 与 Approved Product Spec，再由对应 Active Package 交付。
- `GOV-xxx` 是稳定 contract ID；执行期间状态只在 Active Tracker。完成后将稳定结果吸收进 Current contract/tooling/tests，过程 package 默认删除。
- 新 contract 使用 [Governance Contract template](../templates/governance-contract.md)，并同步本索引、[Development index](../README.md) 与 [docs index](../../index.md)。
