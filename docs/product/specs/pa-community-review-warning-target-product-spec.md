# 社区复查的产品目标与验收

Document status: Current
Updated: 2026-12-08
Work item: B-203
Decision: [DEC-085](../decisions/dec-085-community-review-warning-target.md)
Authority: 本轮维护者提出的目标及沿用的 PA 兼容性约束。实现方案单独审阅。

| 需求 | 用户可核验的结果 |
| --- | --- |
| **B-203/REQ-01** 以 3.1.3 的托管结果为基线，争取将 Warnings 从 134 降至约 50，去掉 Review Caution。 | **B-203/AC-01** 对同一被检查版本记录 Warnings、Error（如有）、Other、Disclosures 和 Review 文案。分别报告净减量、数量目标和评级目标的实际结果。 |
| **B-203/REQ-02** 改动保留笔记、附件、既有设置、诊断与恢复能力，沿用现有的数据、权限、传输和副作用边界。 | **B-203/AC-02** 受影响入口使用与基线相同的输入，成功、拒绝、取消、回收与重试结果符合已有契约。只有此次改动实际触及的路径才需补验。 |
| **B-203/REQ-03** 保留桌面、独立窗口和移动端的原有显示和操作。标签配色使用经过验证的等价方案。分享卡继续冻结动画与过渡。 | **B-203/AC-03** 在改动的界面对比相同条件下的布局、内容与交互。以 3.1.5 的 11 处标签 `:has()` 作为后续清理的对照基线，生成产物保留两处分享卡冻结声明。截图、探针及临时数据仅用于本轮。 |

[开发验收记录](../../archive/2026/b203-community-review-warning-validation.md)保留本地计数、构建和宿主对照的结果。[3.1.6 正式版验收](../../archive/2026/b203-community-review-warning-validation.md#316-正式版验收)记录 B-203/AC-01 的托管结果与 T-019 的关闭依据。
