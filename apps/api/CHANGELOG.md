# @semestra/api

## 2.22.0

### Patch Changes

- cd9b367: <!-- area: imports -->
  <!-- en -->
  Fixed calendar file imports leaving out some events.
  <!-- zh -->
  修复导入日历文件时漏掉部分事件的问题。
- 9c96dbf: <!-- area: self-hosting -->
  <!-- en -->
  Fixed failed backups leaving files that fill up the disk.
  <!-- zh -->
  修复备份失败后残留文件占用磁盘的问题。
- d5ba2c6: <!-- area: imports -->
  <!-- en -->
  Fixed recognizing content from long course files and from files that were not indexed.
  <!-- zh -->
  修复从超过 60 页或未读取的课程文件识别内容失败。
- 9e919ef: <!-- area: calendar -->
  <!-- en -->
  Fixed a rescheduled class ending before it starts after its weekly time changed.
  <!-- zh -->
  修复修改每周上课时间后，改过期的那次课结束早于开始的问题。
- 213ad3d: <!-- area: general -->
  <!-- en -->
  Fixed a server error when a web address or list position was malformed.
  <!-- zh -->
  修复网址或列表翻页位置格式有误时服务器出错的问题。
- 13a2b06: <!-- area: sem -->
  <!-- en -->
  Fixed empty confirmation cards for sticky notes, habit check-ins and cards.
  <!-- zh -->
  修复便签、习惯打卡和卡片操作的确认卡片为空白。
- fb4ff0a: <!-- area: tasks -->
  <!-- en -->
  Fixed a reminder showing up twice after moving it between two programs in Apple Reminders.
  <!-- zh -->
  修复在 Apple 提醒事项中把提醒移到另一个 Program 后出现两条的问题。
- 4163796: <!-- area: notifications -->
  <!-- en -->
  Fixed repeated "starts now" reminders and daily summaries that were sometimes not sent.
  <!-- zh -->
  修复“现在开始”提醒重复发送，以及每日摘要偶尔漏发。
- f2d62d1: <!-- area: canvas -->
  <!-- en -->
  Fixed an error when listing announcements after a time given without a time zone.
  <!-- zh -->
  修复按不带时区的时间查公告时出错。
- c090aba: <!-- area: general -->
  <!-- en -->
  Fixed a server error when the same thing was created twice at once.
  <!-- zh -->
  修复同时重复创建时服务器出错的问题。
- ca08c06: <!-- area: general -->
  <!-- en -->
  Fixed slow or failing pages when a date was in a year like 1 or 9999.
  <!-- zh -->
  修复日期年份过早或过晚（如 1 年、9999 年）时页面很慢或打不开的问题。

## 2.21.0

### Minor Changes

- 4cc303f: <!-- area: data -->
  <!-- en -->
  Backups now include your AI usage records; restoring a backup never counts them twice.
  <!-- zh -->
  备份新增 AI 用量记录，恢复时不会重复计算。
- bf5ac1d: <!-- area: data -->
  <!-- en -->
  Backups can now include your API keys and LMS sign-ins, encrypted with a password you choose, so you don't have to enter them again after restoring.
  <!-- zh -->
  备份可以选择包含 API 密钥和 LMS 登录，用你设置的密码加密，恢复后不用重新填写和登录。
- 296e603: <!-- area: data -->
  <!-- en -->
  Backups with files now carry the text read from them, scans included, so restored files, LMS files too, are searchable without being read again.
  <!-- zh -->
  包含文件的备份会带上从文件中读取的文字（包括扫描件），恢复后不用重新读取就能搜索，LMS 文件也一样。

### Patch Changes

- 8373cdb: <!-- area: data -->
  <!-- en -->
  Fixed: staying on the setup screen after restoring a backup from it.
  <!-- zh -->
  修复在新手引导中恢复备份后停在引导页。

## 2.20.0

### Patch Changes

- b102bab: <!-- area: files -->
  <!-- en -->
  Announcement attachments no longer disappear from course files when a sync only partly succeeds.
  <!-- zh -->
  修复同步部分失败时，公告附件可能从课程文件中消失的问题
- cc20902: <!-- area: canvas -->
  <!-- en -->
  LMS sync is faster.
  <!-- zh -->
  优化 LMS 同步速度
- 61c9868: <!-- area: self-hosting -->
  <!-- en -->
  The server starts faster and uses less memory.
  <!-- zh -->
  优化服务器启动速度和内存占用
- 1245ad4: <!-- area: api -->
  <!-- en -->
  AI apps connected over MCP make fewer mistakes: a wrong argument is reported instead of ignored, and long results come in pages.
  <!-- zh -->
  优化 MCP 工具：参数写错时会报错而不再忽略，较长的结果分页返回
- 1245ad4: <!-- area: api -->
  <!-- en -->
  Fixed importing from AI apps connected over MCP: a syllabus shared in the chat can now be imported, without allowing the app to delete data.
  <!-- zh -->
  修复通过 MCP 导入文档：聊天里分享的课程大纲可以直接导入，也不再需要允许删除数据
- cc20902: <!-- area: files -->
  <!-- en -->
  Course files now download while earlier files are being read, and interrupted downloads retry automatically.
  <!-- zh -->
  优化课程资料读取：边下载边解析，临时故障自动重试

## 2.19.2

No changes in this release.

## 2.19.1

### Patch Changes

- c4e181d: <!-- area: general -->
  <!-- en -->
  Reduced server memory use.
  <!-- zh -->
  优化了服务端内存占用。
- 92b96be: <!-- area: general -->
  <!-- en -->
  Improved server response speed.
  <!-- zh -->
  优化了服务端响应速度。
- fe64409: <!-- area: general -->
  <!-- en -->
  Fixed changes occasionally failing to save when the server is busy.
  <!-- zh -->
  修复服务器繁忙时偶尔保存失败。
- fe8cf2a: <!-- area: self-hosting -->
  <!-- en -->
  Lower server memory use over long uptimes.
  <!-- zh -->
  优化服务器长时间运行的内存占用。
- 5a92ec5: <!-- area: canvas -->
  <!-- en -->
  Faster Canvas syncs.
  <!-- zh -->
  优化 Canvas 同步速度。

## 2.19.0

### Patch Changes

- 6ec3a16: <!-- area: general -->
  <!-- en -->
  Fixed request errors reported as server errors
  <!-- zh -->
  修复请求错误被误报为服务器出错
- 55ba58d: <!-- area: general -->
  <!-- en -->
  Refreshing after edits is faster
  <!-- zh -->
  优化修改后的刷新
- 902eec5: <!-- area: canvas -->
  <!-- en -->
  Improved refreshing while a large course syncs
  <!-- zh -->
  优化同步大课时的刷新

## 2.18.0

### Patch Changes

- a150497: <!-- area: sem -->
  <!-- en -->
  Routine runs no longer fill the conversation list.
  <!-- zh -->
  优化自动任务的运行对话，不再挤进对话列表。
- b5c5331: <!-- area: sem -->
  <!-- en -->
  Improved the routine dialog.
  <!-- zh -->
  优化自动任务对话框。
- c31d8b8: <!-- area: sem -->
  <!-- en -->
  Improved the routine limit hint.
  <!-- zh -->
  优化自动任务的启用上限提示。

## 2.17.1

### Patch Changes

- 982b60d: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  New term opens in a dialog and points out terms that overlap or share a name.
  <!-- zh -->
  优化新建学期，改为对话框，并提示日期重叠或重名的学期。

## 2.17.0

### Minor Changes

- 1676e9f: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Add an assignment to the gradebook from its details.
  <!-- zh -->
  可以在作业详情里把作业加入成绩册。
- 0d22368: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  A to-do's term now follows its course and due date automatically; to-dos with no course and no due date show in every term.
  <!-- zh -->
  待办的学期改为按课程和截止日期自动确定；没有课程也没有截止日期的待办在每个学期都会显示。
- 613eb83: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The first day of the week is now an account setting, and week numbers follow it on the web, in calendar subscriptions and in reminders. "Follow language" is gone: Chinese accounts keep Monday and others start on Sunday; if your interface language is "Follow browser", check it in Settings → Language and time.
  <!-- zh -->
  一周起始日改为账户设置，网页、订阅日历和提醒的周次都按它划分。去掉了“跟随语言”：中文账户仍从周一开始，其他从周日开始；界面语言是“跟随浏览器”的，请在设置 → 语言与时间里确认。

### Patch Changes

- 4091d6a: <!-- area: notifications -->
  <!-- en -->
  Fixed reminders still coming for a deleted course or term, and after restoring a backup.
  <!-- zh -->
  修复删除课程或学期后提醒仍会发出，以及恢复备份后提醒不更新。
- 53bef12: <!-- area: tasks -->
  <!-- en -->
  Fixed reopened assessment to-dos being checked off again, and overdue marks going stale on a page left open.
  <!-- zh -->
  修复考核待办重新打开后又被勾掉，以及页面开着时逾期标记不更新。
- 043cae2: <!-- area: imports -->
  <!-- en -->
  Fixed a syllabus that doesn't say how long the course runs proposing to shorten a full-year course.
  <!-- zh -->
  修复大纲没写课程时长时，导入审核误提议把全年课改短。
- 043cae2: <!-- area: imports -->
  <!-- en -->
  Fixed deadlines read from a syllabus losing their place.
  <!-- zh -->
  修复从课程大纲读到的截止事项丢失地点。
- f4b79bd: <!-- area: general -->
  <!-- en -->
  Fixed background work that could fail after pausing for a few seconds.
  <!-- zh -->
  修复后台任务偶尔停顿几秒后失败。
- f0f5487: <!-- area: ai -->
  <!-- en -->
  Lower server memory use.
  <!-- zh -->
  优化服务器内存占用。
- 1676e9f: <!-- area: canvas -->
  <!-- en -->
  Fixed to-dos worth no points not being addable to the gradebook.
  <!-- zh -->
  修复没有分值的待办无法加入成绩册。
- 7101576: <!-- area: canvas -->
  <!-- en -->
  Fixed course link suggestions picking the wrong term's Canvas course, including when the course opens a few days before the term.
  <!-- zh -->
  修复课程关联建议选错学期的 Canvas 课程（包括课程比学期早几天开课的情况）。
- dcf9347: <!-- area: canvas -->
  <!-- en -->
  Faster LMS syncing, and pages stay responsive while it runs.
  <!-- zh -->
  优化 LMS 同步时的速度与页面响应。
- dba9e74: <!-- area: courses -->
  <!-- en -->
  Fixed new programs sometimes losing the grading scale chosen at setup or their class types.
  <!-- zh -->
  修复新建 Program 偶尔丢失选好的绩点换算表或课程类型。
- 85929a7: <!-- area: notifications -->
  <!-- en -->
  Faster saving while reminders are being planned.
  <!-- zh -->
  优化提醒计划时保存修改的速度。
