# B-201 · 社区告警兼容性修复验收

Document status: Archived
Delivery status: Closed
Updated: 2026-12-08
Work item: B-201

以未修改的 3.1.2（`a36b0ac0`）建立功能和界面基线。核对截图七类共 197 个原始位置，本地修复 175 处，保留 22 处。[运行时修复 ce400b87](https://github.com/edonyzpc/personal-assistant/commit/ce400b87528f579da0a873884ff67d12ed005cbb)

| 批次 | 本地结果 | 代表性证据 |
| --- | --- | --- |
| 固定样式 | 修复 19 处 | 360 px 宽 Chat 的候选框位置、大小及 Esc 后重开与基线一致。同一分享卡导出的 1080 × 1440 PNG 与基线逐字节一致。 |
| 类型断言 | 修复 64 处 | 本地规则复现的 42 处及社区独有的 22 处均按原表达式核对，涉及 29 个文件。TypeScript 与既有日期、长按、焦点等功能检查通过。 |
| 定时器与 Promise 拒绝 | 修复 23 处创建、26 处清理、25 处拒绝 | 原生 fetch 保留取消原因与下层错误身份；SQLite 无取消信号时沿用原队列 Promise；Pi 改动对应的来源摘要已同步。跨窗对照中，两处 Memory 超时保留各自的错误语义，另一窗口同号任务正常触发。 |
| 选择器与样式优先级 | 修复 7 处 `:has()`、11 处 `!important` | 源样式、仓库生成样式、打包样式中的 20 条标签配色规则和 2 条静态分享卡冻结声明均与基线一致。已对照桌面和移动菜单、隐藏控件、缩放层与 Pagelet 减少动态效果。 |

独立审查后的三项必修回归均已验证。Obsidian 1.16.0 的 390 × 844 移动模拟中，进入图谱设置详情后概览缩至 0 × 0，返回后恢复原尺寸，焦点回到原按钮。Debug 迁窗监听挂在随页签移动的宿主容器上。实际将同一视图从 A 窗移到 B 窗并关闭 A，合成轨迹在原期限前约 200 ms 仍可见，到期后 11 ms 已撤下，期间没有新 Agent 事件或过期数据回读。Memory 的两条错误路径与超时路径使用真实生产模块和独立窗口计时器做了一次性对照。

首轮审查修订通过 `make deploy`，完整 Jest 为 405/405 套、9,733/9,733 项，进程自然退出 0。最后一行 Debug 监听位置调整后，定向 lint、既有 Debug 用例 25/25、生产构建和真实迁窗验证通过。收尾时核对了最终 615 个生产输入和部署文件，测试库 main.js 与 styles.css 的 SHA-256 前缀分别为 `0f7cb9626ce2` 与 `00ed4d8cdc31`。测试库已恢复原状态，一次性探针、截图和导出样本已清理。

已确认的 Pagelet 提示延迟列入 B-202。提示处于冷却期时跨窗重挂，再关闭原独窗，可能需要等到下一次重新协调才展示。[延期事项](../../backlog.md) · [DEC-084](../../product/decisions/dec-084-community-warning-compatibility.md)

## 版本与托管证据

3.1.0（`f3dc2a1b`）通过 CI 并发布到 GitHub，社区审核因 ESLint 禁用指令缺少同行理由而失败。2.9.0 已修过同类问题。3.1.1（`d432fdce`）把原有理由移到指令同行的 `--` 后，正式审核完成，0 条 Error。本轮截图的 308 条托管 Warnings 来自该版。[2.9.0 修复](https://github.com/edonyzpc/personal-assistant/commit/32e9f3b33a5fc400cf2efa50fc165f3b4b302802) · [3.1.0 发布 CI](https://github.com/edonyzpc/personal-assistant/actions/runs/47602187784) · [3.1.1 修复](https://github.com/edonyzpc/personal-assistant/commit/23d18bf7326e7020259524fb573bb7cf26922b0e)

3.1.2 随 Chat 检索修复发布，社区审核留存证据止于 `Pending`。3.1.3（`d7e46787`）交付 B-201，正式审核为 `Completed`。该版起的托管计数和评级见 [B-203 验收](./b203-community-review-warning-validation.md)。[3.1.2 检索修复](https://github.com/edonyzpc/personal-assistant/commit/d694493b8a1f5059e1821ce001a5e75014650d1e) · [正式审核](https://community.obsidian.md/account/plugins/personal-assistant)
