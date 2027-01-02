# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [3.2.3](https://github.com/edonyzpc/personal-assistant/compare/3.2.2...3.2.3) (2027-01-02)

### Features
- pagelet: integrate Pet with iPhone native navigation
- pagelet: unify desktop and iPad icons and compact the Action Ring
- pagelet: use brief event-driven pet cues on desktop and iPad
- pagelet: stream verified discoveries and retain reading state
- pagelet: unify reading and review in native Detail

### Fix
- agent: preserve observation evidence across tool reuse

### Docs
- pagelet: close Detail delivery and archive acceptance evidence

## [3.2.2](https://github.com/edonyzpc/personal-assistant/compare/3.2.1...3.2.2) (2026-12-29)

### Features
- share-card: 更新旧书页外观与本地字体选择

### Docs
- membase: 补充分享指南、演示与隐私说明
- membase: add Memory subsections and inline video previews
- readme: add expandable Membase walkthrough
- share-card: 更新双语指南与浅深色演示素材
- share-card: 使用默认 EZ 签名展示浅深色分享卡片

## [3.2.1](https://github.com/edonyzpc/personal-assistant/compare/3.2.0...3.2.1) (2026-12-26)

### Fix
- settings: unify disclosure arrows and align Membase and Memory actions
- settings: shorten Memory descriptions and improve narrow layouts
- pagelet: share mobile toolbar capsule background
- pagelet: treat uninitialized discovery reads as empty

### Improvements
- share-card: embed frozen paper textures as lossless WebP
- build: compress embedded WebAssembly and emit UTF-8 bundles
- bundle: tree-shake unused Zod exports and OpenAI tool factories

## [3.2.0](https://github.com/edonyzpc/personal-assistant/compare/3.1.9...3.2.0) (2026-12-25)

### Features
- membase: implement note sharing and folder sync
- membase: follow the configured write target for multi-memory keys
- settings: organize PA settings by feature

### Improvements
- lint: catch ineffective directives and suppressed TypeScript errors
- dependencies: update cross-spawn and semver to patched versions
- docs: simplify SDD routing and lifecycle contracts

### Docs
- glm: select named permissions explicitly for isolated workers
- governance: close B-206 and verify examples before reuse
- membase: define note sharing and folder sync for B-207
- agents: focus delivery and review on concrete risks
- agents: scope local validation and deployment to change risk
- agents: record workflow tradeoffs and simplify Codex task prompts
- settings: close B-208 and update the settings guides

### Tests
- pagelet: verify writes stay on the confirmed review path
- membase: wait for the Files page to open in Find tests

## [3.1.9](https://github.com/edonyzpc/personal-assistant/compare/3.1.8...3.1.9) (2026-12-21)

### Fix
- chat: keep notifications and memory status inside the chat panel

## [3.1.8](https://github.com/edonyzpc/personal-assistant/compare/3.1.7...3.1.8) (2026-12-20)

### Fix
- pagelet: avoid rejecting discovery for unchanged notes

### Docs
- glm: document isolated worker permissions
- agents: clarify task boundaries and streamline skill guidance
- glm: switch the worker profile and model catalog to GLM-5.4
- glm: inherit reasoning effort from the worker profile

## [3.1.7](https://github.com/edonyzpc/personal-assistant/compare/3.1.6...3.1.7) (2026-12-08)

### Features
- chat: refine composer controls and context usage

### Fix
- chat: avoid iPhone sidebar navigation overlap

### Docs
- record 3.1.6 community acceptance
- consolidate Obsidian community review lessons

## [3.1.6](https://github.com/edonyzpc/personal-assistant/compare/3.1.5...3.1.6) (2026-12-08)

### Fix
- compat: reduce remaining Obsidian review findings

## [3.1.5](https://github.com/edonyzpc/personal-assistant/compare/3.1.4...3.1.5) (2026-12-08)

### Fix
- compat: reduce remaining Obsidian review findings

## [3.1.4](https://github.com/edonyzpc/personal-assistant/compare/3.1.3...3.1.4) (2026-12-07)

### Fix
- compat: reduce Obsidian community warnings for B-203

### Docs
- compat: close B-203 and track community release verification

## [3.1.3](https://github.com/edonyzpc/personal-assistant/compare/3.1.2...3.1.3) (2026-12-07)

### Fix
- compat: address Obsidian community warnings across the plugin

### Docs
- compat: close B-201 and track the deferred Pagelet reminder

## [3.1.2](https://github.com/edonyzpc/personal-assistant/compare/3.1.1...3.1.2) (2026-12-06)

### Fix
- chat: guide semantic note retrieval and source selection

## [3.1.1](https://github.com/edonyzpc/personal-assistant/compare/3.1.0...3.1.1) (2026-12-06)

### Fix
- chat: describe the context menu lint directive

## [3.1.0](https://github.com/edonyzpc/personal-assistant/compare/3.0.7...3.1.0) (2026-12-06)

### Features
- memory: learn and recall scoped insights from chat
- chat: manage model context windows and show request usage

### Fix
- share-card: bound parser depth for embedded paper textures
- architecture: detect synchronous CommonJS cycles
- docs: recognize closed trigger receipts in terminal archives

### Improvements
- context: remove the synchronous serialization import cycle
- agent: centralize preflight-only result classification
- chat: reuse the persisted turn memory projection
- memory: share profile snapshot copying across consumers
- statistics: define device record freshness once
- ghost: share physical source line scanning
- release: share generated packaging paths within local tooling
- settings: derive connection purposes from a canonical tuple
- tooling: share runtime lockfile traversal for notices
- graph: share interruptible stable merge sorting
- identity: reuse stable hashes for existing domain identifiers
- pagelet: share routed review cards between detail sections
- storage: centralize vault identity inputs and preserve legacy database names
- agent: share capability argument repair metadata
- chat: share persisted context trace copying across history views
- pagelet: centralize disclosure restoration for shared layouts
- pagelet: share review folder creation between write paths
- ghost: share text digest encoding for publication identities
- statistics: share sync snapshot copying and vault read diagnostics
- memory: consolidate governance projections and undo invalidation
- settings: isolate legacy provider presets from the settings view
- settings: retire private persistence state bridges
- memory: separate governance contracts from settings and Pagelet views
- architecture: prevent service imports of the settings view
- agent: reduce foreground context and note retrieval overhead

### Docs
- governance: align B-115 agent handoff and validation guidance
- architecture: map module ownership and convergence decisions
- architecture: reconcile storage and write ownership with source
- architecture: catalogue duplicate rules and parallel change boundaries
- architecture: record canonical interfaces and frozen source evidence
- architecture: close convergence with verified evidence and remaining decisions
- governance: retain current TypeScript build for B-105
- roadmap: link to authoritative version records

### Tests
- architecture: reject synchronous source import cycles
- streamline suites and preserve retrieval and memory safeguards

## [3.0.7](https://github.com/edonyzpc/personal-assistant/compare/3.0.6...3.0.7) (2026-11-16)

### Fix
- memory: preserve background preparation lifecycle
- memory: restore preparation progress and close B-197
- pagelet: correct availability state and first-run guidance
- pagelet: ignore metadata key order during admission

## [3.0.6](https://github.com/edonyzpc/personal-assistant/compare/3.0.5...3.0.6) (2026-11-08)

### Features
- skills: add PA test audit and close B-196

### Fix
- memory: preserve admission and mutation boundaries
- agent: enforce provider and action boundaries
- chat: preserve drafts and lifecycle ownership
- pagelet: tighten lifecycle and regression protection
- capture: preserve atomic writes and async ownership
- content: guard publishing and share-card resources
- statistics: prevent stale state and leaked resources
- version memory chunks and harden dependency boundaries
- memory: preserve Markdown fence container boundaries
- chat: center initial setup controls

### Docs
- governance: align review scope and GLM material preflight
- readme: restore social badges and refine media capture workflow
- readme: restore original badge logos and labels
- readme: use latest release lookup for version badge
- readme: add product demo video and screenshots

### Tests
- tooling: strengthen receipts and remove false protection

## [3.0.5](https://github.com/edonyzpc/personal-assistant/compare/3.0.4...3.0.5) (2026-11-04)

### Features
- ai: support reusable provider connections and memory profiles
- settings: simplify AI connection configuration (B-195)

### Fix
- ai: apply provider defaults for blank legacy endpoints
- ai: align OpenAI defaults and Terra Responses handling
- ai: preserve provider call identity and result validity

### Improvements
- ai: unify SDK protocols and close B-194

### Docs
- readme: deliver illustrated workflows and close B-193
- readme: showcase PA workflows and add media preparation guide

### Tests
- consolidate suites and strengthen behavioral assertions

## [3.0.4](https://github.com/edonyzpc/personal-assistant/compare/3.0.3...3.0.4) (2026-10-29)

### Features
- settings: simplify settings UX and adapt graph sizing

### Fix
- chat: improve image request options layout
- ghost: improve draft publishing reliability

## [3.0.3](https://github.com/edonyzpc/personal-assistant/compare/3.0.2...3.0.3) (2026-10-26)

### Fix
- agent: align tool diagnostics and result contracts
- release: refresh Pi codemode source fingerprint

### Improvements
- retire legacy Pagelet surfaces and Operations settings
- retire legacy generation and management paths
- cleanup: retire third batch of legacy surfaces

## [3.0.2](https://github.com/edonyzpc/personal-assistant/compare/3.0.1...3.0.2) (2026-10-24)

### Features
- chat: preview Canvas and open native files
- pagelet: continue findings in Chat

### Fix
- dependencies: upgrade vulnerable parser and tooling dependencies
- chat: enable native Mermaid rendering automatically

### Docs
- pagelet: define B-187 chat continuation design
- share-card: close B-124 interaction acceptance
- archive completed development records and clean artifacts

### Tests
- chat: count actual cooperative streaming slices
- strengthen boundary coverage and simplify fixtures