- e97e8a3: <!-- area: tasks -->
  <!-- en -->
  Apple Reminders now syncs every task in Inbox and in lists for every term, including next term's, and leaves out only tasks for courses that are over.
  <!-- zh -->
  Apple 提醒事项现在会同步未归类和不分学期列表里的全部待办（包括下学期的），只不同步已结课课程的待办。
- 820c30b: <!-- area: files -->
  <!-- en -->
  Faster uploads of many files at once: each file shows as soon as it is in.
  <!-- zh -->
  优化一次上传多个文件：每个文件传完就显示在列表里。

## 2.16.1

### Patch Changes

- ece54da: <!-- area: files -->
  <!-- en -->
  More accurate file search.
  <!-- zh -->
  优化了文件搜索的准确度。

## 2.16.0

### Minor Changes

- 507be7c: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Better Sem answers: clearer formulas, headings, tables and sources, and Retry when an answer stops or fails.
  <!-- zh -->
  优化了 Sem 回答的显示：公式、标题、表格和引用更清楚，回答中断或出错时可直接重试。
- 735e522: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Better Sem approvals: its changes are listed under the answer, and deletes say what goes with them.
  <!-- zh -->
  优化了 Sem 的审批：回答下方列出所做的修改，删除时写明一并删除的内容。
- b28d47a: <!-- area: sem -->
  <!-- en -->
  Pick the model for each Sem conversation.
  <!-- zh -->
  Sem 的每个对话可以选择模型。
- 23fe50d: <!-- area: sem -->
  <!-- en -->
  Sem can send you notifications; routines notify you only when something needs you.
  <!-- zh -->
  Sem 可以给你发通知，自动任务只在需要时通知你。

### Patch Changes

- 5bdd1b0: <!-- area: ai -->
  <!-- en -->
  Updated the recommended OpenAI and Gemini models; model lists show only models that fit each use.
  <!-- zh -->
  更新了 OpenAI 和 Gemini 的推荐模型，模型列表只显示适合当前用途的模型。
- 5bdd1b0: <!-- area: files -->
  <!-- en -->
  Faster file content search.
  <!-- zh -->
  优化了文件内容搜索速度。

## 2.15.0

No changes in this release.

## 2.14.0

### Minor Changes

- 370454d: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Course material settings are now set per program.
  <!-- zh -->
  课程资料的同步设置改为按 Program 设置。
- 370454d: <!-- area: settings -->
  <!-- improved -->
  <!-- en -->
  Settings are easier to find: one sidebar lists your account, AI, your program, terms and courses, and search finds any setting.
  <!-- zh -->
  优化了设置的分类：所有设置都在同一个侧边栏里，搜索能找到任何一项设置。

### Patch Changes

- 370454d: <!-- area: calendar -->
  <!-- en -->
  Calendar display settings now apply to all your programs.
  <!-- zh -->
  日历的显示设置改为对所有 Program 生效。
- 370454d: <!-- area: sem -->
  <!-- en -->
  "Cache duration" moved to the Anthropic provider's settings.
  <!-- zh -->
  “缓存时长”移到了 Anthropic 服务商的设置里。

## 2.13.0

### Minor Changes

- 51b2c94: <!-- area: sem -->
  <!-- en -->
  Choose how long Sem conversations stay cached with Anthropic.
  <!-- zh -->
  支持设置 Sem 对话在 Anthropic 的缓存时长。
- bbeb9c5: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Faster server responses and lower memory use.
  <!-- zh -->
  优化了服务器响应速度和内存占用。

### Patch Changes

- 89a4f89: <!-- area: ai -->
  <!-- en -->
  Faster opening of the AI models settings.
  <!-- zh -->
  优化了 AI 模型设置的打开速度。
- 4a2c730: <!-- area: ai -->
  <!-- en -->
  More accurate AI cost estimates.
  <!-- zh -->
  优化了 AI 费用估算的准确性。
- a4992b0: <!-- area: files -->
  <!-- en -->
  Fixed files sometimes failing to be read.
  <!-- zh -->
  修复了文件读取偶尔失败的问题。
- 6a146d3: <!-- area: self-hosting -->
  <!-- en -->
  Fixed the server sometimes not stopping when restarted.
  <!-- zh -->
  修复了重启服务器时偶尔停不下来的问题。
- 8d7d66f: <!-- area: self-hosting -->
  <!-- en -->
  Faster queries on older SQLite versions.
  <!-- zh -->
  优化了较旧 SQLite 上的查询速度。

## 2.12.0

### Minor Changes

- e86b8b2: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  Self-hosted: manage lists from Apple Reminders.
  <!-- zh -->
  自部署版支持在 Apple 提醒事项中管理列表。

### Patch Changes

- b5c26a0: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  AI usage details are kept for this month and the 12 full months before it.
  <!-- zh -->
  AI 用量明细保留本月和之前的 12 个完整月。
- a5e6fe1: <!-- area: general -->
  <!-- en -->
  Faster loading of pages and dialogs.
  <!-- zh -->
  优化了页面和对话框的打开速度。
- 1347078: <!-- area: canvas -->
  <!-- en -->
  Faster Canvas sync and sync status.
  <!-- zh -->
  优化了 Canvas 同步和同步状态的加载速度。
- ea562e9: <!-- area: calendar -->
  <!-- en -->
  Faster update checks for calendar subscriptions.
  <!-- zh -->
  优化了日历订阅的更新检查速度。
- 7b45663: <!-- area: courses -->
  <!-- en -->
  Faster deletion of programs and terms.
  <!-- zh -->
  优化了删除 Program 和学期的速度。
- fb36158: <!-- area: sem -->
  <!-- en -->
  Faster Sem replies in conversations with long attached documents.
  <!-- zh -->
  优化了附有长文档时 Sem 的回答速度。
- a0e899c: <!-- area: files -->
  <!-- en -->
  Faster uploads of several files at once.
  <!-- zh -->
  优化了多个文件一起上传的速度。
- d527a91: <!-- area: imports -->
  <!-- en -->
  Faster imports and bulk adding.
  <!-- zh -->
  优化了导入和批量添加的速度。
- 3c1dd37: <!-- area: imports -->
  <!-- en -->
  Faster edits while reviewing an import.
  <!-- zh -->
  优化了导入审核时修改条目的速度。
- 53de7cd: <!-- area: self-hosting -->
  <!-- en -->
  Lower server CPU usage when idle.
  <!-- zh -->
  优化了服务器空闲时的 CPU 占用。
- c5e3ceb: <!-- area: files -->
  <!-- en -->
  Faster loading of the “Processing files” status.
  <!-- zh -->
  优化了“处理文件”状态的加载速度。
- ea562e9: <!-- area: tasks -->
  <!-- en -->
  Faster syncing with Apple Reminders.
  <!-- zh -->
  优化了与 Apple 提醒事项的同步速度。
- 3759397: <!-- area: files -->
  <!-- en -->
  Faster re-reading of updated course files, with less AI usage.
  <!-- zh -->
  优化了课程文件更新后的重新读取速度，并减少 AI 用量。
- cd948e7: <!-- area: files -->
  <!-- en -->
  Faster search for short words in course files.
  <!-- zh -->
  优化了课程文件短关键词搜索速度。
- 3f635fb: <!-- area: self-hosting -->
  <!-- en -->
  Fixed a memory leak in Sem.
  <!-- zh -->
  修复了 Sem 内存泄漏问题。
- 1b57413: <!-- area: self-hosting -->
  <!-- en -->
  Lower disk usage of the database log.
  <!-- zh -->
  优化了数据库日志的磁盘占用。

## 2.11.0

### Minor Changes

- 966f24e: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Before a course leaves a term, whether you remove it or delete the term, you're told which of its classes there will be deleted; Sem's confirmation says the same.
  <!-- zh -->
  课程离开学期前（移出课程或删除学期），会先写明它在该学期将被删除的课表；Sem 的确认卡片也一样。
- 9448766: <!-- area: api -->
  <!-- improved -->
  <!-- en -->
  Confirmation forms in MCP clients read like Sem's cards: new tasks and classes show their due dates and class times, and priorities, repeats and weekdays are in words.
  <!-- zh -->
  MCP 客户端里的确认表单与 Sem 的确认卡片读起来一样：新建的待办和上课时间会写出截止时间与上课时间，优先级、重复规则、星期也不再是原始值。

### Patch Changes

- 92e95c6: <!-- area: canvas -->
  <!-- en -->
  When the same LMS course is linked in two Programs, each Program now gets its own to-dos for its assignments.
  <!-- zh -->
  同一门 LMS 课程关联到两个 Program 时，每个 Program 的作业都有各自的待办。

## 2.10.1

No changes in this release.

## 2.10.0

### Minor Changes

- b18646d: <!-- area: canvas -->
  <!-- en -->
  Flag important announcements, search them, and add one to your to-dos.
  <!-- zh -->
  重要公告可以标记、搜索，也可以一键加入待办。
- 11f001a: <!-- area: sem -->
  <!-- en -->
  Sem no longer stops after a fixed number of actions, so long tasks such as setting up a whole term can finish in one go.
  <!-- zh -->
  Sem 不再在执行固定数量的操作后停下，整个学期的设置这类长任务可以一次完成。
- e4a48f9: <!-- area: tasks -->
  <!-- en -->
  Tasks can have a location, such as an exam room, which also syncs with Apple Reminders.
  <!-- zh -->
  待办可以记录地点（如考场），并与 Apple 提醒事项同步。

### Patch Changes

- e7243b1: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  Import reviews are a simpler list grouped by course: click any value to see the words it was read from and change it.
  <!-- zh -->
  导入审核改为按课程分组的简洁列表，点任意一个值即可查看它出自原文的哪句话并直接修改。

## 2.9.0

### Minor Changes

- 1bb63dc: <!-- area: ai -->
  <!-- en -->
  Set a monthly AI spending limit. Once it is reached, background AI work pauses until next month, while everything you start yourself keeps working.
  <!-- zh -->
  可设置每月 AI 费用上限。达到后，后台 AI 工作暂停至下月，你主动发起的操作不受影响。
- d514a1c: <!-- area: canvas -->
  <!-- en -->
  When an announcement moves a deadline, a class or an exam, the change is listed in the sync status for you to review and import.
  <!-- zh -->
  公告中提到截止时间、上课或考试的变化时，会列在同步状态中，核对后即可导入。
- 2ddaf0e: <!-- area: imports -->
  <!-- en -->
  Importing a syllabus or text again shows changed tasks and events as updates, with each old and new value to accept or leave out.
  <!-- zh -->
  再次导入大纲或文字时，有变化的待办和事件显示为更新，逐项列出旧值和新值，可分别决定是否采用。
- 38d1eb3: <!-- area: api -->
  <!-- en -->
  In MCP clients that support forms, Semestra asks you to confirm deletions, batch changes and imports, lets you pick a course when it is unclear, and lets you settle import conflicts item by item.
  <!-- zh -->
  在支持表单的 MCP 客户端中，删除、批量修改与导入前会请你确认；课程不明确时可直接选择；导入冲突可逐项决定保留或覆盖。
