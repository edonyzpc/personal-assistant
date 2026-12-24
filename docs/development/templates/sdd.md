# <Feature> Software Design Document

Document status: Draft
Updated: YYYY-MM-DD
Work item: B-xxx
Authority: 本 track 的关键设计取舍、风险与验收依据。
Product spec: <repo-local product spec path>
Governance contract: <Current GOV-xxx path for L2G; delete Product spec line>
Plan: <optional Delivery Plan link; delete when no plan.md>
Tracker: [Development Tracker](./tracker.md)

## Current Source Baseline

只写影响设计的已核实源码事实，拟新增内容标为 `Proposed`。

## Design And Data Flow

说明关键选择和受影响的接口、状态与副作用。PA Agent/runtime/command 按
[统一契约](../../architecture/pa-agent-architecture-plan.md#command-architecture-contract)
映射决策、准入、状态和副作用的归属、事实依据及输出。

## Risks And Rollback

按实际影响说明生命周期、数据、隐私、权限、成本、兼容性或迁移风险与回滚方式。

## Test Matrix

映射契约全部 REQ/AC。按变化选择确定性检查、真实模型任务或应用交互，标明沿用的证据。

| Requirement / AC | Design | Acceptance evidence |
| --- | --- | --- |
| B-xxx/REQ-01 / B-xxx/AC-01 | <关键设计或继承边界> | <证据或 Tracker 引用> |

## Open Design Findings

仅记录主控确认的阻塞项，实施前解决或由用户明确延期。

## Approval

授权来源、日期和实施范围。
