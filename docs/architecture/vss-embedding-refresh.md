# VSS Embedding 刷新方案说明

> **Status (2026-11-13)**: Current refresh/maintenance contract. DEC-028/B-126 is the approved first-use amendment and its implementation validation is tracked in the [B-126 最终验证](../archive/2026/b126-first-run-memory-validation.md); DEC-054 locally adds marker recovery before first-use classification. DEC-080/B-197 owns confirmed Chat background preparation and its lifecycle. Ollama support was removed in v2.0.0; the current provider matrix is Qwen plus supported OpenAI-compatible embedding providers.
## 目标

在保证 Memory 搜索结果新鲜度的前提下，降低频繁编辑和大 vault 重建时的 embedding 请求数与 Token 消耗，让准备和后台维护过程不阻塞聊天，并在限流或网络抖动时给用户明确反馈。

本文记录当前 SQLite/WASM VSS 主路径。旧的 JSON cache + `MemoryVectorStore` / `MemoryVectorIndex` 方案已被废弃，不再作为 fallback 检索路径。

## 当前关键机制

- **多配置保留与激活**：[DEC-077](../product/decisions/dec-077-multi-provider-connections.md)
  将数据库、marker、dirty journal 和 rebuild guard 同时按完整 embedding profile 分区。
  切换只激活目标，不清理另一份、不自动付费准备；非当前配置不付费维护。
  改名/换 Key 不创建新索引，但换连接/Key 会撤销旧请求身份，迟到查询不能写入缓存或返回。
  切回复用数据前核验当前文件、排除与内容有效性，必要变化按既有更新授权处理。
  first-use 资格属于 vault 的已知事实，不属于每个新 profile；保存选择原因与消费资格后
  均再次检查生命周期，避免切换期间把旧计划应用到新连接。手动准备确认显示实际Memory
  连接名称及既有数据/费用说明，确认返回后再次核对生命周期和配置身份；确认期间换连接
  不能把旧授权用于新配置。运行验收见
  [B-192 最终验证](../archive/2026/b192-multi-provider-validation.md)。

- **Marker 异常先复用**：[DEC-054](../product/decisions/dec-054-memory-marker-recovery.md) 使同 scope marker 不再因统计 device ID 单项变化失效。正常 readiness 在首次准备判断前与手动 stats 共用 SQLite 打开协调，恢复已有兼容非空 index 的 marker；dirty 保留，由现有 Update/hash 去重处理。恢复不 reset、不生成文档 embeddings、不升级维护 policy；读取/打开/保存失败或恢复失效保持不可用，后续入口可重试；恢复 marker 持久成功且 generation/profile/guard/lifecycle 仍有效后才发布 ready。启动 initialize 与普通前台 stats 仍不主动恢复缺 marker。

