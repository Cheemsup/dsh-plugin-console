# dsh-plugin-console

[简体中文](README.md) · [English](README_en.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://opensource.org/license/mit)

A sidebar plugin console for DeepSeek Harness (DSH): it collects analysis information about
plugins, sessions, and more through runtime-object analysis and raw source-file scanning, and
presents it in one panel. It also provides model-context preview, plugin-disable impact preview,
context customization for the first request, and AI-assisted analysis of plugin content.

Suggestions, questions, and criticism are welcome.

## Features

- **Plugins** — browse which plugins DSH has installed; inspect enabled status, composition
  chain, service dependencies, registered behaviour, contributed tools and context injections, and
  keep plugin behaviour and relationships inside DSH under control.
- **Capability surface** — five kinds of facts in one place: tools, context injections (prompt
  sections and runtime contexts), the skills catalog, slash commands, and network capabilities and
  connections, with each capability's details and source.
- **Plugin disable preview** — pick any plugin and preview which tools, prompt sections, skills,
  slash commands, and network capabilities would be lost if it were disabled, along with the
  difference between declared config and effective values and the dependency graph of upstream
  and downstream plugins.
- **Sessions** — trace what each session's source chain (global plugins → preset-required plugins
  → this session) brings, and read the first request's system prompt, tool schemas, injected
  messages, and more.
- **Context preview** — pick a mode, workspace, and permission preset to see the complete context
  the model will receive before the first message of a new session is sent.
- **Prompt customization** — a rule file managed by the plugin supports customizations on top of
  DSH's standard context for different modes, with a complete lifecycle for templates: toggling,
  inheritance, and cleanup.
- **AI analysis** — select the content to analyse, start a conversation and let the AI help
  interpret it, then persist the result as notes / annotations mounted on the matching entry.
  Before starting you can annotate each selected entry and choose the default first message or
  write one yourself. A mounted conclusion can then be corrected by hand with "Rewrite analysis".

## Install

```sh
# From npm
# You can also add it from DSH's built-in plugin list by entering @cheemsup/dsh-plugin-console
dsh plugin --profile <profile> add @cheemsup/dsh-plugin-console

# From GitHub
dsh plugin --profile <profile> add github:Cheemsup/dsh-plugin-console

# From a local checkout (development)
dsh plugin --profile <profile> add file:<absolute path to this repo>
```

## Screens

### Plugins

![Plugins page](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/01-plugins.png)

*The Plugins page: basic information, behavior, dependencies, and capability contributions of
plugins inside DSH.*

### Sessions

![Sessions page](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/02-sessions.png)

*The Sessions page: the plugins involved in a session and the complete first-request context.*

### Context preview

![Context preview](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/03-preview.png)

*The context preview page: answers "what will the model receive before the first message if a new
session is started now"; different workspaces and modes produce different preview results.*

### Prompt customization

![Editor](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/07-editor.png)

*The editor: after choosing a workspace and mode, customize the prompt on top of the preview and
start a session.*

### Plugin disable preview

![Plugin disable preview](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/04-disable-preview.png)

*The plugin disable preview page: simulates what changes after disabling a plugin, such as which
prompts, tools, skills, commands, and network capabilities are lost and how the impact propagates
along dependency chains.*

### Capability surface

![Capability surface · tools segment](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/05-surface-tools.png)