- db80378: <!-- area: general -->
  <!-- en -->
  Search tasks, assessments and files from the command palette (⌘K), grouped by kind.
  <!-- zh -->
  命令面板（⌘K）可以搜索待办、考核和文件，结果按类型分组。
- e5265f3: <!-- area: tasks -->
  <!-- en -->
  Paste an announcement or email into a new task to import the deadlines and events in it, checked before they're added.
  <!-- zh -->
  把公告或邮件粘贴到新待办里，即可导入其中的截止日期和日程，核对后再添加。
- 6c05c73: <!-- area: courses -->
  <!-- en -->
  On a phone, a new Courses tab shows your GPA and this term's courses; each course opens its overview, grades, files and announcements, and notifications open there.
  <!-- zh -->
  手机上新增“课程”标签，可以查看 GPA 和本学期的课程；点开课程即可查看概览、成绩、文件和公告，通知也会直接打开对应页面。
- 5050b51: <!-- area: plugins -->
  <!-- en -->
  On a phone, Today lists your habits so you can check them in with a tap.
  <!-- zh -->
  手机上的“今天”会列出习惯，点一下即可打卡。
- 57e93c1: <!-- area: sem -->
  <!-- en -->
  When Sem applies an import that differs from what you already have, you can choose item by item whether to keep it or take the import.
  <!-- zh -->
  Sem 应用导入时，与已有内容不同的部分可逐项选择保留或采用导入的内容。
- 6f8d4d8: <!-- area: general -->
  <!-- en -->
  One color picker everywhere, with clearer colors that are easier to tell apart, a built-in custom color panel, and more colors for grade categories, habits and sticky notes.
  <!-- zh -->
  全应用统一的颜色选择：颜色更分明、易于区分，新增应用内自定义取色面板，成绩分类、习惯和便签也有了更多颜色。

### Patch Changes

- ff07ac6: <!-- area: imports -->
  <!-- en -->
  Dates pasted as text now update events imported earlier from a syllabus or timetable image instead of adding duplicates.
  <!-- zh -->
  粘贴文字中的日期会更新之前从教学大纲或课表图片导入的事件，不再重复添加。

## 2.8.0

### Minor Changes

- 6b8cb10: <!-- area: files -->
  <!-- en -->
  Handwritten notes and notes written on slides are now recognized and searchable; PDFs read before can be read again from AI settings.
  <!-- zh -->
  手写笔记和课件上的手写批注现在也能识别和搜索，之前读取过的 PDF 可在 AI 设置中重新识别。
- 6b8cb10: <!-- area: api -->
  <!-- en -->
  MCP clients that can see images can now view the pages of course files.
  <!-- zh -->
  能看图的 MCP 客户端现在可以查看课程文件的原页面。

### Patch Changes

- 7b892d2: <!-- area: sem -->
  <!-- en -->
  Fixed math in answers that was shown as raw LaTeX.
  <!-- zh -->
  修复回答中的数学公式显示为 LaTeX 源码的问题。

## 2.7.5

### Patch Changes

- 031c181: <!-- area: files -->
  
  <!-- en -->
  Ask Sem about a file right beside its preview, with citations that turn to the cited page.
  
  <!-- zh -->
  预览文件时可以在旁边直接就这份文件向 Sem 提问，点回答里的出处即可翻到对应页面。
- 6424b46: <!-- area: canvas -->
  <!-- en -->
  LMS sync is faster: several courses sync side by side and each course needs fewer requests.
  <!-- zh -->
  LMS 同步更快：多门课程可同时同步，每门课需要的请求也更少。
- f9cf3ad: <!-- area: grades -->
  <!-- en -->
  The gradebook now shows each Canvas assignment's submission status, filters by To do, Awaiting grade and Graded like the Canvas tab, sorts by score, and opens assignments in Canvas; excused assignments no longer count.
  <!-- zh -->
  成绩册新增 Canvas 作业的提交状态，可按待完成、待出分、已出分筛选（与 Canvas 页签一致）、按得分排序并在 Canvas 中打开作业；免交的作业不再计入成绩。

## 2.7.4

No changes in this release.

## 2.7.3

### Patch Changes

- 8a9ac7b: <!-- area: canvas -->
  <!-- en -->
  Course materials linked only from a course's front page now sync, even when the instructor hides Files and Pages.
  <!-- zh -->
  老师隐藏了文件和页面栏目时，只从课程首页链接的资料现在也会同步。
- 18fb36a: <!-- area: canvas -->
  <!-- en -->
  The course syllabus and announcement attachments now sync into course files, along with course files linked from assignments, announcements and calendar events. You can choose which of these come in under Course materials settings.
  <!-- zh -->
  课程大纲和公告附件现在会同步到课程文件，作业、公告和日历事件中链接的课程文件也会一并带入。可在课程资料设置中选择要带入哪些。

## 2.7.2

### Patch Changes

- eaed8fe: <!-- area: canvas -->
  <!-- en -->
  Courses whose instructor hid the quizzes no longer show their assignments as failing to sync.
  <!-- zh -->
  老师关闭了测验栏目的课程，作业同步不再显示失败。
- 4e67cbb: <!-- area: canvas -->
  <!-- en -->
  A problem with one item no longer stops the rest of a course from syncing.
  <!-- zh -->
  单项内容出错时，课程的其余内容照常同步。
- 0f74533: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  The sync status now lists everything not updated from Canvas with the reason and when it was last updated, and shows sync errors separately with an error ID to report. Canvas values Semestra can't hold no longer stop the sync.
  <!-- zh -->
  同步状态会列出没能从 Canvas 更新的内容，注明原因和上次更新的时间；同步出错单独列出，可复制错误编号反馈。Canvas 上超出 Semestra 范围的值不再导致同步出错。

## 2.7.1

### Patch Changes

- 563ba33: <!-- area: canvas -->
  <!-- en -->
  Syncing a course where you ignored an assignment no longer fails to update its assignments and grades.
  <!-- zh -->
  忽略过作业的课程，同步时不再无法更新作业和成绩。

## 2.7.0

### Minor Changes

- 59b6170: <!-- area: api -->
  <!-- en -->
  The HTTP-only grade list endpoint of the LMS integration is removed, and dismissing new assignments in the sync now takes assignment ids.
  <!-- zh -->
  移除 LMS 集成仅限 HTTP 的成绩列表接口，同步中忽略新作业改为传入作业 ID。
- 59b6170: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Canvas assignments are saved in Semestra with each sync, so assignment details open instantly and stay available when Canvas can't be reached.
  <!-- zh -->
  Canvas 作业随同步保存在 Semestra 中，作业详情即开即看，Canvas 无法连接时也可查阅。
- 69b94e1: <!-- area: canvas -->
  <!-- en -->
  Canvas calendar events are saved with each sync, show up even when Canvas can't be reached, and now include events for your section.
  <!-- zh -->
  Canvas 日历事件随同步保存，Canvas 连不上时也能显示，并包含只给你所在 Section 的事件。
- 4422eac: <!-- area: canvas -->
  <!-- en -->
  When a teacher turns off an area on Canvas, its materials are no longer treated as deleted. They are listed under “Not syncing for now” in the sync status, where materials read from Canvas can be removed one by one or all at once.
  <!-- zh -->
  老师在 Canvas 上关闭某个栏目后，其中的资料不再被当作已删除，而是列在同步状态的“暂时无法同步”里，从 Canvas 读取的资料可以逐项或一次性移除。

### Patch Changes

- 8df8d28: <!-- area: self-hosting -->
  <!-- en -->
  On servers shared by several people, background work now takes turns between users, so one person's large sync no longer delays everyone else.
  <!-- zh -->
  多人共用的服务器上，后台任务在用户之间轮流处理，一个人的大量同步不再拖慢其他人。
- 2545142: <!-- area: canvas -->
  <!-- en -->
  Assignment status and due dates read the same in assignment details, to-dos and the Canvas tab; paper assignments stay under To do until they are due.
  <!-- zh -->
  作业状态与截止提示在作业详情、待办和 Canvas 标签中保持一致；纸质作业在截止前留在「待完成」中。
- 6656162: <!-- area: canvas -->
  <!-- en -->
  Files that only appear in modules while the Files tab is closed no longer flicker in and out of “Not syncing for now”.
  <!-- zh -->
  “文件”栏目关闭时，只出现在单元里的文件不再在“暂时无法同步”中反复出现又消失。
- aa10a0a: <!-- area: canvas -->
  <!-- en -->
  Faster course material sync: large courses come in with the first sync, saved files are downloaded only once, and the Canvas tab opens saved files from Semestra.
  <!-- zh -->
  课程资料同步更快：资料多的课程在第一次同步时一次带进，保存在 Semestra 的文件只下载一次，Canvas 标签页直接从 Semestra 打开已保存的文件。
- 5487327: <!-- area: files -->
  <!-- en -->
  Files kept after a course material leaves Canvas or the course is unlinked are now fully your own, and files saved by Sem count as your own when checking for duplicates and organizing.
  <!-- zh -->
  课程资料从 Canvas 删除或取消关联后留下的文件完全成为你自己的文件；Sem 存下的文件在查重和整理时也按你自己的文件处理。
- aa10a0a: <!-- area: canvas -->
  <!-- en -->
  Course materials deleted on Canvas are now removed even when the course hides its Files or Pages page.
  <!-- zh -->
  即使课程隐藏了文件页或页面列表，在 Canvas 上删除的课程资料也会同步移除。
- 03fbcd5: <!-- area: canvas -->
  <!-- en -->
  Sem, MCP and the app now agree on where each assignment stands: missing only when Canvas marks it missing, work handed in on paper is not counted as unsubmitted, and missing work that was later graded counts as graded.
  <!-- zh -->
  Sem、MCP 与应用对作业状态的判断保持一致：只有 Canvas 标记缺交的才算缺交，纸质提交的作业不再显示为未提交，缺交后补评的作业算作已评分。
- 9a7015d: <!-- area: canvas -->
  <!-- en -->
  Assignments now show every missing or late mark Canvas gives them, including work not yet submitted or handed in on paper, the same in assignment details, tasks, the Canvas tab and Sem.
  <!-- zh -->
  作业会显示 Canvas 标出的所有缺交与迟交标记，包括尚未提交和纸质提交的作业，作业详情、待办、Canvas 标签页和 Sem 中显示一致。
- 5e23ced: <!-- area: canvas -->
  <!-- en -->
  When a course hides both its files and its pages, the sync now checks the pages too instead of spending every round on the files.
  <!-- zh -->
  课程同时隐藏了文件和页面时，同步也会轮流检查页面，不再每轮只查文件。

## 2.6.0

### Minor Changes

- 36d41ab: <!-- area: canvas -->
  <!-- en -->
  Every gradebook assessment that comes from Canvas now has a button to open its assignment details, and it shows the teacher's feedback when there is some; in the Canvas tab, assignment names underline on hover.
  <!-- zh -->
  成绩册里来自 Canvas 的每个考核都有按钮可以打开作业详情，老师留了反馈时直接打开反馈；Canvas 页签里悬停作业时名称会加下划线。

