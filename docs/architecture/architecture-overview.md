# Personal Assistant — 项目架构全景

> **版本**: v2.9.2 worktree architecture · **日期**: 2026-10-06 · **作者**: edony
>
> 本文档面向项目负责人，提供**技术状态**与**产品定义**的全局视图，辅助下一步规划决策。
> 工作树版本不等于后续功能已发布；发布记录见 [Changelog](../../CHANGELOG.md)，细节以各模块当前契约和源码为准。历史统计与旧设计在对应段落保留其原范围。

> 查找当前代码的调用入口与数据所有者，见[模块所有权地图](./module-ownership.md)。

---

## 目录

1. [产品定位与演进](#1-产品定位与演进)
2. [技术栈一览](#2-技术栈一览)
3. [系统架构总览](#3-系统架构总览)
4. [分层架构与模块边界](#4-分层架构与模块边界)
5. [核心模块详解](#5-核心模块详解)
6. [Pagelet (Review Assistant) 专题](#6-pagelet-review-assistant-专题)
7. [数据流与交互管线](#7-数据流与交互管线)
8. [构建、测试与发布](#8-构建测试与发布)
9. [代码规模与测试覆盖](#9-代码规模与测试覆盖)
10. [版本状态与关键决策](#10-版本状态与关键决策)

---

## 1. 产品定位与演进

### 1.1 双线定位

```
┌─────────────────────────────────────────────────────────┐
│              Obsidian Personal Assistant                 │
│                                                         │
│   ┌─────────────────┐     ┌──────────────────────────┐  │
│   │ 📋 管理工具线    │     │ 🤖 AI Chat + Memory 线   │  │
│   │ (历史基本盘)     │     │ (增长差异化方向)          │  │
│   │                 │     │                          │  │
│   │ • 插件管理/更新  │     │ • 对话式 AI 助手          │  │
│   │ • 主题管理/更新  │     │ • RAG 本地向量索引        │  │
│   │ • Callout 管理   │     │ • Agent 工具调用          │  │
│   │ • Frontmatter   │     │ • 内置 Skills             │  │
│   │ • 统计仪表盘    │     │ • Web 搜索集成            │  │
│   │ • 本地图谱      │     │ • 向量混合检索 (FTS+VSS)  │  │
│   │ • 快捷笔记/预览  │     │ • Pagelet 评审助手 (beta) │  │
│   └─────────────────┘     └──────────────────────────┘  │
│                                                         │
│   决策：双线并行不拆分，优先级 AI Chat > 管理工具         │
└─────────────────────────────────────────────────────────┘
```

### 1.2 版本演进时间线

以下保留截至 2026-06-15 的演进快照；其中当时的未发布工作不代表当前 HEAD 或发布状态。

```mermaid
timeline
    title Personal Assistant 版本演进（截至 2026-06-15）
    section 基础期 (v1.0–1.2)
        2022-2023 : 笔记创建 / Memo / 本地图谱
                   : 插件管理 / 主题更新
                   : Callout / Frontmatter
    section 统计期 (v1.3)
        2023-2024 : 统计仪表盘
                   : Chart.js 图表 / React 迁移
    section AI 引入 (v1.3.8–1.4)
        2024      : AI Helper (Qwen)
                   : 摘要 / 特色图片 / 自动标签
    section RAG Chat (v1.5)
        2025-2026 : LLM Chat + RAG
                   : VSS 嵌入刷新
                   : Svelte → React UI 迁移
    section Memory 成熟 (v1.6)
        2026      : SQLite/WASM 本地索引
                   : OPFS 持久化
                   : 批量重建 / 后台维护
    section Agent 运行时 (v1.7–1.9)
        2026      : PA Agent Runtime
                   : Agent 工具调用
                   : Chat UI 重构
    section v2 Breaking (v2.0)
        2026-05-25 : 移除 Ollama/旧 Chat
                    : PA Agent 唯一路径
                    : 8 Skills / SecretStorage
    section v2 稳定化 (v2.1)
        2026-05-31 : FTS5 混合检索 / RRF
                    : LLM Reranker / 历史持久化
                    : WASM 懒加载
    section Pagelet Beta (v2.2)
        2026-06-03 : Pagelet Review Assistant v1
                    : Write Action Framework v1
                    : Pet 吉祥物 / 结构化评审
    section 当时未发布工作
        2026-06-15 : Pagelet 存稿 / 生命周期加固
                    : Ribbon Review MVP
```

### 1.3 目标用户

| 维度 | 描述 |
|------|------|
| **开发者身份** | 独立开发者 / 小团队 |
| **市场方向** | 出海 C 端为主 (非国内) |
| **产品线** | 开发者工具 / 插件 (本项目为旗舰) |
| **机会赛道** | B2B SaaS, AI/Agent 垂直产品 |
| **约束** | 单人执行成本、维护负担 |

---

## 2. 技术栈一览

```mermaid
graph LR
    subgraph Runtime["运行时环境"]
        OBS[Obsidian Desktop<br/>Electron]
        MOB[Obsidian Mobile<br/>Capacitor WebView]
    end

    subgraph Core["核心框架"]
        TS[TypeScript 5.8]
        R18[React 18]
        TW[Tailwind CSS 3<br/>前缀: pa-]
    end

    subgraph AI["AI / LLM"]
        LC[LangChain Core]
        LCO[LangChain OpenAI]
        CHUNKER[PA Markdown Chunker<br/>按标题保留来源位置]
        ZOD[Zod 验证]
    end

    subgraph Data["数据层"]
        SQ[SQLite WASM<br/>@sqlite.org 3.53]
        IDB[IndexedDB<br/>Chat 历史]
        OPFS[OPFS SAHPool<br/>向量持久化]
    end

    subgraph Build["构建工具"]
        ESB[esbuild 0.28]
        JEST[Jest 30 + ts-jest]
        ESL[ESLint 10]
        NV[Node 22 LTS]
    end

    subgraph UI["UI 库"]
        CJS[Chart.js 4]
        RCJ[react-chartjs-2]
        VP[本地颜色工具<br/>src/color.ts]
        LDRS[本地加载动画<br/>adapted from ldrs]
    end

    Core --> Runtime
    AI --> Core
    Data --> Core
    UI --> Core
    Build -.-> Core
```

| 类别 | 关键依赖 | 版本 | 用途 |
|------|----------|------|------|
| **UI** | React + ReactDOM | 18.3 | Statistics/RecordList 复杂组件 |
| **CSS** | Tailwind CSS | 3.x | 原子化样式，`pa-` 前缀避免冲突 |
| **AI** | @langchain/openai | 1.4.4 | LLM 抽象 (OpenAI / Qwen / DashScope) |
| **AI** | @langchain/core | 1.1.41 | LCEL 管线、工具绑定、流式输出 |
| **数据** | @sqlite.org/sqlite-wasm | 3.53.0-build1 | OPFS SQLite + FTS5；Worker 内精确向量检索 |
| **验证** | Zod | 3.25 | LLM 输出结构化验证 |
| **图表** | Chart.js + react-chartjs-2 | 4.x / 5.x | 统计仪表盘渲染 |
| **构建** | esbuild | ^0.28.1 | 单文件 CJS bundle，自定义 WASM/Worker 插件 |
| **测试** | Jest + ts-jest | 30.1.3 / ^29.4.9 | source/tooling/artifact 分组；当前测试命令见 [AGENTS](../../AGENTS.md#build-and-local-run-commands) |

版本列取自 [package.json](../../package.json) 的声明，不代表本机安装状态或最新上游版本；
本地加载动画的来源与许可证见 [Third-party notices](../../THIRD_PARTY_NOTICES.md)。
Memory 的 Markdown 分块由 [本地 chunker](../../src/vss/markdown-chunker.ts) 实现。

---

## 3. 系统架构总览

```mermaid
graph TB
    subgraph User["👤 用户交互层"]
        CHAT[Chat View<br/>对话界面]
        PAGELET[Pagelet<br/>评审助手]
        STATS[Statistics View<br/>统计仪表盘]
        RECORD[Record Preview<br/>笔记预览]
        SETTINGS[Settings Tab<br/>设置面板]
        CMD[Command Palette<br/>命令面板]
        RIBBON[Ribbon Icon<br/>侧栏图标]
    end

    subgraph Shell["🔌 Plugin Shell"]
        MAIN[main.ts<br/>Obsidian default export]
        PM[PluginManager<br/>身份、装配、跨模块生命周期]
        REG[注册适配器<br/>Commands / Views / Vault events]
    end

    subgraph Owners["🧩 Plugin-owned integrations"]
        SMALL[Records / Capture / Metadata / Callout<br/>Stats / Graph / Update / AI actions]
        PAGEOWN[Pagelet flow owners<br/>feature scope / Discover / actions]
        CHATOWN[Chat integration<br/>history / images / writing]
        SETOWN[Settings persistence<br/>AI configuration]
        GOVOWN[Governance storage / actions]
        MEMOWN[Memory integration<br/>VSS / extraction lifecycle]
    end

    subgraph AI["🤖 AI Services"]
        direction TB
        AGENT[PA Agent Runtime<br/>流式工具调用循环]
        CAP[Capability Registry<br/>工具注册表]
        POL[Policy Engine<br/>权限策略]
        TOOLS[Chat Tools<br/>按实际能力与权限开放]
        SKILLS[Skill Router<br/>bundled catalogue]
        QR[Query Rewriter<br/>查询改写]
        CS[Chat Service<br/>对话编排]
        WAF[Write Action<br/>Framework v1]
    end

    subgraph Memory["🧠 Memory / VSS"]
        direction TB
        MM[Memory Manager<br/>编排层]
        VSS[VSS Facade<br/>向量搜索接口]
        SQIDX[SqliteVectorIndex<br/>向量索引实现]
        FTS[FTS5 Query Builder<br/>全文检索]
        RRF[RRF Fusion<br/>混合排序]
        WORKER[SQLite Worker<br/>Web Worker]
        WASM[SQLite WASM<br/>inlined binary]
    end

    subgraph Platform["⚙️ 平台抽象层"]
        PDOM[platform-dom.ts<br/>DOM/Timer/Storage]
        LOCALE[Locales<br/>EN + ZH]
        SHARED[Shared<br/>安全常量]
    end

    subgraph Obsidian["📦 Obsidian Host API"]
        VAULT[Vault API]
        WORKSPACE[Workspace API]
        MDCACHE[MetadataCache]
        SECRETSTORE[SecretStorage]
        MDRENDER[MarkdownRenderer]
    end

    CHAT --> CS
    PAGELET --> AI
    MAIN --> PM
    CMD --> REG
    RIBBON --> REG
    SETTINGS --> SETOWN
    PM --> REG
    PM --> SMALL
    PM --> PAGEOWN
    PM --> CHATOWN
    PM --> SETOWN
    PM --> GOVOWN
    PM --> MEMOWN

    CS --> AGENT
    AGENT --> CAP
    CAP --> POL
    AGENT --> TOOLS
    AGENT --> SKILLS
    CS --> QR

    TOOLS --> VSS
    TOOLS --> VAULT
    MM --> VSS
    VSS --> SQIDX
    SQIDX --> FTS
    SQIDX --> RRF
    SQIDX --> WORKER
    WORKER --> WASM

    PDOM --> Obsidian
    REG --> Obsidian
    SMALL --> Obsidian
    PAGEOWN --> AI
    CHATOWN --> AI
    MEMOWN --> MM
    GOVOWN --> Memory
    SQIDX -.-> OPFS[(OPFS<br/>向量持久化)]

    style User fill:#e8f4fd,stroke:#2196f3
    style Shell fill:#fff3e0,stroke:#ff9800
    style Owners fill:#fff8e1,stroke:#f9a825
    style AI fill:#f3e5f5,stroke:#9c27b0
    style Memory fill:#e8f5e9,stroke:#4caf50
    style Platform fill:#fce4ec,stroke:#e91e63
    style Obsidian fill:#f5f5f5,stroke:#9e9e9e
```

---

## 4. 分层架构与模块边界

```mermaid
graph TB
    subgraph L6["Layer 6 · Obsidian Shell"]
        L6A["main.ts / plugin.ts<br/>Plugin 身份、装配、全局生命周期"]
    end

    subgraph L5["Layer 5 · Integration Owners"]
        L5A["plugin/* / capture/*<br/>外围功能接线"]
        L5B["chat/plugin-integration<br/>Chat 资源"]
        L5C["pagelet/plugin-*<br/>Pagelet flows"]
        L5D["memory/plugin-*<br/>Memory / governance"]
        L5E["stats/plugin-integration<br/>统计接线"]
    end

    subgraph L4["Layer 4 · AI Services"]
        L4A["pa-agent-runtime<br/>Agent 循环"]
        L4B["capability-registry<br/>工具注册"]
        L4C["policy-engine<br/>策略引擎"]
        L4D["chat-service<br/>对话编排"]
        L4E["write-action-framework<br/>写入框架"]
    end

    subgraph L3["Layer 3 · Core Domain"]
        L3A["vss/ + vss.ts<br/>向量搜索"]
        L3B["settings.ts + settings/pagelet<br/>设置模型与 UI"]
        L3C["memory-manager.ts<br/>Memory 编排"]
    end

    subgraph L2["Layer 2 · Shared"]
        L2A["locales/<br/>i18n"]
        L2B["shared/<br/>常量"]
        L2C["types/<br/>类型声明"]
    end

    subgraph L1["Layer 1 · Platform"]
        L1A["platform-dom.ts<br/>DOM/Timer/Storage 抽象"]
    end

    L6 --> L5
    L5 --> L4
    L4 --> L3
    L3 --> L2
    L2 --> L1

    L6A -.->|constructs once; delegates narrow capabilities| L5A & L5B & L5C & L5D & L5E

    style L6 fill:#fff3e0,stroke:#ff9800
    style L5 fill:#e8f4fd,stroke:#2196f3
    style L4 fill:#f3e5f5,stroke:#9c27b0
    style L3 fill:#e8f5e9,stroke:#4caf50
    style L2 fill:#fce4ec,stroke:#e91e63
    style L1 fill:#f5f5f5,stroke:#9e9e9e
```

### 模块通信模式

| 模式 | 使用场景 | 示例 |
|------|---------|------|
| **Observer/Listener** | 状态广播 | `MemoryStatusNotifier`、`SettingsPersistence.onSettingsChanged()` |
| **Host / capability interface** | 依赖反转 | `ChatHost`、`MemoryHost`、`StatsHost`、Settings 分区能力 |
| **Capability Registry** | 工具发现 | `CapabilityProvider.load()` → `AgentCapability.execute()` |
| **Promise 串行** | 线程安全 | VSS `runExclusive()` 保证单线程索引操作 |
| **Root assembly** | 同实例装配 | root 构造 integration/shared service，业务模块不导入 `PluginManager` |

---

## 5. 核心模块详解

### 5.1 Plugin Shell (`src/plugin.ts`)

`PluginManager extends Plugin` 是唯一 Obsidian 插件入口。它保留 Plugin API 身份、
integration/shared service 的唯一装配引用、命令与 View 注册，以及需要跨模块交错的
启动和关闭顺序。业务状态、队列、timer、listener 与 cleanup 由对应 owner 持有；root
上的兼容 getter/method 只投影同一实例。生产代码只有 `main.ts` 导入该类。

**三阶段启动**:

1. `onload`：缓存当前 `main.js` 身份，加载/迁移 Settings，完成治理 bootstrap 与
   legacy Profile 恢复；初始化 Chat、Memory/VSS、Stats；注册命令、Views、Vault
   bridge、编辑器扩展和 Settings tab。
2. `onLayoutReady`：启动 Graph observer，幂等确认 Memory，恢复 Chat history/image/
   writing，初始化 Callout 与 Settings watcher。
3. 既有 0ms phase（源码方法名 `onIdle`）：同步 Pagelet runtime，安排治理审计和
   onboarding/pattern nudges，并同步 extraction runtime。它不是新的空闲调度策略。

**显式关闭偏序**:

```text
unloading + feature scope/Metadata/Callout/Modal/diagnostics 同步关闭
→ extraction admission 与 Memory maintenance 同步停止
→ await Memory idle
→ await Settings fixed-point drain
→ await VSS dispose
→ Stats flush/dispose
→ await Chat writing → await image dispose → history release
→ extraction late resources → governance actions/storage
→ Pagelet runtime → shared Operations → remaining compatibility stores
```

Obsidian 的同步 `onunload()` 触发该异步流程并记录最终错误；代码不假设宿主会等待
Promise。LC-01 的 feature scope、LC-02 Metadata、LC-03 Callout 和 D-11 extraction
admission 都在首个异步等待前封闭新工作，后段资源仍按原偏序释放。

| Owner | 主要责任 |
| --- | --- |
| `plugin/settings-persistence.ts` | 当前 Settings 实例、唯一写队列、迁移和 fixed-point drain |
| `ai-services/plugin-configuration.ts` | AI 配置/credential transaction、revision 与补偿 |
| `memory/plugin-governance-storage.ts` | 治理 repository/bootstrap/cache/subscription |
| `memory/plugin-governance-actions.ts` | 治理 action queue、projection、retry/GC/audit |
| `memory/plugin-integration.ts` | MemoryManager/VSS、extraction/Profile/Vault Insights 生命周期 |
| `chat/plugin-integration.ts` | Chat history、images、writing 的构造、恢复和分段关闭 |
| `pagelet/plugin-*.ts` | feature scope、Deep Discover、兼容 flow 与 action/Operations 接缝 |
| `plugin/*.ts`、`capture/plugin-integration.ts`、`stats/plugin-integration.ts` | Records、Metadata、Callout、Graph、更新、AI/Share Card、Capture、Stats |

### 5.2 Platform Layer (`src/platform-dom.ts`)

跨桌面/移动端的平台抽象层，解决 Obsidian 多窗口 + Capacitor WebView 的环境差异。

```
解析链: activeWindow → window → self (globalThis)
```

| 类别 | 导出 API |
|------|----------|
| **Timer** | `setPlatformTimeout`, `setPlatformInterval`, `requestPlatformAnimationFrame` |
| **DOM** | `getPlatformDocument()`, `getPlatformWindow()`, `getOptionalPlatformDocument()` |
| **Storage** | `getPlatformLocalStorage()`, `getPlatformIndexedDB()`, `getPlatformNavigatorStorage()` |
| **Crypto** | `getPlatformCrypto()` |
| **Browser** | `decodePlatformBase64()`, `getPlatformPerformance()`, `getPlatformCustomElements()` |
| **Event** | `eventPathContainsSelector()` |

### 5.3 AI Services (`src/ai-services/`)

主 Agent、工具、来源、Context 与领域命令的职责集中在该目录；模块入口见 [PA Agent 当前架构](./pa-agent-architecture-plan.md)。

```mermaid
graph LR
    subgraph Providers["AI 提供商"]
        QWEN[Qwen / DashScope]
        OAI[OpenAI]
        CUSTOM[Custom<br/>OpenAI 兼容]
    end

    subgraph Runtime["Agent Runtime"]
        AU[AIUtils<br/>模型工厂]
        ART[PaAgentRuntime<br/>Chat 领域适配]
        LOOP[PaAgentLoop<br/>Agent 循环]
        CHUNK[ModelChunkConsumer<br/>流式处理]
        DISPATCH[ToolExecutionDispatcher<br/>工具派发]
    end

    subgraph Cap["Capability 层"]
        CR[CapabilityRegistry<br/>注册表]
        PE[PolicyEngine<br/>策略]
        CP[CapabilityProvider<br/>加载器]
    end

    subgraph Tools["当前工具分组（非完整清单）"]
        T1[Memory 检索与管理]
        T2[query_notes / read_note<br/>笔记检索与读取]
        T3[Metadata / Snippets / Tags<br/>笔记证据工具]
        T4[Insight 读取与动作<br/>按 Host 能力注册]
        T5[load_skill<br/>Skill 上下文]
    end

    subgraph Skills["内置 Skills（当前 catalogue）"]
        S1[obsidian-markdown]
        S2[obsidian-bases]
        S3[json-canvas]
        S4[pa-frontmatter-audit]
        S5[pa-callout-cleanup]
        S6[pa-vault-link-health]
        S7[pa-plugin-config-review]
        S8[obsidian-dataview]
        S9[obsidian-templater]
        S10[blog2ghost]
    end

    Providers --> AU
    AU --> ART
    ART --> LOOP
    LOOP --> CHUNK
    LOOP --> DISPATCH
    DISPATCH --> CR
    CR --> PE
    CR --> CP
    CP --> Tools
    CP --> Skills

    style Providers fill:#fff3e0
    style Runtime fill:#f3e5f5
    style Cap fill:#e8f5e9
    style Tools fill:#e8f4fd
    style Skills fill:#fce4ec
```

工具注册以 [PaAgentRuntime](../../src/ai-services/pa-agent-runtime.ts) 与当前
provider 为准；Skills ID 以 [bundled catalogue](../../src/ai-services/bundled-skill-catalog.ts)
为准，加载 Skill 本身不授予执行权限。

**Agent 工具调用模式**: `sequential` | `parallel` | `hybrid`

**工具权限层级**: 核心检索/上下文工具为 `read-only`，WebSearch 为受配置与来源范围约束的 `network-read`。已批准的 Operations 写入由同一主 Agent 与实际领域控制器执行；当前明确修改请求可直接执行，预览-only 不执行，结果与 Undo 不由模型自报决定。旧 Operations 开关不再作为准入条件，详见 [当前 Operations 架构](./pa-agent-architecture-plan.md#operations-agent-providers)。

### 5.4 Memory / VSS (`src/vss/`)

```mermaid
graph TB
    subgraph Input["输入"]
        VAULT_FILES[Vault Markdown 文件]
        USER_Q[用户查询]
    end

    subgraph Indexing["索引管线"]
        SPLIT[Heading-aware Markdown chunker<br/>分块默认值见源码]
        EMBED[Configured embedding provider<br/>向量化]
        UPSERT[Upsert<br/>插入/更新]
    end

    subgraph Storage["存储层"]
        SQLITE[SQLite WASM<br/>Web Worker]
        VEC_TBL[vss_chunks 表<br/>embedding BLOB]
        FTS_TBL[vss_chunks_lexical_0 / 1<br/>FTS5 active / shadow generations]
        OPFS_STORE[(OPFS SAHPool<br/>持久化)]
    end

    subgraph Retrieval["检索管线"]
        QRW[Query Rewriter<br/>LLM 改写]
        VEC_SEARCH[向量相似度搜索]
        FTS_SEARCH[FTS5 全文搜索]
        RRF_MERGE[RRF Fusion<br/>互惠排名融合]
        RERANK[LLM Reranker<br/>重排序]
    end

    subgraph Output["输出"]
        CONTEXT[Agent 上下文<br/>源文档]
    end

    VAULT_FILES --> SPLIT --> EMBED --> UPSERT --> SQLITE
    SQLITE --> VEC_TBL & FTS_TBL
    SQLITE --> OPFS_STORE

    USER_Q --> QRW
    QRW --> VEC_SEARCH & FTS_SEARCH
    VEC_SEARCH --> SQLITE
    FTS_SEARCH --> SQLITE
    VEC_SEARCH --> RRF_MERGE
    FTS_SEARCH --> RRF_MERGE
    RRF_MERGE --> RERANK --> CONTEXT

    style Input fill:#fff3e0
    style Indexing fill:#f3e5f5
    style Storage fill:#e8f5e9
    style Retrieval fill:#e8f4fd
    style Output fill:#fce4ec
```

**关键设计决策**:
- WASM 二进制构建时内联，首次使用时由 [inline asset loader](../../src/vss/sqlite-inline-assets.ts) 载入；不在总览复制随依赖版本变化的文件体积
- OPFS 是设备本地缓存，Markdown vault 是 source of truth
- Web Worker 隔离 SQLite 操作，不阻塞主线程
- 已使用官方 `@sqlite.org/sqlite-wasm`，Worker 内使用 JS 向量缓存及 brute-force 搜索；当前表结构见 [SQLite/WASM 契约](./vss-sqlite-wasm-architecture.md#local-storage-model)，分块实现见 [Markdown chunker](../../src/vss/markdown-chunker.ts)

### 5.5 Chat UI (`src/chat/`)

以 `chat-view.ts` 为 UI 入口，拆分会话、图片、作品与操作结果等职责；当前模块和生命周期见 [PA Agent 架构](./pa-agent-architecture-plan.md#ownership)。

| 文件 | 职责 |
|------|------|
| `chat-view.ts` | Chat 视图主类，extends ItemView |
| `chat-history-manager.ts` | 会话管理、会话列表 |
| `chat-history-store.ts` | IndexedDB 持久化 |
| `formatters.ts` | 消息渲染、Markdown → HTML |
| `mermaid.ts` | Mermaid 图表渲染 |
| `role-identicons.ts` | 角色头像生成 |
| `modals.ts` | 对话模态框 |
| `types.ts` | 类型定义 |
| `view-type.ts` | View 类型常量 |
| `menu-helpers.ts` | 菜单辅助函数 |

### 5.6 Statistics (`src/stats/`)

写作统计子系统，当前存储与视图职责见 [Statistics 契约](./statistics-v3-plan.md)。

| 组件 | 说明 |
|------|------|
| `EditorPlugin` | CodeMirror 扩展，实时字数统计 |
| `StatsManager` | 数据聚合、趋势计算 |
| `StatsRepository` | IndexedDB 存储后端 |
| `stats-store.ts` helpers | 共享设备标识、路径与视图归一化；旧 StatsStore 类已按 DEC-075 退役 |
| `StatsMigration` | 数据迁移 |
| `StatsSync` | 跨设备同步 |
| `Statistics.tsx` | React 仪表盘 (4 视图: Overview/Daily/Growth/Composition) |

### 5.7 Settings (`src/settings.ts` + `src/settings/pagelet/`)

`PluginManagerSettings` 定义数据模型，`SettingTab` 负责界面；持久化和运行事务不再
由这个文件拥有。`SettingsPersistence` 管理实时 Settings 实例与写队列，
`PluginAIConfiguration` 管理 AI/SecretStorage 事务，Memory/governance owners 提供各自
动作。Settings UI 通过 persistence、Pagelet、AI、feature、Memory 五组能力组合读取
当前实例，没有构造期 settings 副本，也不导入整个 `PluginManager`。

主要配置域：

| 域 | 关键配置 |
|-----|---------|
| **AI** | provider (qwen/openai), baseURL, model names, thinking mode |
| **Memory** | enabled, approval policy, exclude paths；Chat auto-check 旧开关已退役 |
| **Skills** | 统一运行契约；enabled IDs/context injection 旧开关已退役 |
| **Pagelet** | 嵌套 `PageletSettings` (~25 字段) |
| **Statistics** | type, sync, section counts |
| **Local Graph** | depth, show flags, resize, auto-colors |
| **Metadata** | auto-update, exclude paths |
| **Image Gen** | path, count (DashScope only) |
| **Advanced** | debug, anonymous usage |

---

## 6. Pagelet (Review Assistant) 专题

### 6.1 整体概念

Pagelet (拾页) 是嵌入式 AI 笔记评审助手。核心理念: **安静的评审者** — 在后台分析笔记，通过 Pet 吉祥物渐进式呈现发现和建议。

### 6.2 组件全景

```mermaid
graph TB
    subgraph Entry["发现入口"]
        COMMAND[显式 Discover 与兼容命令]
        EVENTS[笔记打开 / 离开 / 编辑后空闲]
    end

    ORCH[PageletOrchestrator<br/>入口 / 交付检查 / 界面]

    subgraph Engine["当前 Deep Discover 调用链"]
        INTEGRATION[DeepDiscoverPluginIntegration<br/>配置 / 来源 / provider 准入]
        SCHED[PageletDeepDiscoverScheduler<br/>显式运行 / 自动触发合并]
        CTRL[PageletDeepDiscoverController<br/>来源快照 / 运行 / 缓存]
        RUNTIME[Pagelet Agent Runtime<br/>PaAgentLoop + 只读 review 策略]
        MODEL[配置的 AI Provider]
        TOOLS[允许的只读证据工具]
        RESULT[来源绑定的运行结果]
    end

    subgraph UI["交互界面"]
        PET[Pet<br/>4 状态 FSM]
        BUBBLE[Bubble]
        PANEL[Panel<br/>4 种布局]
        TAB[Tab]
    end

    subgraph Output["输出"]
        RNOTE[ReviewNoteSaveFlow<br/>预览确认后保存 Markdown]
        RESEARCH[可见上下文交接<br/>→ Chat View]
    end

    COMMAND & EVENTS --> ORCH
    ORCH --> INTEGRATION --> SCHED --> CTRL --> RUNTIME
    RUNTIME --> MODEL & TOOLS
    CTRL --> RESULT --> ORCH
    ORCH --> PET & BUBBLE & PANEL & TAB
    PET -->|click| BUBBLE
    BUBBLE -->|expand| PANEL
    PANEL -->|expand to tab| TAB
    PANEL -->|save| RNOTE
    PANEL -->|discuss| RESEARCH

    style Entry fill:#fff3e0,stroke:#ff9800
    style Engine fill:#fce4ec,stroke:#e91e63
    style UI fill:#e8f4fd,stroke:#2196f3
    style Output fill:#f5f5f5,stroke:#9e9e9e
```

调用入口见 [Orchestrator](../../src/pagelet/orchestrator.ts) 和
[plugin 接线](../../src/plugin.ts)；发现执行由
[Deep Discover integration](../../src/pagelet/plugin-deep-discover.ts)、
[scheduler](../../src/pagelet/agent/pagelet-deep-discover-scheduler.ts)、
[controller](../../src/pagelet/agent/pagelet-deep-discover-controller.ts) 与
[领域 runtime](../../src/pagelet/agent/pagelet-agent-runtime.ts) 负责。
单独的 Open Panel 命令只打开界面，不进入上述 provider 调用链。

### 6.3 Pet 状态机

```mermaid
stateDiagram-v2
    [*] --> idle

    resting --> idle : note-activity
    idle --> resting : long-idle (10 min)
    idle --> working : analysis-start
    working --> idle : analysis-done
    working --> nudge : insights-ready<br/>(proactive hints ON)
    nudge --> idle : user-interact

    state idle {
        [*] : 温和浮动<br/>眨眼动画
    }
    state resting {
        [*] : 闭眼 + zzz<br/>呼吸动画
    }
    state working {
        [*] : 脉冲圆点<br/>思考动画
    }
    state nudge {
        [*] : 弹跳 + 微笑<br/>通知光效
    }

    note right of working
        任何状态 + analysis-start
        → working (全局覆盖)
    end note
```

**Pet 视觉**:
- SVG 手绘风格，像一个折角的文档页面带眼睛
- 支持 dark/light 主题色映射
- 8 个 CSS 关键帧动画 (float, breathe, pulse, bounce, blink, dot-pulse, nudge-glow, zzz-float)
- 移动端缩放 + `prefers-reduced-motion` 支持

### 6.4 渐进式交互流

```mermaid
sequenceDiagram
    participant U as 用户
    participant Pet as 🐾 Pet
    participant Bub as 💬 Bubble
    participant Pan as 📋 Panel
    participant Tab as 📄 Tab
    participant LLM as 🧠 LLM
    participant Vault as 📂 Vault

    U->>Pet: 点击 Pet
    Pet->>Bub: 按当前交付状态显示 Bubble 或操作菜单
    U->>Pet: 显式 Discover / 兼容命令
    Pet->>LLM: 以活动 Markdown 为 anchor<br/>经现有来源准入执行 Deep Discover
    Note over LLM: 允许边界内的跨笔记证据
    LLM-->>Pan: 展示来源支持的发现

    U->>Pan: 点击 "Save as Review Note"
    Pan->>U: 预览并确认
    U->>Pan: 确认保存
    Pan->>Vault: 按现有写入边界创建审阅笔记

    U->>Pan: 点击 "Expand to Tab"
    Pan->>Tab: Panel 关闭, Tab 打开
    Tab-->>U: 完整探索视图
```

### 6.5 Panel 四种布局

| 布局 | 用途 | 内容 |
|------|------|------|
| `review` | 时间线评审 | 按日期分组的垂直时间线，圆点+连线+建议卡片 |
| `current` | 当前笔记分析 | 摘要卡片 + AI 分析项 |
| `discover` | 知识发现 | 径向连接图 (SVG 线条) + 关联列表 |
| `summary` | 周期性总结 | Obsidian MarkdownRenderer 预览 |

### 6.6 当前发现调度与保留边界

`PageletDeepDiscoverScheduler` 合并 note open/leave/edit-idle 触发，并为显式运行
保留独立调度路径。`PageletDeepDiscoverController` 继续拥有来源快照、准入、运行与
缓存；预算与取消规则见对应源码，不在这里复制数值。

DEC-035 删除无生产入口的旧 `PreloadEngine`、`PreloadCache`、`ChangeDetector`
及专用接线。共享 `ScopeResolver`、前台 `PreloadBudget`、Quiet Recall/Scope Recap
服务和 provider admission 不随旧控件删除。

### 6.7 Write Action Framework v1

4-gate 写入管线 (Pagelet Review Note 是首个调用者):

```mermaid
graph LR
    A[1. Target<br/>Confinement<br/>路径校验] --> B[2. Preview<br/>Confirmation<br/>用户确认]
    B --> C[3. Stale<br/>Reread<br/>过期检查]
    C --> D[4. Execute<br/>Write<br/>执行写入]
    D --> E[Auto-rollback<br/>on failure]

    style A fill:#ffcdd2
    style B fill:#fff9c4
    style C fill:#c8e6c9
    style D fill:#bbdefb
    style E fill:#f5f5f5
```

**安全防护**: 路径遍历、`.obsidian` 目录、控制字符、不可见字符、尾部点/空格 — 共 10 种攻击类别校验。

Operations 的当前工具与执行边界见 [Agent Architecture](./pa-agent-architecture-plan.md#operations-agent-providers)；明确修改与 preview 遵循其既有权限和真实效果契约。已有笔记仍在 `vault.process()` 内重验 baseline，Undo 遇到 drift 则 fail closed。[DEC-075](../product/decisions/dec-075-legacy-surface-cleanup.md) 退役旧 `operationsAgentEnabled` 设置链，保留 live availability、写权限和 proactive save suggestions。持久 Operations audit 与其设置已由 [DEC-046](../product/decisions/dec-046-note-change-review-and-audit-retirement.md) 退役；历史审计文件不自动读取、清理或迁移。

历史 Step 3 曾通过独立 Pagelet Operations session 预览/确认单文件 `pa-related`
更新。DEC-075 退役无生产生成方的这条专用关联链，保留共享 Chat Operations、既有
`pa-related` 数据及正常阅读/保存。完整可见上下文仍可交给 Chat，不自动发送或继承
写入授权，共用的取消/失效保护保留。实施与验证见
[B-189 Tracker](../development/active/legacy-surface-cleanup/tracker.md)。

### 6.8 当前发现入口

| 入口 | 当前路由 | Provider 行为 |
|------|----------|---------------|
| Discover connections；五个旧发现别名按 DEC-075 退役 | 活动 Markdown 为 anchor；符合当前策略的已有 insight 可直接复用，否则执行显式 Deep Discover | 经配置、来源和 provider 准入后可能调用 AI |
| 笔记打开、离开、编辑后空闲 | 启用后台发现且来源获准时，经 scheduler 合并自动触发 | 经自动预算和 provider 准入运行；关闭或失效后不交付旧结果 |
| Open Panel | 打开面板 | 不启动 provider 调用 |

命令绑定与路由以 [commands](../../src/pagelet/commands.ts) 和
[Orchestrator](../../src/pagelet/orchestrator.ts) 为准。
Open Prepared Review 的当前约定见 [DEC-052](../product/decisions/dec-052-prepared-review-deep-discover-route.md)；
旧五场景分类不再描述当前可达的发现执行链。

---

## 7. 数据流与交互管线

### 7.1 AI Chat 完整流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant CV as ChatView
    participant CS as ChatService
    participant AR as PaAgentRuntime
    participant LOOP as PaAgentLoop
    participant CR as CapabilityRegistry
    participant PE as PolicyEngine
    participant T as 领域工具与 Host
    participant LLM as LLM Provider

    U->>CV: 输入消息
    CV->>CS: streamLLM()
    CS->>AR: streamTurn()，绑定当前来源与领域能力
    AR->>LOOP: 创建并运行循环
    LOOP->>LLM: 当前准入后的上下文与工具

    loop Agent Loop
        LLM-->>LOOP: tool call
        LOOP->>AR: 经 dispatcher 调用领域 executor
        AR->>CR: capability 与策略校验
        CR->>PE: canExecute()
        PE-->>CR: 当前权限判定
        CR-->>AR: 许可或拒绝
        alt 来源、权限及领域条件允许
            AR->>T: 经领域 executor 执行真实动作
            Note over T: Memory 检索才进入改写/混合检索分支；<br/>笔记读取、Operations、图片与 Ghost 按自身边界运行
            T-->>AR: 实际结果或错误
        else 准入拒绝
            Note over AR: 返回拒绝事实，不执行效果
        end
        AR-->>LOOP: tool result
        LOOP->>LLM: 经当前上下文准入的工具结果
    end

    LLM-->>LOOP: 回答与完成状态
    LOOP-->>AR: 流式事件与结果
    AR-->>CS: 回调与完成
    CS-->>CV: 流式正文 / 领域状态
    CV-->>U: 显示回答 + 源引用
```

当前接线见 [ChatView](../../src/chat/chat-view.ts)、
[ChatService](../../src/ai-services/chat-service.ts)、
[PaAgentRuntime](../../src/ai-services/pa-agent-runtime.ts) 与
[PaAgentLoop](../../src/ai-services/pa-agent-loop.ts)。查询改写和 embedding 的并行准备
属于 [MemorySearchTool](../../src/ai-services/memory-search-tool.ts) 的标准检索路径，
不是每次 Chat 提交的固定前置步骤。

### 7.2 Vault 事件驱动的 Memory 维护

```mermaid
graph TB
    subgraph VaultEvents["Vault 事件"]
        CREATE[file create]
        MODIFY[file modify]
        RENAME[file rename]
        DELETE[file delete]
    end

    subgraph Tracking["脏文件追踪"]
        DIRTY[dirty Set<br/>待重新索引]
        VERIFY[verify Queue<br/>待验证]
    end

    subgraph Maintenance["Memory Manager"]
        AUTO[Auto Maintenance<br/>定时循环]
        RECON[Reconciliation<br/>文件同步]
        BATCH[Batch Embed<br/>批量嵌入]
    end

    subgraph VSS_Layer["VSS Layer"]
        IDX[SQLite Vector Index]
        FTS_IDX[FTS5 Index]
    end

    CREATE & MODIFY --> DIRTY
    RENAME --> DIRTY
    DELETE --> VERIFY
    DIRTY --> AUTO
    VERIFY --> AUTO
    AUTO --> RECON
    RECON --> BATCH
    BATCH --> IDX & FTS_IDX

    style VaultEvents fill:#fff3e0
    style Tracking fill:#e8f4fd
    style Maintenance fill:#f3e5f5
    style VSS_Layer fill:#e8f5e9
```

---

## 8. 构建、测试与发布

### 8.1 构建管线

```mermaid
graph LR
    subgraph Source["源码"]
        TS_SRC[src/**/*.ts<br/>src/**/*.tsx]
        PCSS[src/custom.pcss]
        WASM_BIN[sqlite3.wasm]
        WORKER_SRC[SQLite 与计算 Worker<br/>含 quickjs.wasm]
    end

    subgraph Plugins["esbuild 自定义插件"]
        P1[externalNodeBuiltins<br/>Node 内置外部化]
        P2[inline-binary<br/>SQLite WASM 按需解压]
        P3[inline-sqlite-worker<br/>Worker 内联]
        P4[esbuild-plugin-copy<br/>资源复制]
    end

    subgraph Build["构建输出"]
        MAIN_JS[dist/main.js<br/>单文件 CJS bundle]
        STYLES[styles.css<br/>Tailwind 产物]
        MANIFEST[dist/manifest.json]
    end

    subgraph QA["质量门禁"]
        TSC[tsc -noEmit<br/>类型检查]
        LINT[ESLint<br/>代码检查]
        TEST[Jest<br/>单元测试]
        AUDIT[audit-bundle<br/>Node 内置泄漏检查]
    end

    TS_SRC --> P1 & P3 --> MAIN_JS
    WASM_BIN --> P2 --> MAIN_JS
    WORKER_SRC --> P3
    PCSS --> STYLES
    P4 --> MANIFEST

    MAIN_JS --> QA
    STYLES --> QA

    style Source fill:#fff3e0
    style Plugins fill:#f3e5f5
    style Build fill:#e8f5e9
    style QA fill:#e8f4fd
```

主包、Worker 和计算沙箱的固定库使用 UTF-8 输出。生产构建时仅对两份 WASM
使用原始 DEFLATE 压缩，再以 Base64 内嵌。SQLite 在首次取用时还原原始字节，
QuickJS 在独立计算 Worker 中还原。安装包仍只需要三个文件。

PA 使用 `import * as z from 'zod'` 和静态成员访问，方便 esbuild 移除未引用的导出。
构建仅将 `@langchain/openai/dist/index.js` 对 `./tools/index.js` 的导入标为无副作用，
以移除未使用的内置工具工厂。显式引用的工厂和 PA 的 `bindTools` 转换路径仍会保留。
升级该依赖时需复核这个入口是否增加了注册等初始化操作。

### 8.2 发布流程

```mermaid
graph TB
    A[make release VERSION=next-version<br/>release.mjs 本地检查与版本准备]
    A --> B[本地 release commit 与 annotated tag<br/>tag = 版本号，无 v 前缀]
    B --> C[另行授权 make publish VERSION=prepared-version<br/>publish-release.mjs 检查并推送]
    C --> D[release.yml<br/>版本 / 来源 CI / 构建 / 测试 / 产物检查]
    D --> E[GitHub Release<br/>main.js + manifest.json + styles.css]

    style A fill:#fff3e0
    style D fill:#e8f4fd
    style E fill:#e8f5e9
```

`next-version` 必须大于准备前的 `package.json` 版本；发布时的 `prepared-version`
必须等于已准备的版本和 HEAD 上的本地 tag。完整命令与 CI 复用条件见
[Release Process](../operations/release-process.md)、
[release.mjs](../../scripts/release.mjs)、
[publish-release.mjs](../../scripts/publish-release.mjs) 和
[release workflow](../../.github/workflows/release.yml)。workflow 使用完整测试或符合条件的来源 CI
复用加产物测试；本地准备、推送和远端发布是独立步骤。

**双通道发布**:
- `manifest.json` → 稳定版身份；当前工作树声明 v2.9.2，不据此推断社区市场或远端发布状态
- GitHub Release prerelease tag → BRAT 测试版通道；BRAT 下载
  `main.js`、`manifest.json`、`styles.css` release assets
- `manifest-beta.json` → 本地部署与旧工具兼容，非当前 BRAT 主分发机制

### 8.3 部署快捷方式

```bash
make deploy         # 构建 → 本地测试 vault
make deploy-icloud  # 构建 → iCloud Obsidian vault (移动端测试)
```

---

## 9. 代码规模与测试覆盖

### 9.1 源码规模

以下规模表为原总览的历史估算，未在本次文档整理中重新计数；不作为当前源码规模或质量结论。

| 模块 | 文件数 | 占比 | 说明 |
|------|--------|------|------|
| `ai-services/` | 52 | 25.7% | 最大模块：Agent 运行时 + 工具 + Skills |
| `pagelet/` | 58 | 28.7% | 评审助手全功能 |
| `chat/` | 10 | 5.0% | 对话 UI |
| `vss/` | 9 | 4.5% | 向量搜索 |
| `stats/` | 9 | 4.5% | 统计系统 |
| `locales/` | 8 | 4.0% | 国际化 |
| `ui/` | 9 | 4.5% | UI 渲染器 |
| `components/` | 2 | 1.0% | React 组件 |
| `tests/` | 11 | 5.6% | 测试基础设施 |
| 根文件 | 26 | 13.2% | 入口/平台/设置/工具 |
| 其他 | 6 | 3.0% | types/shared/obsidian-hack |
| **总计** | **~197** | **100%** | |

### 9.2 测试覆盖

| 指标 | 阈值下限 | 基线 (2026-06-01) |
|------|----------|-------------------|
| Statements | 75% | 80.04% |
| Branches | 71% | 76.54% |
| Functions | 74% | 79.16% |
| Lines | 75% | 80.04% |

**历史测试规模**: 原总览记录为 90+ 文件 (in `__tests__/`)，不代表当前全量数量。上表保留 2026-06-01 覆盖率快照，不当作当前门禁或本次测试结果；当前验证选择与规则见 [AGENTS](../../AGENTS.md#testing-instructions)，各轮实际结果见对应验收记录。

---

## 10. 版本状态与关键决策

Current release status and future prioritization are maintained in
[`development-roadmap.md`](../development-roadmap.md) and
[`backlog.md`](../backlog.md). This section is only a concise architecture-facing
summary.

### 10.1 当前基线

| Field | Value |
|------|------|
| Worktree version | `2.9.2`, from [package.json](../../package.json) and [manifest.json](../../manifest.json); later local development is not thereby published |
| Release baseline | Latest stable version recorded in [Changelog](../../CHANGELOG.md): `2.9.2`; live remote status is not checked by this overview |
| Runtime shape | PA Agent + Memory + Pagelet + Statistics + Obsidian read tools + approved Operations and Pagelet integration |
| Operations Agent availability | Build/live-controller/policy admission remain required; the persisted legacy switch no longer gates admission. Current explicit requests, previews, results and Undo follow the [current architecture](./pa-agent-architecture-plan.md#operations-agent-providers) |

### 10.2 已完成发布线

| Line | Status | Current authority |
|------|--------|-------------------|
| v2.0-v2.1 | PA Agent and stability foundation | Release history and archived reviews |
| v2.2-v2.7 | Pagelet, Memory/VSS, AI Insight, context, and write-action infrastructure train | [`archive/v2-post-release-spec-driven-development.md`](../archive/v2-post-release-spec-driven-development.md) |
| v2.8.0 | License and compliance migration | [`license-migration-2.8.0.md`](../archive/license-migration-2.8.0.md) |
| v2.8.1-v2.8.4 | Historical post-migration patch line | [`CHANGELOG.md`](../../CHANGELOG.md) and release metadata |
| v2.9.0-v2.9.2 | Latest stable releases recorded in Changelog | [`CHANGELOG.md`](../../CHANGELOG.md); later worktree acceptance is separate from publication |

### 10.3 后续候选主题

| Theme | Current guardrail |
|------|-------------------|
| User custom Skills | Requires product design and allowed-tools policy before implementation. |
| Pagelet async result UX | Use source-bound in-memory results first; do not persist full provider output silently. |
| Architecture quality pass | Behavior-preserving extraction first, with focused tests and Obsidian smoke for runtime/UI surfaces. |
| Android VSS validation | Requires physical Android evidence before claiming parity. |

### 10.4 已锁定决策

| 决策 | 结论 | 原因 |
|------|------|------|
| LangChain | **保留** | 模型抽象、LCEL、工具绑定、流式输出 |
| React 18 | **保留** | 除非出现 React 独占特性需求或 preact compat 不兼容库 |
| 双线产品定位 | **不拆分** | 管理 + AI，优先 AI Chat |
| Ollama | **不支持** | v2.0 已移除，不在主线 |
| Bundle size | **非决策驱动力** | 只有真实用户痛点才驱动决策 |
| Write Action Framework | **所有写入路径必须经过框架** | 不允许临时写入捷径 |

### 10.5 Pagelet v2 Review 历史决策 (2026-06-15)

从最近的 review 中已拍板:

| 项 | 决策 |
|-----|------|
| Bubble 关闭行为 | 点击外部关闭 + Escape 关闭 |
| Orchestrator 拆分 | 已提取 `AnalysisSessionManager` + `ReviewNoteSaveFlow` |
| 轻量引导 | Onboarding bubble content 已实现 |
| 发布策略 | 已按 beta 到 stable 的历史路径完成；当前用户入口见 Pagelet user guide |

---

## 附录: 文件导航速查

| 要找什么 | 从哪里开始 |
|---------|-----------|
| 插件入口 | `src/main.ts` → `src/plugin.ts` |
| Plugin integrations | `src/plugin/`、`src/capture/plugin-integration.ts`、`src/stats/plugin-integration.ts` |
| Chat shell integration | `src/chat/plugin-integration.ts` |
| Memory / governance integration | `src/memory/plugin-integration.ts`、`plugin-governance-storage.ts`、`plugin-governance-actions.ts` |
| Pagelet integrations | `src/pagelet/plugin-*.ts` |
| Settings / AI transactions | `src/plugin/settings-persistence.ts`、`src/ai-services/plugin-configuration.ts` |
| AI Agent 循环 | `src/ai-services/pa-agent-runtime.ts` |
| 工具注册 | `src/ai-services/capability-registry.ts` |
| Chat 对话 | `src/chat/chat-view.ts` |
| Memory/VSS | `src/vss.ts` → `src/vss/sqlite-vector-index.ts` |
| Pagelet 编排 | `src/pagelet/orchestrator.ts` |
| Pagelet Pet | `src/pagelet/pet/PetView.ts` + `PetStateMachine.ts` |
| Pagelet 评审模型 | `src/pagelet/pa-review-model.ts` |
| 当前发现调度 | `src/pagelet/agent/pagelet-deep-discover-scheduler.ts` → `pagelet-deep-discover-controller.ts` |
| 设置定义 | `src/settings.ts` + `src/settings/pagelet/index.ts` |
| 平台抽象 | `src/platform-dom.ts` |
| 国际化 | `src/locales/` |
| 测试 | `__tests__/` (90+ 文件) |
| 构建配置 | `esbuild.config.mjs` |
| 发布脚本 | `scripts/release.mjs` |
| 产品设计文档 | `docs/product/pagelet-product-design.md` |
| 历史决策 | `docs/archive/review-assistant-decisions.md` |

---

> **下一步**: 结合本文档的架构全景、[`development-roadmap.md`](../development-roadmap.md) 和 [`backlog.md`](../backlog.md)，评估 Operations Agent productization、User custom Skills、Pagelet async result UX、架构质量 pass、Android VSS 实机验证的优先级。
