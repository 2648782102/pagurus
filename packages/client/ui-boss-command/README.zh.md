---
description: "Boss 指挥台：Conchbase Runtime 发布的项目、员工、Attention 与最近汇报，作为会话旁的右侧栏页面。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-boss-command

[English](README.md) | 中文

## 概要

不离开对话就能回答「现在组织在忙什么」，需要细节时也能把组织翻一遍。指挥台是右侧栏的一个页面——执行中的员工、正在推进的项目、需要你处理的事项、最近的汇报。项目、员工、汇报是左侧栏进入的三个整页。四者读同一份由 Host 转发的文档，一次轮询只发一个请求，也不会各说各话。每一行都是 Runtime 发布的事实，本地只做计数、排序与排版。

## 目录

- [注册了什么](#注册了什么)
- [数据从哪里来](#数据从哪里来)
- [如何读一份会话](#如何读一份会话)
- [模型体验](#模型体验)
- [已知限制](#已知限制)

-----

<a id="注册了什么"></a>
## 注册了什么

- **类型** — `ctx.sidebarRightTabs.register(...)`，kind 为 `boss-command`，id 为 `@deepseek-ai/dsh-client-ui-boss-command`，band 为 `builtin`，不认领资源地址，带一个引导入口，并标记 `home: true`：没有已保存标签页的面板默认打开本页，而不是引导页。
- **正文** — 该 id 下的 `sidebar.right.pane.tab` 座位：计数、需要你处理、进行中的项目及其员工、最近汇报。
- **标签标题** — 同一 id 下的 `sidebar.right.pane.tab.title` 座位。
- **三个整页** — key 为 `projects`、`staff`、`reports` 的 `main` 面板，各自带一个 `sidebar.panellist` 行（order 10、20、30）和自己的字形。它们是完整记录：所有项目（含归档）、全部员工、Runtime 保留的全部汇报。
- **文案** — `bossCommand` 语言命名空间。

<a id="数据从哪里来"></a>
## 数据从哪里来

一个同源 GET：`/v1/boss-command`，由 Host 的 Session 控制器注册。Runtime 绑定在自己端口的回环地址上，页面直接请求会跨域；Host 转发这一份投影，页面因此不需要知道 Runtime 的地址。该路由与其它 Host 路由一样仅限属主。

响应就是 Runtime 的组织会话本身——`bossSession`、`projects`、`workers`、`delegations`、`reports`、`attentionRequests`——并在 Runtime 保留了正文时带上每条汇报的 `summary`。在这里重新塑形只会多出一份要维护的契约。

<a id="如何读一份会话"></a>
## 如何读一份会话

- **计数** — 进行中的项目、项目总数、待处理的 Attention 是三个独立的数字：项目不等于员工，已答复的请求属于历史而不是待办。
- **项目** — 只画有工作在推进、或有员工等待你的项目。部署中的 Runtime 每完成一个任务就多一个归档项目，全部列出会把进行中的工作和汇报挤出视野；归档数量仍在计数条里，面板用一行说明。
- **员工** — 读者能据以行动的四种状态：执行中、空闲、等待你、已中断。已下线（offboarded/offline）读作退出，而不是失败——归档项目会下线它的员工。
- **汇报** — 最新在前，最多六条，每条带状态、员工、项目和截断的正文预览。Runtime 没有保留正文时如实说明，而不是编造占位文字。
- **标题** — 可读的 slug 转成标题式；Runtime 生成的十六进制 id 显示为短引用，因为四十个字符的哈希命名不了任何东西。

<a id="model-experience"></a>
## 模型体验

无。指挥台是一个只读界面，只读取 Runtime 已发布的投影，不注册任何面向模型的工具、提示或上下文。

#### KV Cache effect

无；指挥台只轮询一次投影读取，不组装任何模型请求。

## 已知限制

<a id="known-limitations"></a>

- 这份投影是快照而不是流：指挥台在可见时每四秒轮询一次，隐藏时停止。
- Attention 行给出提出它的员工与项目。问题正文尚未发布，因此面板无法显示在问什么——请在 Boss 会话里回答。
- 指挥台读的是整个组织，不是一个项目。按项目查看需要第二份已发布的视图，而不是把快照做大。
