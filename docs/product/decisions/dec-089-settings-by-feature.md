# DEC-089 — PA 设置按功能导航

Decision ID: DEC-089
Status: Accepted
Updated: 2026-12-25
Work item: B-208
Authority: 维护者在本轮明确选择方案 B、Memory 和 Pagelet 一级入口、首页方向一、取消一级折叠，随后确认交互预览符合预期并要求完成设计。

## Context

维护者指出 Memory 和拾页配置难以理解，找到 Debug 要先后展开「高级与维护」和「高级」。
改版前的分组（`eec67a18`）还把拾页提醒与审阅目录分开，把 Memory 的学习、记录和维护放在不同入口。
默认展开的 AI 标题和配置行使用了同一段摘要。上述路径可由代码核实，功能使用频率和设置修改频率均无统计依据。

## Options Considered

| 选择 | 收益 | 代价与结论 |
| --- | --- | --- |
| A 保留四组，局部重排 | 现有展开偏好可继续生效 | 用户仍须先猜功能归属 |
| B 固定分区，按功能进入 | 直接识别目标，单个开关无需逐层展开 | 首页需纵向滚动，详情须能返回真实来源。已选 |
| C 多个标签页 | 单页较短 | 窄屏隐藏入口，仍需切换分类 |
| D 常用区与全部设置并存 | 部分操作更快 | 重复入口，缺乏稳定的常用项依据 |
| B 的两种首页 | 摘要行减少误关整项功能，行旁总开关可少一步 | 已选摘要行，Memory 与拾页的总开关放在各自详情顶部 |

## Decision

1. 按[确认的方案 B](../../archive/2026/b208-settings-by-feature-preview.html)使用 Obsidian 风格的固定分区、行式列表与内部详情。首页取消一级折叠，首配在固定 AI 行提示添加服务。少量单项偏好直接操作，Debug 放在底部「高级」。
2. Memory 与拾页均从首页一次进入。围绕使用、学习、管理、恢复及角色、提醒、后台发现、内容保存组织操作。范围和模型可以从相关功能定位至原编辑位置。修改后返回时显示已知的真实状态。
3. 确认的视觉语言用于本次设置界面。宿主侧栏、搜索、预览控制、示例连接、模拟计数、模拟授权及清理结果仅用于演示。未画全的能力按现有产品契约保留。此次选择不推广成 PA 其他界面的强制改版。

## Consequences

仅替代 [DEC-029](./dec-029-inline-ai-setup-and-settings-focus.md) 的首次展开规则、
[DEC-033](./dec-033-simple-settings-and-unified-defaults.md)、[DEC-076](./dec-076-settings-ux-and-adaptive-graph.md)、
[DEC-079](./dec-079-settings-ai-configuration-ux.md) 的四组、折叠、入口归属及相应导航呈现。
Memory 管理与恢复路径随之更新，Settings 仍是完整管理入口。保留 Chat 内首配、既有有效选项、独立授权、
保存和失败恢复、精确跳转、双语双端、图谱自适应。旧分组偏好保留给旧版本，不再决定新首页。

不改变默认值、数据格式、存储位置、网络、费用、凭据、同步或删除规则。

## Revisit Trigger

如出现原路径不可达、摘要误报、返回覆盖草稿、窄屏无法完成操作，优先修正对应路径。
若须删除能力、改变保存或授权语义，另行决定。可回退呈现与跳转，沿用原配置和旧分组偏好。

## Traceability

- 维护者原话「按你推荐的方案 B，Memory 和 Pagelet 都作为一级入口，首页采用方向一，取消一级折叠」，预览反馈为「符合我的预期，并且UI比之前好看了很多」。
- [产品规格与配置映射](../specs/pa-settings-by-feature-product-spec.md) · [设置架构](../../architecture/settings-status.md) · [B-208 验收记录](../../archive/2026/b208-settings-by-feature-validation.md)。