- **事件改造**：`vault.create` / `vault.modify` 先观察本地索引 metadata：启动期旧 mtime replay 仍会经过轻量 observation，只有 metadata 已匹配的 replay 被忽略；普通 `vault.modify` 即使 metadata 匹配也会进入 verify queue，metadata drift 进入 verify queue，缺失 indexed record 才标记 dirty；`vault.rename` 删除旧 path 并标记新 path，`vault.delete` 删除本地索引记录；事件本身不直接计算 embedding。
- **首次准备与自动维护**：[DEC-028](../product/decisions/dec-028-silent-memory-auto-prepare.md) 允许首次 Chat 静默启动一个 whole eligible vault rebuild 并立即 answer-now；其他 recovery/manual/costly prepare 仍需确认。确认路径或 DEC-028 路径只有在 durable usable ready 且未 abort/total-fail 后才把 `memoryApprovalPolicy` 升级为 `auto-refresh-after-prepare`；后续 changed notes 才由后台 reconcile/verify/refresh 维护，Chat 不等待 refresh。
- **Chat 确认后准备生命周期**：[DEC-080](../product/decisions/dec-080-memory-preparation-lifecycle.md) 将所有 Chat 的准备确认移到短检索预算之外；批准后重验来源、配置与生命周期，再由 Manager 后台执行，当前回答立即收到准确的准备中事实。每个 Chat 消费者绑定真实 caller owner，短 attempt 或正常回答结束不取消已接受工作；最后一个独占消费者 Stop/supersede 才取消。缺 owner 的旧同步调用、独立 Pagelet 与 first-use 例外保持原语义。实际检索仍在原预算内并只读复核 readiness；历史验收见 [B-197 最终验证](../archive/2026/b197-memory-preparation-lifecycle-validation.md)。
- **Destructive rebuild marker truth gate**：在 reset 或 embedding-provider call 前，rebuild 必须 durable 保存 whole-vault retry journal，并以 hydrated known absence 或同一 generation 的 atomic durable invalidation 建立 marker truth。Marker unknown 且无法 durable invalidate 时保留旧 index/marker、reset/provider 为 0；首次 Chat 仍 answer-now，等待 state store 恢复。该规则不改变普通 non-destructive maintenance 的既有 process-local retry 语义。
- **Destructive rebuild recovery identity**：reset 前与 marker/dirty journal 原子保存原始 `first-use`、`settings-changed` 或 `local-memory-missing` rebuild guard；hydrate 优先 guard，abort/total failure 保留它。Deferred success 返回 opaque prepared-run handle；只有相同 current handle 才能 admit 或 rollback。旧 lifecycle 的 stale handle 为 no-op，不能清除后继 rebuild；只有 durable ready 与 Memory policy/lifecycle admission 都成功才清 guard。
- **本地静默状态**：后台自动维护只写设备本地 SQLite/WASM OPFS Memory index，并把 marker 与 dirty journal 写入本地 IndexedDB state store；默认不在 vault 中创建 `vss-index-state/`、`manifest.json` 或 `vss-cache/dirty.json`。如果 IndexedDB 暂时打不开，VSS 先把 marker/dirty state 保留在进程内，后续 update/status 路径重试并落盘。
- **静默窗口 + 最长延迟**：后台 refresh 保留 `quietWindow=30s` 和 `maxDelay=10min`，避免用户连续编辑时反复计算。
- **跨设备 reconcile**：启动、首次 prepare 后、窗口恢复和周期任务会扫描 vault 当前文件与 indexed records；新文件标脏，missing indexed path 删除索引，metadata mismatch 只进入验证队列，不会直接让 Memory 进入 changed-notes。
- **低预算 verify queue**：file-open、reconcile metadata mismatch、rolling hash candidate 先进入 verify queue。verify 在平台预算内读取文件并计算 `contentHash`：hash 未变只同步文件级 metadata，hash 变化才标 dirty 并触发后续 refresh。
- **串行写锁**：`flush`、`rebuildLocalIndex`、`resetLocalIndex`、delete、rename、reconcile upsert/delete 和 verify 阶段的索引写入统一经过 VSS operation queue，避免并发写 SQLite index。
- **Shutdown cost control**：插件 unload/热重载后，旧 VSS 实例不会继续启动新的 embedding batch、retry sleep、local state 写入、status update 或后台 retry/reconcile 调度。
- **内容哈希去重**：清洗 Markdown 后计算 `contentHash`；hash 相同直接跳过，不调用 embedding provider。
- **脏队列持久化**：IndexedDB dirty journal 持久化待刷新路径，异常退出后可以继续处理；旧 `dirty.json` 不会被默认导入或改写。
- **大文件保护**：超过 `largeFileThreshold=1MB` 的文件跳过索引，并清理已有本地索引记录。
- **SQLite/WASM 本地索引**：chunk 和 embedding 写入设备本地 OPFS SQLite；搜索所需 vector cache 在 dedicated Worker 中按需加载，不常驻 Obsidian UI 主线程。
- **手动 Rebuild**：重置本设备本地 Memory index，重新扫描 vault，并将所有待更新 chunks 汇入跨文件全局 embedding batch。
- **手动 Update/refresh 与后台 refresh**：手动 Update 仍走 force refresh；后台自动 refresh 走非 force `flush({ silent: true, reason: "auto-refresh" })`，保留逐 dirty 文件刷新逻辑，先做 hash 去重，只对变化文件调用 embedding；当前尚未共享 Rebuild 的全局 batch pipeline。