## 2.5.0

No changes in this release.

## 2.4.1

### Patch Changes

- 9c8a47f: <!-- area: data -->
  <!-- en -->
  Course materials restored from a backup keep following renames on the platform.
  <!-- zh -->
  从备份恢复的课程资料会继续跟随平台上的改名。
- aa3da75: <!-- area: tasks -->
  <!-- en -->
  Apple Reminders now connects to self-hosted servers that use plain http.
  <!-- zh -->
  自部署的服务器未启用 https 时，现在也能连接 Apple 提醒事项。
- c0f1057: <!-- area: canvas -->
  <!-- en -->
  The Canvas content display chosen in 2.0 is kept after upgrading and when restoring a 2.0 backup.
  <!-- zh -->
  2.0 中选择的 Canvas 内容显示方式在升级后和恢复 2.0 备份时都会保留。
- c0f1057: <!-- area: canvas -->
  <!-- en -->
  Course materials sync again when a Canvas title contains a slash or a link points to an email address, and names keep their full title.
  <!-- zh -->
  Canvas 资料标题含斜杠或链接指向邮箱时，课程资料可以正常同步，名称也保留完整标题。
- f1f3584: <!-- area: canvas -->
  <!-- en -->
  Files saved from the Canvas page in 2.0 now follow the platform like other course materials and no longer appear twice.
  <!-- zh -->
  2.0 中从 Canvas 页面保存的文件现在会像其它课程资料一样跟随平台，不再重复出现。
- 532de87: <!-- area: files -->
  <!-- en -->
  Saving course materials in Semestra no longer holds up syncing your other courses, and the list of files being read loads faster.
  <!-- zh -->
  保存课程资料到 Semestra 时不再拖慢其它课程的同步，「正在读取」列表也加载得更快。
- 8f425cc: <!-- area: files -->
  <!-- en -->
  Switching a course back to reading materials from the LMS now stops copies that were still waiting to be saved.
  <!-- zh -->
  把课程改回从 LMS 读取资料后，还在排队的副本不再继续保存。
- 532de87: <!-- area: sem -->
  <!-- en -->
  Sem looks at LMS files through your course files, using the copy saved in Semestra when there is one.
  <!-- zh -->
  Sem 查看 LMS 文件的页面时经由课程文件，有保存在 Semestra 的副本就直接使用。
- 1e80c49: <!-- area: files -->
  <!-- en -->
  Downloading several files as a zip reads each file only once, and large selections no longer hit a limit.
  <!-- zh -->
  多个文件打包下载时每个文件只读取一次，选中很多文件时也不再受数量限制。

## 2.4.0

### Minor Changes

- c7b9d66: <!-- area: canvas -->
  <!-- en -->
  Choose how course materials sync when you connect Canvas or set up Semestra, before the first sync. Materials left after turning the sync off can be removed in one step.
  <!-- zh -->
  连接 Canvas 或初次设置时，可在首次同步前选好课程资料的同步方式；关闭同步后留下的资料可一次移除。
- e354755: <!-- area: api -->
  <!-- en -->
  AI tools connected over MCP now use Sem's skills and working rules, so they follow the same steps as Sem.
  <!-- zh -->
  通过 MCP 连接的 AI 工具现在可以使用 Sem 的技能和工作规则，按与 Sem 相同的步骤完成任务。

### Patch Changes

- 2ce7ebb: <!-- area: account -->
  <!-- en -->
  Signing in again in the same browser no longer leaves an extra entry under signed-in devices.
  <!-- zh -->
  在同一浏览器重新登录时，登录设备里不再多出一条旧记录。

## 2.3.0

### Minor Changes

- 1a7c305: <!-- area: files -->
  <!-- en -->
  The file list shows whether each course material is read from the LMS, being saved, saved, or saved as an older version, and why a save failed. Changing a course's storage setting now applies to all of its materials.
  <!-- zh -->
  文件列表会显示每份课程资料是从 LMS 读取、正在保存、已保存还是旧版本，保存失败时说明原因；更改课程的保存方式后，所有资料统一按新设置处理。
- e247b9c: <!-- area: canvas -->
  <!-- en -->
  Course materials follow Canvas more reliably: renamed files keep your name through updates, files locked on Canvas stay until they open, removed materials can be restored all at once, and materials published again on Canvas come back.
  <!-- zh -->
  课程资料更稳定地跟随 Canvas：改过名的文件更新后保留你的名字，Canvas 上锁定的文件保持原样，已移除的资料可以一次全部恢复，Canvas 上重新发布的资料会重新加进来。
- cd22c98: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Sem can save course materials in Semestra or stop saving them, process a file again and rename folders.
  <!-- zh -->
  Sem 可以将课程资料保存在 Semestra 或取消保存，重新处理文件，以及重命名文件夹。
- cd22c98: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Ask Sem which course materials were posted or updated on your LMS lately.
  <!-- zh -->
  可以问 Sem 最近 LMS 上新增或更新了哪些课程资料。

### Patch Changes

- 6a15653: <!-- area: files -->
  <!-- en -->
  Files changed again before they are read are now read once, for the latest version, and restored backups only re-index files that were indexed before.
  <!-- zh -->
  文件在读取前又有更新时只读取一次最新版本；恢复备份时只为原先已建立索引的文件重新建立索引。

## 2.2.0

### Patch Changes

- d22fd35: <!-- area: canvas -->
  <!-- en -->
  Sync status marks new course materials that match a file you uploaded yourself.
  <!-- zh -->
  同步状态会标出与你自己上传的文件重复的新课程资料。
- d22fd35: <!-- area: files -->
  <!-- en -->
  Uploading a file the course already has now asks first, including Canvas materials read online and files still uploading.
  <!-- zh -->
  上传课程中已有的文件时会先询问，包括在线读取的 Canvas 资料和正在上传的文件。
- d22fd35: <!-- area: files -->
  <!-- en -->
  Creating or renaming a folder to a name already used there shows a clear error on the name.
  <!-- zh -->
  新建或重命名文件夹时如与已有文件夹重名，会在名称处直接提示。
- d22fd35: <!-- area: imports -->
  <!-- en -->
  Importing a syllabus again no longer saves a second copy to the course files.
  <!-- zh -->
  再次导入同一份大纲时，不会在课程文件中重复保存。

## 2.1.0

### Minor Changes

- 26cc2db: <!-- area: account -->
  <!-- en -->
  Redesigned account emails, with verification codes that are easier to read and copy, including in dark mode.
  <!-- zh -->
  账户邮件焕新设计，验证码更醒目、更易复制，深色模式下同样清晰。
- 32a2587: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Instructor feedback from your LMS is saved in Semestra, so it stays readable after a course closes, and you're notified of new comments.
  <!-- zh -->
  LMS 上的老师评语保存在 Semestra 里，课程关闭后仍可查看；有新评语时会通知你。
- 45413cc: <!-- area: files -->
  <!-- en -->
  Course materials from your LMS can be read online or kept as a local copy. New and changed materials show up in the sync status, and new ones are marked until you open them.
  <!-- zh -->
  来自 LMS 的课程资料可以在线读取或保留本地副本；新增和更新的资料会出现在同步状态里，新资料在打开前会有标记。

### Patch Changes

- a297ad5: <!-- area: files -->
  <!-- en -->
  Downloading several files now says when none of them could be read, and the zip lists any files it had to leave out.
  <!-- zh -->
  批量下载在所有文件都无法读取时会给出提示；部分文件读取不到时，压缩包里会附一份未下载文件的清单。
- 73853e5: <!-- area: account -->
  <!-- en -->
  Resetting a password now checks the code first, so a password that doesn't meet the requirements can be changed without a new code.
  <!-- zh -->
  重置密码改为先验证验证码再设置新密码，新密码不符合要求时可直接修改，无需重新获取验证码。

## 2.0.0

### Major Changes

- e6a7e58: <!-- area: self-hosting -->
  <!-- en -->
  The `-ocr` image tags are no longer published; use the `-local` tags instead.
  <!-- zh -->
  不再发布 `-ocr` 镜像标签，请改用 `-local` 标签。
- 29d2459: <!-- area: api -->
  <!-- en -->
  Schedule endpoints and MCP tools are organized by section: weekly times are listed and added through schedule.section.*, and integrations that used schedule.meeting.list or schedule.meeting.create_many need updating.
  <!-- zh -->
  课表接口与 MCP 工具改为以教学班为单位：上课时间通过 schedule.section.* 列出和添加，使用 schedule.meeting.list 或 schedule.meeting.create_many 的集成需要更新。
- 475d435: <!-- area: self-hosting -->
  <!-- en -->
  Behind the bundled Caddy or another reverse proxy, set SEMESTRA_TRUSTED_PROXY_HOPS=1 so sign-in limits see the real client address; FORWARDED_ALLOW_IPS is no longer used.
  <!-- zh -->
  使用内置 Caddy 或其他反向代理时，请设置 SEMESTRA_TRUSTED_PROXY_HOPS=1，登录限流才能识别真实的客户端地址；不再使用 FORWARDED_ALLOW_IPS。

### Minor Changes

- a49e533: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  When an AI feature can't run, it says why, such as no provider connected or a model that can't do it, with a direct way to fix it. A provider problem is pointed out without stopping you.
  <!-- zh -->
  AI 功能不可用时会说明原因（未连接服务商、模型不支持等），并直接带你去处理；服务商出问题时会提醒你，但不会挡住你。
- 08d582e: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Every assessment with a due date has a to-do that follows it and is finished when the assessment is graded; the calendar shows each deadline once.
  <!-- zh -->
  每个有截止日期的考核都有一个跟随它的待办，出分后自动完成；日历中每个截止日期只显示一次。
- 75d9a15: <!-- area: canvas -->
  <!-- en -->
  Assessments added by hand can be bound to Canvas assignments, and importing an assignment of the same name binds it instead of adding a duplicate.
  <!-- zh -->
  手动添加的考核可以绑定到 Canvas 作业，导入同名作业时会绑定到已有考核，不再重复添加。
- 56d3ac2: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab combines assignments, quizzes and grades into one list; grades already on Canvas come along when importing to the gradebook.
  <!-- zh -->
  Canvas 页签把作业、测验和成绩合并为一个列表；导入到成绩簿时会带上 Canvas 上已有的成绩。
- ee1cb26: <!-- area: canvas -->
  <!-- en -->
  A notification points out new Canvas assignments, with one click to import or ignore them.
  <!-- zh -->
  Canvas 上有新作业时会弹出通知，可一键导入或忽略。
- ee1cb26: <!-- area: canvas -->
  <!-- en -->
  Importing Canvas assignments puts those worth points in the gradebook and the rest in to-dos, and saves right away unless something needs checking; a to-do can be added to the gradebook later.
  <!-- zh -->
  导入 Canvas 作业时，有分值的进入成绩簿，其余成为待办；没有需要确认的内容时直接保存。只是待办的作业之后也可以加入成绩簿。