## [3.0.1](https://github.com/edonyzpc/personal-assistant/compare/3.0.0...3.0.1) (2026-10-20)

### Features
- ui: preserve interaction state across refreshes

### Fix
- ghost: add fixed captions to all prepared covers
- ci: update notices for UI runtime dependencies

## [3.0.0](https://github.com/edonyzpc/personal-assistant/compare/2.10.10...3.0.0) (2026-10-18)

### Features
- share-card: add signatures and preserve complete note exports
- share-card: add paper folds and night pine palette
- share-card: add appearance control and preserve code blocks
- pagelet: enable autonomous discovery
- pagelet: complete reading and agent handoff
- pagelet: open per-note detail tabs and improve reading
- chat: summarize request changes with whole-request undo

### Fix
- chat: default new conversations to combined mode
- ui: prevent mobile button text overflow
- chat: unify entry labels as PA Agent
- share-card: preserve footnote code and block formatting
- share-card: refine controls and image count labels
- pagelet: preserve reading and chat material continuity
- pagelet: keep pet hover background transparent
- chat: render paragraph-adjacent markdown tables

### Improvements
- chat: reuse history DOM and bound rendering work

### Docs
- share-card: record signature and export repair contracts
- share-card: record control design and validation
- share-card: record approved paper folds design
- pagelet: define autonomous discovery and reading loops

### Tests
- streamline suites and strengthen boundary coverage

## [2.10.10](https://github.com/edonyzpc/personal-assistant/compare/2.10.9...2.10.10) (2026-10-14)

### Features
- operations: apply changes directly and support native moves
- agent: add Obsidian resource SDK

### Fix
- chat: preserve reasoning scroll and composer focus
- chat: keep mobile tab selector clickable in emulator
- release: sync codemode prelude provenance hash

## [2.10.9](https://github.com/edonyzpc/personal-assistant/compare/2.10.8...2.10.9) (2026-10-11)

### Features
- agent: add independent sandboxed computation
- agent: add hybrid tool disclosure

### Fix
- agent-debug: align explorer with approved previews
- chat: align thinking language and Reasoning labels
- agent: return complete matching note lists
- agent-debug: prevent overlap in compact layouts

### Improvements
- agent: streamline prompt disclosure

### Docs
- agent: document codemode mac validation handoff
- b170: record codemode validation and candidate design
- b171: define prompt disclosure design and validation plan

## [2.10.8](https://github.com/edonyzpc/personal-assistant/compare/2.10.7...2.10.8) (2026-10-10)

### Features
- tags: add opt-in tag styles
- agent-debug: implement complete trace explorer
- chat: add explainable thinking process

### Fix
- chat: open native search when clicking response tags

### Docs
- agent-debug: define b-167 explorer design and tasks

## [2.10.7](https://github.com/edonyzpc/personal-assistant/compare/2.10.6...2.10.7) (2026-10-08)

### Fix
- memory: recover usable indexes before first-use rebuild
- agent: use snapshots and persist complete debug history
- chat: keep streaming markdown rendering responsive

### Docs
- memory: close out B-164 marker recovery
- agent: close out B-165 snapshot execution

## [2.10.6](https://github.com/edonyzpc/personal-assistant/compare/2.10.5...2.10.6) (2026-10-08)

### Features
- chat: show message actions on hover and mobile long press

### Fix
- ghost: improve cover support and metadata failure reporting
- ghost: complete draft metadata and preview handling
- ghost: preserve saved draft receipts in chat
- share-card: apply selected Xerox ink parameters
- ghost: retain saved attention receipts across observation changes

### Docs
- release: remove stable source preview and define recovery

### Tests
- consolidate redundant coverage and streamline offline probes

## [2.10.5](https://github.com/edonyzpc/personal-assistant/compare/2.10.4...2.10.5) (2026-10-07)

### Fix
- resolve community unbound method findings
- clarify platform API scopes for community review

### Improvements
- remove confirmed redundant type assertions
- remove contextually redundant type assertions
- use Obsidian DOM creation helpers

### Docs
- release: verify official Obsidian release recognition
- complete community review disclosures
- sync semver third-party license notice

### Tests
- preserve DOM lint fixture type information in CI

## [2.10.4](https://github.com/edonyzpc/personal-assistant/compare/2.10.3...2.10.4) (2026-10-07)

### Features
- ghost: use GHOST_ID-only binding and human previews, removing legacy recovery

### Fix
- chat: consume Ghost command token after activation

## [2.10.3](https://github.com/edonyzpc/personal-assistant/compare/2.10.2...2.10.3) (2026-10-06)

### Fix
- share-card: enhance xerox cards and add note menu
- chat: restore generated image history after restart
- share-card: open folder suggestions only on user input
- chat: highlight blog2ghost composer action
- chat: simplify image creation composer controls
- chat: simplify image responses and align controls

### Improvements
- release: reuse verified master CI for stable packaging

## [2.10.2](https://github.com/edonyzpc/personal-assistant/compare/2.9.2...2.10.2) (2026-10-06)

### Features
- memory: harden first-run setup and preparation
- skill: add PM needs analysis framework and skill
- retrieval: complete B-125 retrieval optimization
- retrieval: enable platform-scoped B-125 defaults
- context: preserve conversation continuity within request budgets
- chat: persist and display context reduction receipts
- context: merge B-128 continuity and closeout into master
- multimodal-chat: add runtime multimodal image and writing paths
- chat: simplify image composer and note saving
- settings: unify runtime defaults and retire redundant toggles
- chat: preserve delivered images and move originals on note save
- settings: add simple settings controls for memory workflows
- memory: enable governed learning and preserve source lifetimes
- agent: unify scoped source execution and writing delivery
- agent: bind writing output to current sources and conversation
- agent: capture physical writing input sources
- writing: persist generation input snapshots
- writing: revalidate persisted generation sources
- chat: enable native writing output
- share-card: add editor context menu entry
- share-card: add per-export print styles
- pa-agent: deliver essential note, memory, and insight capabilities
- chat: add built-in Wan image generation and editing
- agent: complete recoverable execution
- add PA Agent debug trace and local history
- agent: deliver B-146 task source boundary
- pa-agent: deliver B-149 runtime evolution
- chat: unify image creation with bound sources and featured prompts
- ghost: add desktop note publishing and recovery
- operations: add batch note review and retire audit persistence
- ghost: refine draft export and native metadata
- operations: remove note images and attachments with undo
- operations: execute authorized changes and retain action results

### Fix
- settings: guard mobile getLeaf and cache hasToken to avoid iOS keychain freeze
- memory: harden first-run readiness and setup
- docs: quarantine inherited lifecycle debt exactly
- memory: enforce prepared rebuild ownership
- ai: serialize provider and credential transitions
- validation: build artifacts before receipt tests
- agent: enforce terminal Memory policy
- retrieval: bound path-evidence repair lifecycle
- validation: size profiler samples to runtime window
- agent: gate Memory citation eligibility on evidence
- dependencies: patch nanoid high-severity vulnerabilities
- memory: surface lexical stale state and keyword diagnostics
- chat: preserve IME confirmation before sending
- multimodal-chat: complete version reference details
- chat: bound menus and consolidate image actions
- chat: guard queued image reads against revocation
- memory: preserve selected writing source validity
- chat: validate writing sources through final storage
- chat: verify sources when recovering legacy writing
- agent: accept anchored empty-id writing continuations
- agent: reflect accepted source scope in model guidance
- chat: preserve legacy cancellation status
- share-card: remove fixed inline code typography
- settings: preserve continuous text editing
- share-card: render xerox effects in exported images
- share-card: keep actions visible and add preview zoom
- pagelet: remove static model gate from deep discovery
- pagelet: restore compact corner action ring
- chat: keep composer actions below draft text
- chat: align image results and anchor CreateImage suggestions
- chat: shorten image edit action label
- agent: prevent stalled and falsely completed chat turns
- capture: preserve Markdown in Record templates
- agent: use Bailian EnhancedSearch for web search
- agent: close B-146 runtime review gaps
- licenses: register bundled blog2ghost provenance
- agent: keep Obsidian responsive during source processing
- agent: reuse validated scalar source admission
- tests: pin Jest to avoid async context accumulation
- chat: align conversation button sizing and hidden state
- agent: preserve action facts across chat context
- ghost: show saved admin key status
- share-card: export long content without fixed size limits
- ci: register bundled Templater resource notices

### Improvements
- vss: parallelize embedding batches and raise safe TPM to 1M
- keep lifecycle findings advisory
- ci: optimize validation scopes and current-build deploy reuse
- Merge branch 'master' into codex/context-management-research-b128
- chat: integrate B-129 image management
- release: reuse verified master CI for beta preparation
- integrate B-135 unified task execution
- pagelet: retire legacy scope controls and dead code
- integrate B-140 PA Agent essential capabilities
- plugin: split shell into lifecycle owners
- release: refresh bundle size budget
- audit: set approved 10 MiB bundle budget
- leave headroom for coverage workers and report test costs
- bundle: inline loaders and narrow dependency imports
- release: reuse verified source CI for beta tags
- agent: separate command semantics from host execution
- agent: simplify harness and recover context pressure
- pagelet: separate manual discovery from automatic budgets

