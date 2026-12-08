# DEC-085 — 第二轮社区告警优化的目标与产品边界

Decision ID: DEC-085
Status: Accepted
Updated: 2026-12-07
Authority: 维护者于 2026-12-07 要求以正式版的 134 条 warning 为起点，将其压到约 50 条，目标是去掉 Review Caution，并确认本阶段交付设计供审阅。
Work item: B-203

以正式版对应的社区检查为准，分别记录 warning 数量和公开 Review 结果。第二轮继承 B-201 确认的 22 处视觉例外和临时回归方式。PA 的数据范围、取消、删除保护、桌面和移动端能力以及已有 UI/UX 继续受各自产品契约约束。[上一轮决定](./dec-084-community-warning-compatibility.md)

已确认的是目标和兼容性边界。具体修复批次与计数预测在设计审阅范围内。若达标需要改变用户可见行为或发布资产布局，给出涉及的条目、可获得的减量和用户代价后单独决定。若接近 50 条后仍为 Caution，以新评分卡的实际理由决定是否继续。[第二轮产品规格](../specs/pa-community-review-warning-target-product-spec.md)

2026-12-07，维护者批准用验证等价的方案替代 20 处标签选择器。外层标记须通过最低支持宿主的交互验证。3.1.5 先采用纯 CSS 备选，后续候选在 1.11.4 验证通过后改用外层标记。两处分享卡冻结声明继续保留。 [后续验收](../../archive/2026/b203-community-review-warning-validation.md#315-托管基线与后续验收)