## Reconcile 与后台调度

`MemoryManager.startAutoMaintenance()` 在插件加载后启动轻量调度器，并在 unload 时清理 timers 和 window/document listeners。自动 reconcile/refresh 只在 `memoryApprovalPolicy === "auto-refresh-after-prepare"` 且 VSS durable backend ready 时运行；verify 是本地 hash/metadata 检查，可在默认确认策略下运行，确认 dirty 后仍走既有确认/自动刷新策略。首次 Chat 的 silent rebuild 是一次明确的 B-126/DEC-028 admission，不让普通 startup/resume 调度器获得 silent whole-vault 权限。

`stopAutoMaintenance()` 会让 in-flight background task 和 prepare flow 进入 shutdown-aware 模式：已经返回的长任务不会再 schedule retry/reconcile、刷新 Memory status bar、持久化 auto policy 或弹出成功/失败 Notice。关闭 `memoryEnabled` 同样取消 active preparation。这样 opt-out、插件升级或热重载后，不会由旧实例继续触发 UI 更新或新的 embedding 工作。

默认 reconcile 时机：

- 插件启动后 60 秒。
- 首次 confirmed prepare/update 或 DEC-028 silent prepare 达到 durable usable ready 后 5 秒。
- window focus 或 `visibilitychange` 恢复 visible 后 30 秒。
- 每 60 分钟一次周期 reconcile。
- Chat 遇到 `changed-notes` 且 auto policy 可用时立即排队 reconcile、verify 和 auto flush；如果只是 pending verification，聊天前最多做一个小预算 fast verify，移动端使用更小的 1-file 预算。Vault-event verify 也可在后台做同类本地检查，以免进程内候选在 reload 前丢失。

`reconcileLocalFiles()` 优先用 `VectorIndex.listFileRecords()` 批量读取 indexed metadata，减少逐文件 worker round-trip。单轮最多处理 2000 个 metadata 项，每批 250 个文件后 `sleep(0)` 让出主线程；未完成时通过 `hasMore` 继续排队。metadata mismatch 不在 reconcile 内读文件 hash，而是进入 verify queue，所以文件只是 mtime/size 漂移时不会把 Memory status 变成 changed-notes。周期 reconcile 还会按游标把最多 50 个 metadata 未变化文件加入 verify queue，用于发现跨设备同步中 mtime/size 未变化但内容变化的少数情况。

`verifyPendingChanges()` 是独立轻量阶段。默认桌面端每轮最多 20 files / 5MB / 500ms，移动端最多 3 files / 512KB / 100ms；聊天 fast path 桌面只处理 5 files / 1MB / 100ms，移动端只处理 1 file / 512KB / 100ms。verify 为了避免队头阻塞会保证每轮至少尝试一个候选，因此首个候选最多可能读取到 `largeFileThreshold=1MB`。verify hash 相同只调用 `VectorIndex.updateFileMetadata()` 更新 `vss_files` 的 `content_hash`、`mtime`、`size`，不重写 chunks，也不调用 embedding provider。verify hash 变化时才进入 dirty queue，并由后续 flush 按 quiet window / max delay / rate limit 更新 Memory。

## Embedding Batch 与限速

Rebuild 在 `VSS.rebuildLocalIndex()` 内部维护一个全局 chunk 队列。扫描文件、计算 hash、跳过 unchanged/empty/large 文件后，待写入的 chunks 按 provider policy 组成 embedding batch；embedding 返回后再按文件聚合写入 `VectorIndex.upsertFile()`。

| Provider / model | Batch 上限 | 并发 | 限速策略 |
| --- | --- | --- | --- |
| Qwen `text-embedding-v4` / `text-embedding-v3` | 10 chunks/request | 1 | 按安全 TPM 预算平滑发送，并保留最小请求间隔 |
| OpenAI-compatible default | 8 chunks/request | 1 | 串行 batch，保留最小请求间隔 |