### Docs
- discovery: add first-run and platform robustness analysis brief
- architecture: add episodic memory and attunement design
- memory: codify silent first-use authority
- memory: codify inline setup authority
- memory: update first-run user guidance
- memory: record PR 378 validation
- memory: record PR 378 remediation evidence
- memory: record PR 378 publication gate
- decision: DEC-028 multimodal chat + image copywriting
- decision: resolve multimodal decision identity
- workflow: index PM needs analysis framework
- agent: add context management research
- retrieval: record B-125 shipping-default continuation
- retrieval: record B-125 iPhone validation
- retrieval: record B-125 beta publication
- skills: refine agent lifecycle and authorization contracts
- decisions: add DEC-030 proposed entry
- agent: align context proposal with PA runtime
- context: reconcile B-128 contracts and validation evidence
- context: close B-128 and preserve follow-up evidence
- multimodal-chat: add B129 evidence and product specs
- multimodal-chat: preserve current contracts and validation evidence
- multimodal-chat: close B129 after AC09 validation
- codex: streamline Astra feature delivery workflow
- codex: clarify evidence reuse and workflow sampling
- close image experience and Astra workflow tracks
- simple-settings: add B-106 simple settings design handoff
- simple-settings: sync migration plan, sdd and tracker
- chat: define image attachment lifecycle simplification
- chat: record image lifecycle validation and Mac handoff
- agent: plan unified execution and reliable writing delivery
- simple-settings: update settings and pagelet product documentation
- chat: closeout B-129 chat image management validation
- release: align beta validation and asset verification
- agent: record B135 decisions and delivery evidence
- agent: record B135 validation and paused handoff
- agent: consolidate B135 development branch
- agent: record B135 source admission validation
- agent: checkpoint B135 reload recovery before pause
- agent: record B135 recovery decision and validation
- agent: separate B135 model quality and protocol validation
- agent: record B135 DeepSeek compatibility validation
- memory: record real downgrade matrix
- memory: close default learning host validation
- agent: record B-135 writing host evidence
- agent: record Qwen interruption recovery
- agent: close B-135 reliability phase
- agent: record B-135 learning exit smoke
- agent: record B-135 semantic task smoke
- agent: close B-135 semantic phase
- agent: record B-135 native desktop rollout
- agent: audit B-135 quality and cost evidence
- agent: close B-135 continuation task
- agent: sync B-135 current architecture
- agent: audit B-135 acceptance completion
- agent: finalize B-135 local acceptance
- agent: validate B-135 platform evidence
- agent: close out B-135
- development: add GPT-6 GLM delivery workflow
- pagelet: record bounded cleanup decisions and validation
- pagelet: close out B-136 bounded cleanup
- pa-agent: plan essential tools and GLM delivery
- share-card: close out B-137 print styles
- pa-agent: record B-140 contracts and validation
- pa-agent: close out B-140 and track Pagelet follow-up
- share-card: define visible xerox image behavior
- pagelet: explain discovery model capability checks
- pagelet: record compact ring label behavior
- b133: record design, validation, and mobile acceptance steps
- b133: close out image generation after iPhone acceptance
- chat: record image UI behavior in current contracts
- close out B-142 test optimization
- plugin: record B-143 validated architecture
- plugin: close out B-143 shell refactor
- agent: record empty-answer diagnosis and validated fixes
- agent: design recoverable task execution
- agent: close out B-144
- capture B-145 design and validation
- close out B-145 agent debug delivery
- agent: close out B-146 source boundary
- agent: record B-146 review fixes and validation
- pa-agent: record B-149 contracts and validation
- pa-agent: close out B-149
- close out B-150 test audit
- record B-151 test reduction validation
- add reusable test optimization workflow
- design B-152 unified chat image creation
- design B-153 Ghost blog publishing
- record B-152 implementation and independent acceptance
- ghost: record publishing design and acceptance
- ghost: record CI followup acceptance
- operations: record B-154 contracts and acceptance
- ghost: record beta feedback contracts and acceptance
- agent: record responsive execution design and acceptance
- agent: record coverage CI fixture correction
- agent: record timer fixture evidence and limits
- agent: record late timer driver correction
- agent: record release gate diagnosis and scalar fix
- agent: clarify source SDK phase validation boundary
- record CI resource review and controlled validation
- explain measured CI failures and test responsibility gaps
- record focused test repair and final CI gate
- record Jest timeout root cause and validation
- record beta.18 CI and native acceptance
- dev: close B-156 and streamline delivery rules
- backlog: record context continuity proposal and follow-ups
- agent: detail B-157 implementation and validation plan
- agent: record B-157 continuity contracts and validation
- agent: define command architecture and delivery contracts
- backlog: defer image recovery interaction follow-up
- agent: record harness architecture and corrected acceptance
- note-image-removal: record B-160 contracts and acceptance
- workflow: clarify validation reuse and mobile smoke routing
- workflow: enforce proportionate design and validation
- agent: retire keyword rules and arbitrary operations limits
- agent: simplify repository instructions and workflow routing
- agent: scope instruction loading and separate validation details
- agent: scope React guidance and rollout safeguards
- contracts: align B-161 product boundaries and record validation
- workflow: coordinate shared validation and stop redundant retries
- lifecycle: close out completed development tasks
- align current behavior and retire obsolete documentation

### Tests
- multimodal-chat: add b129 prototype and runtime probe suites
- chat: await macOS converter lifecycle events
- chat: await writing persistence in topic restoration tests
- chat: clarify historical native replay evidence
- agent: close physical input source matrix
- share-card: add light print export prototype
- streamline B-142 coverage
- streamline tests and release validation
- chat: wait for Writing stream dispatch
- strengthen B-150 regression coverage
- remove redundant B-151 test cases
- make retrieval habit fixtures independent of wall clock
- chat: wait for writing lifecycle readiness
- agent: make cooperative runtime fixtures deterministic
- agent: advance idle timers in source integration fixtures
- agent: keep SDK timers driven across native I/O
- agent: expose stalled source admission stage in CI
- agent: validate continuous SDK runs by request phase
- remove duplicate source checks and separate recovery runs
- ci: measure SDK phase CPU and wall time
- ci: isolate worker reuse in SDK timing probe
- ci: sample SDK response in the full run
- ci: count retained async storage in SDK probe
- strengthen image, Ghost and Operations regressions
- chat: load real service before timed operations scenarios

## [2.9.2](https://github.com/edonyzpc/personal-assistant/compare/2.9.1...2.9.2) (2026-08-09)

### Fix
- settings: avoid iOS keychain freeze in settings

## [2.9.1](https://github.com/edonyzpc/personal-assistant/compare/2.9.0...2.9.1) (2026-08-09)

### Fix
- plugin: guard startup migration when data.json is missing

## [2.9.0](https://github.com/edonyzpc/personal-assistant/compare/2.8.4...2.9.0) (2026-08-08)

### Features
- core: add low-burden PA and pagelet runtime modules
- pa: redesign pagelet workflows for quiet recall and onboarding
- pagelet: unify delivery candidates and migrate recap runtime
- pagelet: add foreground protection and consent migration
- pagelet: UI/UX optimization and audit findings
- pagelet: add level-2 memory auto-confirm pipeline
- pagelet: improve review panel and memory governance UI states
- memory-control-center: implement memory control center and governance pipeline
- skills: automate PA project lifecycle routing
- settings: add responsive navigation and aligned controls
- pagelet: add LLM-based 'why now' reasoning to Quiet Recall
- pagelet: add LLM-driven insights to Scope Recap
- pagelet: add context action zone to Bubble
- pagelet: expand Pet long-press to 3-item menu
- pagelet: add 5 card styles and hover micro-interactions to Detail View
- pagelet: wire LLM callbacks into production Recap and Recall flows
- pagelet: complete B-108 dogfood runtime flow
- release: enforce master-sourced beta packaging
- pagelet: harden provider-first review and recall execution
- pagelet: add explicit language resolution to all pagelet prompts
- pagelet: add attention-aware delivery orchestration runtime
- pagelet: add Pagelet Deep Discover runtime pipeline
- operations: complete B-101 Step 2 runtime and chat save flow
- operations-agent: complete step3 chat and pagelet handoff runtime
- share-card: implement local share card generation and exports
- pagelet: use Obsidian MarkdownRenderer for discover insight text and refactor SOURCES as collapsible chips
- share-card: integrate local resource pipeline and refresh sharing runtime
- quick-capture: add note template system for new file creation
- share-card: visual redesign with paper/wood metaphor and action ring arc layout
- share-card: implement local share card rendering and settings flow
- share-card: auto-enlarge font for short content and improve paper texture
- share-card: add inline folder picker for save destination
- share-card: reuse export font and modal destination semantics

### Fix
- vss: preserve snapshot consistency during refresh
- featured-image: add timeout to LLM prompt generation call
- pagelet: address review findings — remove CSS leak and add timeout safety
- vss: quote unsafe FTS query tokens
- memory-ui: make recall interactions safe and contextual
- pagelet: anchor mobile pet to active note toolbar
- pagelet: align font-sizes with Obsidian system CSS variables
- pagelet: address review findings from code review
- remove unused imports flagged by lint
- test: use relative timestamp in memory governance bootstrap test
- pagelet: isolate Pet hold-menu touch ownership from root toggle (B-118/F-01)
- pagelet: redesign Recap delivery, remove Modal, wire shared provider gate (B-118/F-02,F-03,F-05,F-06,F-07,F-10)
- pagelet: complete reduced-motion coverage and typography floor (B-118/F-04,F-08)
- chat: normalize chat icon sizes
- chat: overlay code copy buttons
- chat: allow selecting message text
- ui: remove black border around plugin update notification
- pagelet: resolve pet background, nudge click, and bubble dismiss issues
- pagelet: resolve Deep Discover runtime issues from code review
- pagelet: enforce quota for explicit Deep Discover runs
- pagelet: enable Save and Expand buttons in discover panel
- share-card: correct code span backtick escape and wiki-link pagination
- dependencies: override vulnerable transitive dev dependencies
- address review findings from share-card iteration
- address review findings from note-template system
- share-card: preserve pending sentinels and materialize mermaid styles
- pagelet: reduce pet action ring button spacing
- release: decouple release docs gate from lifecycle status
- release: satisfy community source scan

