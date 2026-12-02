# B-104 · 按需引文与 Flash 容量修复最终验收

Document status: Archived
Updated: 2026-12-02
Work item: B-104
Authority: 本文保存 B-104 开发测试收尾时的验收证据。产品行为由 [DEC-081](../../product/decisions/dec-081-pa-agent-foreground-performance.md) 和[产品规格](../../product/specs/pa-agent-foreground-performance-product-spec.md)定义。

## 收尾结论

2026-12-02，通用 T0–T6（AC-01 至 AC-07）、随后独立验收的 D2（AC-08）及 Flash 容量补验均已收尾。D1 维持现状。D3 由维护者暂缓，等实测能量化首条合格引文比当前 Chat 可提前多少秒，再决定是否排期。[通用阶段验收](./b104-foreground-performance-validation.md#通用优化的独立归因) · [D3 待办](../../backlog.md#已延期的产品与工程工作)

## D2 按需引文

GLM 实现与自查，GPT 独立核对生产工具声明、下一轮实际模型请求及宿主交互。主 Agent 可显式选择 `search_vault_snippets` 的 `mode: "quotes"`。正文扫描在同一版本上确定原句、出处及 UTF-16 范围，工具据实报告覆盖，主 Agent 判断主题相关性。默认查询继续返回完整有序的位置列表。显式前 N 篇在完整匹配后选取，每条引文都保留自己的来源绑定。[架构](../../architecture/pa-agent-architecture-plan.md#b-140-note-memory-and-insight-capabilities) · [冻结输入决定](../../product/decisions/dec-055-agent-snapshot-execution-and-debug-history.md#decision)

| 验收 | 结果 |
| --- | --- |
| 原句与来源 | 正文检索套件 28/28，工具声明到下一轮实际请求用例 1/1。覆盖默认位置列表、显式逐字原句、原始范围与版本、同篇多次命中及实际覆盖。[扫描测试](../../../__tests__/vault-snippet-search.test.ts) · [模型请求测试](../../../__tests__/b129-multimodal-runtime.test.ts) |
| 稠密结果与兼容 | 单篇含 3,000 个目标原句时，该次查询只读一次，顺序、原句、范围正确，分句期间计时器得到执行。缺少 `Intl.Segmenter` 的宿主能加载插件并使用默认列表。连续两次显式请求都报告分句不可用，可从位置列表继续用 `read_note` 读取。 |
| D2 构件 | `make deploy` 通过平台、lint、架构、TypeScript 和生产构建检查，407 套、9,964 项测试通过。仓库测试 vault 的 `main.js` SHA-256 为 `089e8b3768e41efbe7ed8c1823cc7c94c731e99cea4ea93d2329421bdc72eb42`。 |
| 桌面与移动模拟器 | 桌面在 24 / 29 / 101 ms 依次完成首篇读取、界面绘制一帧、开始第二次读取，移动模拟器为 42 / 43 / 130 ms。暂缓 I/O 后两端均能切笔记、编辑保存、切换阅读并停止，随后恢复可提交。停止后未见新增读取、模型请求或迟到的成功结果。夹具和现场已恢复。 |

**同一字面检索任务的真实 Chat。** 下表三次均在仓库测试 vault 得到正确的逐字引句和出处。D2 第一次自行选择显式原句模式，下一轮请求收到原句、文件第 2 行及版本，省去一次读笔记。第二次自行选择默认位置列表后再读。[通用构件对照](./b104-foreground-performance-validation.md#测试-vault-的九项实际-chat-对照)

| 观察 | 通用版 `e18900a8` | D2 首次 `089e8b37` | D2 再次 `089e8b37` |
| --- | ---: | ---: | ---: |
| 首条有效文字 / 完整交付（秒） | 10.677 / 10.954 | 15.502 / 16.398 | 22.473 / 22.867 |
| 主模型请求 / 工具调用 | 4 / 3 | 3 / 2 | 4 / 3 |

首次对照中，两版均读到 2 篇笔记，全轮读取次数和字节量从 3 次 / 152 字节增至 5 次 / 238 字节。首轮模型等待发生在加载工具之前，从约 2.364 秒增至 9.791 秒。这次虽然少了一次模型往返，首条和完整交付仍分别慢 4.825 秒和 5.444 秒。两条取材路径均可用，现有样本不足以估算采用率或端到端净收益。

## Flash 容量及现场差距

百炼官方端点、`qwen` 接入和 `deepseek-v4.1-flash` 精确匹配时，以已核实的 1,000,000 token 窗口扣除 393,216 token 输出预留及 512 token 协议余量，得到 606,272 token 输入预算。临时现场构件显式配置该预留，正式源码按模型元数据取值。两者的 Flash 回答请求均省略输出上限字段。自定义端点和未知型号沿用原有回退规则。[容量解析](../../../src/ai-services/ai-utils.ts) · [上下文预算](../../architecture/pa-agent-architecture-plan.md#context-management)

| 证据范围 | 结果 |
| --- | --- |
| 正式源码，含 D2 | GLM 运行 AIUtils 套件 59/59，覆盖实际 SDK 请求体、相近型号、其他接入及自定义端点。GPT 核对实际改动，接收树的上下文压力、Ghost 与特色图片准备等 6 套共 145 项通过，TypeScript 通过。[SDK 回归测试](../../../__tests__/ai-utils.test.ts) |
| 确定性回放 | 只替换容量解析，两组各 9 次主请求，32 个工具结果的内容及顺序相同，末轮仍含全部 32 项事实。摘要请求由 17 次降至 0 次。[回放与现场对照](./b104-foreground-performance-validation.md#容量与逐轮取材复核) |
| anthelion 原问题 | 临时容量构件基于通用版，未含 D2。该次 12 次主请求、零摘要，125.774 秒恢复提交，比 60 秒理想值晚 65.774 秒。严格的首个有用文字时点和符合全部引文质量要求的完整交付时点仍未知。含 D2 的正式容量代码通过了上述离线回放与定向检查，两者合用的现场等待尚无数据。 |