- 969865c: <!-- area: canvas -->
  <!-- en -->
  To-dos of imported assignments are checked off once Canvas shows them submitted; this can be turned off in the integration settings.
  <!-- zh -->
  导入的作业在 Canvas 上显示已提交后，对应待办自动完成；可在集成设置中关闭。
- 3e5c369: <!-- area: grades -->
  <!-- en -->
  Change several assessments at once: tick them to set a category or weight, split a total weight evenly, drop them from the grade, or delete them.
  <!-- zh -->
  可以一次修改多项考核：勾选后统一设置分类或权重、平分总权重、不计入成绩，或一起删除。
- 01a43ea: <!-- area: grades -->
  <!-- en -->
  Redesigned the grades page: filter and search assessments, see a forecast chart for the remaining work, and pick a target GPA from your scale. Forecasts now appear as soon as anything is graded.
  <!-- zh -->
  重新设计成绩页：考核可筛选与搜索，预测卡片用图表展示剩余考核，目标 GPA 从换算表中选择；只要有成绩录入就会给出预测。
- ee1cb26: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  The import review is one table by course, with problems marked where they occur and weight totals that include the gradebook. Closing the dialog keeps the import, and opening the same import again picks it up.
  <!-- zh -->
  导入审核改为按课程分组的表格，问题标在对应位置，权重合计包含成绩簿里已有的考核。关闭对话框不会丢弃导入，再次打开同一导入即可继续。
- a49e533: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  Imports keep going when you close them: the sidebar shows their progress, or why a file couldn't be read, and takes you back to where you left off. Nothing pops up when reading finishes.
  <!-- zh -->
  导入关掉也不会丢：侧边栏显示进度或读取失败的原因，点一下就回到离开时的那一步，读完也不会弹窗打断你。
- a49e533: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  The import review underlines values worth a second look, with the source text a click away.
  <!-- zh -->
  导入审核会标出需要确认的值，并能直接查看原文。
- a9eb8c8: <!-- area: account -->
  <!-- improved -->
  <!-- en -->
  Sensitive account actions now confirm it's you in place, with your password, an email code or Google, instead of signing you out.
  <!-- zh -->
  敏感的账户操作改为就地确认身份（密码、邮箱验证码或 Google），不再需要退出重新登录。
- f0dafdd: <!-- area: canvas -->
  
  <!-- en -->
  Linked courses now sync in the background: imported assignments follow Canvas, and you're only asked about new assignments, values changed on both sides, and the kinds of change you choose to review first. The sync's status, updates you can undo and a manual sync are in the sidebar.
  
  <!-- zh -->
  已关联的课程现在在后台同步：导入的作业自动跟随 Canvas，只有新作业、两边都改过的内容和你选择先过目的变化才会询问你。同步状态、可撤销的更新和手动同步都在侧边栏。
- d9a7988: <!-- area: canvas -->
  
  <!-- en -->
  Values you changed that no longer match Canvas are now easy to find and restore, from the sync panel or right where you edit them.
  
  <!-- zh -->
  自己改过、和 Canvas 不一致的值现在一目了然，可以在同步面板或编辑处一键改回。
- d65890a: <!-- area: data -->
  <!-- en -->
  Self-hosted servers: see, download and delete local OCR and search models under Settings → Data.
  <!-- zh -->
  自部署服务器可在设置 → 数据中查看、下载和删除本地 OCR 与搜索模型。
- 8523a69: <!-- area: api -->
  <!-- en -->
  See when a new MCP connection goes live, and review what each client has changed.
  <!-- zh -->
  新建 MCP 连接后可看到连接状态，并可查看每个客户端做过的修改。
- 12d0b47: <!-- area: api -->
  <!-- en -->
  Connect Semestra to ChatGPT and Claude by signing in, with no API token.
  <!-- zh -->
  现在可以登录授权，把 Semestra 连接到 ChatGPT 和 Claude，无需 API 令牌。
- aba17fc: <!-- area: data -->
  <!-- improved -->
  <!-- en -->
  Backups made with 1.x can be restored.
  <!-- zh -->
  可以恢复 1.x 导出的备份。
- e419fab: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The course schedule groups sections by type, pre-fills the next section code, and can merge a section into an existing one with the same code.
  <!-- zh -->
  课程课表按教学班类型分组，新建时预填下一个编号，并可将教学班并入编号相同的已有教学班。
- 1529763: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Suggested questions in new conversations now come from your deadlines, classes and grades, and can be personalized by the light-task model (can be turned off in settings).
  <!-- zh -->
  新对话的推荐问题改为根据你的截止、课程和成绩生成，并可由轻量任务模型个性化改写（可在设置中关闭）。
- 9e622fd: <!-- area: notifications -->
  <!-- en -->
  System notifications: reminders before classes, events and due to-dos, a daily summary, and alerts for imports, Sem approvals and new sign-ins, with quiet hours.
  <!-- zh -->
  新增系统通知：上课、事件和待办截止前提醒，每日摘要，以及导入、Sem 等待确认和新登录通知，支持免打扰时段。

### Patch Changes

- cc73b39: <!-- area: self-hosting -->
  <!-- en -->
  Lower memory use with local embedding, and faster repeated searches and attachment cleanup.
  <!-- zh -->
  降低本机 embedding 的内存占用，加快重复搜索与附件清理。
- 3abc029: <!-- area: ai -->
  <!-- en -->
  AI providers are no longer marked unreachable by errors unrelated to the provider, and model lists load faster.
  <!-- zh -->
  AI 服务商不再因与其无关的错误被标为无法连接，模型列表加载更快。
- 61e922d: <!-- area: api -->
  <!-- en -->
  Added an endpoint that lists all course links of a program, and an option to include active jobs when listing jobs.
  <!-- zh -->
  新增列出学业项目全部课程关联的接口；列出任务时可附带进行中的任务。
- 3a6a241: <!-- area: general -->
  <!-- en -->
  Performance improvements.
  <!-- zh -->
  性能优化。
- 7e697ec: <!-- area: canvas -->
  <!-- en -->
  Links and images in Canvas pages and announcements now open on Canvas instead of a "Page not found" screen.
  <!-- zh -->
  Canvas 页面与公告中的链接和图片现在指向 Canvas，不再打开“页面不存在”。
- f4f3825: <!-- area: general -->
  <!-- en -->
  Clearer, more consistent wording throughout the app: to-dos are now called tasks everywhere, and settings descriptions are shorter.
  <!-- zh -->
  界面文案更清晰统一：Program、Section 与 LMS 不再翻译，“AI 服务商”改称“模型服务商”，设置说明更简洁。
- 1626ed9: <!-- area: general -->
  <!-- en -->
  Deleting terms, programs, folders and Sem conversations is faster, and uploading a backup no longer holds up other changes.
  <!-- zh -->
  删除学期、学业项目、文件夹和 Sem 对话更快，上传备份时不再阻塞其他修改。
- 9375f05: <!-- area: files -->
  <!-- en -->
  Headings and search snippets from PDFs no longer show Markdown symbols such as asterisks.
  <!-- zh -->
  PDF 的标题和搜索摘要不再显示星号等 Markdown 符号。
- cc73b39: <!-- area: files -->
  <!-- en -->
  Files that finish processing while you switch search models are indexed again with the new model.
  <!-- zh -->
  切换搜索模型时正在处理的文件，处理完成后会用新模型重新建立索引。
- eff4c90: <!-- area: grades -->
  <!-- en -->
  Grade forecasts are steadier when a category has only a few scores so far.
  <!-- zh -->
  成绩预测在分类里分数较少时更稳定。
- c786d14: <!-- area: grades -->
  <!-- en -->
  Hide grades now also masks percentages and shows a value when you hover over it, and gradebook due dates are shorter.
  <!-- zh -->
  隐藏成绩现在会同时隐藏百分制成绩，鼠标移上去即可查看，成绩册的截止日期也更简洁。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  Importing the same syllabus again no longer duplicates its deadline tasks and calendar events.
  <!-- zh -->
  再次导入同一份课程大纲不再重复创建截止待办和日历事件。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  An interrupted import resumes without reading files it already read, avoiding repeat AI charges.
  <!-- zh -->
  中断的导入恢复后不再重新读取已读过的文件，避免重复的 AI 费用。
- cc73b39: <!-- area: imports -->
  <!-- en -->
  Sources quoted from scanned pages of an imported document now point to the right page.
  <!-- zh -->
  导入文档中引自扫描页的出处现在指向正确的页码。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  Syllabus dates such as "Week 5, Friday" or "Oct 3" now resolve when importing into a course, and dates far outside the term are flagged for review.
  <!-- zh -->
  导入到课程时可正确解析“第 5 周周五”“10 月 3 日”等大纲日期，远在学期之外的日期会在审核时标出。
- 3a6a241: <!-- area: self-hosting -->
  <!-- en -->
  LMS syncing runs on workers of its own (`SEMESTRA_JOB_BACKGROUND_CONCURRENCY`), so uploads and imports never wait behind it.
  <!-- zh -->
  LMS 同步改由专属的任务进程执行（`SEMESTRA_JOB_BACKGROUND_CONCURRENCY`），上传和导入不再排在它后面。
- 80f7b4e: <!-- area: courses -->
  <!-- en -->
  After a program, term or course is deleted, including from Sem or another tab, the app moves straight to one that still exists, and your only program can no longer be deleted.
  <!-- zh -->
  删除 Program、学期或课程后（包括在 Sem 或其他标签页里删除），应用会立即跳到仍存在的页面；唯一的 Program 不能再被删除。
- f3202e6: <!-- area: self-hosting -->
  <!-- en -->
  Self-hosted servers use less memory, and the images are slightly smaller.
  <!-- zh -->
  自部署的服务器占用更少内存，镜像也略小一些。
- 3a6a241: <!-- area: canvas -->
  <!-- en -->
  Ignored assignments no longer reappear in courses with many assignments.
  <!-- zh -->
  作业很多的课程里，已忽略的作业不会再次出现。
- 720ae3b: <!-- area: canvas -->
  
  <!-- en -->
  Importing assignments from Canvas always opens the import review first, so you can choose each one's category and edit it before anything is saved. The sync panel also shows a clear Reconnect button when the connection has expired.
  
  <!-- zh -->
  从 Canvas 导入作业时始终先打开导入审核，可以先选好每个作业的分类并修改，确认后才保存。连接失效时，同步面板也会直接给出「重新连接」按钮。
- 0e8790e: <!-- area: canvas -->
  
  <!-- en -->
  Sync questions are now answered one field at a time, and a value you keep can still be restored to the Canvas value later.
  
  <!-- zh -->
  同步询问改为逐个字段回答，保留的值之后仍可改回 Canvas 的值。
- 3abc029: <!-- area: self-hosting -->
  <!-- en -->
  A local embedding model that fails no longer interrupts search and indexing for other users of the server.
  <!-- zh -->
  某个本机 embedding 模型出错时，不再影响同一服务器上其他用户的搜索与索引。
