# DEC-087 — Chat 通知跟随发起视图

Decision ID: DEC-087
Status: Accepted
Updated: 2026-12-20
Work item: B-205
Authority: 维护者于 2026-12-20 确认通知预览，指定桌面端与移动端都要适配，其他入口的通知保持不变。确认范围为展示方案，开发设计与测试计划另交审查。

## Context

移动端右侧抽屉只占窗口的一部分。维护者截图中，Memory 诊断的状态和字段名被挡在 Chat 左边界外。Chat 的菜单按面板限宽，菜单打开的诊断却交给宿主通知，并按窗口限宽。[T-014](../../backlog.md#触发型评估) 还记录过右侧裁切，需同时检查两边。

## Options Considered

| 选择 | 收益与代价 |
| --- | --- |
| 仅缩窄诊断卡或抬高层级 | 改动少，仍无法保证通知落在发起面板内，也不能覆盖普通提示。 |
| 调整宿主通知容器 | 会波及设置、命令及其他插件，违反入口隔离要求。 |
| **由发起的 Chat 视图显示反馈** | 能按面板适配短提示、详情和进度。需要把共享任务的展示目标与任务控制分开。采用此方案。 |

## Decision

- 桌面和移动 Chat 的通知显示在本面板顶部，两侧各留 12px。普通短通知自动消失，主动打开的 Memory 详情可关闭，准备进度可隐藏并重看。
- 以触发入口区分展示位置。设置、命令、Pagelet 等入口继续原有通知行为，即使同时打开了 Chat。
- 本决定仅更新 [DEC-080](./dec-080-memory-preparation-lifecycle.md) 中 Chat 内卡片的呈现。保留真实阶段与计数、取消权限、任务复用和结果归属。沿用 [DEC-086](./dec-086-chat-composer-controls.md) 的实际入口及键盘避让。

## Consequences

Chat 不修改全局通知样式。保留已有信息披露、确认、成本和用户操作能力，无需迁移数据。若后续需要改变非 Chat 通知、扩大任务取消范围或改变图片告知条件，需重新决定。

[产品规格](../specs/pa-chat-notifications-product-spec.md) · [Memory 准备契约](../specs/pa-memory-preparation-lifecycle-product-spec.md)