![Capability surface · network segment](https://raw.githubusercontent.com/Cheemsup/dsh-plugin-console/main/docs/images/06-surface-network.png)

*The capability surface: inspect tools, skills, slash commands, and network behaviour in DSH, and
trace where each capability comes from.*

## Data confidence

- **Plugins** — Rows and details come from runtime Loader entries (fiber phase, service requires/provides, effects), the snapshot's bundle / patch layers and config, and package source scanning. The registry does not record owners, so tools, injections, skill / command names, and network behaviour are attributed by scanning and marked "unowned" when nothing matches; a source registration with no runtime entry is marked "not registered at runtime" instead — the two are opposite gaps and neither may stand in for the other. Skill and command readings on a row prefer the capability surface's owner summary and fall back to the source scan only when it is unavailable.
- **Sessions** — The first request's system prompt, tool schemas, and messages come from the session log; the plugin source chain is inferred from the global → preset → session composition declarations and the session record. Live sessions expose the runtime scope; cold sessions show only records and the preset's requirements, not what this process actually mounted.
- **Context preview** — A prediction recomputed from the same config and files under the selected workspace, mode, and permission preset; attachments / images, later turns, dynamic injections such as goal / plan / schedule, and subagent first requests are out of scope.
- **Prompt customization** — The baseline is the context preview; templates, revisions, and session bindings live in this plugin's storage area, and applying registers the customization rules into the target agent scope. Customization changes model context only, not actual permissions (except for disabled tools). Edits to an existing template save themselves once typing stops; a new template still requires an explicit Save the first time.
- **Plugin disable preview** — Derived from the Loader tree, inject declarations, and patch layers: child rows cascade and dependency chains iterate to a fixed point; the capability side reads runtime catalogs and registries separately, with source scanning only filling in names and ownership; direct call sites are static evidence.
- **Capability surface** — Tools and context injections read the snapshot and source scanning; runtime entries the scan cannot attribute form their own "unowned" section, and source entries the runtime registry lacks form "not registered at runtime" (tool descriptions and parameter schemas, injection text and registration sites are statically extracted and may be incomplete). Skills / commands / network are fetched from the host on demand (skills via `ctx.skills`; commands from a live session first, with a read-only preset-scope fallback for cold sessions; network from provider / MCP / route registrations and source call sites).
- **AI analysis** — Conclusions are written back by a model in a separate analysis session after reading package source; they are **inference**. High- or medium-confidence endpoints may replace the row's main text, a low-confidence one only has "possibly" appended, and the original static value always stays in the tooltip. Per-entry annotations written before starting go into that session's task instructions (not into the chat's first message), so the model answers what you asked first; the first message is either the default sentence or one you write. "Rewrite analysis" on the conclusion banner edits the text by hand (summary / points / caveats / full content, plus the request fields for network entries): the current value becomes what you wrote, the original conclusion stays as an older version, and the author label switches from "AI inference" to "hand-edited" — confidence, evidence and run ownership are kept.

## Known limits

- **General** — Requires the host's `connection` service; without it the plugin loads but registers no routes.
- **Plugins** — "Capability contributions" come from source scanning: a name existing there does not mean it is registered in the current session; only prompt contributions with a target in the first-request assembly get a preview action, while other scopes show registration sites and source only. The scan derives its entry from the package manifest (`exports` / `main`, no longer assuming `lib/`), and caps files, characters, and time: when it truncates, or when a name is generated at runtime, the "source scan" field and the "incomplete scan" tag say so — "not listed" therefore does not mean "absent". Activity counts tool calls only (last 7 days, at most 20 sessions by default, **experimental**); plugins that only provide services or listen to events have no call counts.
- **Sessions** — Cold sessions have no fiber: they show recorded facts and the preset's plugins, not what this process actually mounted.
- **Context preview** — A prediction, not a record; attachments / images, later turns, dynamic injections such as goal / plan / schedule, and subagent first requests are all out of scope.
- **Prompt customization** — Affects model context only, never actual permissions (except disabled tools); clearing template data only removes persisted records, and running sessions keep what they registered.
- **Plugin disable preview** — Derived; it does not disable anything or simulate an unload, and "lost" only means no other owner; the result describes the state "after the plugin is disabled and DSH restarts". Config layers show declarations and effective values only; patch merge semantics are not public. Skill / command catalogs depend on the workspace and mode, and registrations that live under a workspace directory (project-level skills, for example) are not visible; when a catalog or registry cannot be read, source-scanned names are listed as "unverified" and are not counted as lost; when the target's source scan is incomplete (capped, or names generated at runtime), the "capabilities lost" block says so up front, so "not listed" is not read as "not lost".
- **Capability surface** — No network request traffic is recorded: source call sites do not prove a request happened, and fetch is not intercepted, nor are proxy logs read. Plugins that rewrite `globalThis.fetch` / `WebSocket` or spawn a proxy child process get a separate "global rewrite (static evidence)" group inside direct egress: it says who changed every egress, not that the rewrite took effect. MCP lists only servers loaded in `mcpManager`; a bridge declared in config whose row is stopped is marked "row disabled". The slash-command directory covers host commands plus user-invocable skills. When the specified session is inactive (or none is specified), the slash-command directory fallback does not read what is registered in the session scope; only when no scope can be read at all does it fall back to source scanning.
- **AI analysis** — Source related to the selected entries is read and interpreted by the model during analysis. Conclusions are written to this plugin's separate `plugin_console_insights` storage area; when storage is unavailable they last only for the current run. The analysis session is an ordinary DSH session: deleting it does not delete the conclusions, and expired conclusions are not re-run automatically. A change to the plugin's code marks its conclusions "possibly stale" even at the same version; conclusions that no longer attach to the current scan are gathered under "Invalid conclusions" at the top of the AI Analysis page, where you can delete them one by one or in bulk. Deleting a single conclusion also removes that item's older versions, with no fallback to an older one; withdrawing an analysis deletes the batch of conclusions that session produced and stops that session from writing further conclusions.

## Development

Architecture and constraints live in [CLAUDE.md](CLAUDE.md); UI rules in
[docs/design-ui.md](docs/design-ui.md).

## License

MIT
