# B-204 · Chat 输入区与 iPhone 原生侧栏验收

Document status: Archived
Delivery status: Closed
Updated: 2026-12-08
Work item: B-204

维护者在 2026-12-08 授权收尾与远程交付。当前行为见 [DEC-086](../../product/decisions/dec-086-chat-composer-controls.md) 和 [产品规格](../../product/specs/pa-chat-composer-controls-product-spec.md)。

## 输入区验收

| 验收 | 证据 |
| --- | --- |
| AC-01 工具排列与主题 | 仓库 Obsidian 测试库验证深色宽栏和浅色 320 px 移动模拟。紧凑栏的 Memory 可从「更多」打开。复验中 Debug、图片选项和发送同处工具行，「更多」的七个标签完整显示。 |
| AC-02 草稿、发送与停止 | 使用本机模拟连接，以实际键盘操作验证空态隐藏发送、草稿发送、空输入时可停止、下一条草稿保留及停止后返回输入框。 |
| AC-03 圆环及读数 | 同一测试会话中，空态为 `0 / 64K`，一次主请求从估算约 `12.6K / 64K` 校正为 `12 / 64K`。下一次请求停止后恢复前次读数，清空测试 Chat 后回到空态。默认窗口、有效读数与超窗的区别由 [Chat 回归用例](../../../__tests__/chat-view.test.ts) 覆盖。 |
| AC-04 气泡、焦点与键盘 | 桌面实际操作验证圆环主动激活、菜单互斥，以及 Esc 按焦点范围处理。320 px 移动模拟中先开「更多」再弹模拟键盘，菜单重新限高，首尾可各自滚入可见区。系统 IME 候选窗口未实测，组字中的 Esc 优先级由现有回归用例覆盖。 |

## iPhone 原生侧栏

同一台 iPhone 15 的 iCloud `test` 库加载了 Personal Assistant 3.1.6 测试构建。Safari Web Inspector 确认实际加载的 `main.js` SHA-256 为 `948776be470b983a7c5a59ca17c761fda41bda5fa764b6f4fd29b55111140570`，部署的四件资产逐一与 `dist` 匹配。

- 键盘弹起时真实编辑了临时草稿。可见视口高 608 px，Chat 底部内边距 0，现有键盘避让为 348 px，带草稿的工具栏底缘为 599 px。旧网页切换箭头已隐藏。
- 键盘打开时实点 PA「更多」，iOS 自然收起键盘，视口恢复到 956 px。Chat 恢复宿主提供的 76 px 底栏留白，工具栏底缘为 871 px。菜单首项 New Chat 与末项 Clear Chat 完整可见且通过 DOM 命中核对。保持键盘收起再次点「更多」同样正常。菜单与键盘同时可见时的受限视口证据来自上述移动模拟。
- 维护者真机确认 Obsidian 底栏原生切换器可以打开。输入框可重新聚焦并编辑，测试草稿已清空，最终收起态留白仍为 76 px。

验收基线为 `f2eb9409` 加上本次 iPhone 侧栏样式修正。该构建的 `make deploy deploy-icloud` 通过 platform guard、lint、架构检查、TypeScript、生产构建及全量 Jest（405 套、9,734 项），同一构建部署到两个 `test` 库。收尾沿用运行时与设备证据。真机回执的 SHA-256 为 `bdb7ec0862dd7cb9ed77f1d2de0a0f708232364e7c5d1cddcc41b48e4a6bd488`。

## 后续观察

触屏滚动菜单时的闲置计时属于用户明确延期的 P3。若实际阅读或滚动被自动收起打断，再按 [T-020](../../backlog.md#触发型评估) 复现和评估。
