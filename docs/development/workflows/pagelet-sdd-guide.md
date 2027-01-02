# Pagelet — Software Design & Development Guide

> 2027-01-01 起，按 [DEC-090](../../product/decisions/dec-090-pagelet-detail.md) 和
> [B-209](../../product/specs/pagelet-detail-product-spec.md) 使用统一 Detail。下文提到的旧 Panel、Bubble、打开命令和转场只作历史背景。

> 2026-10-17 当前 Detail UI/UX 由 [DEC-067](../../product/decisions/dec-067-pagelet-note-detail-tabs.md) 与
> [B-177 Spec](../../product/specs/pagelet-note-detail-tabs-product-spec.md) 接续：Pet 直达当前笔记独立 Detail，
> 保留全部 view/Discovery graph 并改善阅读、导航和窄分屏；[历史验证及限制](../../archive/2026/b177-pagelet-note-detail-tabs-validation.md) 单独保留。
> 本页旧 Pet → Panel → Tab 和移动端“不适用 Tab”描述不覆盖当前契约；必要洞察调用沿原准入，不新增生成、存储或权限体系。

> Target audience: AI coding agent (Codex / Claude Code)
> Purpose: Provide all product, UX, and architectural constraints needed to implement Pagelet as an Obsidian plugin feature inside PA.
> Source of truth: `pagelet-product-design.md` + `pagelet-prototype.html`