### Improvements
- agents: setup skills infrastructure and validation
- pagelet: restructure Tab with section renderers, remove Weekly Review
- release: harden BRAT beta release workflow
- agents: add skills and playbooks
- pa: cache backlink map with 30s TTL
- smoke: add pagelet D6 memory runtime smoke coverage
- mobile: remove obsidian mobile debug helper
- add GitHub workflow for memory center pipeline
- skills: harden validation and review workflows
- docs: enforce documentation lifecycle integrity
- css: refresh generated plugin stylesheet
- integrate UI/UX optimizations
- governance: remove Linear workflow
- docs: slim lifecycle and archive management
- skills: refine docs lifecycle and smoke helper guidance
- pagelet: widen panel to 460px and add source chip styles
- consolidate duplicate utilities and remove dead code
- raise bundle gzip budget to 3.5MB for embedded serif font
- share-card: add font assets pipeline and notice auditing
- share-card,pagelet: update action ring fallbacks and share card themes

### Docs
- pa: add product research and planning specs
- pa: add product spec development plan
- pa: add PR review report and address re-review findings
- pa: add product redesign decisions, development plan, and SDD tracker
- pa: export active decisions from memory system
- pa: add commercialization analysis with competitive references
- memory-control-center: add specs, sdd, tracker and review docs
- governance: reorganize project documentation lifecycle
- ui-ux: record targeted memory audit closeout
- settings: define responsive layout optimization
- product: add v2.9 dogfooding analysis and action plan
- dev: add validation handoff for Pagelet v2.9 LLM integration
- register new docs in product and development indexes
- pagelet: record B-108 dogfood follow-up design and lifecycle
- pagelet: align B-108 deferred scope and beta authorization
- pagelet: close B-108 after BRAT beta validation
- governance: adopt master-first branch management
- product: add DEC-021 and B-118 hardening contracts
- active: add B-118 Pagelet UI/UX handoff package
- pagelet: add B-118 SDD, update tracker and North Star provider trust model
- discovery: add B-119 Insight Enhancement Layer discovery brief, codex handoff, and backlog entry
- docs: synchronize insight and pagelet docs packages
- pagelet: update B-118 lifecycle, specs and decision records
- archive: add disposition entries from 2.8.4 docs check
- development: add process weight analysis for token/performance optimization
- proposals: add Pagelet Agent and Operations capability proposals
- pagelet: migrate docs to attention-aware delivery lifecycle
- proposals: add PA Agent evolution proposals and implementation handoff
- backlog: repair Deep Discover delivery docs for step1 closure
- pagelet: add Deep Discover code review results
- pagelet: record repaired Deep Discover dogfood
- pagelet: close Deep Discover validation gate
- operations: close B-123 and B-101 Step 2 governance artifacts
- operations-agent: update step3 architecture and docs tracking
- operations-agent: add step3 visible-window evidence
- pagelet: close b121 attention-aware delivery
- close out B-001 Pagelet Tab
- share-card: add implementation spec for PA content share card feature
- guides: add 2.9.0-beta.6 user trial guide
- share-card: add B-124 decision and lifecycle documentation
- share-card: add snapdom deviation analysis for Codex handoff
- governance: align PA lifecycle instructions for share-card planning
- share-card: consolidate Snapdom-based share-card design and execution artifacts
- share-card: update spec and tracker for local share card rollout
- release: record release process path migration
- retrieval: add retrieval pipeline optimization SDD, plan, and tracker
- share-card: close out B-124 architecture and spec authority

### Tests
- memory: add error recovery test for preparation guard
- pagelet: add B-108 dogfood follow-up coverage
- pagelet: add B-118 smoke runner and validation checklist
- pagelet: add Deep Discover runtime regression coverage
- operations-agent: add handoff and operations service tests

## [2.8.4](https://github.com/edonyzpc/personal-assistant/compare/2.8.3...2.8.4) (2026-06-28)

### Fix
- memory: avoid stats reads during preparation
- vss: suppress unused sqlite OPFS VFS warnings
- memory: guard active preparation reuse

### Docs
- agents: add review follow-up skill

## [2.8.3](https://github.com/edonyzpc/personal-assistant/compare/2.8.2...2.8.3) (2026-06-28)

### Features
- featured-image: upgrade generation to Wan 2.7
- vss: add startup event replay gate and observation-based dirty tracking

### Fix
- featured-image: harden Wan 2.7 generation flow
- vss: preserve vault event verification

### Docs
- featured-image: add Wan 2.7 upgrade spec
- vss: update architecture docs for observation-based dirty tracking

### Tests
- vss: add coverage for startup replay gate and observation logic

## [2.8.2](https://github.com/edonyzpc/personal-assistant/compare/2.8.1...2.8.2) (2026-06-23)

### Features
- memory: add guarded manual Memory actions and token compatibility

### Fix
- pagelet: suppress empty prepared findings and show cache diagnostics
- PR review findings — dead code removal, semantics restore, test coverage

### Improvements
- settings: route memory controls through shared action guard

### Docs
- add v2.8.1 feedback fix plan

### Tests
- add regression coverage for memory actions and prepared-findings flow

## [2.8.1](https://github.com/edonyzpc/personal-assistant/compare/2.8.0...2.8.1) (2026-06-21)

### Fix
- pagelet: stabilize discovery and chat rendering

### Docs
- archive superseded planning records
- readme: add platform demo videos

## [2.8.0](https://github.com/edonyzpc/personal-assistant/compare/2.7.3...2.8.0) (2026-06-21)

### Features
- settings: add legal about links

### Improvements
- license: migrate client source to AGPL
- release: publish legal release assets

### Docs
- agents: update PA planning workflows

### License
- Starting with version 2.8.0, the client source is licensed under AGPL-3.0-only.
- Historical releases are not relicensed retroactively.
- This release introduces no account system, license key, checkout flow, feature lock, hosted commercial service, or paid entitlement check.

## [2.7.3](https://github.com/edonyzpc/personal-assistant/compare/2.7.2...2.7.3) (2026-06-20)

### Fix
- address warning scan issues and update related tests

## [2.7.2](https://github.com/edonyzpc/personal-assistant/compare/2.7.1...2.7.2) (2026-06-20)

### Fix
- pagelet: improve mobile pet panel and bubble accessibility
- chat: recheck status bar clearance after initial layout

### Docs
- skills: add obsidian iOS real-device smoke workflow

## [2.7.1](https://github.com/edonyzpc/personal-assistant/compare/2.7.0...2.7.1) (2026-06-20)

### Fix
- pagelet: restore detail payload from in-memory sessions
- memory: split profile sentences without lookbehind regex

## [2.7.0](https://github.com/edonyzpc/personal-assistant/compare/2.1.2...2.7.0) (2026-06-19)

### Features
- vss: migrate to @sqlite.org/sqlite-wasm (SPEC-A6)
- skill: add obsidian-templater built-in skill (SPEC-B3)
- pa-agent: add context projection and budget-aware prompt building
- vss: add heading-aware chunking and temporal hybrid search
- memory-extraction: add scheduled user profile and vault insight pipeline
- memory-extraction: settings toggle, i18n, scheduler lifecycle, IDB timeout
- context: async TypeC analysis, projection optimizations, and context hygiene diagnostics
- write-action: extend types and PolicyEngine for append action family (C1-P1)
- write-action: implement stale re-read mode B with SHA-256 content hash (C1-P2)
- write-action: implement append-to-current-note action family (C1-P3)
- write-action: append preview layout and prompt injection tests (C1-P4)
- pa-agent: wire Operations Agent mode into runtime (C1-P5)
- ai-insight: activate AI insight capabilities (SPEC-E1~E6, v2.5)
- memory: enable vault insights context controls
- vss: add exact chunk lookup by path
- ai-insight: bidirectional 1-hop expansion and AI Insights viewer

### Fix
- pagelet: smoke-driven fixes and graduation smoke record
- write-action: review-driven fixes for preview modal, crypto, and confinement
- pa-agent: hydrate link expansion with exact chunks
- pagelet: clarify discover empty states
- write-action: tighten append preview safeguards
- pa-agent: gate operations agent runtime
- vss: rebuild stale schema memory indexes
- vss: allow inline blob wasm urls for sqlite init
- pagelet: resolve discovery connections from related note aliases
- review: mobile guard for Type C refresh and ARIA for append preview
- pagelet: rewrite discovery alias matching with CJK support and scoring
- ai-insights: expose insights viewer for release
- settings: replace vanilla-picker graph color control with Obsidian native color picker

### Improvements
- pagelet: relocate v1 UI primitives to src/pagelet/ui/ (SPEC-B4)
- pagelet: extract 4 modules from Orchestrator (SPEC-B5)
- fix+refactor: bug fixes, clone-utils extraction, and dead code cleanup
- cleanup: remove apiToken v1.x migration code (SPEC-A7)
- repo: trim stray whitespace
- vss: split VSS into dedicated modules
- ai-services: introduce hosts and split PA runtime modules
- chat: extract host adapters and persistence helpers
- plugin: add host adapters for memory, pagelet, and stats

### Docs
- add v2.3 implementation plan and review test coverage
- draft and review Operations Agent mode SDD
- v2.4 AI insight foundation SDD with context+memory architecture
- update v2.4/v2.5 spec status and VSS design docs
- ai-insight: align activation status
- pagelet: record runtime smoke fixes and closeout state
- smoke: record post-commit redeploy check
- roadmap: align SPEC tracker and roadmap for v2.7 merge release
- refactor: add architecture refactoring plan and Codex-driven SDD
- track architecture refactor progress and phase decisions
- release: record v2.7 smoke status
- release: close v2.7 verification gates
- release: add English and Chinese v2.7 user guides, best practices, and release-video script

### Tests
- add coverage for budget, compactor, hygiene, Type A/C, scheduler, and chunker
- release: ignore pure barrels in coverage gate

## [Unreleased]

## [2.3.0-beta.1](https://github.com/edonyzpc/personal-assistant/compare/2.2.0-beta.2...2.3.0-beta.1) (2026-06-16)

