# B-203 · 3.1.4 社区告警后续设计与开发验证

Document status: Approved
Updated: 2026-12-07
Work item: B-203
Authority: 维护者于 2026-12-07 授权按本设计实施和验证。标签调整须符合 DEC-085 的等价条件。
Product spec: [告警优化产品规格](../../../product/specs/pa-community-review-warning-target-product-spec.md)
Tracker: [执行状态与验证记录](./tracker.md)

## 基线与预计减量

以已经完成的 3.1.4 Release 检查（`082f3a6`）为计数基线。Warnings 从 134 降到 68，Other 为 35，Error 为 0，Review 为 `Caution`，共显示 103 个扫描问题。上一批的 8 个本地修复有构建、定向测试和宿主对照证据，后续从该候选继续。B-203/REQ-01、B-203/AC-01 以同版本同提交的 Release 结果分别核对数量和评级。[正式版复查](../../../archive/2026/b203-community-review-warning-validation.md#托管复查) · [上一批记录](./tracker.md#上一批已验证范围)

| 范围 | Warnings | Other | 合计 |
| --- | ---: | ---: | ---: |
| 3.1.4 托管实测 | 68 | 35 | 103 |
| 上一批已通过本地验证的 8 处 | 60 | 35 | 95 |
| 再完成等价清理（1 Warning、29 Other） | 59 | 6 | 65 |
| 再采用标签主选（去掉全部 20 处 `:has()`） | 39 | 6 | 45 |
| 再采用标签备选（20 处 `:has()` 减至 11 处） | 50 | 6 | 56 |

主选和备选只采用一条。Chat 图片宽度和 Pagelet 活动叶片各自通过验证时，分别再减 1 Warning 和 1 Other。两项均通过时，主选为 38/5，备选为 49/5。除首行外均为按现有报告逐条扣减的预计值。Community 的公开说明未给出移除 `Caution` 的固定阈值。经另行授权，可用同一候选提交的 Preview 核对命中，正式结果在对应 Release 审查完成后记录目录版本、提交、Warnings、Other、Error、Disclosures 和 Review 文案。[Obsidian 评分卡说明](https://obsidian.md/blog/future-of-plugins/#automated-reviews)

## 等价清理

对照 B-203/REQ-02、B-203/AC-02 保留实际成功、拒绝、错误和数据边界。涉及界面的条目同时验收 B-203/REQ-03、B-203/AC-03。每组从原入口验证，保留独立差分，等价性未通过时回退该组并更新计数。

| 范围 | 改法与保留行为 | 最小回归 |
| --- | --- | --- |
| Debug 屏幕阅读器文案 · 1 Warning | 将 TraceTree 的 `.pa-agent-debug-sr` 使用点迁入现有 `.pa-sr-only` 规则并移除专用 `clip-path`。保留可访问名称、实际控件和焦点顺序。 | 用现有 Debug 测试确认渲染。实际打开 Trace Tree，对照隐藏文本、布局与控件可访问名称。 |
| Zod · 16 Other | 使用锁定的 Zod 4.6.7 API。8 处去掉冗余 `.finite()`，4 处使用 `code: "custom"`，2 处将字符串 URL 链替换为 `z.url()`，1 处使用 `z.iso.datetime({ offset: true })`，1 处移除 `.int().positive()` 后的 `.safe()`。保留 URL 长度和协议约束、原值、时间偏移、安全整数上限及业务错误。 | 复用 `generation-input-snapshot`、`ghost-publishing-configuration`、`ghost-publishing-snapshot` 和 `writing-recovery-sources`。现有用例未覆盖的受理边界可在内存对照旧新 schema，检查旧数据、有效偏移和已拒绝的值。 |
| 分享卡测量 · 3 Other | 删除三处已无效果的 `Range.detach()`。保留测量、回退路径及 `finally` 中的真实节点清理。 | 复用 `share-card-renderer` 的测量用例。对照一张可分页卡片的预览和单页 PNG。[DOM 标准](https://dom.spec.whatwg.org/#dom-range-detach) |
| Pagelet · 8 Other | 移除 Detail 侧未消费的 `reviewQueue` 字段及专用复制，保留 Panel 和全局队列的分流、读取与持久化。Detail/TabView 统一生产调用的 `onForget`。插件宿主仍负责治理与旧模式分支、重新核验记录和永久删除确认。 | 复用 `pagelet-orchestrator` 和 `pagelet-panel-tab-view` 的队列分流、确认与取消路径。现有别名夹具改用生产接口，保留原行为断言。用测试 vault 的临时记忆实际打开 Detail 的确认弹窗并取消，核对记录仍在。 |
| OpenAI Chat Completions · 2 Other | 在原有两个 override 中调用锁定 LangChain 版本公开导出的同一转换器。沿用原参数、默认角色、原始响应选项和拒绝信息注入。Responses 流、终态处理、请求与 `store: false` 沿用原路径。 | 复用 `openai-responses-adapter`、`provider-boundary` 的完整回复和流式拒绝用例。 |

两项独立的条件清理单独验收。

- **Chat 图片预览，1 Warning。** 对照移除列向 flex 中 `width: max-content` 后由现有布局约束决定的实际尺寸。桌面及窄视口分别观察空态或加载、小图和超宽图。尺寸、溢出及占位与 3.1.4 一致时才纳入。[当前样式](../../../../src/custom.pcss#L10383)
- **Pagelet 活动叶片，1 Other。** 核对 `getActiveViewOfType(View)?.leaf ?? getMostRecentLeaf()` 在当前及最低宿主上能保持活动叶片优先。实际走一次主窗和独立窗口，涵盖焦点在非 Markdown 页且最近叶片不同的场景。宿主调用或来源目标存在差异时保留原路径。[现有解析入口](../../../../src/pagelet/orchestrator.ts#L263)

其余事项保留原有责任。CSS 涉及 Mermaid 与 Chat/Pet 宽度、Pet 动画、链接装饰、滚动锚点和等宽布局。桌面文件与网络操作支撑链接和重定向校验、错误边界与回收。宿主能力和发布资产保留文件枚举、主动复制、既有本地状态、中文 IME 的 `229` 路径、SDK YAML 能力与许可资产。设置、诊断和包体积如需继续优化，按各自契约验证。此轮以等价清理为边界。[发布资产契约](../../../operations/release-process.md#publishing)

## 标签配色与性能

现有编辑器扩展在 `Prec.lowest` 注册普通 mark。宿主可把 PA mark 放在原生标签片段内或外。现有 20 处 `:has()` 负责内嵌时的配色，包含九色各自的浅深规则及两条共用规则。实现继续使用原生语法树识别 `#` 与完整标签范围、可见区更新、固定九色和默认关闭的设置。原生片段继续负责两端内边距和圆角。阅读视图、属性标签、现有启停和清理路径沿用各自契约。[现有编辑器](../../../../src/tag-appearance/editor.ts) · [标签架构](../../../architecture/tag-appearance.md) · [标签产品规格](../../../product/specs/pa-tag-appearance-product-spec.md)

**主选是 `EditorView.outerDecorations`。** 由现有 `ViewPlugin` 通过公共 facet 提供同一组 `DecorationSet`，让 PA mark 在普通原生标记外层。让标签变量从 PA mark 传给 `.cm-hashtag`，继续使用已有后代和同节点规则，验证主题层叠及标签边缘后移除全部 20 处反向匹配。沿用原扩展生命周期和可见区计算。当前 Obsidian 1.16.0 已确认提供此 API。锁定的 CodeMirror 6.38.6 内存对照中，两种扩展顺序均能把旧原生标签包在 PA mark 内，文本和选区一致。最低支持版本 1.11.4、真实宿主编辑操作及软换行表现仍需验证，尤其是 CodeMirror 曾修复外层标记的高度图计算。[公共 facet 定义](https://raw.githubusercontent.com/codemirror/view/6.38.6/src/editorview.ts) · [CodeMirror 更新记录](https://github.com/codemirror/view/blob/main/CHANGELOG.md#6399-2026-01-06) · [最低宿主版本](../../../../manifest.json)

**备选只改静态 CSS。** 若主选无法在最低支持宿主验证，或标签几何、输入、切换和滚动存在可复现差异，撤销 facet 改动。将浅深九色规则合并为每色一条。`.theme-dark` 只提供 PA 专用深色前景和背景变量，每条保留原浅色回退值和原生片段范围。保留两条共用关系选择器及现有 mark 层级，预计 20 → 11。备选同样需要功能和视觉等价，失败时恢复完整原规则。只交付通过验证的一条路径。

**同一笔记做一次临时 A/B。** 复用 `tag-appearance-editor` 和 `tag-appearance-integration`。用 3.1.4 未修改版本和候选版，在相同 Obsidian、笔记、主题、视口与操作下核对九色、浅深主题、选区变化、中文输入和撤销。用一个软换行的长标签观察光标和滚动，关闭样式开关后确认宿主外观恢复，阅读视图与属性标签核对一次。主选实测 1.11.4 和 1.16.0 的编辑器，并按相同风险在移动模拟器及独立窗口核对；备选复用未变化的 mark 证据，回归受 CSS 影响的界面。以同一份标签密集笔记录制输入和滚动，比较 `Recalculate Style`、`buildTagDecorations` 与可见交互。只有需要定位选择器时才开 Selector Stats，正式耗时对照时关闭。守住交互基线。若样本无法分辨提速幅度，记录选择器减量和已观察结果即可。[Chrome 性能录制说明](https://developer.chrome.com/docs/devtools/performance/selector-stats)

**分享卡继续保留 2 处 `!important`。** 冻结规则需要覆盖内联声明的动画和过渡，保证预览、分页和 PNG 的静态结果。规则作用域限于分享卡。其性能开销仍未实测。如实际观测到慢点，可按准备、分页与 PNG 阶段看导出资源审计和 SnapDOM 栅格化开销。[冻结规则](../../../../src/custom.pcss#L8968) · [分享卡契约](../../../architecture/share-card-architecture.md#current-visual-contract) · [导出审计](../../../../src/share-card/share-card-export.ts#L121)

## 开发顺序与收口

1. 复用上一批有效证据，为新增变化补齐 3.1.4 对照样本。先做等价清理和定向验证，保留每组可独立回退的差分。
2. 单独处理标签。先验证宿主能力和一个外层标记样本，确定主选能完整复现原交互后再清掉对应样式。主选触发回退时验证纯 CSS 备选。Chat 图片宽度和活动叶片仅在各自证据成立时合入。
3. 沿用 GPT-6 / GLM 分工。GLM 实施已批准范围并完成定向验证，GPT-6 独立核对差分、现有测试、应用观察和产物规则命中，再更新 Tracker。冻结候选后由单一执行者完成项目规定的 lint、生产构建、完整现有 Jest 和 DOM/差分检查；复用构建覆盖的 TypeScript 和通过门禁的 `make deploy-current`。按受影响面补验，证据只留摘要，临时笔记、录屏和探针在对照后清理。[交付流程](../../workflows/gpt6-glm-delivery-workflow.md) · [验证复用](../../governance/gov-001-agent-managed-project-lifecycle.md#validation-planning-and-reuse)

本轮沿用原标签例外保护的视觉与功能作为验收输入。宿主验证通过后，在同一交付中更新 AC-03 的可追溯数量和标签架构的实现描述。评级沿用正式版验收入口。[例外决定](../../../product/decisions/dec-085-community-review-warning-target.md) · [T-019](../../../backlog.md#触发型评估)