- aee046d: <!-- area: files -->
  <!-- en -->
  Fixed scanned files failing to process with on-server OCR.
  <!-- zh -->
  修复使用本机 OCR 时扫描文件处理失败的问题。
- 8523a69: <!-- area: ai -->
  <!-- en -->
  Adding a model provider links to its documentation, and unnamed compatible endpoints are named in your language.
  <!-- zh -->
  添加模型服务商时可直接查看文档，未命名的兼容接口按界面语言命名。
- 3a6a241: <!-- area: data -->
  <!-- en -->
  Restoring an older backup keeps your Hide grades setting.
  <!-- zh -->
  恢复旧版备份时会保留“隐藏成绩”设置。
- f042585: <!-- area: files -->
  <!-- en -->
  Searching selected files now stays within the current term or course.
  <!-- zh -->
  在指定文件中搜索时，结果不再超出当前学期或课程。
- e419fab: <!-- area: calendar -->
  <!-- en -->
  Changing a section to a code that is already taken no longer fails with an unknown error.
  <!-- zh -->
  把教学班改成已被使用的编号时不再提示未知错误。
- 475d435: <!-- area: self-hosting -->
  <!-- en -->
  Link-local and cloud metadata addresses are now always blocked for outbound requests, even when private network access is allowed.
  <!-- zh -->
  出站请求始终拒绝链路本地和云主机元数据地址，即使允许访问内网也是如此。
- 3a6a241: <!-- area: sem -->
  <!-- en -->
  Files you mention with @ count toward your storage, and mentioning the same file again in a chat takes no extra space.
  <!-- zh -->
  用 @ 引用的文件计入存储空间；同一对话里再次引用同一文件不再额外占用。
- 9e52342: <!-- area: sem -->
  <!-- en -->
  Fixed Sem and MCP clients failing to look up assessments by name in courses that use grading categories.
  <!-- zh -->
  修复了课程设有成绩分类时，Sem 和 MCP 客户端按名称查找考核失败的问题。
- f042585: <!-- area: sem -->
  <!-- en -->
  Sem keeps conversation summaries after a failed request, handles long reading sessions better, and no longer loses a streaming answer when a conversation is renamed or pinned.
  <!-- zh -->
  Sem 在请求失败后仍保留对话摘要，更好地处理大量阅读的长回合，重命名或置顶对话时不再丢失正在生成的回答。
- f042585: <!-- area: sem -->
  <!-- en -->
  Older conversations started on a course page now work in that course's term.
  <!-- zh -->
  在课程页开始的旧对话改为在该课程所在学期中工作。
- 475d435: <!-- area: api -->
  <!-- en -->
  API tokens follow the same limits on REST endpoints as over MCP: deleting needs the "Delete data" permission, and settings only you may change stay protected.
  <!-- zh -->
  API 令牌调用 REST 接口时与 MCP 遵守相同的限制：删除需要开启“删除数据”权限，只能由你本人修改的设置不会被令牌改动。
- 9e52342: <!-- area: api -->
  <!-- en -->
  When a tool fails on the server, Sem and MCP clients are told to get the information another way instead of retrying.
  <!-- zh -->
  工具在服务器端出错时，Sem 和 MCP 客户端会被提示改用其他方式获取信息，而不是反复重试。
- 1626ed9: <!-- area: files -->
  <!-- en -->
  Storage quota is enforced the same way for course files, import uploads and Sem attachments, including uploads made at the same time.
  <!-- zh -->
  课程文件、导入上传和 Sem 附件统一按存储配额检查，同时上传也不会超出配额。

## 2.0.0-beta.10

### Minor Changes

- a49e533: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  When an AI feature can't run, it says why, such as no provider connected or a model that can't do it, with a direct way to fix it. A provider problem is pointed out without stopping you.
  <!-- zh -->
  AI 功能不可用时会说明原因（未连接服务商、模型不支持等），并直接带你去处理；服务商出问题时会提醒你，但不会挡住你。
- a49e533: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  Imports keep going when you close them: the sidebar shows their progress, or why a file couldn't be read, and takes you back to where you left off. Nothing pops up when reading finishes.
  <!-- zh -->
  导入关掉也不会丢：侧边栏显示进度或读取失败的原因，点一下就回到离开时的那一步，读完也不会弹窗打断你。
- a49e533: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  The import review underlines values worth a second look, with the source text a click away.
  <!-- zh -->
  导入审核会标出需要确认的值，并能直接查看原文。
- 8523a69: <!-- area: api -->
  <!-- en -->
  See when a new MCP connection goes live, and review what each client has changed.
  <!-- zh -->
  新建 MCP 连接后可看到连接状态，并可查看每个客户端做过的修改。
- 12d0b47: <!-- area: api -->
  <!-- en -->
  Connect Semestra to ChatGPT and Claude by signing in, with no API token.
  <!-- zh -->
  现在可以登录授权，把 Semestra 连接到 ChatGPT 和 Claude，无需 API 令牌。

### Patch Changes

- 3a6a241: <!-- area: general -->
  <!-- en -->
  Performance improvements.
  <!-- zh -->
  性能优化。
- f4f3825: <!-- area: general -->
  <!-- en -->
  Clearer, more consistent wording throughout the app: to-dos are now called tasks everywhere, and settings descriptions are shorter.
  <!-- zh -->
  界面文案更清晰统一：Program、Section 与 LMS 不再翻译，“AI 服务商”改称“模型服务商”，设置说明更简洁。
- c786d14: <!-- area: grades -->
  <!-- en -->
  Hide grades now also masks percentages and shows a value when you hover over it, and gradebook due dates are shorter.
  <!-- zh -->
  隐藏成绩现在会同时隐藏百分制成绩，鼠标移上去即可查看，成绩册的截止日期也更简洁。
- 3a6a241: <!-- area: self-hosting -->
  <!-- en -->
  LMS syncing runs on workers of its own (`SEMESTRA_JOB_BACKGROUND_CONCURRENCY`), so uploads and imports never wait behind it.
  <!-- zh -->
  LMS 同步改由专属的任务进程执行（`SEMESTRA_JOB_BACKGROUND_CONCURRENCY`），上传和导入不再排在它后面。
- 80f7b4e: <!-- area: courses -->
  <!-- en -->
  After a program, term or course is deleted, including from Sem or another tab, the app moves straight to one that still exists, and your only program can no longer be deleted.
  <!-- zh -->
  删除 Program、学期或课程后（包括在 Sem 或其他标签页里删除），应用会立即跳到仍存在的页面；唯一的 Program 不能再被删除。
- 3a6a241: <!-- area: canvas -->
  <!-- en -->
  Ignored assignments no longer reappear in courses with many assignments.
  <!-- zh -->
  作业很多的课程里，已忽略的作业不会再次出现。
- 8523a69: <!-- area: ai -->
  <!-- en -->
  Adding a model provider links to its documentation, and unnamed compatible endpoints are named in your language.
  <!-- zh -->
  添加模型服务商时可直接查看文档，未命名的兼容接口按界面语言命名。
- 3a6a241: <!-- area: data -->
  <!-- en -->
  Restoring an older backup keeps your Hide grades setting.
  <!-- zh -->
  恢复旧版备份时会保留“隐藏成绩”设置。
- 3a6a241: <!-- area: sem -->
  <!-- en -->
  Files you mention with @ count toward your storage, and mentioning the same file again in a chat takes no extra space.
  <!-- zh -->
  用 @ 引用的文件计入存储空间；同一对话里再次引用同一文件不再额外占用。

## 2.0.0-beta.9

### Minor Changes

- 3e5c369: <!-- area: grades -->
  <!-- en -->
  Change several assessments at once: tick them to set a category or weight, split a total weight evenly, drop them from the grade, or delete them.
  <!-- zh -->
  可以一次修改多项考核：勾选后统一设置分类或权重、平分总权重、不计入成绩，或一起删除。

## 2.0.0-beta.8

### Minor Changes

- f0dafdd: <!-- area: canvas -->
  
  <!-- en -->
  Linked courses now sync in the background: imported assignments follow Canvas, and you're only asked about new assignments, values changed on both sides, and the kinds of change you choose to review first. The sync's status, updates you can undo and a manual sync are in the sidebar.
  
  <!-- zh -->
  已关联的课程现在在后台同步：导入的作业自动跟随 Canvas，只有新作业、两边都改过的内容和你选择先过目的变化才会询问你。同步状态、可撤销的更新和手动同步都在侧边栏。
- d9a7988: <!-- area: canvas -->
  
  <!-- en -->
  Values you changed that no longer match Canvas are now easy to find and restore, from the sync panel or right where you edit them.
  
  <!-- zh -->
  自己改过、和 Canvas 不一致的值现在一目了然，可以在同步面板或编辑处一键改回。

### Patch Changes

- 720ae3b: <!-- area: canvas -->
  
  <!-- en -->
  Importing assignments from Canvas always opens the import review first, so you can choose each one's category and edit it before anything is saved. The sync panel also shows a clear Reconnect button when the connection has expired.
  
  <!-- zh -->
  从 Canvas 导入作业时始终先打开导入审核，可以先选好每个作业的分类并修改，确认后才保存。连接失效时，同步面板也会直接给出「重新连接」按钮。
- 0e8790e: <!-- area: canvas -->
  
  <!-- en -->
  Sync questions are now answered one field at a time, and a value you keep can still be restored to the Canvas value later.
  
  <!-- zh -->
  同步询问改为逐个字段回答，保留的值之后仍可改回 Canvas 的值。

## 2.0.0-beta.7

### Patch Changes

- 9375f05: <!-- area: files -->
  <!-- en -->
  Headings and search snippets from PDFs no longer show Markdown symbols such as asterisks.
  <!-- zh -->
  PDF 的标题和搜索摘要不再显示星号等 Markdown 符号。
- eff4c90: <!-- area: grades -->
  <!-- en -->
  Grade forecasts are steadier when a category has only a few scores so far.
  <!-- zh -->
  成绩预测在分类里分数较少时更稳定。

## 2.0.0-beta.6

No changes in this release.

## 2.0.0-beta.5

### Major Changes

- e6a7e58: <!-- area: self-hosting -->
  <!-- en -->
  The `-ocr` image tags are no longer published; use the `-local` tags instead.
  <!-- zh -->
  不再发布 `-ocr` 镜像标签，请改用 `-local` 标签。

### Minor Changes

- 75d9a15: <!-- area: canvas -->
  <!-- en -->
  Assessments added by hand can be bound to Canvas assignments, and importing an assignment of the same name binds it instead of adding a duplicate.
  <!-- zh -->
  手动添加的考核可以绑定到 Canvas 作业，导入同名作业时会绑定到已有考核，不再重复添加。

### Patch Changes

- f3202e6: <!-- area: self-hosting -->
  <!-- en -->
  Self-hosted servers use less memory, and the images are slightly smaller.
  <!-- zh -->
  自部署的服务器占用更少内存，镜像也略小一些。