### Features
- vss: migrate from `@sqliteai/sqlite-wasm` to official `@sqlite.org/sqlite-wasm` (SPEC-A6). Remove 3 proprietary SQL functions (`vector_init`, `vector_as_f32`, `vector_full_scan`) and implement JS brute-force cosine/L2 search with hot vector cache using min-heap top-k.
- skill: add `obsidian-templater` built-in skill with Templater modules API reference (SPEC-B3). 9 bundled skills total.

### Improvements
- pagelet: relocate v1 UI primitives from `src/ui/pagelet/` to `src/pagelet/ui/` (SPEC-B4). Pure move with no logic changes — mascot and suggestion-card renderers now live inside the v2 Pagelet tree.
- pagelet: extract 4 modules from Orchestrator — `PageletHost`, `BubbleCoordinator`, `BackgroundPreparationCoordinator`, `PeriodicSummaryFlow` (SPEC-B5). Orchestrator reduced from 1132 to 792 lines.

### Fix
- pagelet: create Chat leaf when Research button clicked without Chat view open.
- pagelet: raise tooltip z-index above fixed panel overlay.
- vss: remove unused `distanceById` variable in search().

### Tests
- 12 data safety tests for SQLite migration: embedding round-trip, cache consistency, search correctness, profile signature compatibility.
- 35 unit tests for `AnalysisSessionManager` and `ReviewNoteSaveFlow`.
- 19 brute-force search tests covering cosine/L2 distance, min-heap correctness, and edge cases.

### Notes
- **BRAT-only beta**: only `manifest-beta.json` advances to `2.3.0-beta.1`; `manifest.json` stays at `2.1.2`.

## [2.2.0-beta.2](https://github.com/edonyzpc/personal-assistant/compare/2.2.0-beta.1...2.2.0-beta.2) (2026-06-16)

### Features
- pagelet: draft review save flow — accepted suggestions can be saved as a review note via the Pagelet panel without going through the full Write Action preview.
- pagelet: close bubble on outside click and update touch handling for mobile compatibility.
- pagelet: add onboarding guide and localized scope labels for first-time users.
- skill: add `obsidian-dataview` built-in skill with DataviewJS reference documentation.

### Fix
- pagelet: harden draft save lifecycle — abort in-flight saves on view close, forward `AbortSignal` to the orchestrator, and suppress the error notice when a save is intentionally aborted.
- pagelet: address review findings in SVG double-cleanup, timer scope, and preload engine visibility (C-2/H-1/H-3).
- pa-agent: reject malformed write-action capabilities at runtime registration instead of failing silently at invoke time.
- plugin: gate Featured Images command behind DashScope endpoint check so the command is hidden when Qwen is not the active provider.
- chat: clear view resources on restart and close to prevent stale state leaks.
- build: upgrade esbuild, remove unused imports, and suppress Jest worker warning.

### Improvements
- pagelet: wire the ribbon into a usable current-note review MVP. Clicking Pagelet on an active Markdown note now reads the note, runs the review model, freezes a non-colliding target path, shows the Write Action Framework preview, and writes the confirmed review note.
- pagelet: freeze previewed write targets through execute, allow the reviews folder to be created only after confirmation, and let same-day reviews use collision suffixes instead of failing at Gate 1.
- pagelet: apply `outputLanguage` to the prompt, count rate-limit slots per real model invoke, surface all-invalid `source_id` output as retry/error instead of empty success, and add `zod` as a direct runtime dependency.
- pagelet: split Orchestrator into focused modules — extract `AnalysisSessionManager` and `ReviewNoteSaveFlow` for better separation of concerns.
- pagelet: extract `dom-utils` module and simplify PanelView and BubbleView DOM handling.
- pagelet/ui: add scoped baseline styles for Pagelet settings and suggestion cards, and keep mascot status announcements in the dedicated live region.
- framework(write-action): Gate 1 now has an intrinsic top-level dotfolder denylist (`.obsidian / .git / .trash / .obsidian.bak`, NFC + case-fold) at both construction time (`validateAllowedRoots` throws `ConfinementConfigError`) and candidate-write time (`forbidden_dotfolder` reject reason). The settings-layer guard introduced in `2.2.0-beta.1` remains the first line; the framework layer is now a true defense-in-depth second line that holds even if a future capability provider bypasses the settings scrub. Closes #358.
- framework(write-action): Gate 1 also mirrors the settings-layer Cf-category invisible-char check (ZWSP/ZWNJ/ZWJ, WJ, BOM, LRM/RLM, bidi-isolates → `invisible_chars`) and the per-segment trailing dot/space check (NTFS silent-strip bypass → `trailing_dot_or_space`). Both run at construction time via `validateAllowedRoots` and at candidate-write time in the sync validator, in lock-step with the dotfolder denylist. NFKC fullwidth lookalikes remain an accepted residual risk in both layers (see SDD §2.2). Closes #360.
- refactor: remove deprecated `RequiredCapabilityClassification` type alias (SPEC-A3 H-1).
- refactor: gate Featured Images commands behind Qwen provider check via `checkCallback` (SPEC-A2).

### Notes
- **BRAT-only beta**: only `manifest-beta.json` advances to `2.2.0-beta.2`; `manifest.json` stays at `2.1.2`. Community-plugin users on `2.1.2` are unaffected.

## [2.2.0-beta.1](https://github.com/edonyzpc/personal-assistant/compare/2.1.2...2.2.0-beta.1) (2026-06-03)

### Beta Features
- **Pagelet (Review Assistant) v1 — beta foundations**: a quiet reviewer for your notes. Ships mascot/settings foundations, structured review schemas, per-segment source binding, cost ceiling, rate limiting, configurable per-vault folder, prefers-reduced-motion support, and EN + ZH UI.
- **Write Action Framework v1**: PA-level infrastructure providing the 4-gate write path (target-confinement → preview-confirmation → stale-reread → execute) plus auto-rollback for `create-file` actions. First caller is Pagelet's `pagelet.write_review_output` capability.

### Improvements
- settings(pagelet): `reviewsFolder` now rejects 10 forbidden shapes (empty, too-long >4 KB, absolute path, drive letter, parent-traversal, `.obsidian/`, other system dotfolders `.git`/`.trash`/`.obsidian.bak`, control chars incl. DEL, Cf-category invisible chars, trailing dot/space). Backslash inputs are normalized to forward slashes before segmentation so Windows-style traversal collapses to the existing checks. APFS/NTFS case-fold + NFC are applied to top-level segment guards so `.Obsidian/...` and visually-equivalent Unicode no longer slip through. Fail-closed to the `.pagelet/` default with an inline error.
- settings(pagelet): when a previously-saved `reviewsFolder` value fails the new validator on plugin load, surface a one-time `Notice` so users learn their value was reset (per-vault flag in `localStorage`; never re-fires for the same vault after acknowledgement).
- pagelet/release: keep `manifest.json` at the last stable (2.1.2); only `manifest-beta.json` advances to `2.2.0-beta.1`. BRAT testers see the beta; community-channel updaters keep stable until graduation.
- pagelet: pricing-table accepts canonical provider IDs (`qwen` → `dashscope`/`bailian` aliases) — closes a potential $0/token bypass.
- pagelet: `vault.on("create")` listener now consults `isRecentSelfWrite` to prevent self-write reentrancy via the create event.
- pagelet: mascot CSS tokens + animation keyframes landed; visible in production.
- pagelet: debounce coalescer survives sync-throw runners (regression-tested).
- pagelet: mascot setState/destroy lifecycle gated; replaceChildren falls back on iOS 13.

### Tests
- 4 new automated test suites for Pagelet E2E flow (happy path, self-write no-loop, cancel/abort, prompt-injection rejection).
- 1 new manual smoke checklist (`docs/development/validation/pagelet-smoke-checklist.md`) for real-Obsidian verification with explicit release-gate severity tiers.

### Notes
- Pagelet is **beta** — feedback via GitHub Issues. Enabled by default for beta users; toggle off via `settings.pagelet.enabled` if you'd rather opt out.
- **BRAT-only beta**: only `manifest-beta.json` advances to `2.2.0-beta.1`; `manifest.json` stays at `2.1.2`. Community-plugin users on `2.1.2` are unaffected and will not auto-update into this beta until the version graduates.

## [2.1.2](https://github.com/edonyzpc/personal-assistant/compare/2.1.1...2.1.2) (2026-05-31)

### Fix
- scanner: remove CSS lint scanner triggers

## [2.1.1](https://github.com/edonyzpc/personal-assistant/compare/2.1.0...2.1.1) (2026-05-31)

### Fix
- scanner: block dynamic script element creation in bundle audit

### Improvements
- dependencies: pin React to 18.3.1 type-compatible versions

## [2.1.0](https://github.com/edonyzpc/personal-assistant/compare/2.0.0...2.1.0) (2026-05-31)

### Features
- chat-view: mobile drawer polish — unified background, tab bar auto-hide with handle toggle
- vss: FTS5 hybrid retrieval with RRF fusion
- vss: add ftsQueryOverride option to searchHybrid
- pa-agent: add LLM query rewriter for FTS keyword extraction
- pa-agent: integrate LLM reranker for memory search candidates
- security: migrate API key storage to Obsidian SecretStorage (OS Keychain)
- security: migrate API key to Obsidian SecretStorage (Keychain)
- chat: persist chat history to IndexedDB per Phase 3.5 SDD
- settings: Phase 3 IA reorder + Provider UX (preset chooser, fresh-install handling)
- wasm: defer SQLite WASM decode to first use (lazy binary loader)
- settings: Phase 4 P1 UX — debounced save, Memory sub-toggle, Statistics counters, copy polish
- chat: add timeline role identicons
- chat: render session-scoped role identicons
- chat: add deterministic role identicons
- chat: move message actions to inline toolbar

