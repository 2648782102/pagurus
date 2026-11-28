---
description: "The Boss board: the Conchbase Runtime's projects, workers, attention requests, and recent reports as a right-Sidebar tab beside the conversation."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-boss-command

English | [中文](README.zh.md)

## Summary

Answer "what is my organisation doing right now" without leaving the conversation, and look anything up in the organization when you need the detail. The board is a right-Sidebar tab — running workers, projects with work in flight, anything waiting on a person, the latest reports. Projects, Staff, and Reports are full centre pages reached from the sidebar. All four read one Host-forwarded document, so a tick costs one request and no two surfaces disagree. Every row is a fact the Runtime published; nothing is derived locally beyond counting, ordering, and formatting.

## Table of Contents

- [What it registers](#what-it-registers)
- [Where the data comes from](#where-the-data-comes-from)
- [How the board reads a session](#how-the-board-reads-a-session)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="what-it-registers"></a>
## What it registers

- **The type** — `ctx.sidebarRightTabs.register(...)` with kind `boss-command`, id `@deepseek-ai/dsh-client-ui-boss-command`, band `builtin`, no resource patterns, one guide entry, and `home: true`. The `home` mark asks the right Sidebar to open this page, rather than the guide, in a pane with no saved tabs.
- **The body** — the keyed `sidebar.right.pane.tab` seat under that id: counts, the attention section, live projects with their workers, and the recent reports.
- **The chip title** — the keyed `sidebar.right.pane.tab.title` seat under the same id.
- **Three centre pages** — `main` panels keyed `projects`, `staff`, and `reports`, each with a `sidebar.panellist` row (orders 10, 20, 30) and its own glyph. They are the full record: every project including the archive, the whole roster, every report the Runtime kept.
- **The navigation row back to the Conversation** — ui-sidebar's own `dialog` row, not part of this package; it exists because a `main` panel replaces the centre and nothing else clears it.
- **The copy** — the `bossCommand` locale namespace.

The [registration](src/client/index.ts) wires the [definition](src/client/definition.ts), the [panel](src/client/BossCommandPanel.tsx), and the [view model](src/client/model.ts).

<a id="where-the-data-comes-from"></a>
## Where the data comes from

One same-origin GET to `/v1/boss-command`, registered by the Host's Session controller. The Runtime binds loopback on its own port, so a page fetch would be cross-origin; the Host forwards the one projection it needs and the page never learns the Runtime's address. The route is owner-only, like every other Host route.

`createOrganizationSource` owns the read for every surface: a reference count starts the four-second poll on the first reader and stops it on the last, so a deployment that opens one page pays for one page and one that opens none pays nothing. A failed read keeps the last good document on screen and reports the failure beside it — a board that blanks on one dropped request reports a problem the organization does not have.

The response is the Runtime's organization session verbatim — `bossSession`, `projects`, `workers`, `delegations`, `reports`, `attentionRequests` — plus each report's retained `summary` when the Runtime kept one. Re-shaping it here would create a second contract to keep.

<a id="how-the-board-reads-a-session"></a>
## How the board reads a session

- **Counts** — running projects, total projects, and open attention requests are three separate numbers; a project does not stand in for a worker, and an answered request is history rather than something waiting on a person.
- **Projects** — only a project with work in flight, or a worker waiting on a person, is drawn. A deployed Runtime accumulates one archived project per finished task, and listing them pushed live work and reports off the board; the closed count stays in the counts strip and the panel names it in one line.
- **Workers** — four activities a reader can act on: working, idle, waiting on you, stopped. An offboarded or offline worker reads as retired, not as failed, because archiving a project offboards its staff.
- **Reports** — newest first, six at most, each with its state, worker, project, and a bounded preview of the body. A report the Runtime kept no body for says so rather than showing an invented placeholder.
- **Titles** — a readable slug is title-cased; a Runtime-minted hex id reads as a short reference, because forty characters of hash name nothing.
- **Pages** — the project page lists everything with live work first (a search list, not an alarm), and dims a closed project without hiding it. The staff page orders by what a reader can act on — waiting on you, working, idle, stopped — and shows each worker's project and model. The report inbox holds every retained report newest first, with each body in full.

<a id="model-experience"></a>
<a id="model-experience"></a>
## Model Experience

None, as this package draws a read-only board over the Runtime's published organization projection and registers nothing model-facing.

#### KV Cache effect

None; the board polls one projection read and assembles no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The projection is a snapshot, not a stream: the board polls every four seconds while it is the visible tab and stops when hidden.
- Attention rows name the worker and project that raised them. The question body is not published yet, so the board cannot show what is being asked — answer it in the Boss conversation.
- The board reads the whole organisation, not one project. Per-project detail needs a second published view rather than a larger snapshot.
