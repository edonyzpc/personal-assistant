# B-207 · Membase 托管 API 和 Files 验证证据

Document status: Archived
Updated: 2026-12-23
Work item: B-207
Authority: 仅记录 2026-12-23 的外部服务观察。产品边界见 [DEC-088](../../product/decisions/dec-088-membase-note-sharing.md)，用户操作见[产品规格草案](../../product/specs/pa-membase-note-sharing-product-spec.md)。

## 2026-12-23 · Files 搜索链接

在同一已登录浏览器中，用已清理样本的编号做只读对照。观察搜索框、目录内容和地址栏，未上传新样本。

| 操作 | 页面结果 |
| --- | --- |
| 新标签直接打开 `https://app.membase.com/files?q=pa-ac77a20dc1ec` | 地址保留参数，Search files 为空，仍显示根目录及 PA uploads |
| 打开 [Files](https://app.membase.com/files)，在 Search files 输入 `pa-ac77a20dc1ec` | 搜索框显示编号，页面切换到 No files match。原样本已删除，空结果符合预期。地址保持 `/files` |

当前页面没有把 `q` 用作搜索词，原生输入也没有生成可复用链接。未找到可依赖的搜索直达方式。
该结果只覆盖所测入口，不证明所有潜在参数均无效。编号正向命中证据见下方路径前置实验。

## 接口依据

| 事项 | 证据等级与来源 | 对设计的影响 |
| --- | --- | --- |
| 写入目标、Full 与删除 | [认证与范围](https://docs.membase.com/build/reference/authentication/)、[访问控制](https://docs.membase.com/connect/manage-access/access-control/)、[文档操作](https://docs.membase.com/build/guides/memory-operations/) 的公开契约 | 目标由凭据决定。删除需 Full 开发者密钥及确认，可能影响所有从该文档学习的空间。没有实测持续授权 |
| 身份、分页和学习 | [REST 参考](https://docs.membase.com/build/reference/api-reference/) 与 [OpenAPI](https://app.membase.com/plugin/openapi/agent-protocol.json) 定义了游标、元数据和最长 200 字符的自定义 ID。[故障排查](https://docs.membase.com/build/reference/troubleshooting/) 提及登记延迟 | 同 ID 添加不覆盖。202 只代表受理，初始 ID 可能为空。文档学习状态受同一来源变化影响 |
| 自定义文档字段 | [OpenAPI](https://app.membase.com/plugin/openapi/agent-protocol.json) 说明 `metadata` 可由文档列表和详情读回，记忆引擎不学习。[搜索限制](https://docs.membase.com/build/reference/troubleshooting/) 未提供元数据过滤 | API 能读回字段，无法据此推定原生界面显示或可搜索该字段 |
| 原生资料管理 | 核对 [Files 说明](https://docs.membase.com/use/bring-your-material-in/files/)、[来源列表截图](https://docs.membase.com/images/shots/source-page.png) 和 [Memory 说明](https://docs.membase.com/use/manage-your-memory/memory/)。实测见下节 | 来源目录属于 Membase。移除来源与删除文档的效果不能混同 |
| SDK 差异 | 2026-12-23 核对 [TypeScript 0.4.1](https://www.npmjs.com/package/@membaseai/membase/v/0.4.1)、[Python 0.4.4](https://pypi.org/project/membase-ai/0.4.4/) 与 [SDK 指南](https://docs.membase.com/build/reference/sdk-quickstart/) | 这两个版本未提供文档游标和元数据写入参数。此次使用 REST 验证 |

## 2026-12-23 · 首轮托管 API 与 Files 实测

首轮使用 `pa-{vaultHash}-{pathHash}-{contentHash}`，之后将路径指纹调至最前。
Owner 授权使用一把 Full 开发者密钥跨库查询，仅检查本轮标记的样本。原生界面确认写入目标，
写入和删除仅限指定测试 Memory，未访问 Profile 或使用真实笔记。测试保持密钥配置不变。
以下为单次观察，不能保证其他账户、密钥、并发时序或未来版本行为相同。

| 场景 | 实测结果 | 设计含义 |
| --- | --- | --- |
| 重复添加 | 197 字符的三段指纹可写入并完整读回。同 ID 重传原文、改文各一次，均返回 202 和原文档 ID，远端仍为原文 | 202 无法证明内容已更新。保留版本指纹 |
| 登记与分页 | 本轮新增后首次查列表均已可见，受理时有文档 ID，学习仍在进行。3 份静态文档按每页 1 份跟随游标，顺序与一次完整读取一致 | 此样本可从远端重建关联。未覆盖迟到登记、跨密钥、并发分页 |
| 版本恢复 | 同路径 A → B → A，每次先删后加。恢复时复用初始 A 的自定义 ID，获得新文档 ID。快速检索按顺序命中 3 月、6 月、3 月的测试日期，两次删除后、添加前均未命中 | 本轮不需要为恢复旧内容改变 ID。替换期间有检索空档 |
| 同路径新旧版本并存 | 同时保留 A、B 后一次快速检索命中两个日期。仅删除 A 后只命中 B，B 的正文仍可读 | 观察到知识冲突和按文档清理的效果。无法推断所有模型及所有派生知识都已遗忘 |
| 不同路径同名同文 | 两个路径指纹对应不同文档 ID。检索命中两份相同内容，删一份后剩一份，保留的文档仍可读取 | 此样本可独立管理。保留文档的学习状态也会回到 pending，不能据此重传 |
| 标题、路径与原文 | 列表和详情均返回原始标题和 `metadata.pa_path`。含 Frontmatter 的样本通过文件接口读回时保留属性和正文，但少了结尾的一个换行。无结尾换行的两个对照样本逐字节一致 | 按发送内容生成指纹。下载内容不能直接用于严格的原文字节校验 |
| [Files](https://app.membase.com/files) 文件名 | 标准指纹的样本显示 `custom_id` 的前 60 个字符，恰好都位于同一 Vault 的共同前缀内。重名追加序号。对照样本中英文名称前缀转为小写，中文名称前缀被去掉 | 无法依赖 API 标题或在 ID 前拼接笔记名解决中文文件辨认。此命名行为未见稳定契约 |
| Files 属性与搜索 | Properties 显示原始 Frontmatter 的 `project`，未显示 `pa_path`。搜索实际文件名中的英文前缀能命中，搜索仅在路径字段中的目录名、API 标题主干均未命中 | 目前未发现该字段对原生文件管理有帮助。未覆盖所有页面或第三方客户端 |
| 限流与清理 | 一次删除已返回成功，随后复查收到 429。等待后复查详情为 404，无需重复删除 | 串行请求仍会限流。后续核对远端结果，保留 P5 的停止与恢复规则 |

首轮共提交 10 次，取得 8 个不同文档 ID。仅对照本轮回执、来源、正文及目标核实后删除这些文档。
最终文档列表、记忆列表和四组快速检索均未命中测试标记。未清空回收站或更改任何账户设置。

## 2026-12-23 · 路径指纹前置后的 Files 搜索实测

经 Owner 授权，在同一测试 Memory 用 REST 创建三份标题均为 `周报.md` 的虚构文档，不传
`metadata`。对 Vault 相对路径的 UTF-8 原文计算 SHA-256，截取小写十六进制结果前 12 位，
前置 `pa-`。甲、乙初版正文完全相同，另外保留甲的修订版。先核对 API 文档 ID、完整
`custom_id` 和原文，再将每个编号分别填入 [Files](https://app.membase.com/files) 的 Search files。

| 虚构路径 | 实际输入 | 原生搜索结果 |
| --- | --- | --- |
| `项目甲/周报.md` | `pa-ac77a20dc1ec` | 2 份，94 和 161 字节，分别对应甲的初版和修订版，未出现乙 |
| `项目乙/周报.md` | `pa-3e8e6aa167a1` | 1 份，94 字节，仅出现乙 |
| `项目丙/周报.md`（未上传） | `pa-82f7baf6e7e0` | 0 份，显示 No files match |

命中文件的名称主体均与对应 `custom_id` 前 60 个字符一致，甲的第二份另有序号。
本次验证覆盖原生 Files 文件名搜索，不保证未来命名规则、跨 Vault 唯一性或按编号选择版本。
未验证 PA 插件的复制交互。三份样本均已按回执核实并删除，详情逐份返回 404，文档列表、
记忆列表与快速检索均未发现本轮样本。
