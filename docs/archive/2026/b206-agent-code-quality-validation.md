# B-206 · Agent 编码质量左移验收

Document status: Archived
Delivery status: Closed
Updated: 2026-12-21
Work item: B-206

这次沿用 [GOV-001](../../development/governance/gov-001-agent-managed-project-lifecycle.md#minimal-implementation-and-task-entry) 和已有派工、审查入口。借鉴 pstack 的[注释核验](https://github.com/cursor/plugins/blob/main/pstack/skills/no-comments/SKILL.md)和[重复错误治理](https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md)，自动检查限于可复现的指令错误。注释是否解释了必要约束、范例是否适用于新场景，仍需结合调用方判断。

## 取舍与本地验收

在 `2338abf2` 上，Node 22.22.1、ESLint 10.2.1 全扫 406 个测试文件与预筛后送检 10 个文件，目标诊断逐条一致。各跑 5 次的耗时中位数为 29.18 秒和 8.71 秒。因此只对新增的测试目录检查做预筛，源码和 mocks 保留完整诊断。这组数据只衡量专项检查成本。

| 验收项 | 证据 |
| --- | --- |
| AC-01 核实范例 | [Pagelet 写入测试](../../../__tests__/e2e-pagelet-write.spec.ts)核对所有写调用。传入确认路径时只写该路径，目标被占用时两类输入均保留外部文件且零写入。未传路径时的选名逻辑未改。 |
| AC-02 复制前检查 | [局部命令用例](../../../__tests__/lint-directives-script.test.ts)覆盖失效指令、有效例外和被抑制的 TS 违规。补齐行内降级后，完整入口的反例从 3 条警告、退出 0 变为 2 条错误和 1 条警告、退出 1。 |
| AC-03 保持 Community 约束 | 完整 lint 检出 355 条失效禁用，其中 352 条来自 `__tests__`。清理这 355 条及 4 条配对恢复，保留 `32e9f3b3` 两处有依据的例外。[DOM 反例](../../../__tests__/eslint-dom-script.test.ts)确认具名源码错误仍阻断检查。 |

主实现通过 lint、生产构建、DOM 源码扫描及全量 Jest（406 套、9,761 项）。最后的指令降级修正通过两套工具测试（8 项）、完整 lint 和类型检查。以上均为本地证据，未执行托管 Community 审核。

## 后续观察

旧错回放证明工具能检出问题。真实任务首次复制前是否及时纠错仍待观察，沿用自然产生的任务记录，不额外采样。整文件禁用 ESLint 时，叠加的未知规则可能漏报，当前仓库未发现这种用法。