> 第一轮自主发现闭环的已交付范围按
> [DEC-065](../../product/decisions/dec-065-pagelet-autonomous-discovery.md)、
> [Product Spec](../../product/specs/pagelet-autonomous-discovery-product-spec.md) 与
> [当前架构](../../architecture/pa-agent-architecture-plan.md#pagelet-deep-insight-recovery) 承接。
> 开发与必要风险验证范围见 [历史验收](../../archive/2026/b175-pagelet-autonomous-discovery-validation.md)。
> 本页历史阶段/交互表不产生额外本轮任务或测试门，也不能把旧内容规则重新写进提示词。
> 后续入口与阅读交接由第二轮接续；更宽上下文和修改流程另行决定。

> 第二轮入口/阅读/交接现由 [DEC-066](../../product/decisions/dec-066-pagelet-reading-loop.md)、
> [B-176 Spec](../../product/specs/pagelet-reading-loop-product-spec.md) 与
> [当前架构](../../architecture/pa-agent-architecture-plan.md#pagelet-deep-insight-recovery)独立承接，
> 验证输入和限制见 [历史验收](../../archive/2026/b176-pagelet-reading-loop-validation.md)。
> 本页旧短点 Ring、单一 click 等交互不覆盖 B-176 目标；第一轮范围和测试不变。
> 更宽上下文、保存历史及专用修改流程仍未进入两轮交付；设计记录不授予实施权限。

> Current applicability (2026-10-05): use the current
> [Pagelet product design](../../product/pagelet-product-design.md) and
> [DEC-051](../../product/decisions/dec-051-proportionate-confirmation-and-contract-alignment.md).
> Review/Quick Review/Recall/Recap commands route to explicit active-note Deep
> Discover; automatic discovery uses its note-trigger scheduler. DEC-035 retired
> Panel scope controls and generic preload. Older scenario diagrams, settings
> shapes and numeric envelopes below are historical, not instructions to restore
> them. New budget/confirmation alignment is tracked in
> [B-161 最终验证](../../archive/2026/b161-contract-alignment-validation.md), not validated by this guide.

---

## 1. System Context

Pagelet is a **note-review feature** inside an existing Obsidian plugin called **Personal Assistant (PA)**. It shares PA's unified Agent Runtime via `RunKindAdapter` and uses the `Write Action Framework` for all file-creation operations.

```
┌─────────────────────────────────────────────────────────┐
│  Obsidian Plugin: Personal Assistant (PA)               │
│                                                         │
│  ┌───────────────────────┐   ┌────────────────────────┐ │
│  │  Pagelet           │   │  Other PA Features     │ │
│  │  - Pet (UI layer)     │   │  - Agent / Memory      │ │
│  │  - Bubble / Panel / Tab│  │  - Chat                │ │
│  │  - Background Preparation Engine     │   │  - Skills              │ │
│  └──────────┬────────────┘   └────────────────────────┘ │
│             │                                           │
│  ┌──────────▼────────────────────────────────────────┐  │
│  │  Shared Infrastructure                            │  │
│  │  - RunKindAdapter (runKind: foreground|background)│  │
│  │  - Write Action Framework (D025, D030)        │  │
│  │  - LLM Provider abstraction                      │  │
│  │  - i18n / Settings / future metrics policy       │  │
│  └───────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

### Key Decisions

| ID | Rule |
| --- | --- |
| D032 | Background preparation engine introduction — timed polling + change detection + AI + cache |
| D033 | Pet states: 4 states (resting, idle, working, nudge) |
| D034 | Configurable desktop/iPad corner. iPhone prefers native navigation beside Search with a toolbar fallback. |
| D035 | Periodic summary simplified flow (one-click generate) |
| D036 | Separate background preparation/foreground cost control pools |
| D037 | Progressive disclosure: Pet → Bubble → Panel → Tab |
| D038 | Generic proactive hints: opt-in, OFF by default; DEC-018 separately makes only quality-gated Scope Recap hints default on after DEC-017 authorization |
| D039 | Proactive hints control placement: Settings + Panel header + Command Palette + hotkey |

DEC-019 adds a Scope Recap failure boundary: failed/empty/rejected background
attempts produce no ready/nudge and do not overwrite a still-valid artifact;
explicit Recap open without one renders an explanation-only local scope overview
before the user chooses Retry.

---

## 2. Delivery Order

Implementation milestones (alpha releases):

| Phase | Scope |
| --- | --- |
| **beta milestone 1** | Pet (4 states, corner position), Bubble, Background preparation engine, Scenario 1 (Quick Review), Scenario 4 (Periodic Summary) |
| **beta milestone 2** | Scenario 2 (Writing Assistance), Proactive hints (D038) |
| **beta milestone 3** | Scenario 3 (Knowledge Discovery), Panel redesign |

---

## 3. Component Architecture

### 3.1 Pet

The Pet belongs to the active Markdown leaf. Its DOM renderer uses SVG. The
iPhone native renderer follows [Pet on Mobile](#pet-on-mobile).

**Mounting rules (D029/R1)**:
- ONLY mount on views where `view.getViewType() === 'markdown'`.
- NEVER mount on Excalidraw canvases, Kanban boards, Canvas leaves, or custom views.

**Position**:
- Fixed to one of 4 corners: `bottom-right` (default), `bottom-left`, `top-right`, `top-left`.
- Persisted per vault in `settings.pagelet.petCorner`.
- On iPhone, prefer the native navigation bar, then the current note's left
  toolbar, then the saved corner.
- Avoids overlapping scrollbars, the status bar, and Obsidian workspace chrome.
- NOT draggable. No pin, no double-click reposition.

**DOM structure** (from prototype):
```html
<div class="pet-container" data-state="idle" tabindex="0" role="button" aria-label="拾页助手">
  <div class="pet-wrapper">
    <div class="pet-notification"></div>  <!-- green dot for nudge -->
    <div class="pet-svg-wrap">
      <svg width="52" height="52" viewBox="0 0 44 44">
        <!-- Rounded page and state-specific paths, or the phone fallback drawing -->
        <!-- Existing blink, three-dot and sleep animation targets -->
      </svg>
    </div>
  </div>
</div>
```

**DOM visual spec**:
- Desktop and iPad share the native iPhone page, expressions, task marks and
  three shortcut drawings from `src/pagelet/pet/PetArtwork.ts`. Scale the 22-unit
  artwork within the existing SVG. Keep the notification dot separate.
- Use the existing theme and task colors. A check denotes review, a link
  denotes discovery, two lines denote summary and a moon denotes background work.
- Use the same action glyphs in the Action Ring and native quick menu. The
  desktop pointer layout and iPad use 24 px icons in 44 × 44 px buttons.
  Hide inline labels on iPad touch so the arc fits the 44 px targets.
  Keep full accessible names, focus behavior and keyboard order.
- The phone DOM fallback retains the original hand-drawn page and host icons.

**Interaction**:
- Click, tap or keyboard activation opens the current note's reading detail.
- Hold offers Capture, Discovery and Share in that order.

### 3.2 Pet State Machine

4 states, system-driven (user cannot manually set state):

| State | Color | SVG features | Animation | Trigger |
| --- | --- | --- | --- | --- |
| `resting` | Muted theme gray | Closed eyes, Zs | Fade in closed eyes | No note activity for extended period |
| `idle` | Theme foreground | Two short strokes | Blink once on wake | Standby, awake |
| `working` | Task accent | Three dots above the task mark | Two staggered cycles | AI background preparation OR user-triggered analysis in progress |
| `nudge` | Theme green, opacity 1 | Smile, notification dot | Two dot bounces | A new hint is eligible for presentation |

**State transitions**:
```
                        ┌──────────┐
    long idle           │ resting  │
    ◄───────────────────┤          │
                        └────┬─────┘
                             │ note activity detected
                             ▼
                        ┌──────────┐
                    ┌───┤   idle   │◄──────────────────┐
                    │   └────┬─────┘                   │
                    │        │ background preparation/analysis starts  │ analysis done / user finishes
                    │        ▼                          │
                    │   ┌──────────┐                   │
                    │   │ working  ├───────────────────►┘
                    │   └────┬─────┘
                    │        │ insights ready + 主动提示 ON
                    │        ▼
                    │   ┌──────────┐
                    │   │  nudge   │──── user clicks ──► idle
                    │   └──────────┘
                    │
                    └──── background preparation/analysis starts ──► working
```

**Error handling**: Foreground interaction errors may show a 1.5s Pet flash
with an exclamation mark on desktop and iPad, then resume the current state.
DEC-019 Scope Recap background
failures stay quiet: no flash, badge, ready, or nudge; details remain in
diagnostics, while explicit Recap open uses the honest local explanation state.

The table describes desktop and iPad. Their [brief cues](#animation-keyframes)
and the [native iPhone cues](#pet-on-mobile) play even under `prefers-reduced-motion`.
The phone DOM fallback and Android retain their existing motion preferences.

### 3.3 Bubble

**What it is**: A lightweight speech bubble that appears near the Pet. First response surface for all scenarios.

**Dimensions**: ~280-300px wide, dynamic height up to ~320px.

**Appearance**:
- Speech bubble shape with triangular tail pointing to Pet.
- Background: theme-aware (`var(--bubble-bg)`).
- Border: 1px, hand-drawn style consistent with Pet.
- Border-radius: 12px.
- Shadow: `0 8px 32px var(--shadow), 0 2px 8px var(--shadow)`.

**Content structure**:
```
┌────────────────────────────────────┐
│                              [×]   │  ← close button
│                                    │
│  • Finding 1 (with source link)    │  ← max 3 items
│  • Finding 2 (with source link)    │
│  • Finding 3 (with source link)    │
│                                    │
│  [展开]  [看当前笔记]  [发现关联]    │  ← quick actions
│                                    │
└────────────────────────────────────┘
         ▽  ← tail pointing to Pet
```

**Dismiss behavior** (critical UX contract):
| Action | Result |
| --- | --- |
| Click outside Bubble | Bubble closes |
| Click Pet again | Bubble reopens |
| Press Escape | Bubble closes |
| Click × button | Bubble closes |

**CSS states**:
```css
.bubble.visible    { opacity: 1; pointer-events: auto; }
/* hidden: no class, default state */
```

**Animation**:
- Show: scale(0.9) → scale(1), translateY(8px) → 0, opacity 0 → 1 (0.25s ease).
- Close: opacity transition to 0.

**Constraints**:
- Bubble does NOT steal focus from editor.
- No editing, no draft collection, no note creation from the Bubble.
- Max 3 items. If more exist, "展开" opens Panel.

### 3.4 Panel

**What it is**: A side panel (~360-380px wide) for deeper exploration.

**Entry**: "展开" from Bubble, or Command Palette.

**Design direction (Pagelet direction, detailed design TBD)**:
- Scenario-adaptive layout (changes based on which scenario opened it).
- NOT the historical design fixed four-category card list.
- Dynamic, AI-organized layout.
- Source transparency preserved (every finding links to source).
- Timeline-based layout for review (from prototype).

**Panel structure** (from prototype):
```
┌─────────────────────────────────────┐
│  [Title]           [↗ expand] [×]   │  ← header
├─────────────────────────────────────┤
│                                     │
│  [Timeline / Discovery / Analysis]  │  ← body (scrollable)
│                                     │
├─────────────────────────────────────┤
│  [展开为标签页 →]                     │  ← footer
└─────────────────────────────────────┘
```

**Panel header actions**: expand to tab (↗), close (×).

**Session-persistent**: Panel stays open until explicitly closed. Survives leaf navigation.

### 3.5 Tab

**What it is**: Full editor tab for complex exploration.

**Entry**: "展开为标签页" from Panel.

**Layout**: Full-width content area (max-width 800px) with sections.

**Mobile**: Tab concept does not apply on mobile (Panel already takes full screen).

---

## 4. Interaction Flows (Four Scenarios)

### Scenario 1: Quick Review (快速回顾)

```
User clicks Pet → Bubble shows 2-3 cached findings → User reads → Dismiss
```

- AI source: cached background preparation result.
- If no cache: show "还没有新发现" + option to trigger immediate analysis.
- Key property: "看完就走" — zero output, under 10 seconds.
- No artifacts produced.
- Scope Recap explicit entry is a scoped exception governed by DEC-019: use a
  still-valid artifact first; otherwise render a synchronous local scope/source
  explanation with Retry/View sources. The owning entrypoint may render this in
  Bubble or the detail surface; implementation must not reroute every command
  through Bubble merely to reuse copy.

### Scenario 2: Writing Assistance (写作辅助)

**User-initiated path**:
```
User editing note → clicks Pet → Bubble shows context-relevant suggestions
  (e.g., "this paragraph could cite [[note-from-3-days-ago]]")
→ User clicks source link or dismisses
```

**Proactive-hint path** (requires 主动提示 ON):
```
User editing → Background preparation detects signal → Pet → nudge state
→ User clicks Pet → Bubble shows suggestion → dismiss or "展开"
```

### Scenario 3: Knowledge Discovery (知识发现)

```
User clicks Pet or Command Palette → Bubble shows preview
  ("Found 5 related notes and 2 potential themes")
→ User clicks "展开" or "发现关联"
→ Panel opens with: related notes + cross-note themes + research gaps
→ Optional: save findings as review note
```

Panel shows a connection map (from prototype: nodes + dashed lines connecting related notes).

### Scenario 4: Periodic Summary (周期性整理)

```
Command Palette "Pagelet: Generate periodic summary" or Panel header trigger
→ AI analyzes last 7 days (configurable) → generation overlay
→ Preview of review note → User confirms → note created in .pagelet/
```

- One-click trigger to output. No draft-collection step.
- Write boundary: preview + explicit confirmation before write.
- Generation overlay: spinner + "正在生成周报..." text.

---

## 5. Background Preparation Engine — Historical Generic Lane

This section preserves the old timer/change-detector design. Its 7-day,
4K/1K and 2/20 envelope does not constrain current Deep Discover. Current
automatic discovery defaults to 12/hour and 36/day **started runs**; explicit
requests, including local Maintenance/Graph, have no accumulated-count limit
and do not debit the automatic pool. Defaults are internally adjustable; no new
settings UI is required. The old Quiet Recall 10/50 bucket counted physical
provider calls and is neither merged nor converted into started runs.

### Architecture

```
Timer (configurable interval, default 30min)
  │
  ▼
Change Detection (file mtime vs last-analyzed timestamps)
  │ changed notes found?
  ▼
Budget Check (per-hour cap remaining?)
  │ yes
  ▼
AI Analysis (runKind="background", allowWrite=false, 4K+1K token budget)
  │
  ▼
Outcome + quality gate
  ├─ valid insight ──► Cache last-valid artifact (in-memory, per vault)
  └─ unavailable/failed/empty/rejected ──► Record attempt status,
                                            retain last valid, no ready/nudge
  │
  ▼
Pet State Update (eligible insight + relevant hint setting ON → nudge;
                  otherwise remain idle)
```

### Constraints

| Rule | Detail |
| --- | --- |
| No local insight preprocessing | NO regex-based TODO detection, NO rule-based insight scanning. DEC-019 local scope/source overview is explanation-only and cannot become DeliveryCandidate or nudge. |
| Security | `runKind="background"` with hardcoded `allowWrite=false`. Background path can NEVER trigger writes. |
| Token budget | 4K input + 1K output default; configurable up to 8K input + 2K output. |
| Hard ceiling | Current generic preparation is 4K input + 1K output; Settings may lower but not expand it. |
| Per-hour cap | 2 background preparation calls (default). |
| Per-day cap | 20 background preparation calls (default). |
| On ceiling hit | Silently skip cycle (no user notification). |
| Scope | Recent notes in the 7-day scope that changed since the last cycle. Same exclusion rules as foreground. |
| Cache lifetime | In-memory only. Generic cache may be replaced by a new successful run. Scope Recap failure/empty/rejection records attempt status but cannot clear a still-valid artifact; vault close and explicit user clear still apply. |
| NOT persisted to disk | Privacy consideration. |

### Foreground vs Background preparation — Historical Independent Pools

| Dimension | Background preparation (background) | Foreground (user-triggered) |
| --- | --- | --- |
| Token budget | 4K + 1K | 8K + 2K (default) |
| Per-hour cap | 2 | 10 |
| Per-day cap | 20 | 100 |
| On ceiling | Historical silent skip | Historical foreground notice; the old adjustment UI is retired |

This table is predecessor evidence. DEC-051 supersedes its manual 10/100 caps;
do not reintroduce them or ask users to adjust settings that no longer exist.

---

## 6. Proactive Hints (主动提示)

- **OFF by default**. Opt-in feature.
- When ON: Pet enters `nudge` state when prepared insights are ready.
- User clicks Pet → normal Bubble flow.

**Behavior constraints**:
- Never opens a modal or dialog.
- Never plays a sound.
- Never moves focus away from editor.
- Only the notification dot bounces on desktop and iPad. It then stays visible.
- After user views Bubble, hint clears. Does not re-signal for same insight set.
- Cooldown: at most once per configurable interval (default 30 minutes).

**Control surfaces** (D039):
1. Settings → Pagelet → full configuration (enable/disable, cooldown, quiet hours).
2. Panel header → quick toggle: "主动提示 开/关".
3. Command Palette → `Pagelet: Toggle proactive hints`.
4. Keyboard shortcut (registered, no default binding).

---

## 7. Note Selection & Scope

### Foreground Scope

Current explicit Review/Quick Review/Recall/Recap uses the active Markdown note
as the Deep Discover anchor. DEC-035 retired Panel current/yesterday/3-day/7-day
selection; do not recreate that UI. Global exclusions and real task-source
boundaries remain. Any future range selector needs its own product authority.

### Background preparation Scope

- Current automatic discovery follows note-trigger scheduling and source admission.
- The old recent-7-day changed-only rule belongs only to retired generic preload.
- Exclusion rules remain effective.

### Periodic Summary Scope

The independent Periodic Summary/Weekly Review product and command are retired.
Its earlier 3d/7d/14d diagram above is historical, not an available entry point or
an implementation task. Existing local Maintenance functionality is unaffected.

### Exclusion Rules

Default exclusions:
- `.trash`
- Hidden/system folders (including `.pagelet/` itself)
- Templates folder
- Plugin-generated directories
- Empty files
- Non-Markdown files
- Files marked `pagelet: true` in frontmatter (D029)
- Extremely large files beyond review budget

Configurable exclusions:
- Excluded folders
- Excluded tags: `#private`, `#no-ai`, `#no-review`
- Excluded filename/path patterns

---

## 8. Review Note Output

### When output is produced

| Scenario | Produces note? |
| --- | --- |
| Quick Review | No |
| Writing Assistance | No |
| Knowledge Discovery | Optional (user explicitly requests) |
| Periodic Summary | Yes (one-click generate → preview → confirm) |

### File naming

Single-note review:
```
{原笔记名}-pagelet-review-{YYYY-MM-DD}.md
```

Periodic summary:
```
pagelet-weekly-review-{YYYY-MM-DD}.md
```

### Target folder

Default: `.pagelet/` (D008). Configurable. On collision: auto-suffix to `.pagelet-reviews/`.

### Frontmatter

```yaml
---
pagelet: true
range: "YYYY-MM-DD to YYYY-MM-DD"
generated_at: "YYYY-MM-DDTHH:mm:ssZ"
sources: ["[[note-1]]", "[[note-2]]"]
pagelet_cost_usd: 0.003
---
```

### Note structure

```markdown
---
pagelet: true
range: "..."
generated_at: "..."
sources: [...]
---

# Review of "{源笔记名}" -- YYYY-MM-DD

## Summary
...

## Insights
- ...
  Sources: [[...]]

## Possible next actions
- ...
  Sources: [[...]]

## Research gaps
- ...
  Sources: [[...]]

## Related notes
- [[...]] - ...

## Sources
- [[...]]
```

### Write Boundary (D025, D030)

All writes go through **Write Action Framework**: preview → confirmation → target confinement → stale re-read → audit.

**Allowed**: Create one independent review note in `.pagelet/` after preview and explicit confirmation.

**NOT allowed**:
- Modify source notes.
- Append to daily notes.
- Update frontmatter on source notes.
- Create or update tasks.
- Move or rename files.
- Apply suggestions back into old notes.
- Automatically write WebSearch results.

**Conflict handling**: If note already exists → offer cancel, rename, or append suffix. NEVER overwrite without explicit user choice.

---

## 9. Visual Specifications (from prototype CSS)

### Color Tokens

```css
:root {
  /* Pet state colors */
  --pagelet-neutral: #e8e8e8;
  --pagelet-thinking: #7c9eff;
  --pagelet-done: #5dd39e;
  --pagelet-error: #ff6b6b;

  /* Dark theme (default) */
  --bg: #1e1e1e;
  --bg-2: #252525;
  --bg-3: #2d2d2d;
  --fg: #e8e8e8;
  --fg-2: #a0a0a0;
  --fg-3: #707070;
  --border: #3a3a3a;
  --bubble-bg: #2a2a2a;
  --panel-bg: #222222;
  --shadow: rgba(0,0,0,0.4);
}

[data-theme="light"] {
  --bg: #f5f5f5;
  --bg-2: #ebebeb;
  --bg-3: #e0e0e0;
  --fg: #2c2c2c;
  --fg-2: #666666;
  --fg-3: #999999;
  --border: #d0d0d0;
  --bubble-bg: #ffffff;
  --panel-bg: #fafafa;
  --shadow: rgba(0,0,0,0.12);
}
```

### Light Theme Pet Enhancements

In light theme, Pet uses darker strokes for visibility:
```
resting: #a0a0a0
idle: #666666
working: #5a7de6
nudge: #3dba82
```

Light theme Pet wrapper: white background with subtle shadow:
```css
background: rgba(255,255,255,0.75);
border-radius: 10px;
box-shadow: 0 2px 12px rgba(0,0,0,0.10), 0 1px 4px rgba(0,0,0,0.06);
```

State-specific light-theme glow:
- `working`: `box-shadow: 0 2px 16px rgba(124,158,255,0.3), 0 0 0 1.5px rgba(124,158,255,0.4)`
- `nudge`: `box-shadow: 0 2px 20px rgba(93,211,158,0.35), 0 0 0 2px rgba(93,211,158,0.2)`
- `resting`: opacity 0.4, desaturated, dimmer

### Animation Keyframes

Desktop and iPad use finite CSS animations. The Pet stays still between events.

| Event | Duration | Animated element |
| --- | --- | --- |
| Idle to resting | 200 ms | Closed eyes fade in |
| Resting to idle | 400 ms | Eyes blink once |
| Entering work | 1,500 ms | Three dots rise twice in order, staggered by 250 ms |
| First visible cue for a hint | 800 ms | Notification dot bounces twice |

Count a hint's cue once per ticket key when its dot animation starts. A hint
interrupted before that point stays eligible. A replacement hint gets its own
two hops. Animation bookkeeping never acknowledges a hint or starts its cooldown.
Follow the Pet's document across window moves. When it becomes visible, recheck
the pending hint through the coordinator before playing any missed cue.
Cancel motion when hidden, unmounted, interrupted by another state or opening
the Action Ring. Mounting, theme updates, task changes within work and error
recovery only render the current expression. Do not poll or refresh the toolbar.

### Transitions

- Bubble show/hide: 0.25s ease (opacity + transform).
- Panel slide: 0.35s cubic-bezier(0.4, 0, 0.2, 1).
- Tab view: 0.3s ease (opacity).
- Pet state: color transitions via stroke attribute update + CSS animation change.

---

## 10. Mobile Adaptation

### Pet on Mobile

- Follow [D034 and the iPhone presentation rules](../../product/pagelet-product-design.md#pet-on-mobile).
  Adapt the native button list only for the lifetime of the mounted Pet. Insert a
  single item after Search when there is room. Never write navigation settings.
- Obsidian's native navigation interface is internal. Keep the DOM Pet available
  as fallback and hide it only when the native button can be produced. On unmount,
  release the adapter and invalidate menu actions tied to the previous note.
- The native iPhone icon plays the wake blink, two working cycles and two
  nudge bounces regardless of Reduce Motion. Use cached frames and one finite
  sequence per transition, with at least 200 ms between animation steps. Leave
  no idle timer. Mounting, rebuilding the bar and refreshing the same state
  must not replay cues. Stop on a superseding state, loss of the button or
  teardown. A tap or menu preparation can cut a sequence short. Never infer a
  gesture from preloading. Fall back to the still icon if a frame fails.
- Use system-tinted icons derived from the existing Pet state and task, with a
  temporary error expression. The host handles long press and menu dismissal.
  Menu preparation must not trigger an action. Share full labels and callbacks with
  the DOM Action Ring. Present three native shortcuts in order and keep each callback
  bound to its own item. Use the standard native list when quick actions are unavailable.
  iPad keeps the desktop corner model.

### Bubble on Mobile

- **Adaptive bottom sheet** (NOT positioned relative to Pet): portrait and compact widths remain near-full-width; shallow iPhone landscape viewports are centered and capped at 480px.
- Slides up from bottom edge (`animation: bubble-slide-up 0.25s ease-out`).
- Tail hidden.
- Larger text and touch targets (`padding: 10px 12px`, `font-size: 14px`).
- Swipe down to dismiss.
- CSS:
```css
body.mobile-mode .bubble {
  left: 8px; right: 8px; bottom: 80px;
  width: auto; max-width: none;
  border-radius: 16px 16px 12px 12px;
}

@media (orientation: landscape) and (max-height: 500px) {
  body.mobile-mode .bubble {
    --landscape-left: max(16px, env(safe-area-inset-left, 0px));
    --landscape-right: max(16px, env(safe-area-inset-right, 0px));
    left: var(--landscape-left);
    right: var(--landscape-right);
    width: min(
      480px,
      calc(100vw - var(--landscape-left) - var(--landscape-right))
    );
    max-width: 480px;
    margin-inline: auto;
  }
}
```

### Panel on Mobile

- **Full-screen overlay** (slides up from bottom, `transform: translateY(100%)` → `translateY(0)`).
- Width 100%, height 100%.
- No "展开为标签页" option on mobile (Panel IS the full view).
- No panel footer.

### Tab on Mobile

- Tab does not apply. Panel already takes full screen.
- Review notes open as regular Obsidian note tabs.

### Mobile breakpoint

Natural breakpoint: `@media (max-width: 768px)` OR manual `.mobile-mode` class toggle.

---

## 11. Command Palette Commands

All commands registered with `Pagelet:` prefix (D029).

**New Pagelet commands**:
| Command | Action |
| --- | --- |
| `Pagelet: Open current note discoveries` | Open Detail without asking the provider |
| `Pagelet: Start discovery` | Start Deep Discover for the current note in Detail. Retain the command ID for existing shortcuts |
| `Pagelet: Review note maintenance` | Preview maintenance suggestions |
| `Pagelet: Review graph suggestions` | Inspect graph suggestions |
| `Pagelet: Toggle proactive hints` | Toggle generic 主动提示 on/off |
| `Pagelet: Show background preparation status` | Retired by DEC-075 third batch; current usage remains in Settings |
| `Pagelet: Move Pet to corner` | Switch the saved desktop/iPad corner preference |
| `Pagelet: Toggle Pet visibility` | Show/hide Pet |

DEC-018 的高价值 Recap 提示通过 Settings 中的独立开关控制；当前不注册对应 Command Palette 命令。

**Preserved historical design commands**:
| Command | Action |
| --- | --- |
| `Pagelet: Review current note` | Run current note analysis and open Bubble or Panel with results |
| `Pagelet: Open Pagelet` | Open Panel without triggering analysis; the empty panel offers `Review current note` as the explicit provider-backed action |

---

## 12. Settings Schema

This is a partial schema reference. Read `src/settings/pagelet/index.ts` for the
complete current schema and defaults. DEC-075 third batch removes the obsolete
preload numeric values and Scope Recap/Quiet Recall preferences and compatibility
restoration. Current discovery budgets and historical result records remain.

```typescript
interface PageletSettings {
  // General
  enabled: boolean;                    // default: true
  petVisible: boolean;                 // default: true

  // Pet
  petCorner: 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'; // default: 'bottom-right'
  proactiveHints: boolean;             // generic hints; default: false (OFF)
  proactiveHintsCooldown: 15 | 30 | 60 | 120; // minutes, default: 30
  proactiveHintsQuietHours: {
    enabled: boolean;                  // default: false
    start: string;                     // HH:mm
    end: string;                       // HH:mm
  };

  // Automatic discovery only; explicit discovery remains available when false.
  backgroundDiscoveryEnabled: boolean; // default: true; no inheritance from retired keys

  // Storage
  reviewsFolder: string;               // default: '.pagelet'

  // Sources
  excludedFolders: string[];
  excludedTags: string[];
  excludedPatterns: string[];

  // Language
  outputLanguage: 'auto' | 'en' | 'zh'; // default: 'auto'

  // Cost — Foreground
  maxInputTokens: number;               // default: 8000
  maxOutputTokens: number;              // default: 2000
  foregroundPerHourCap: number;        // default: 10
  foregroundPerDayCap: number;         // default: 100

}
```

---

## 13. Accessibility (D007)

- Pet has `tabindex="0"`, `role="button"`, `aria-label="拾页助手"`.
- Keyboard: Enter/Space on Pet → toggle Bubble.
- Escape → close overlays (Tab > Panel > Bubble priority).
- All interactive elements must be keyboard-reachable.
- Under `prefers-reduced-motion`, retain state colors and disable animations
  except for the [desktop and iPad cues](#animation-keyframes) and
  [three native iPhone icon cues](#pet-on-mobile).
- Keep the nudge dot visible after motion stops so color alone never conveys the hint.

---

## 14. Plugin Compatibility (D029)

| Plugin | Coexistence rule |
| --- | --- |
| External AI assistant plugins | `.pagelet/` is distinct from third-party plugin folders |
| Other AI assistant plugins | Pet uses neutral gray to avoid visual overlap |
| Templater | Review files have `pagelet: true` frontmatter so Templater can skip |
| Linter | Pagelet writes via `vault.adapter.write` (bypass `modify`); recommend Linter exclude `.pagelet/` |
| Dataview | `file-open` listener uses 300ms debounce |
| Excalidraw / Kanban / Canvas | Pet only mounts on markdown views |
| Calendar / Periodic Notes | `.pagelet/` is dotfolder, PN ignores by default |
| Tasks | Action suggestions use Tasks-compatible emoji syntax (`- [ ] 📅`) |

---

## 15. Privacy & Security Invariants

1. Background review preparation reads only recent changed notes from the current 7-day scope, subject to exclusion rules.
2. Background preparation results cached in memory only — NEVER persisted to disk.
3. Background preparation can be fully disabled in settings.
4. Background path uses `runKind="background"` with `allowWrite=false` — can NEVER trigger writes.
5. Pet shows `working` state during background preparation (transparency).
6. No sending skipped note bodies to model.
7. Clear included/skipped details visible in Panel.
8. Source-backed suggestions only.
9. Preview before write.
10. User-confirmed note creation.
11. The plugin does not collect telemetry or analytics today; any future metrics must be content-free.

---

## 16. Future Metrics Candidates

The plugin does not currently collect telemetry or analytics. If Pagelet adds local or opt-in metrics later, the only allowed candidates are content-free:
- `pagelet.background_preparation.cycle` — count
- `pagelet.background_preparation.findings` — count
- `pagelet.hint.shown` — count
- `pagelet.hint.clicked` — count
- `pagelet.hint.dismissed` — count
- `pagelet.bubble.open` — count
- `pagelet.bubble.escalate` — count (bubble → panel)
- `pagelet.review.triggered` — with scope type
- `pagelet.note.created` — count
- `pagelet.pet.corner` — which corner (not coordinates)
- `pagelet.cost.*` — token/USD metrics

Always disallowed:
- Prompt text, note text, note titles/paths, suggestion body, user follow-up text, WebSearch query text, created review note content.

---

## 17. Copy & Tone

Voice: warm, specific, careful, research-assistant-like. No exaggeration.

**Prefer**:
- "These notes all mention X, so it may be worth collecting into a theme."
- "This looks like a research gap: you mention Y but do not cite a source."
- "Evidence is thin, so this is marked as a possible thread."
- "正在准备..." (working state)

**Avoid**:
- "主人，我发现啦！"
- "You must do this."
- "This is a major breakthrough."
- "I already handled it for you."

**Pet state copy**:
- `resting`: (no text)
- `idle`: (no text)
- `working`: "正在准备..." / "Preparing..."
- `nudge`: (no text; visual cue only)

---

## 18. Success Criteria (Acceptance Tests)

### Pet & Bubble
- [ ] Pet correctly renders all 4 states with correct colors, animations, and SVG features.
- [ ] Pet preserves the saved corner and uses the native bar or the appropriate fallback on iPhone.
- [ ] Bubble opens in <200ms when cached results exist.
- [ ] Click-outside closes Bubble; Click Pet reopens it.
- [ ] Escape / × closes Bubble.
- [ ] Bubble shows max 3 relevant findings from prepared analysis.

### Background Preparation Engine
- [ ] Background preparation runs at configured interval.
- [ ] Background preparation respects all exclusion rules.
- [ ] Background preparation stays within cost limits (2/hour, 20/day default).
- [ ] Background preparation uses `runKind="background"` with `allowWrite=false`.
- [ ] Background preparation can be fully disabled via settings.
- [ ] Pet shows `working` state during background preparation.

### Proactive Hints
- [ ] Toggle works from Settings, Panel header, Command Palette.
- [ ] Cooldown respected (default 30 min between hints).
- [ ] No sound, no modal, no focus steal.
- [ ] Hint clears after user views Bubble.

### Periodic Summary
- [ ] One-click trigger generates complete review note.
- [ ] Preview shown before write confirmation.
- [ ] Created note is valid Markdown with correct frontmatter in `.pagelet/`.

### Core Invariants
- [ ] Creating a note never modifies source notes.
- [ ] WebSearch only runs from explicit user action.
- [ ] Cost ceiling enforced; foreground limit hits show a notice and can be adjusted in settings.
- [ ] No telemetry or analytics are collected today; any future metrics remain content-free.
- [ ] Pet only mounts on `markdown` view type.
- [ ] Pending drafts survive Panel close/reopen.

---

## 19. File Structure (Expected)

```
src/
├── custom.pcss                # Pet keyframes and state-driven styles, built into styles.css
├── pagelet/
│   ├── pet/
│   │   ├── PetView.ts          # Pet DOM element lifecycle, mounting rules
│   │   ├── PetStateMachine.ts  # 4-state machine, transitions
│   │   └── PetSvg.ts           # SVG rendering, state-driven appearance
│   ├── bubble/
│   │   ├── BubbleView.ts       # Bubble DOM, positioning, close/reopen
│   │   └── BubbleContent.ts    # Content rendering for 4 scenarios
│   ├── panel/
│   │   ├── PanelView.ts        # Side panel lifecycle
│   │   └── PanelLayouts.ts     # Scenario-adaptive layouts (timeline, discovery, etc.)
│   ├── tab/
│   │   └── TabView.ts          # Full tab workspace
│   ├── pa-review-rate-limit.ts # Current call budgets; unused PreloadBudget retired by DEC-075
│   ├── agent/
│   │   ├── pagelet-deep-discover-controller.ts # Current discovery admission/run/cache
│   │   └── pagelet-deep-discover-scheduler.ts  # Explicit and automatic scheduling
│   ├── output/
│   │   ├── ReviewNoteGenerator.ts  # AI → complete note generation
│   ├── scope/
│   │   └── ScopeResolver.ts    # Shared source eligibility and exclusion rules
│   ├── hints/
│   │   └── ProactiveHints.ts   # Hint scheduling, cooldown, quiet hours
│   ├── commands.ts             # Command palette registrations
│   ├── settings.ts             # Settings tab + defaults
│   └── index.ts                # Feature entry point, lifecycle hooks
```

---

## 20. Key Implementation Notes

1. **RunKindAdapter extension**: Must support `runKind="background"` with hardcoded `allowWrite=false`. This is distinct from the existing on-demand `runKind="foreground"`.

2. **No LLM-free insight fallback (D003)**: If AI is not configured or cannot
   produce reliable output, Pagelet must not manufacture an insight. DEC-019
   permits a local Scope Recap scope/source overview only as B-type explanation;
   it cannot become DeliveryCandidate or nudge, and Retry routes to setup or an
   explicit foreground call.

3. **Structured output (D026)**: AI responses use structured output schemas for type-safe parsing of findings, sources, and suggestions.

4. **i18n (D014)**: All UI strings go through PA's i18n system. Review generation language is a separate setting (`follow-source` / `en` / `zh`).

5. **Debounce**: `file-open` listener uses 300ms debounce (Dataview compat, D029).

6. **Write via adapter**: Use `vault.adapter.write` not `vault.modify` (Linter compat, D029).

7. **Theme awareness**: Use Obsidian's theme CSS variables where possible. Custom tokens only for Pet-specific colors.

8. **Generation overlay**: Full-screen semi-transparent overlay with spinner during periodic summary generation. Shows Pet SVG with pulsing dots as spinner icon.

---

## Appendix: Prototype Reference

The interactive prototype at `docs/archive/assets/pagelet-prototype.html` is a historical visual reference. Its older Bubble degrade/restore behavior is superseded by the current click-outside close contract above. It still demonstrates:
- All 4 Pet states with live switching.
- Bubble placement and visual treatment.
- Panel with timeline layout (review), current note analysis, and discovery map.
- Tab expansion with theme clustering and action suggestions.
- Mobile preview mode (full-width bottom sheet Bubble, full-screen Panel).
- Light/dark theme toggle.
- Scenario demos (Quick Review, Writing Assistance, Knowledge Discovery, Periodic Summary).

Use this prototype as the **visual fidelity reference** for implementation. CSS values, animations, and layout structures in the prototype are authoritative.