Qwen v3/v4 当前使用 `900,000 TPM` 作为安全预算。实现上用保守字符估算近似 token 数，不引入 tokenizer 依赖。遇到 429、rate limit、quota、`Request rate increased too quickly` 或网络超时，会按 `2s -> 5s -> 10s -> 20s` 退避重试；非限流错误直接让该 batch 失败。

所有 embedding provider 的 LangChain 参数都由 VSS 显式传入：`batchSize` 由 provider policy 决定，`maxConcurrency: 1`，`maxRetries: 0`。外层只对整批请求做可控重试，避免库内部并发拆 batch 造成不可见限流。

## 进度事件与用户反馈

`VSSProgressEvent` 用于把长任务进度传给产品层：

- `scanning`：正在扫描 notes，包含 `filesTotal`、`filesDone`、`currentFile`。
- `embedding`：正在生成 embeddings，包含 `chunksTotal`、`chunksEmbedded`。
- `writing`：正在写入本地 SQLite index。
- `retrying`：embedding batch 遇到可重试错误，包含 `retryDelayMs`。
- `ready`：准备完成。

按 [DEC-087](../product/decisions/dec-087-chat-notifications.md)，`MemoryManager` 在任务首次准入时确定自动展示位置。Chat 发起的任务在该视图内显示，设置和命令等入口沿用原生 Notice。复用相容任务不改变原展示目标。被动查看只观察本次任务，不获得共享所有权。关闭只隐藏当前展示，手动重看取最新进度，后台事件不会自动重开。

普通 UI 用阶段和 `filesDone/filesTotal` 表示“已处理笔记”，不将动态片段数当成笔记总数，也不将已处理等同成功。未知文件总数只显示阶段；内部事件仍保留诊断计数。

Chat 主动查看状态时，同一任务的进度并入诊断卡。只有本次词法重建可取消时才提供独立操作，收尾或取消中禁用。任务结束后，仍打开的诊断卡移除过期进度和操作，原位展示本次安全结果。观察端不另发终态通知，配置失效时清除对应展示。

读取统计失败时，诊断卡仍展示同一配置下可用的最近操作结果。静态结果不妨碍观察新任务。开始观察后，旧统计请求的成功或失败都不能覆盖新进度或终态。

DOM 更新沿用约 350ms 节流，`retrying`、`finalizing` 和 `ready` 立即显示。Manager 统一发送一次终态通知，并保留当前进程/配置绑定的安全最近结果（completed、partial、failed、cancelled、interrupted）；新 run 替换旧结果，旧配置或生命周期不得发布迟到结果。Status 同时展示当前可用性与最近操作结果，不用历史成功代替当前 Ready。没有持久任务台账或额外轮询。

结果只保存安全消息与必要计数，不暴露完整VSS summary或prepared handle。回退前按既有取消/补偿等待当前准备结束，再reload已验证旧包；不得手动删除索引或marker来回退。

## 失败处理

- 单文件读取、hash、split、写入失败只增加失败计数，继续处理其他文件。
- 单个 embedding batch 最终失败时，涉及的文件会标记为 failed；该文件不会写入不完整 embeddings。
- 对于一个大文件，如果某个 batch 失败，后续 chunks 不再继续排队，避免产生不会被写入的额外 embedding 请求。
- Rebuild 已经 reset 本地 index，因此中途失败仍保持当前语义：可能得到部分可用的本地 Memory index；本阶段不做临时 index 原子替换。
- DEC-028 first-use 的 total failure、throw、abort、unload、opt-out 或 durable non-usable 结果必须返回失败、不升级 auto policy、不显示 ready；partial summary 只有在 durable index 可用时才可进入 partial success，失败文件保留后续重试状态。
- Marker 未 hydrate、retry journal 无法 durable 保存或旧 marker 无法 durable invalidate 时，destructive rebuild 必须在 reset/provider 前失败；不得把 in-memory null 当作 fresh-install proof。Persistent-storage permission denied 是独立 usable-but-evictable warning，不触发此 unknown-marker 分支。
- Abort/total failure 后的 restart 必须按 rebuild guard 恢复原始 recovery reason；已确认的 settings/missing rebuild 不得降级成 silent first-use。Policy save 或 lifecycle admission 失败必须补偿为 non-ready，不能留下可搜索的 prepared-but-unadmitted ready。