### Fix
- pa-agent: harden canonical runtime tool loop
- chat-tools: yield during vault tag scans
- pa-agent: resolve streaming tool call argument loss via id/index key mismatch
- settings: Phase 2 P0 data integrity — safeParseInt, keychain clear, metadata init, deep-merge load
- chat: address concurrency, atomicity, and lifecycle review findings
- address confirmed review findings
- use valid vault scoped secret ids
- vss: avoid foreground OPFS marker recovery
- settings: improve API token keychain handling
- chat-history: prevent history modal overflow
- keychain: suppress failed legacy token decrypt logs
- chat: improve role identicon sizing and motion
- chat: smooth streaming markdown rendering
- chat: stabilize mobile keyboard composer layout
- core: harden provider and secret edge cases
- ui: clean up chat and view lifecycle leaks
- vss: avoid ready-state rebuild races
- release: require tagged release baseline
- chat: stabilize thinking status toggle

### Improvements
- docs: prune superseded PA Agent and Chat UI docs
- pa-agent: retire legacy skill routing helpers
- vss: cache sqlite wasm blob url
- build: remove 9 ghost dependencies, move fflate to dependencies, unify es2020 target
- ai-utils: remove dead methods and fix cleanMarkdownContent code block handling
- pa-agent: filter low-score memory search candidates
- obsidian-internals: replace as-any internal API accesses with typed runtime guards
- chat-view: extract 3518-line God Object into src/chat/ modules
- vss: extract rrf and fts-query-builder into standalone modules
- settings: decompose display() into section methods with sub-containers (Phase 1)
- chat-tools: extract types, constants, execution helpers (1/3)
- chat-tools: extract registry, guards, factories (2/3)
- chat-tools: replace monolith with barrel re-export (3/3)
- capability: unify score functions + add CJK keyword tables (Phase A+B)
- capability: replace 2-boolean state machine with 4-phase union (Phase C)
- capability: drop classification.metadata + deprecate transitional types (Phase D)
- chat-tools: tighten module boundaries to match SDD §3
- settings: close Phase 1 — Picker hide() teardown + invariant tests
- capability: apply subagent review fixes per SDD spec + user direction
- Merge branch 'worktree-capability-refactor' — RequiredCapability policy refactor (SDD Phase 3.6)
- statistics: incremental calcSnapshot with file-count cache (SDD §3)
- Merge branch 'worktree-calc-snapshot-incr' — incremental calcSnapshot (SDD Phase 3.2)
- Merge branch 'worktree-chat-history-persist' — chat history persistence (SDD Phase 3.5)
- Merge branch 'worktree-settings-ui-review' — Settings UI review (SDD Phases 1–4 + 6 partial)
- ai-utils: silence no-control-regex for code-block placeholder
- plugin-manifest: drop unused PluginManifest type import
- review confirmed fixes
- ui: constrain settings and history layouts
- add chat timeline role identicons
- styles: regenerate chat stylesheet
- codex: add commit helper wrapper
- codex: remove commit helper wrapper

### Docs
- pa-agent: finalize plan amendments and add completion audit
- pa-agent: update canonical runtime architecture notes
- rag: add hybrid retrieval plan for FTS5 + RRF fusion
- rag: update Phase 3 plan with parallel rewrite + reranker design
- rag: sync plan with actual implementation — Phase 3 done, fix file layout & timeouts
- settings-ui: add review report and refactor SDD
- v2-review: add fix plan and 5 Phase-3 SDD documents
- sdd: fix two stale snippets the final review surfaced
- sdd: amend wasm-lazy-load spec per implementation review
- add pa-agent LangChain architecture diagram (PNG + SVG)
- review: sync v2 stabilization status
- sdd: mark implemented designs as historical
- v2: reconcile release gate status
- chat: update role identicon design notes

### Tests
- settings: Phase 6 partial — pin radix-10 + malformed-array passthrough contracts
- chat: cover role identicon behavior

## [2.0.0](https://github.com/edonyzpc/personal-assistant/compare/1.11.0...2.0.0) (2026-05-25)

> Breaking release. The PA Agent canonical runtime is now the only chat path; Ollama support and the `paAgentAnswerStreamEnabled` toggle have been removed. Vault and chat behavior continue unchanged for OpenAI and Qwen/DashScope users.

### BREAKING CHANGES
- Ollama and Qwen-self-hosted (non-DashScope) providers are no longer supported. Only OpenAI and Qwen on DashScope-compatible endpoints work; existing Ollama configurations will fail validation.
- `paAgentAnswerStreamEnabled` setting was removed. The PA Agent answer-stream runtime is always on; legacy chat planning loop has been deleted.
- `ChatAgentRuntime` was renamed to `PaAgentRuntime`; `src/ai-services/chat-agent.ts` was renamed to `src/ai-services/pa-agent-runtime.ts`. Downstream code importing these symbols must update.

### Features
- pa-agent: WebSearch queries may be sent to DashScope WebSearch MCP — see Settings → AI Assistant for the disclosure.
- pa-agent: ship 7 bundled skills (json-canvas, obsidian-bases, obsidian-markdown, pa-callout-cleanup, pa-frontmatter-audit, pa-plugin-config-review, pa-vault-link-health).

### Refactor
- pa-agent: collapse god class — chat-agent.ts (4860 lines) → pa-agent-runtime.ts (~1640 lines); remove `streamPaAgentAnswerTurn` intermediate path, legacy chat planning loop, `answer-stream-state.ts`, `RegisteredNativeToolCallSignalTracker`, and `PromptBuilder` class.
- pa-agent: drop user-prompt regex repair in pa-agent-host-tools; require structured tool inputs from the model.
- agent-utils: extract shared `getErrorType` helper.
- esbuild: add `node:*` builtins to `external` (mobile WebView compatibility).
- scripts: add `npm run audit:bundle` as an observation tool — bundle size is recorded in release notes but does **not** gate releases.

### Tests
- Remove ~5,000 lines of legacy chat / Ollama / answer-stream integration tests now superseded by the PA Agent canonical runtime.

## [1.11.0](https://github.com/edonyzpc/personal-assistant/compare/1.10.0...1.11.0) (2026-05-20)

### Features
- vss: keep local index state out of vault
- memory: keep VSS state resilient in app storage

### Fix
- statistics: deduplicate equivalent legacy history

### Docs
- statistics: clarify duplicate migration metadata
- vss: document local state storage
- memory: clarify VSS local state storage
- statistics: document local history storage

## [1.10.0](https://github.com/edonyzpc/personal-assistant/compare/1.9.3...1.10.0) (2026-05-20)

### Features
- statistics: store history locally with optional sync

### Fix
- harden theme zip extraction

### Docs
- statistics: document v3 storage plan

### Tests
- statistics: cover local history and sync

## [1.9.3](https://github.com/edonyzpc/personal-assistant/compare/1.9.2...1.9.3) (2026-05-18)

### Fix
- memory: respect vault config dir for local state
- ai: avoid unsafe fetch and object stringification

### Improvements
- release: attest supported plugin assets

### Docs
- scan: document network disclosure and remediation
- scan: record remediation completion status

## [1.9.2](https://github.com/edonyzpc/personal-assistant/compare/1.9.1...1.9.2) (2026-05-17)

### Features
- chat: brighten loader color cycle
- chat: add read-only Obsidian operations context

### Fix
- memory: polish diagnostic status notice
- chat: stabilize Mermaid previews

### Docs
- obsidian: add external AI assistant comparison notes
- obsidian: add operations agent spec
- obsidian: record operations spec closeout

## [1.9.1](https://github.com/edonyzpc/personal-assistant/compare/1.9.0...1.9.1) (2026-05-17)

### Fix
- chat: allow documented DashScope tool models

## [1.9.0](https://github.com/edonyzpc/personal-assistant/compare/1.8.0...1.9.0) (2026-05-17)

### Features
- chat: implement Ralpha native agent runtime
- chat-ui: render agent context timeline

### Fix
- vss: harden sqlite shutdown and locked recovery
- update vulnerable dependency lockfile
- chat: improve mobile chat viewport behavior
- stabilize iOS chat keyboard layout
- memory: verify note changes before refreshing memory
- chat: open memory references in tabs

### Improvements
- add iCloud deploy target
- Merge branch 'codex/ralpha-native-loop-refactor'

### Docs
- vss: document sqlite locked recovery
- chat: add native agent loop refactor plan
- chat: promote ralpha loop plan
- chat-agent: add ralpha spec tracker
- memory: document verify queue maintenance
- chat: record Ralpha native loop closeout

### Tests
- vss: cover sqlite shutdown recovery

## [1.8.0](https://github.com/edonyzpc/personal-assistant/compare/1.7.0...1.8.0) (2026-05-13)

### Features
- chat-ui: redesign chat panel controls
- chat-ui: polish memory-aware chat surfaces
- chat-ui: add waiting loaders
- chat: add Qwen thinking and web search options

### Fix
- plugin: register views before layout-ready work
- chat-ui: refresh memory chip after background updates
- chat-ui: align composer menu popovers
- chat-ui: polish composer controls and menus
- chat-ui: keep message actions visible on mobile
- chat-ui: use icon-only retry action
- chat-ui: stabilize streaming message completion
- dependencies: update audit lockfile

### Docs
- add reusable refactor workflow
- chat-ui: add redesign plan and tracker
- chat-ui: add redesign spec
- chat-ui: close phase c tracker
- chat-ui: record phase d validation
- memory: document chat chip status source
- chat-ui: update memory status menu copy
- chat-ui: align redesign docs with composer layout

## [1.7.0](https://github.com/edonyzpc/personal-assistant/compare/1.6.6...1.7.0) (2026-05-10)

### Features
- chat-agent: skip memory for task-control prompts
- chat-agent: expose turn plan boundary
- chat-agent: harden tool registry policy
- chat-agent: gate native tool planning
- chat-agent: add gated native planning loop
- chat-agent: harden native rollout diagnostics
- chat-agent: add native smoke gate
- chat-agent: enable qwen native planning by default

### Fix
- chat-view: ignore stale turn callbacks

### Improvements
- Merge branch 'codex/chat-agent-next-refactor-plan'