- 9e52342: <!-- area: sem -->
  <!-- en -->
  Fixed Sem and MCP clients failing to look up assessments by name in courses that use grading categories.
  <!-- zh -->
  修复了课程设有成绩分类时，Sem 和 MCP 客户端按名称查找考核失败的问题。
- 9e52342: <!-- area: api -->
  <!-- en -->
  When a tool fails on the server, Sem and MCP clients are told to get the information another way instead of retrying.
  <!-- zh -->
  工具在服务器端出错时，Sem 和 MCP 客户端会被提示改用其他方式获取信息，而不是反复重试。

## 2.0.0-beta.4

No changes in this release.

## 2.0.0-beta.3

No changes in this release.

## 2.0.0-beta.2

### Minor Changes

- a9eb8c8: <!-- area: account -->
  <!-- improved -->
  <!-- en -->
  Sensitive account actions now confirm it's you in place, with your password, an email code or Google, instead of signing you out.
  <!-- zh -->
  敏感的账户操作改为就地确认身份（密码、邮箱验证码或 Google），不再需要退出重新登录。
- e419fab: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The course schedule groups sections by type, pre-fills the next section code, and can merge a section into an existing one with the same code.
  <!-- zh -->
  课程课表按教学班类型分组，新建时预填下一个编号，并可将教学班并入编号相同的已有教学班。

### Patch Changes

- e419fab: <!-- area: calendar -->
  <!-- en -->
  Changing a section to a code that is already taken no longer fails with an unknown error.
  <!-- zh -->
  把教学班改成已被使用的编号时不再提示未知错误。

## 2.0.0-beta.1

### Major Changes

- 475d435: <!-- area: self-hosting -->
  <!-- en -->
  Behind the bundled Caddy or another reverse proxy, set SEMESTRA_TRUSTED_PROXY_HOPS=1 so sign-in limits see the real client address; FORWARDED_ALLOW_IPS is no longer used.
  <!-- zh -->
  使用内置 Caddy 或其他反向代理时，请设置 SEMESTRA_TRUSTED_PROXY_HOPS=1，登录限流才能识别真实的客户端地址；不再使用 FORWARDED_ALLOW_IPS。

### Patch Changes

- cc73b39: <!-- area: self-hosting -->
  <!-- en -->
  Lower memory use with local embedding, and faster repeated searches and attachment cleanup.
  <!-- zh -->
  降低本机 embedding 的内存占用，加快重复搜索与附件清理。
- 3abc029: <!-- area: ai -->
  <!-- en -->
  AI providers are no longer marked unreachable by errors unrelated to the provider, and model lists load faster.
  <!-- zh -->
  AI 服务商不再因与其无关的错误被标为无法连接，模型列表加载更快。
- 61e922d: <!-- area: api -->
  <!-- en -->
  Added an endpoint that lists all course links of a program, and an option to include active jobs when listing jobs.
  <!-- zh -->
  新增列出学业项目全部课程关联的接口；列出任务时可附带进行中的任务。
- 1626ed9: <!-- area: general -->
  <!-- en -->
  Deleting terms, programs, folders and Sem conversations is faster, and uploading a backup no longer holds up other changes.
  <!-- zh -->
  删除学期、学业项目、文件夹和 Sem 对话更快，上传备份时不再阻塞其他修改。
- cc73b39: <!-- area: files -->
  <!-- en -->
  Files that finish processing while you switch search models are indexed again with the new model.
  <!-- zh -->
  切换搜索模型时正在处理的文件，处理完成后会用新模型重新建立索引。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  Importing the same syllabus again no longer duplicates its deadline tasks and calendar events.
  <!-- zh -->
  再次导入同一份课程大纲不再重复创建截止待办和日历事件。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  An interrupted import resumes without reading files it already read, avoiding repeat AI charges.
  <!-- zh -->
  中断的导入恢复后不再重新读取已读过的文件，避免重复的 AI 费用。
- cc73b39: <!-- area: imports -->
  <!-- en -->
  Sources quoted from scanned pages of an imported document now point to the right page.
  <!-- zh -->
  导入文档中引自扫描页的出处现在指向正确的页码。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  Syllabus dates such as "Week 5, Friday" or "Oct 3" now resolve when importing into a course, and dates far outside the term are flagged for review.
  <!-- zh -->
  导入到课程时可正确解析“第 5 周周五”“10 月 3 日”等大纲日期，远在学期之外的日期会在审核时标出。
- 3abc029: <!-- area: self-hosting -->
  <!-- en -->
  A local embedding model that fails no longer interrupts search and indexing for other users of the server.
  <!-- zh -->
  某个本机 embedding 模型出错时，不再影响同一服务器上其他用户的搜索与索引。
- aee046d: <!-- area: files -->
  <!-- en -->
  Fixed scanned files failing to process with on-server OCR.
  <!-- zh -->
  修复使用本机 OCR 时扫描文件处理失败的问题。
- f042585: <!-- area: files -->
  <!-- en -->
  Searching selected files now stays within the current term or course.
  <!-- zh -->
  在指定文件中搜索时，结果不再超出当前学期或课程。
- 475d435: <!-- area: self-hosting -->
  <!-- en -->
  Link-local and cloud metadata addresses are now always blocked for outbound requests, even when private network access is allowed.
  <!-- zh -->
  出站请求始终拒绝链路本地和云主机元数据地址，即使允许访问内网也是如此。
- f042585: <!-- area: sem -->
  <!-- en -->
  Sem keeps conversation summaries after a failed request, handles long reading sessions better, and no longer loses a streaming answer when a conversation is renamed or pinned.
  <!-- zh -->
  Sem 在请求失败后仍保留对话摘要，更好地处理大量阅读的长回合，重命名或置顶对话时不再丢失正在生成的回答。
- f042585: <!-- area: sem -->
  <!-- en -->
  Older conversations started on a course page now work in that course's term.
  <!-- zh -->
  在课程页开始的旧对话改为在该课程所在学期中工作。
- 475d435: <!-- area: api -->
  <!-- en -->
  API tokens follow the same limits on REST endpoints as over MCP: deleting needs the "Delete data" permission, and settings only you may change stay protected.
  <!-- zh -->
  API 令牌调用 REST 接口时与 MCP 遵守相同的限制：删除需要开启“删除数据”权限，只能由你本人修改的设置不会被令牌改动。
- 1626ed9: <!-- area: files -->
  <!-- en -->
  Storage quota is enforced the same way for course files, import uploads and Sem attachments, including uploads made at the same time.
  <!-- zh -->
  课程文件、导入上传和 Sem 附件统一按存储配额检查，同时上传也不会超出配额。

## 2.0.0-beta.0

### Major Changes

- 29d2459: <!-- area: api -->
  <!-- en -->
  Schedule endpoints and MCP tools are organized by section: weekly times are listed and added through schedule.section.*, and integrations that used schedule.meeting.list or schedule.meeting.create_many need updating.
  <!-- zh -->
  课表接口与 MCP 工具改为以教学班为单位：上课时间通过 schedule.section.* 列出和添加，使用 schedule.meeting.list 或 schedule.meeting.create_many 的集成需要更新。

### Minor Changes

- 08d582e: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Every assessment with a due date has a to-do that follows it and is finished when the assessment is graded; the calendar shows each deadline once.
  <!-- zh -->
  每个有截止日期的考核都有一个跟随它的待办，出分后自动完成；日历中每个截止日期只显示一次。
- 56d3ac2: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab combines assignments, quizzes and grades into one list; grades already on Canvas come along when importing to the gradebook.
  <!-- zh -->
  Canvas 页签把作业、测验和成绩合并为一个列表；导入到成绩簿时会带上 Canvas 上已有的成绩。
- ee1cb26: <!-- area: canvas -->
  <!-- en -->
  A notification points out new Canvas assignments, with one click to import or ignore them.
  <!-- zh -->
  Canvas 上有新作业时会弹出通知，可一键导入或忽略。
- ee1cb26: <!-- area: canvas -->
  <!-- en -->
  Importing Canvas assignments puts those worth points in the gradebook and the rest in to-dos, and saves right away unless something needs checking; a to-do can be added to the gradebook later.
  <!-- zh -->
  导入 Canvas 作业时，有分值的进入成绩簿，其余成为待办；没有需要确认的内容时直接保存。只是待办的作业之后也可以加入成绩簿。
- 969865c: <!-- area: canvas -->
  <!-- en -->
  To-dos of imported assignments are checked off once Canvas shows them submitted; this can be turned off in the integration settings.
  <!-- zh -->
  导入的作业在 Canvas 上显示已提交后，对应待办自动完成；可在集成设置中关闭。
- 01a43ea: <!-- area: grades -->
  <!-- en -->
  Redesigned the grades page: filter and search assessments, see a forecast chart for the remaining work, and pick a target GPA from your scale. Forecasts now appear as soon as anything is graded.
  <!-- zh -->
  重新设计成绩页：考核可筛选与搜索，预测卡片用图表展示剩余考核，目标 GPA 从换算表中选择；只要有成绩录入就会给出预测。
- ee1cb26: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  The import review is one table by course, with problems marked where they occur and weight totals that include the gradebook. Closing the dialog keeps the import, and opening the same import again picks it up.
  <!-- zh -->
  导入审核改为按课程分组的表格，问题标在对应位置，权重合计包含成绩簿里已有的考核。关闭对话框不会丢弃导入，再次打开同一导入即可继续。
- d65890a: <!-- area: data -->
  <!-- en -->
  Self-hosted servers: see, download and delete local OCR and search models under Settings → Data.
  <!-- zh -->
  自部署服务器可在设置 → 数据中查看、下载和删除本地 OCR 与搜索模型。
- aba17fc: <!-- area: data -->
  <!-- improved -->
  <!-- en -->
  Backups made with 1.x can be restored.
  <!-- zh -->
  可以恢复 1.x 导出的备份。
- 1529763: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Suggested questions in new conversations now come from your deadlines, classes and grades, and can be personalized by the light-task model (can be turned off in settings).
  <!-- zh -->
  新对话的推荐问题改为根据你的截止、课程和成绩生成，并可由轻量任务模型个性化改写（可在设置中关闭）。
- 9e622fd: <!-- area: notifications -->
  <!-- en -->
  System notifications: reminders before classes, events and due to-dos, a daily summary, and alerts for imports, Sem approvals and new sign-ins, with quiet hours.
  <!-- zh -->
  新增系统通知：上课、事件和待办截止前提醒，每日摘要，以及导入、Sem 等待确认和新登录通知，支持免打扰时段。

### Patch Changes

- 7e697ec: <!-- area: canvas -->
  <!-- en -->
  Links and images in Canvas pages and announcements now open on Canvas instead of a "Page not found" screen.
  <!-- zh -->
  Canvas 页面与公告中的链接和图片现在指向 Canvas，不再打开“页面不存在”。

## 1.15.0