## 当前限制与后续优化

- Manual Update/refresh 仍使用逐文件 refresh 路径，没有共享 Rebuild 的跨文件全局 batch pipeline；大量 changed 小文件时仍可能有较多 embedding 请求。
- 当前不支持暂停、断点续建或临时 index 原子替换；真实Chat Stop、lexical取消与关闭/卸载按上述生命周期处理，不新增全量准备独立停止按钮。
- 当前限速估算不使用模型 tokenizer；如果真实用户仍撞 TPM，再考虑接入 tokenizer 或暴露用户可配置速率。
- 如果未来允许 embedding 并发，`nextEmbeddingRequestAt` 的限速预约逻辑需要升级为并发安全的队列或同步预订发送时间。

## 参数（当前默认值）

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `quietWindow` | 30s | 后台 refresh 的最小静默时间 |
| `maxDelay` | 10min | 脏文件最长等待时间 |
| `maxPerMinute` | 5 files/min | 后台 refresh 每分钟处理文件数上限 |
| `reconcileBatchSize` | 250 files | reconcile 批间 yield 粒度 |
| `reconcileMaxMetadataItems` | 2000 | 单轮 reconcile metadata 预算 |
| `rollingHashVerifyLimit` | 50/hour | 周期 reconcile 的滚动 verify queue 入队上限 |
| `desktopVerifyBudget` | 20 files / 5MB / 500ms | 桌面后台 verify 单轮预算 |
| `desktopChatVerifyBudget` | 5 files / 1MB / 100ms | 桌面聊天前 fast verify 预算 |
| `mobileVerifyBudget` | 3 files / 512KB / 100ms | 移动端后台 verify 单轮预算 |
| `mobileChatVerifyBudget` | 1 file / 512KB / 100ms | 移动端聊天前 fast verify 预算 |
| `largeFileThreshold` | 1MB | 超过该大小的文件跳过 Memory index |
| `qwenMaxBatchItems` | 10 | Qwen v3/v4 单次 embedding 文本上限 |
| `qwenSafeTokensPerMinute` | 900,000 | Qwen v3/v4 安全 TPM 预算 |
| `embeddingRetryDelays` | 2s, 5s, 10s, 20s | 可重试 embedding 错误的退避序列 |

## 触发流程

1. **发现变化**：`create` / `modify` 先走 observation gate；启动期旧 mtime replay 只在 metadata match 时忽略，metadata mismatch 进入 verify queue，missing record 标 dirty；普通 `vault.modify` 即使 metadata match 也进入 verify queue；`rename` 删除旧 path 并标 dirty，新旧设备同步差异由 reconcile 扫描补齐。
2. **触发维护**：Chat auto policy、vault event quiet window、启动/prepare/resume/周期 reconcile，或手动 Update。
3. **reconcile metadata**：批量读取 indexed records，与 vault 文件列表对比；missing indexed path 删除，新文件标 dirty，metadata mismatch / rolling candidate 进入 verify queue。
4. **verify queue**：按桌面/移动端预算读取少量文件计算 hash；hash 相同只同步 `vss_files` metadata，hash 变化才标 dirty。
5. **筛选 refresh 候选**：按静默窗口、最长延迟和每分钟处理上限挑选 dirty 文件；手动 Update 使用 force refresh。
6. **去重判断**：读取本地文件记录，对比 `contentHash`，unchanged 直接跳过或同步 metadata。
7. **生成 chunks**：变化文件用 heading-aware Markdown chunker 切块，保留 frontmatter 摘要、heading path、起止行号和 `chunkStrategy=heading-aware-v4` metadata；代码围栏内的标题文本不改变章节，列表/引用容器的结束也会终止所属围栏。使用已有 Markdown 解析器的源行范围，正文与 LF/CRLF/CR 行号保持对应。默认 `chunkSize=4000`、`chunkOverlap=80`。
8. **调用 embedding**：Rebuild 使用跨文件全局 batch；refresh 当前仍按文件内 batch。
9. **写入 SQLite**：按文件 upsert chunks 和 embeddings，更新本地 marker、dirty journal 和统计状态。

