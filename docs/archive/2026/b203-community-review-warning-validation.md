# B-203 · 第二轮社区告警优化验收

Document status: Archived
Delivery status: Closed
Updated: 2026-12-08
Work item: B-203
Closed triggers: T-019

开发基线为未修改的 3.1.3（`d7e46787`）。对应社区评分卡记录 44 组共 134 条 Warnings、35 条 Other、11 条 Disclosures，未显示 Error，Review 为 Caution。四批在本地合计处理 66 个原始命中，预计剩 68 条。20 处标签配色 `:has()` 和 2 处分享卡冻结声明与 3.1.3 的产物一致。[代码提交 19c361bf](https://github.com/edonyzpc/personal-assistant/commit/19c361bf04c3a1339610889841e22c3f8b4d16e4) · [社区评分卡](https://community.obsidian.md/plugins/personal-assistant#scorecard) · [DEC-085](../../product/decisions/dec-085-community-review-warning-target.md)

| 批次 | 本地处理 | 代表性验证 |
| --- | ---: | --- |
| A 类型与同步边界 | 27 | 18 处由本机规则复现，9 处按托管源码位置核对并通过类型检查。复用 Graph、资源 SDK 和 Memory 读取用例，核对队列取消和等待顺序。 |
| B 宿主文件与异步 | 26 | 复用 Ghost 文件身份与权限、图片请求、取消和诊断用例。核对 Pi 来源摘要、分享卡自引用和单次图片 POST。 |
| C 平台、设置与资源 | 5 | 配置目录默认值相同，评测夹具 I/O 移交测试。Pagelet 使用既有宿主确认弹窗，现有用例覆盖待确认时无写入、批准后写入、页面失效后无写入。 |
| D 样式 | 8 | 构建中的 `column-gap` 从 6 处减至 0 处，扩展文字装饰声明从 5 处减至 3 处。 |

`make deploy` 完整门禁通过，405 套、9,733 项 Jest 自然退出 0。Obsidian 1.16.0 桌面和 390 × 844 移动模拟与 3.1.3 对照了 Chat 设置入口、AI 设置返回焦点、设置与 Chat 间距、损坏图片草稿移除及 Pagelet 展开。Pagelet 气泡和 Debug trace 使用临时宿主节点验证相关计算样式。

独立审查后的 P2 只增加一条来源按钮的强制配色规则。生产构建、lint、DOM 源扫描和 `make deploy-current` 通过。重载后用同一临时原生按钮确认 Chromium 强制配色的默认下划线由修前的 `none` 恢复为 `underline`。收尾时用内存样本渲染真实 Pagelet Patterns 来源按钮，实际确认普通配色默认无下划线、悬停和键盘聚焦时显示下划线，点击可打开 `About.md`，Pagelet 详情仍保留。Chromium 强制配色模拟下默认下划线可见，退出模拟后恢复普通样式。候选主包 SHA-256 前缀为 `dbe94ad43747`，最终 CSS 前缀为 `f8b6477f7f43`，产物均与测试库一致。临时页签、探针和模拟状态已清理。

## 托管复查

2026-12-07，正式版 3.1.4 的 Release 审核对应提交 `082f3a67a57ee7ebf8537b254b253340fada6291`，状态 `Completed`。维护页与公开目录均显示当前版本 3.1.4，未显示 Error。公开评分卡由 134 条 Warnings 降至 68 条，实际减少 66 条。Other 35、Disclosures 11、Passed 6。公开 Review 仍为 `Caution`，显示 103 个扫描问题。约 50 条与移除 `Caution` 的目标均未达成，继续优化以本次托管报告为基线。[发行审核](https://community.obsidian.md/account/plugins/personal-assistant) · [公开评分卡](https://community.obsidian.md/plugins/personal-assistant#scorecard)

## 3.1.5 托管基线与后续验收

3.1.5（`1fe74c210327da94688fc6517119f8dc1dd59f32`）的正式版审核已完成。相较 3.1.4，Warnings 从 68 降到 49，Other 从 35 降到 6。Error 为 0，Disclosures 为 11，Review 为 `Caution`，共列出 55 个问题。该版本采用标签静态 CSS 备选，保留 11 处标签 `:has()` 和两处分享卡冻结规则。 [公开评分卡](https://community.obsidian.md/plugins/personal-assistant#scorecard)

后续候选以未修改的 3.1.5 为对照。本地复核减少 20 个 Warning 命中和 1 个 Other 命中，预计为 29 Warnings、5 Other。

| 局部改动 | 命中减量 | 等价证据 |
| --- | --- | --- |
| 标签改用公开 CodeMirror 外层标记、清理旧 Gecko 宽度前缀 | 15 Warnings | 11 处标签 `:has()` 和 4 处重复宽度前缀移除。对照产物确认其他 CSS、九色、标准宽度与两处分享卡冻结规则一致。1.11.4 和 1.16.0 核对标签配色、折行和编辑操作，补充 1.16.0 浅深主题几何与移动模拟。 |
| Node 类型导入、设置折叠状态 | 5 Warnings | 两处类型导入改写的未压缩 JavaScript 逐字节一致。设置沿用原存储键、格式和旧值回退，1.16.0 双窗口互读互写通过。 |
| Pagelet 活动叶片 | 1 Other | 改用公开活动视图 API，保留焦点优先和最近叶片回退。1.16.0 实际核对主窗 Markdown 和独立窗口图谱，1.11.4 核对主窗与独立窗口图谱并核验公开 API 实现。 |

源码门禁通过，405 套、9,733 项 Jest 自然退出 0。发布前本地部署的主包和样式 SHA-256 前缀为 `dab1bb6eb462`、`1e8c791da5bd`。独立复核未发现 P0–P2，复用已有用例，仅迁移 Pagelet 测试桩。临时宿主、截图、合成笔记和探针已清理。最低支持版本为 1.11.4。

## 3.1.6 正式版验收

2026-12-08，正式版 3.1.6 的 Release 审核对应标签提交 `73fcd22aeb0d636a867ba73f554b638fa1085aa4`，状态 `Completed`，0 条 Error。维护页和公开目录均显示当前版本 3.1.6。公开评分卡列出 29 条 Warnings、4 条 Other、11 条 Disclosures 和 6 项 Passed，共 33 个扫描问题。相较 3.1.5，Warnings 从 49 降至 29，Other 从 6 降至 4，Review 从 `Caution` 变为 `Satisfactory`。`activeLeaf` 和 `Local Storage` 已从 Other 中移除。相较起点 3.1.3，Warnings 从 134 降至 29。B-203/AC-01 的数量和评级目标均已达成，T-019 关闭。[正式版](https://github.com/edonyzpc/personal-assistant/releases/tag/3.1.6) · [发行审核](https://community.obsidian.md/account/plugins/personal-assistant) · [公开评分卡](https://community.obsidian.md/plugins/personal-assistant#scorecard)