### Docs
- chat-agent: consolidate next refactor plan
- assistant: track vault-native refactor plan
- assistant: close phase 2 tracker
- assistant: close phase 3 tracker
- assistant: track phase 4 native gate
- assistant: close phase 4 native loop
- assistant: close phase 6 write handoff
- assistant: mark tracker coverage complete
- todo: track write action review milestone

## [1.6.6](https://github.com/edonyzpc/personal-assistant/compare/1.6.5...1.6.6) (2026-05-10)

### Features
- chat: add agentic memory retrieval
- chat-agent: add readonly tool registry
- chat-agent: add current note context tool
- chat-agent: presearch memory before planning
- chat-agent: add readonly vault navigation tools

### Fix
- chat-agent: harden planner memory handling
- chat-ui: improve thinking status scrolling
- memory: show status through icon state
- chat-agent: harden current note context handling
- chat-agent: harden readonly tool planning
- plugin: disconnect hover popover observer

### Improvements
- release: automate release workflow

### Docs
- release: document release process
- agents: document project workflow
- todo: track follow-up cleanup tasks
- chat-agent: add architecture design
- chat-agent: update phase 1 tracker and follow-ups
- chat-agent: sync tracker with thinking UI state
- chat-agent: plan phase 2 readonly tools
- chat-agent: track phase 2a progress
- chat-agent: sync phase 2c verification
- chat-agent: sync phase 2 smoke status
- document Obsidian CLI smoke workflow
- chat-agent: mark phase 2 readonly tools complete
- chat-agent: close completed follow-ups

## [1.6.5](https://github.com/edonyzpc/personal-assistant/compare/1.6.4...1.6.5) (2026-05-09)

### Features
- vss: reconcile durable index changes
- memory: maintain approved memory in background

### Docs
- memory: document rebuild batching and progress
- memory: document background maintenance

## [1.6.4](https://github.com/edonyzpc/personal-assistant/compare/1.6.3...1.6.4) (2026-05-02)

### Improvements
- vss: batch rebuild embeddings and report progress

## [1.6.3](https://github.com/edonyzpc/personal-assistant/compare/1.6.2...1.6.3) (2026-05-02)

### Fix
- vss: isolate OPFS storage per vault

## [1.6.2](https://github.com/edonyzpc/personal-assistant/compare/1.6.1...1.6.2) (2026-05-02)

### Fix
- vss: inline SQLite worker and WASM assets so installed plugins can rebuild memory without extra files

## [1.6.1](https://github.com/edonyzpc/personal-assistant/compare/1.6.0...1.6.1) (2026-05-02)

### Features
- vss: replace startup-loaded MemoryVectorStore with manual local SQLite/WASM indexing backed by OPFS when available
- memory: add pre-chat Memory approval flow with answer-now fallback and hidden advanced controls

### Fix
- plugin-switch: apply plugin toggle changes reliably
- commands: align record command descriptions
- vss: stabilize vector cache lifecycle
- vss: remove stale indexed files during manual refresh and invalidate indexes when the embedding profile changes
- vss: make exact vector scan ordering deterministic for equal-distance results and show high-chunk performance notices
- ai: harden summary and featured image commands
- statistics: isolate segmented tab styles
- record: handle root vault note creation
- local-graph: tolerate missing graph config
- callout: harden callout manager fallback
- memory: avoid success notices when a manual memory refresh aborts
- chat: strip trailing memory reference blocks from chat history more robustly
- vss: avoid noisy SQLite fallback logging
- vss: isolate local indexing per vault

### Improvements
- vss: package SQLite worker and WASM assets for release/deploy

### Docs
- vss: document SQLite/WASM architecture, implementation plan, development tracker, and dependency license review note
- vss: note that Android physical-device validation is still pending
- memory: document note memory product flow

### Tests
- vss: cover SQLite/OPFS unavailable fallback behavior and embedding model migration protection
- memory: cover readiness decisions, product copy, and skip-memory chat behavior

## [1.6.0](https://github.com/edonyzpc/personal-assistant/compare/1.5.9...1.6.0) (2026-05-01)
### Features
- statistics: store statistics as daily device shards with legacy migration to reduce multi-device sync conflicts
- statistics: redesign `Show statistics` into Overview, Daily, Growth, and Composition dashboard views
- statistics: add mobile-friendly chart layouts and `30d`/`90d`/`All` chart ranges

### Fix
- preview: refresh record previews safely when related files change
- theme: harden theme update command handling

### Improvements
- statistics: cache dashboard aggregation to avoid repeated shard reads
- statistics: debounce shard writes and flush pending statistics at view/lifecycle boundaries
- statistics: reuse the latest snapshot on startup and cancel background snapshot scans during unload

## [1.5.9](https://github.com/edonyzpc/personal-assistant/compare/1.5.8...1.5.9) (2026-05-01)
### Fix
- plugin-updater: harden plugin update reloads
- ai networking: support mobile-safe transport and preserve network failures as non-OK responses
- deps: sync LangChain community lockfile after dependency upgrades

### Improvements
- deps: upgrade Obsidian and LangChain dependencies

### Docs
- add mobile network optimization plan

### Tests
- cover mobile network transport behavior

## [1.5.8](https://github.com/edonyzpc/personal-assistant/compare/1.5.7...1.5.8) (2026-04-19)
### Fix
- release: use explicit Node globals in release scripts
- typescript: modernize module resolution and patch `obsidian-callout-manager` typings
- dependencies: resolve Dependabot security alerts

### Improvements
- build: migrate package management from Yarn to npm
- lint: adopt the flat recommended ESLint config
- deps: upgrade LangChain dependencies
- release: restore release commit hooks
- automation: add workflow to close inactive issues

### Docs
- development: require Node 22+ for local development

## [1.5.7](https://github.com/edonyzpc/personal-assistant/compare/1.5.6...1.5.7) 
### Improvements
- tailwind: namespace utility classes with `pa-` prefix and disable preflight reset
- css: scope progress/chat/callout selectors to plugin containers to reduce style leakage

## [1.5.6](https://github.com/edonyzpc/personal-assistant/compare/1.5.6-beta...1.5.6) (2026-02-05)
### Features
- vss: redesign embedding refresh with hashed cache
- migrate record/stat views from Svelte to React

### Fix
- vss: retain large files in dirty queue
- vss: honor maxDelay during continuous edits
- vss: guard cache removal and improve error logging
- vss: honor exclude paths and rate gap guard
- vss: clear dirty entry after inspection
- vss: harden rate limiting guard
- vss: handle delete by filtering memory vectors
- theme: handle non-semver theme versions

### Improvements
- vss: reduce dirty journal writes during flush
- vss: drop unused cache helpers
- ai: restyle notices and featured image progress
- ai-service: extract notice progress helpers
- ai-services: remove redundant hash check
- ai-utils: simplify hash update check
- statistics: type chart data and options
- tailwind: narrow content paths and regenerate css
- build: align tailwind entry with obsidian css workflow
- remove AI auto robot command and UI
- add test cmdline and remove useless import

### Docs
- add agents guide and update dev workflow
- update tailwind build instructions
- update vss embedding refresh doc
- clarify ai-utils hash fallback comment
- raise vss startup limit to 1000 files in docs
- update AGENTS.md for removed floating function

## [1.5.4](https://github.com/edonyzpc/personal-assistant/compare/1.5.3...1.5.4) (2025-07-07)
### Fix
- LLM model setting not work issue

## [1.5.2,1.5.3](https://github.com/edonyzpc/personal-assistant/compare/1.5.0...1.5.3) (2025-06-30)
### Improvements
- refact ai module for better performance
- improve ai functions for display and interactivity
- fix github release action failed issue

## [1.5.0,1.5.1](https://github.com/edonyzpc/personal-assistant/compare/1.4.9...1.5.0) (2025-06-07)
### Features
- LLM chat assistant powered by an intelligent RAG knowledge base, designed to improve the efficiency of users in learning and work, providing comprehensive reading, searching and writing.

## [1.4.9](https://github.com/edonyzpc/personal-assistant/compare/1.4.8...1.4.9) (2025-02-16)
### Improvement
- change AI Helper as AI Summary
- summary the content into the frontmatter property

## [1.4.8](https://github.com/edonyzpc/personal-assistant/compare/1.4.7...1.4.8) (2025-01-10)
### Fix
- fix AI Helper notification element display issue

## [1.4.7](https://github.com/edonyzpc/personal-assistant/compare/1.4.6...1.4.7) (2024-12-31)
### Fix
- fix AI notification element display issue

## [1.4.6](https://github.com/edonyzpc/personal-assistant/compare/1.4.5...1.4.6) (2024-12-19)
### Fix
- fix element display :bug: in new Obsidian v1.8.0 when updating plugins

## [1.4.5](https://github.com/edonyzpc/personal-assistant/compare/1.4.4...1.4.5) (2024-12-12)
### Improve
- upgrade dependencies and its related configurations

## [1.4.4](https://github.com/edonyzpc/personal-assistant/compare/1.4.3...1.4.4) (2024-12-05)
### Feature
- support batch plugin management

## [1.4.3](https://github.com/edonyzpc/personal-assistant/compare/1.4.2...1.4.3) (2024-12-04)
### Improve
- add more details of AI running when generating featured images

## [1.4.2](https://github.com/edonyzpc/personal-assistant/compare/1.4.1...1.4.2) (2024-12-02)
### Features
- AI helps to generating feature images according to the content of current note

## [1.4.1](https://github.com/edonyzpc/personal-assistant/compare/1.4.0...1.4.1) (2024-09-30)
### Features
- AI Robot helps to auto-tagging the note

## [1.4.0](https://github.com/edonyzpc/personal-assistant/compare/1.3.9...1.4.0) (2024-09-25)
### Fix
- AI helper summary content position issue

## [1.3.9](https://github.com/edonyzpc/personal-assistant/compare/1.3.8...1.3.9) (2024-09-21)
### Fix
- local graph command css position issue
- statiscs preview svelte component display issue