### Minor Changes

- 5d89783: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab can show pages, announcements, assignment descriptions and the syllabus in Canvas style, with a default display setting and a switch on the page.
  <!-- zh -->
  Canvas 页签可按 Canvas 样式显示页面、公告、作业说明和课程大纲，可设置默认显示方式，也可在页面上切换。
- 35a237c: <!-- area: courses -->
  <!-- en -->
  Switching to another course now keeps the open tab; turn this off in Settings → Preferences → Navigation.
  <!-- zh -->
  切换课程时会保留当前标签页，可在“设置 → 偏好 → 导航”中关闭。

## 1.14.1

### Patch Changes

- 71b1fdf: <!-- area: self-hosting -->
  
  <!-- en -->
  Fixed self-hosted Docker instances failing to save Canvas connections and AI provider keys.
  
  <!-- zh -->
  修复了 Docker 自托管实例无法保存 Canvas 连接和 AI 服务商密钥的问题。

## 1.14.0

### Minor Changes

- e53664d: <!-- area: ai -->
  <!-- en -->
  Background tasks wait out provider rate limits and show when they are waiting. Each provider can limit how many requests run at once.
  <!-- zh -->
  后台任务遇到服务商限流时会等待并显示“等待中”；可为每个服务商设置同时请求数上限。
- e53664d: <!-- area: ai -->
  <!-- en -->
  Each AI task can set its own output limit under Advanced, also when its model is on Auto.
  <!-- zh -->
  可在“高级”中为每项 AI 任务单独设置输出上限，模型为“自动”时同样生效。
- 71b16b3: <!-- area: ai -->
  <!-- en -->
  Changing the search model asks for confirmation when files already have search vectors that would be rebuilt.
  <!-- zh -->
  更换搜索模型时，如果已有文件需要重新计算搜索向量，会先请你确认。
- f1d11f2: <!-- area: ai -->
  <!-- en -->
  The model picker shows each on-server model's size, speed and accuracy, and on-server OCR models download only when first needed.
  <!-- zh -->
  模型选择器会显示服务器本机模型的大小、速度和准确程度，本机 OCR 模型改为第一次用到时再下载。

### Patch Changes

- 6e9ba1c: <!-- area: imports -->
  <!-- en -->
  Long syllabi and scanned documents import reliably, and reading them is faster and cheaper.
  <!-- zh -->
  较长的课程大纲和扫描件可以稳定导入，读取速度更快、费用更低。
- 6e9ba1c: <!-- area: files -->
  <!-- en -->
  Improved search accuracy for common embedding models, smaller Gemini vectors, and support for services that accept only small batches.
  <!-- zh -->
  提升常用向量模型的搜索准确度，缩小 Gemini 向量占用的空间，并支持单次只接收少量文本的服务。
- 6e9ba1c: <!-- area: files -->
  <!-- en -->
  Search falls back to keywords within seconds when the embedding model is slow.
  <!-- zh -->
  向量模型响应慢时，搜索会在几秒内改用关键词返回结果。
- e53664d: <!-- area: self-hosting -->
  <!-- en -->
  Rebuilding search indexes and downloading models no longer hold up imports and new files.
  <!-- zh -->
  重建搜索索引和下载模型不再阻塞导入和新文件的处理。
- 6e9ba1c: <!-- area: self-hosting -->
  <!-- en -->
  Faster local OCR and local search when users choose different models.
  <!-- zh -->
  本机 OCR 更快；用户选用不同本机搜索模型时不再反复加载模型。

## 1.13.0

### Minor Changes

- 3692fa4: <!-- area: self-hosting -->
  <!-- en -->
  Self-hosted servers can run search embedding models locally, so file search works without an AI provider. Choose a built-in model or any Hugging Face model with an ONNX version. The default image is now tagged -local; the -ocr tag still works.
  <!-- zh -->
  自部署服务器可以在本机运行搜索用的 embedding 模型，不接 AI 服务商也能搜索文件内容。可以选内置模型，也可以使用 Hugging Face 上任何带 ONNX 版本的模型。默认镜像的标签改为 -local，原来的 -ocr 标签仍然可用。

### Patch Changes

- c9c83ad: <!-- area: general -->
  <!-- en -->
  Finished background tasks now stay in the status bar for about 15 seconds, and while the task list is open.
  <!-- zh -->
  后台任务完成后会在状态条保留约 15 秒，任务列表打开期间也不会消失。

## 1.12.0

No changes in this release.

## 1.11.3

No changes in this release.

## 1.11.2

No changes in this release.

## 1.11.1

### Patch Changes

- 9f1ca3e: <!-- area: canvas -->
  <!-- en -->
  Self-hosted instances can connect Canvas with a school account instead of a personal access token.
  <!-- zh -->
  自托管实例可用学校账号连接 Canvas，无需个人访问令牌。

## 1.11.0

### Patch Changes

- 5d168af: <!-- area: account -->
  <!-- en -->
  Limited how many times a sign-in code can be checked for one email address per day, to better protect accounts.
  <!-- zh -->
  限制了同一邮箱每天校验验证码的次数，更好地保护账户安全。

## 1.10.0

### Minor Changes

- c048933: <!-- area: plugins -->
  <!-- improved -->
  <!-- en -->
  The habit calendar is now part of the habit card: check in on the ring and review past weeks beside it. Existing calendar cards are converted automatically.
  <!-- zh -->
  习惯日历并入习惯打卡卡片：在圆环上打卡，旁边回顾最近几周的记录；已有的日历卡片会自动转换。

### Patch Changes

- d99b9f1: <!-- area: imports -->
  <!-- en -->
  Reading a syllabus with Claude models works again, and is faster: course info, grading and schedule are read side by side.
  <!-- zh -->
  用 Claude 模型识别课程大纲不再报错，而且更快：课程信息、成绩构成和课表同时识别。

## 1.9.0

### Minor Changes

- 33aa7fe: <!-- area: api -->
  <!-- en -->
  MCP tools are streamlined: adding items always takes a list, and failed calls include a hint on what to do next.
  <!-- zh -->
  精简 MCP 工具：添加条目统一接受列表，调用失败时附带下一步提示。

### Patch Changes

- e3deebc: <!-- area: sem -->
  <!-- en -->
  Sem's tool definitions are leaner, so each request uses less context.
  <!-- zh -->
  精简 Sem 的工具定义，每次请求占用的上下文更少。
- 33aa7fe: <!-- area: sem -->
  <!-- en -->
  Sem picks the right tools more reliably and recovers from failed actions with clearer guidance.
  <!-- zh -->
  Sem 选择工具更准确，操作失败时能按提示更快纠正。

## 1.8.0

### Patch Changes

- b409973: <!-- area: general -->
  <!-- en -->
  Performance improvements.
  <!-- zh -->
  性能优化。

## 1.7.0

No changes in this release.

## 1.6.0

### Minor Changes

- 61f6fc3: <!-- area: ai -->
  <!-- en -->
  OCR of scanned pages has its own model setting, so you can use a cheaper model than the one for images.
  <!-- zh -->
  扫描页的 OCR 有了单独的模型设置，可以用比读图更便宜的模型。
- 61f6fc3: <!-- area: self-hosting -->
  <!-- en -->
  Self-hosted servers read scanned PDFs and photos on their own with PaddleOCR (also in Docker on a Mac), without calling any AI model, and each user can pick the OCR model in settings. A model downloads the first time it is needed, and you can watch its progress.
  <!-- zh -->
  自托管的服务器可以用 PaddleOCR 自己识别扫描版 PDF 和照片（Mac 上的 Docker 也可以），不需要调用任何 AI 模型；每个用户都可以在设置里选择 OCR 模型。模型在第一次用到时下载，可以看到下载进度。

## 1.5.0

### Minor Changes

- d819cc5: <!-- area: files -->
  <!-- en -->
  You can turn off automatic indexing of new files for a Program or a course, and index a file only when you need it.
  <!-- zh -->
  可以为学业项目或单门课程关闭新文件的自动索引，需要时再为某个文件建立索引。

## 1.4.0

No changes in this release.

## 1.3.0

### Patch Changes

- 952d52d: <!-- en -->
  Sem: an approved change and the answer after it can be followed after a reload or in another tab, and a slow title no longer holds up the answer.
  <!-- zh -->
  Sem：批准后的修改和随后的回答在刷新或换标签页后也能接着看，起标题慢也不会拖住回答。
- 952d52d: <!-- en -->
  Sem: long conversations keep more of what was said, since what earlier lookups returned is cleared before anything is summarized, and pressing Stop while compacting ends the turn and keeps the history as it was.
  <!-- zh -->
  Sem：长对话压缩时先清掉较早的查询结果，再考虑总结，保留下来的对话更多；压缩时按停止会结束这一轮并保留原来的历史。
- 952d52d: <!-- en -->
  Sem: a change you approve after the conversation has moved on is no longer lost when you regenerate or edit a message.
  <!-- zh -->
  Sem：对话继续往下之后才批准的修改，在重新生成或编辑消息时不会再被悄悄丢掉。
- 952d52d: <!-- en -->
  Sem keeps trying to learn from a conversation while your AI provider is unreachable, instead of giving up after a few tries.
  <!-- zh -->
  AI 服务商暂时连不上时，Sem 会继续尝试从对话中整理记忆，不会试几次就放弃。
- 952d52d: <!-- en -->
  Sem: with providers that reuse tool call ids, approvals and steps now match the right answer.
  <!-- zh -->
  Sem：使用会重复工具调用 id 的服务商时，批准和步骤会对应到正确的回答。
- 952d52d: <!-- en -->
  Sem: a scanned PDF page that cannot be rendered is noted in the conversation instead of breaking the answer.
  <!-- zh -->
  Sem：附件里渲染不了的扫描页会在对话中注明，不会再让回答出错。

## 1.2.0

### Patch Changes

- f3c8c3d: <!-- en -->
  Files and imports: import uploads count toward your storage, unsubmitted imports are cleaned up after 30 days, and two commits of the same import can no longer both write. File processing is faster and more robust (first-page thumbnails only, scanned pages read in parallel and one bad page no longer fails the file, missing embeddings are retried). Search is quicker, long file lists scroll smoothly, and uploads show real progress. Syllabus imports wait for course files that are still processing, read GBK text and phone photos correctly, cancel classes on "no class" dates, and share category weights across their assessments.
  <!-- zh -->
  文件与导入：导入的上传计入存储空间，30 天没提交的导入会被清理，同一次导入不会被提交两次。文件处理更快更稳（只生成首页缩略图，扫描页并行识别，单页出错不再让整个文件失败，缺失的向量会自动补齐）。检索更快，长文件列表滚动流畅，上传显示真实进度。课程大纲导入会等待仍在处理的课程文件，能正确读取 GBK 文本和手机照片，"停课"日期会取消对应的上课时间，分类权重会分摊到各项考核。

## 1.1.1

No changes in this release.

## 1.1.0

No changes in this release.

## 1.0.0

No changes in this release.