## 验证覆盖

自动化测试覆盖：

- 3000 个单 chunk 文件时，Qwen v4 按 10 chunks/request 调用 embedding，而不是每文件一次。
- 多 chunk 文件和小文件混合时，跨文件 batch 后仍能按文件正确聚合写入 index。
- 429 等可重试错误会退避重试并发出 retry progress；非限流错误不重试。
- 单个文件 batch 失败后，后续 chunks 不再继续排队。
- Rebuild 和 refresh 都能发出进度事件，Memory Notice 使用同一个 UI 更新。
- VSS dispose 后 read/rebuild 路径不会重新 initialize；并发 stats/search 只触发一次 SQLite 初始化。
- 当前 `VSS_SCHEMA_VERSION=4`；版本3可能含列表围栏后的错误章节归属，不能因笔记 hash 未变而沿用，版本2等旧版也会进入 `stale`/确认重建路径。缺 marker 时，Worker 也检查已有 SQLite schema，旧版、缺版本或未知版本不会被初始化/恢复流程改写为当前版。旧索引不沿用旧切分器，也不自动重建；拒绝确认保留旧索引，确认并 reset 后的取消/失败沿既有 guard 恢复，不承诺还原旧缓存。
- Foreground `opfs-sahpool-locked` 不触发 query embedding，也不加载 legacy JSON fallback；manual path 可 bounded retry 恢复 SQLite。
- `SqliteVectorIndex` 在 worker 初始化 pending 时 dispose 会释放 Worker，后续请求拒绝而不是重建。
- auto policy + durable ready + changed notes 时 Chat 不弹确认、不等待 refresh，会调度后台 reconcile/verify/flush。
- first-use Chat 不弹确认且立即 answer-now；并发 first-use 复用同一 rebuild。只有 durable usable success 才升级 auto policy，total failure/abort/ready-marker publication failure 与 Memory disable/unload 都不制造 ready 或迟到副作用。Persistent-storage permission 被拒本身沿用既有 usable-but-evictable warning 语义。
- state-store unavailable 且 persisted marker truth 未 hydrate 时，destructive rebuild 的 reset/provider call 为 0，旧 index/marker 不变；state store 恢复后再按 hydrated marker 判定，不静默假设 first-use。
- 同 scope 的 device ID 变化、marker 缺失并带 dirty 均可复用兼容本地数据；恢复的 reset/文档 embedding 为 0，后续 Update 跳过未变内容。恢复期间 cached status 非 ready，连续读取/打开/保存失败与配置变更不误归 first-use；guard/构建抑制和现有确认仍保留。具体证据见 [B-164 最终验证](../archive/2026/b164-memory-marker-recovery-validation.md)。
- destructive rebuild abort/total-failure restart 保留 `settings-changed`/`local-memory-missing` 原 reason；policy/lifecycle admission failure 触发 rollback，移除 usable-ready admission 并保留 guarded recovery reason；完整 admitted success 才清 guard。
- 非 durable 或不可用状态下不会执行自动写入，并会提示后台更新不可用。
- reconcile 能发现新增、deleted indexed path，并把 durable ready 下的 metadata mismatch/rolling candidate 放入 verify queue。verify 只有在 hash 真实变化时才标 dirty。metadata-only 漂移不会让 Memory 进入 needs update，也不会把聊天入口的 brain 状态变成 changed-notes。
- vault event observation 能过滤启动期旧 mtime replay 和 metadata 已匹配的 `create`/`modify` 事件；只有 missing indexed record 或 hash-confirmed 变化会写入 dirty journal。
- 大 vault reconcile 的 `hasMore` 能在多轮扫描后收敛，避免持续每秒扫描。
- verify budget 能限制单轮读取文件数、读取字节估算和主线程占用；dirty 清理使用 epoch/stamp 防止 verify 误清除更新的 modify 事件。