### Improve
- activating view logic
- upgrade dependencies

## [1.3.8](https://github.com/edonyzpc/personal-assistant/compare/1.3.7...1.3.8) (2024-09-15)
### Features
- support AI helper, which is powered by Qwen, to manage Obsidian notes

## [1.3.7](https://github.com/edonyzpc/personal-assistant/compare/1.3.6...1.3.7) (2024-09-13)
### Improve
- add manual document for user

## [1.3.6](https://github.com/edonyzpc/personal-assistant/compare/1.3.5...1.3.6) (2024-05-12)
### Features
- new icon for statistics preview tab
- support statistics rendering animation

### Fix
- setting tab UI display issue
- empty statistcs record file will cause the endless loop

## [1.3.4, 1.3.5](https://github.com/edonyzpc/personal-assistant/compare/1.3.3...1.3.5) (2024-03-25)
### Fix
- fix: heading count display error
- fix: refresh data when rendering the statistics UI

## [1.3.3](https://github.com/edonyzpc/personal-assistant/compare/1.3.2...1.3.3) (2024-03-21)
### Feature
- show vault statistics data in chart view

## [1.3.2](https://github.com/edonyzpc/personal-assistant/compare/1.3.1...1.3.2) (2023-11-16)
### Improve
- list callout command support inserting in current cursor
- release cmdline

### Fix
- svelte lint checking issue

## [1.3.1](https://github.com/edonyzpc/personal-assistant/compare/1.3.0...1.3.1) (2023-08-11)
### Improve
- support block reference of internal link preview with callout
- support review card jumping to the original note file

## [1.3.0](https://github.com/edonyzpc/personal-assistant/compare/1.2.9...1.3.0) (2023-08-05)
### Fix
- `preview record` command cannot preview image
- `preview record` command cannot click the link

### Improvement
- code style

## [1.2.9](https://github.com/edonyzpc/personal-assistant/compare/1.2.8...1.2.9) (2023-08-04)
### Feature
- `preview record` command supports mobile
- `update metadata` command supports excluding path configuration
- `preview record` command supports refresh when the related file content is changed

### Fix
- fix view resizing issue of `hover memos` and `local graph` commands
- fix excluding path configuration empty string issue

## [1.2.8](https://github.com/edonyzpc/personal-assistant/compare/1.2.7...1.2.8) (2023-07-21)
### Improve
- refact manifest module for improving updating plugins/themes performance
- optimize cache mechanism

## [1.2.7](https://github.com/edonyzpc/personal-assistant/compare/1.2.6...1.2.7) (2023-07-05)
### Fix
- theme updater support download zip file of release to update

## [1.2.6](https://github.com/edonyzpc/personal-assistant/compare/1.2.5...1.2.6) (2023-06-30)
### Fix
- view no update after preview-record setting updated

## [1.2.5](https://github.com/edonyzpc/personal-assistant/compare/1.2.4...1.2.5) (2023-06-30)
### Fix
- default setting cause loading failure

## [1.2.4](https://github.com/edonyzpc/personal-assistant/compare/1.2.3...1.2.4) (2023-06-29)
### Feature
- preview multiple records in one view as configured

### Imporve
- plugin updating performance imprvoment

### Fix
- fix CVE-2022-25883

## [1.2.3](https://github.com/edonyzpc/personal-assistant/compare/1.2.2...1.2.3) (2023-06-23)
### Fix
- fix metadata upating conflict issues

## [1.2.2](https://github.com/edonyzpc/personal-assistant/compare/1.2.1...1.2.2) (2023-06-16)
### Feature
- list all callout css style including theme, css snippets, built-in for quick-insert callout
### Improve
- update plugin and theme without prerelease
- style support both light and dark theme
- some UX improvement

## [1.2.1](https://github.com/edonyzpc/personal-assistant/compare/1.2.0...1.2.1) (2023-06-02)
### Improve
- improve status bar to reflecting metadata updating status
- status bar click to open pluging setting tab

## [1.2.0](https://github.com/edonyzpc/personal-assistant/compare/1.1.9...1.2.0) (2023-06-02)
### Improve
- improve setting tab of auto-updating frontmatter of notes
- improve progress bar animation

## [1.1.9](https://github.com/edonyzpc/personal-assistant/compare/1.1.8...1.1.9) (2023-06-01)
### Fix
- apply css grid layout for progress bar
- fix notice UI reentrant issue
- progressing related width display issue


## [1.1.8](https://github.com/edonyzpc/personal-assistant/compare/1.1.7...1.1.8) (2023-05-31)
### Fix
- fix recording command will hide tab header issue
- remove debugging log which is not related

### Docs
- add plugin status in README

## [1.1.7](https://github.com/edonyzpc/personal-assistant/compare/1.1.6...1.1.7) (2023-05-28)
### Features
- supporting updating themes with one command

## [1.1.6](https://github.com/edonyzpc/personal-assistant/compare/1.1.5...1.1.6) (2023-05-26)
### Improve
- updating plugin performance improvement
- updating status notice UI improvement
- other coding improvement

## [1.1.5](https://github.com/edonyzpc/personal-assistant/compare/1.1.4...1.1.5) (2023-05-26)
### Features
- display plugins updating status in notice

## [1.1.4](https://github.com/edonyzpc/personal-assistant/compare/1.1.3...1.1.4) (2023-05-23)
### Features
- supporting updating plugins with one command

## [1.1.3](https://github.com/edonyzpc/personal-assistant/compare/1.1.2...1.1.3) (2023-05-10)
### Fix
- fix local graph resize display issue about with of popover view

## [1.1.1, 1.1.2](https://github.com/edonyzpc/personal-assistant/compare/1.1.0...1.1.2) (2023-05-05)
### Docs
- update README for releasing int Obsidian plugin market

### Improve
- update description for plugin market display

### Fix
- fix `window.app` using issue

## [1.1.0](https://github.com/edonyzpc/personal-assistant/compare/1.0.21...1.1.0) (2023-05-01)
### Improve
- plugin switch on/off command support searching by its name
- plugin switch on/off command UX improving

### Docs
- update the related documents

## [1.0.21](https://github.com/edonyzpc/personal-assistant/compare/1.0.20...1.0.21) (2023-04-28)
### Test
- init test framework for UT

### Improve
- update dependencies
- update github action configuration

## [1.0.20](https://github.com/edonyzpc/personal-assistant/compare/1.0.19...1.0.20) (2023-04-19)
### Fix
- fix mobile hover command view issue


## [1.0.19](https://github.com/edonyzpc/personal-assistant/compare/1.0.18...1.0.19) (2023-04-18)
### Improve
- fix review issue of obsidian plugin community

## [1.0.17, 1.0.18](https://github.com/edonyzpc/personal-assistant/compare/1.0.16...1.0.18) (2023-04-10)

### Imporve
- update old plugin-id as new one
- code style formatting and updating comments
- remove unnecessary code

## [1.0.16](https://github.com/edonyzpc/personal-assistant/compare/1.0.15...1.0.16) (2023-04-10)

### Featrues
- support graph view color configuration and auto-setting

## [1.0.13, 1.0.14, 1.0.15](https://github.com/edonyzpc/personal-assistant/compare/1.0.12...1.0.15) (2023-04-09)

### Test
- update Makefile for plugin manifest changed

### Docs
- update readme by adding video to show usage
- update manifest for plugin info

## [1.0.12](https://github.com/edonyzpc/personal-assistant/compare/1.0.11...1.0.12) (2023-04-08)

### Improve
- hover commands are supported to configure resize style in setting tab

## [1.0.11](https://github.com/edonyzpc/personal-assistant/compare/1.0.10...1.0.11) (2023-04-07)

### Features
- support multiple views auto-resize
- support hover memos auto-resize

## [1.0.10](https://github.com/edonyzpc/personal-assistant/compare/1.0.9...1.0.10) (2023-04-06)

### Features
- hover local graph support auto-resize

## [1.0.9](https://github.com/edonyzpc/personal-assistant/compare/1.0.8...1.0.9) (2023-04-05)

### Features
- add enable/disable plugins command

## [1.0.8](https://github.com/edonyzpc/personal-assistant/compare/1.0.7...1.0.8) (2023-04-04)

### Fix
- local graph view setting option missed issue
- statusbar icon position issue

## [1.0.7](https://github.com/edonyzpc/personal-assistant/compare/1.0.6...1.0.7) (2023-04-02)

### Features
- add hover local graph command

## [1.0.6](https://github.com/edonyzpc/personal-assistant/compare/1.0.5...1.0.6) (2023-03-30)

### Features
- add hover memos command

## [1.0.5](https://github.com/edonyzpc/personal-assistant/compare/1.0.4...1.0.5) (2023-03-25)

### Features
- rename the plugin as obsidian-assistant

### Docs
- update README and README-CN
- update CHANGELOG
- update DEVELOPEMENT

## [1.0.4](https://github.com/edonyzpc/personal-assistant/compare/1.0.2...1.0.4) (2023-03-21)

### Features
- create note in specified directory

## [1.0.2](https://github.com/edonyzpc/personal-assistant/compare/v0.0.1...v0.0.2) (2022-07-23)

### Featrues

- add automatically release github action ([c0f78ae](https://github.com/edonyzpc/personal-assistant/commit/c0f78ae))
- support obsidian BRAT plugin install ([228dc5d](https://github.com/edonyzpc/personal-assistant/commit/228dc5d))

## [1.0.1](https://github.com/edonyzpc/personal-assistant/commit/c0f78aeae3571eda678d6fcc8ccbbae84736c7c9) (2022-7-23)

### Features

- selecting suggested disabled plugins to trigger enable command ([72a44e5](https://github.com/edonyzpc/personal-assistant/commit/72a44e5))

### Bugfix

- callback command related issue ([a37e3f6](https://github.com/edonyzpc/personal-assistant/commit/a37e3f6))
