# Personal Assistant Plugin Manual

Updated on 2026-12-25 for builds with settings organized by feature. If your installed version has different settings, use the manual for that release or follow the [source-build instructions](./README.md#install-and-configure-chat). [中文手册](./Manual-CN.md) · [Quick start](./README.md#try-one-note)

## Background

When it comes to note-taking tools, I greatly admire Kepano's concept — [File Over App](https://twitter.com/kepano/status/1675626836821409792?s=20). My thoughts on using the Obsidian note-taking tool are quite similar. As a tool, Obsidian should help me focus on recording and thinking, with less time spent maintaining the system.

A good recording system shouldn’t require extensive time for maintenance. Once a record-keeping system needs continuous "periodic" maintenance, it defeats the purpose of recording since the maintenance itself adds no value and merely consumes time. Hence, the ideal scenario is having no upkeep and management at all. Though this is an ideal condition, I strive to minimize the time cost of maintenance — automation is a great solution.

Obsidian users who want to take good notes would prefer to spend their time recording and thinking, not managing. Therefore, when using Obsidian, they often have a similar expectation — **spend less time on management and more on recording and thinking**. In addressing this need, a plugin that automates these management tasks becomes very valuable.

This is the reason I developed the Personal Assistant plugin. The Personal Assistant plugin is an Obsidian platform plugin focused on helping you record more ideas and inspirations and better review your past notes, primarily through automation (reducing interactions, one-click management tasks), while also supporting plenty of personalized configurations and multi-plugin interactions.

## AI Chat

### 1. Description

Personal Assistant provides Chat inside your vault. Select note context to ask about what you are reading, or prepare Memory to find relevant material from other eligible notes. Use the [first-note task](./README.md#try-one-note) for a small, non-sensitive example.

### 2. Entry points

- **Ribbon icon**: Click the Personal Assistant icon to open Chat.
- **Command palette**: Search for `Personal Assistant: Open PA Agent`.
- **Empty-state setup**: When AI setup is incomplete, Chat offers Qwen China, Qwen International, or OpenAI plus a token field when needed. **Advanced setup** opens the plugin Settings for custom endpoints or models.

### 3. Configuration

Open **Settings → Personal Assistant**. Before adding credentials, review **Note access** and **Memory**. For a first try with just the selected note, turn off Memory and disable **Discover in the background** under **Pagelet**. Memory is on by default. Your first Chat may prepare eligible notes in the background, sending their text to the embedding provider and using API credits even when the index is local.

1. Open **AI services & models → Add default service**, choose OpenAI, DashScope China/International, or Custom, and enter your API Key. Presets fill the relevant models and addresses. For Custom, supply compatible addresses and models for the functions you need. Credentials use Obsidian's secret storage.
2. Check the models and API addresses, then select **Save and set as default**. New OpenAI connections default to `gpt-6.1-terra`. Existing connections keep their models. Your account needs access to the selected model.
3. Check **Chat**, **Note retrieval (Memory)** and **Images** on the **AI services & models** page. Each can follow a supported default, use a separate connection or remain unconfigured. After changing a choice, review the affected functions and select **Apply function choices**. The first-note task needs only Chat.

You can edit models or remove a connection in the saved connections list. Saved API addresses are read-only. To change an address, add a connection and assign it to the relevant functions.

PA selects the Chat model's context window automatically. When the window is unknown, PA uses 200,000 tokens to plan the input. If your administrator gives you a window for your deployment, enter it in that connection's advanced settings and save. Clear the field and save to restore automatic sizing.

When upgrading from legacy settings, **Use an already saved Key** lets you identify the service for that Key and review the preserved configuration. This does not send a test request. Do not assume a retained Key belongs to a different provider.

The Chat empty state also offers standard-provider setup and **Advanced setup** opens these settings. Once the required configuration is saved, Chat shows the normal starting prompts.

OpenAI connections use the Responses API for Chat and text assistance across their selected models. Custom Chat uses OpenAI-compatible Chat Completions; DashScope uses the SDK's compatible route and its service settings. The saved service determines this choice; a model name or an official address entered in Custom does not switch its protocol. Protocol compatibility alone does not guarantee tool calls, image input, embedding, or access to every model.

Memory keeps separate device-local profiles for retrieval configurations. Switching can reuse a compatible profile without rebuilding the vault. Inactive profiles receive no paid background maintenance. After changing the embedding model or dimensions, open **Memory** to check whether to prepare or update your notes.

### 4. Sending messages

- Type a prompt in the composer at the bottom and press `Enter` to send (`Shift+Enter` for newline).
- A streaming reply appears inline. Use the stop button to interrupt; the partial answer is preserved.
- Open the composer's more menu to see context usage. In a wide pane, a ring also appears when PA has a model window or a saved manual value. It shows an estimate at dispatch and updates with the provider's input count when the request succeeds.
- Hover a message on desktop to reveal its actions. On mobile, tap the message's top-right **⋯**, or press and hold its heading or bubble padding to open the action menu. Pressing the message text still selects text.

### 5. Citations and note context

- Open a Markdown note before opening chat to use the empty-state prompt chips for current-note summaries, related-note discovery, and drafting from the current note.
- Inspect the context, source paths or references actually shown, and open the original note to check the answer. Do not treat a plausible answer alone as proof that Memory was searched.
- Use Memory preparation/update controls when you want chat to search indexed notes beyond the current note.

### 6. Web search and note actions

- Enable WebSearch in plugin settings to let the assistant fetch external pages while answering when the configured provider supports it. Web results are summarized inline with URLs when available.
- Read tools include Memory search, current-note context, bounded vault metadata/snippet reads, canvas summaries, tag lists, skill guides, and WebSearch when available.
- With the current note-action capability available, an explicit request to create, append, edit, or update note properties can be executed directly. Ask for a preview when you want to inspect the proposal before writing. Analysis, quoted instructions, and preview-only requests do not execute changes; unclear targets or actions beyond your authorization still require clarification or confirmation.
- Inspect the reported result and note differences after execution. Undo is offered for eligible completed changes and stops if restoring the old content would overwrite later edits. A pending proposal or an unknown result is not a completed change. The current action boundary is described in [DEC-051](./docs/product/decisions/dec-051-proportionate-confirmation-and-contract-alignment.md).

### 7. Memory integration

Open **PA settings → Memory** to manage personal context separately from the searchable note index. With Memory and conversation learning enabled and the required consent, PA may send your messages to the configured Chat provider in the background to learn preferences. This may use credits. You can review, correct or forget saved information here. Turning off conversation learning stops new learning and revokes vault structure sharing. Existing information can still be used while Memory remains on, until you forget it.

- After Memory has been prepared, the assistant can search your indexed notes before answering. The composer Memory button surfaces Memory status (ready / preparing / disabled).
- Memory is on by default. Its main switch and background update preference are in **Memory**. The index stays on this device in SQLite/WASM. After you configure retrieval and send the first Chat message, background preparation may start without a blocking prompt. It sends eligible note text to the embedding provider and may use API credits. **Note access** controls folder, tag and generated-note exclusions. Recovery, configuration changes and manual rebuilds still require confirmation before costly work.

#### Membase

Membase is an optional external service. Turning on PA Memory alone does not send notes to Membase.

*1:24 walkthrough · Share a note, sync an edit, then check and remove the remote copy.*

https://github.com/user-attachments/assets/11a5d3c3-9081-44d8-8682-5db7a97c9549

In **PA settings → Sync & publishing → Membase**, enter a Full developer key, select **Check and connect**, then **Save connection**. [Grant other assistants access to the same Memory](https://docs.membase.com/connect/).

**Sharing sends the whole note even if you select just one paragraph.** PA’s note exclusions do not apply. Storage and learning may use credits.

- Choose **Share to Membase** from the note menu. For ongoing sync, authorize a folder and its subfolders in settings.
- Choose **Find in Membase** and paste the copied ID into **Search files** on the Files page.
- To delete remote copies, revoke any folder permissions covering the note, then choose **Remove from Membase** from the note’s menu at its original location.

### 8. Images, Pagelet, and Ghost

- Add images to Chat to ask about them with a vision-capable Chat model. Processed image copies are sent to that provider. Image generation/editing uses the **Images** purpose's compatible connection: OpenAI at its official endpoint, or Wan at recognized DashScope endpoints. A custom Chat URL does not gain image-generation support. Adding an image or discussing a prompt alone does not submit a generation. See [image chat and storage](./docs/guides/multimodal-chat-user-guide.md).
- Tap Pagelet to read existing insights. Hold for **Capture**, **Discovery** or **Share**. Discovery can surface insights within a note and connections across notes. Its **Discuss in Chat** action prepares a new conversation for you to inspect and send; discovery itself does not modify notes. See the [Pagelet guide](./docs/guides/pagelet-user-guide.md).
- Read completed insights while exploration continues. The toolbar indicates new arrivals. Pagelet keeps the latest results for each note on this device, including insights delivered before you stopped exploration.
- Explicit `@blog2ghost` prepares the selected note for Ghost on desktop. Preparation may save a Ghost draft or upload required media; first publication is completed in Ghost by you. Updates/restoration retain confirmation for the exact checked candidate. See the [Ghost workflow](./skills/blog2ghost/SKILL.md).

### 9. FAQ

- **The banner stays after I added a token** — wait for the settings save to finish; the open chat view refreshes when settings change.
- **An old command or right-click plugin manager disappeared** — those legacy controls were retired. Use Obsidian's own plugin/theme settings; see [historical demos](./docs/guides/historical-demos.md).
- **The first answer is slow or Memory is still preparing** — inspect the connection and Memory status. Provider latency and background preparation vary; no fixed completion time is promised.

## Update Plugins

Retired before 3.0.4. PA no longer registers the plugin updater. Use Obsidian's community-plugin settings. [Historical demos](./docs/guides/historical-demos.md) document older releases.

## Update Themes

Retired before 3.0.4. Use Obsidian's appearance settings to manage themes. [Historical demos](./docs/guides/historical-demos.md).

## Switch On/Off Plugins

Retired before 3.0.4, including the PA icon's old right-click plugin manager. Existing installed plugins and their state are preserved. Use Obsidian's settings. [Historical demos](./docs/guides/historical-demos.md).

## Obsidian Callouts

### 1. Description

Callouts are blockquotes with a format, shape, and color, adding extra annotation information to document content, such as reminders, warnings, notes, etc. Callouts originated from Microsoft Office and have been widely adopted; Obsidian also supports Callouts in Markdown syntax as shown below:

```md
> [!info] Info
> Contents
```

To help with writing and recording in Obsidian and reducing the complexity of inputting callouts syntax, the Personal Assistant plugin automatically scans and displays all callout styles supported by Obsidian (including user-customized callout styles via CSS Snippets) and also supports fuzzy search for quick location.

### 2. Use

Run **List callout for quickly insert** from the command palette, search for a style, and select it. Paste the copied callout markup into the note and edit the content. This local operation does not require a model. Older recordings are in [historical demos](./docs/guides/historical-demos.md).

### 3. Configuration

The auto-quick input of callouts feature currently has no configuration options. If you have good ideas, feel free to submit an [issue](https://github.com/edonyzpc/personal-assistant/issues) for discussion.

## Local Graph

### 1. Description

Following the Zettelkasten methodology, notes are essentially not a "technique," but a "process," a way to store and organize knowledge, expand memory, and generate new connections and ideas. Simply put, it involves collecting knowledge that interests you or that you may find useful in the future, and then processing these notes in a standardized way to create links between them. For more on note systems, you can refer to my other article: [My PKM System](https://www.edony.ink/my-pkm/).

Obsidian's Local Graph helps users view the relationships between the current note and other notes. The Personal Assistant aids in automating the display of the current note's Graph View, allowing for better structural organization and thought.

### 2. Use

Open a note, then run **hover local graph** from the command palette. Assign your own shortcut in Obsidian if useful. Graph rendering relies on Obsidian's graph capability and requires no AI model. [Historical demos](./docs/guides/historical-demos.md) show older layouts.

The default desktop popover requires the **Hover Editor** plugin because PA uses its convert-to-popover command. Enable that plugin or select **Tab** in **PA settings → Graph options**. Mobile skips the desktop popover conversion.

### 3. Configuration

The Local Graph feature of the Personal Assistant plugin provides configuration options consistent with Graph View. The configurable items include:

- Depth: the depth of the relationship with the current note;
- Show Tags: whether to display tags in the Graph View;
- Show Attachment: whether to display attachments in the Graph View;
- Show Neighbor: whether to display neighboring notes in the Graph View;
- Collapse: whether to collapse the configuration window;
- Auto Local Graph Colors: whether to automate setting node colors in Graph View;
- Enable Graph Colors: whether to customize Graph View colors. You can add color configurations based on dimensions like directory, type, tag, etc.

## Records in Specific Catalog

Obsidian's Daily Notes feature allows users to associate records with dates (such as Todo Lists, diaries, etc.). However, during daily thought records, there's a scenario for themed inspiration notes (like inspiration notes, idea memos, theme reviews, themed thoughts, etc.). I call these fleeting thoughts.

Use Quick Capture to save a thought, and Records Preview to browse a configured folder. The former startup-recording command is retired; it is not the current capture entry.

### Create Records with Templates

Choose the destination under **PA settings → Quick Capture & saving**. PA can append to a record note named by your folder and filename rules, an inbox note at a path you specify, or the current file. Run **PA: Quick Capture**, enter your text, check the destination, and save. Local capture needs no model. Optional AI post-processing is off by default and may send the captured text to the configured provider.

Configure templates for new records in PA's **Note Template** setting, or leave it empty to use the built-in default. Templates support the built-in placeholders; Templater scripts are not executed. The old `note record` demonstration does not describe the current command; see [historical demos](./docs/guides/historical-demos.md).

### Preview Record in One Tab

#### 1. Description

Reflecting on and organizing inspiration records requires a centralized place for browsing and review. The Personal Assistant provides a one-click preview of themed inspiration records, allowing quick browsing of themed records with the option to jump to a specific file for detailed organization.

#### 2. Use and configuration

Set the record folder and preview limit under **Quick Capture & saving**, then run **Preview records from configured folder**. Open an item to continue editing the original note. No model is required. See [historical demos](./docs/guides/historical-demos.md) for older recordings.

## Show Statistics

### 1. Description

To encourage daily thought recording, the Personal Assistant provides a statistics dashboard for writing activity and vault composition. It includes overview totals, daily writing activity, growth trends, and composition metrics. By default, Statistics history is stored in local Obsidian app storage on the current device; optional sync can create vault-visible history files for your normal vault sync workflow.

### 2. Use

Run **Show statistics** from the command palette. The dashboard has four views:

1. Overview;
2. Daily;
3. Growth;
4. Composition;

### 3. Configuration

PA remembers the view you select in the dashboard. Under **PA settings → Vault statistics**, you can toggle animation, show word counts below headings, include comments in counts, and sync statistics history across devices. Enabling sync creates history files in your vault for your existing sync service to transfer.

No AI model is required. [Historical demos](./docs/guides/historical-demos.md) contain the previous appearance.

## AI Summary and sharing

- Open a note and run **AI Summary** to request a summary with the configured Chat provider; note text is sent for that task.
- **AI Featured Images** generates an illustration through a compatible image service. Choose the service in **AI services & models** and set the default model, count and save folder in **Images & featured images**. Generation needs a compatible service and credits, separately from image input in Chat.

### Share Card

Select text in a note and run **Share Selection as Card** from the command palette. You can also open a card from Chat or Pagelet.

1. **Choose an appearance.** Each time you open a card, **Appearance** defaults to **Use Obsidian theme**. Choose **Light** or **Dark** to override it for this share only.
2. **Check the pages.** Click the card to enlarge it. Changing the appearance can change line breaks and page count. Enter a name in **Author** or leave it blank to use EZ.
3. **Copy or save.** **Copy current page** copies only the page in view. To save every page, choose a vault folder under **Save to** and click the save button. Each page becomes a separate PNG.

Light and Dark use a system Kai font for Chinese. If the font or a character is missing, PA falls back to the bundled Source Han Serif subset. English text and numbers use Georgia or Times New Roman when available. Code uses a monospace font.

To use Ma Shan Zheng, install the font on your device and choose **Light · Ma Shan Zheng** under **Appearance**. The option shows **unavailable** if PA cannot access the local font. PA does not download Ma Shan Zheng.

Text layout needs no AI model. If your selection references remote images, PA requests them from their hosts.

## Update Metadatas

The old automatic frontmatter updater and its command/settings were retired before 3.0.4. Existing note properties remain. Explicit Chat property-update requests are a separate current capability, governed by the note-action boundary above. [Historical demos](./docs/guides/historical-demos.md).
