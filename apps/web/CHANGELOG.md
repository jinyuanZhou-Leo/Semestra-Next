# @semestra/web

## 2.22.0

### Minor Changes

- 2f28510: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Redesigned holiday touches, with new animations for every holiday and greetings in its colors. Christmas now lasts until December 30, with snow on top of your cards.
  <!-- zh -->
  重新设计节日彩蛋：每个节日都有新的动画，问候带上节日的颜色；圣诞彩蛋显示到 12 月 30 日，卡片顶上会积雪。

### Patch Changes

- faf0cbd: <!-- area: data -->
  <!-- en -->
  Faster backup exports that include files.
  <!-- zh -->
  优化包含文件的备份的导出速度。
- 300450c: <!-- area: grades -->
  <!-- en -->
  Fixed archived categories showing up when moving several assessments to a category.
  <!-- zh -->
  修复批量移动分类时会列出已归档分类的问题。
- f1d884e: <!-- area: files -->
  <!-- en -->
  Faster deletion of Programs and courses with many files; other changes no longer fail meanwhile.
  <!-- zh -->
  优化删除含大量文件的 Program 和课程的速度，并修复删除期间其他修改可能保存失败的问题。
- 770a34f: <!-- area: overview -->
  <!-- en -->
  Fixed card layout changes being lost when the tab or window was closed while still editing.
  <!-- zh -->
  修复编辑卡片布局时直接关闭标签页或窗口会丢失改动的问题。
- 1cdfeb0: <!-- area: account -->
  <!-- en -->
  Fixed an action still going ahead after you closed it during the identity check.
  <!-- zh -->
  修复关闭身份验证后操作仍会继续的问题
- 9ef8ef2: <!-- area: sem -->
  <!-- en -->
  Fixed the server sometimes crashing when Sem was stopped.
  <!-- zh -->
  修复停止 Sem 时服务器偶尔崩溃。
- c39623a: <!-- area: plugins -->
  <!-- en -->
  Number boxes in card settings can be cleared and typed again.
  <!-- zh -->
  修复卡片设置里的数字框删不掉、输不进的问题。
- d54c785: <!-- area: imports -->

  <!-- en -->

  Fixed an import going ahead when a change you had made in the review could not be saved.

  <!-- zh -->

  修复在核对界面里做的修改没有保存成功时，仍然照常导入的问题。

- f3cba28: <!-- area: tasks -->

  <!-- en -->

  If the list you were looking at was deleted on another device, To-dos now shows All instead of an empty, untitled page.

  <!-- zh -->

  修复所看列表在别处删除后，待办页标题和内容空白。

- 1b2b98a: <!-- area: general -->
  <!-- en -->
  Error messages no longer say "undefined" where a name should be.
  <!-- zh -->
  修复部分错误提示里出现 undefined。
- 6636825: <!-- area: calendar -->
  <!-- en -->
  Fixed event times: moving the start date now moves the end date too, and an end time typed without an end date counts on the start date.
  <!-- zh -->
  修复事件时间的问题：改开始日期时结束日期会一起移动，只填结束时间时算在开始那天。
- f168a89: <!-- area: sem -->

  <!-- en -->

  Asking Sem from a file's find box now includes that file and uses its course's term, and starting a new conversation no longer asks the old question again.

  <!-- zh -->

  修复从文件查找框提问时未带上文件和学期、新对话重复发送旧问题。

- c2757db: <!-- area: calendar -->

  <!-- en -->

  Fixed an all-day event turned into a timed one ending the moment it starts.

  <!-- zh -->

  修复全天日程改为定时后，开始和结束时间相同的问题。

- 5cdeb97: <!-- area: imports -->
  <!-- en -->
  An unfinished term import opened from import history now says where to continue it.
  <!-- zh -->
  从导入历史打开未完成的学期导入时，现在会说明在哪里继续。
- 5cdeb97: <!-- area: imports -->
  <!-- en -->
  Fixed an event's editor closing or losing fields when changing All day or setting a time while reviewing an import.
  <!-- zh -->
  修复核对导入时切换“全天”或填写时间后，活动的编辑框关闭或字段消失的问题。
- 207c698: <!-- area: general -->
  <!-- en -->

  Typing in a window or panel right after it opens for the first time no longer loses the cursor after the first character.

  <!-- zh -->

  第一次打开某个窗口或面板后马上输入，不会再在打完第一个字符后丢失光标。

- df4dd03: <!-- area: settings -->

  <!-- en -->

  Fixed settings changed in quick succession, or reopened right after a change, going back to older values.

  <!-- zh -->

  修复连续修改设置，或修改后马上重新打开设置时，变回旧内容的问题。

- 1441feb: <!-- area: self-hosting -->
  <!-- en -->
  Fixed Semestra no longer loading with seven or more tabs open over plain `http://`.
  <!-- zh -->
  修复使用普通 `http://` 访问时，同时打开 7 个以上标签页后页面无法加载的问题。
- 6636825: <!-- area: calendar -->
  <!-- en -->
  Fixed moving a class with an empty start time showing an unclear error.
  <!-- zh -->
  修复调课时开始时间留空导致报错不清楚的问题。
- bc6a9a7: <!-- area: tasks -->
  <!-- en -->
  Fixed a course's overview on phones leaving out to-dos when the course had more than 50.
  <!-- zh -->
  修复手机上课程概览在待办超过 50 项时漏掉一部分的问题。
- b396d6f: <!-- area: general -->

  <!-- en -->

  On a phone, pages that fail to load now say why and offer a retry instead of showing grey placeholders.

  <!-- zh -->

  修复手机页面读取失败时一直显示灰色占位、无法重试。

- 02f3c12: <!-- area: plugins -->

  <!-- en -->

  Fixed pinned items and other remembered layout being lost after uninstalling a plugin and deleting its data.

  <!-- zh -->

  修复卸载插件并删除数据后，置顶项等记住的界面状态丢失的问题。

- 1653258: <!-- area: grades -->
  <!-- en -->
  Plan mode now lists everything you can plan, even when the table was filtered before you turned it on.
  <!-- zh -->
  修复开启规划前的筛选让要填假设分数的行看不到。
- 300450c: <!-- area: grades -->
  <!-- en -->
  Fixed the planned grade not updating after a grading scale or category changed.
  <!-- zh -->
  修复换算表或分类改动后规划成绩不更新的问题。
- 527a439: <!-- area: files -->
  <!-- en -->
  Faster file processing, most of all in the desktop app on Windows.
  <!-- zh -->
  优化文件处理速度，Windows 桌面应用提升最明显。
- 3f79032: <!-- area: plugins -->
  <!-- en -->
  Removing a pomodoro card now also removes its timer from the sidebar.
  <!-- zh -->
  修复删掉番茄钟卡片后，计时仍留在侧边栏。
- f5a2124: <!-- area: notifications -->
  <!-- en -->
  Fixed notifications showing as off on this device after a network glitch.
  <!-- zh -->
  修复网络短暂异常后，本设备的通知显示为已关闭的问题。
- f5a2124: <!-- area: notifications -->
  <!-- en -->
  Fixed notifications not turning on until reload after they failed to start once.
  <!-- zh -->
  修复通知启动失败一次后，刷新页面前无法开启的问题。
- f5a2124: <!-- area: tasks -->
  <!-- en -->
  Fixed dates in new to-do titles being ignored until reload after one failed load.
  <!-- zh -->
  修复一次加载失败后，新待办标题里的日期一直无法识别（刷新页面才恢复）的问题。
- e63c244: <!-- area: general -->
  <!-- en -->
  Fixed Safari submitting what you were typing when Enter or Esc was only meant to pick or drop an input method's suggestion.
  <!-- zh -->
  修复在 Safari 里用输入法时，选词或取消的回车、Esc 键会直接提交或关闭的问题。
- f49a2f7: <!-- area: sem -->
  <!-- en -->
  Fixed "Approve all" also approving changes whose conflicts you hadn't seen.
  <!-- zh -->
  修复“全部批准”会连带批准你还没看过冲突的修改的问题。
- f49a2f7: <!-- area: sem -->
  <!-- en -->
  Sem now says when files are left out because a message already has 10 attachments.
  <!-- zh -->
  附件超过 10 个时，Sem 现在会说明其余文件未添加。
- f49a2f7: <!-- area: sem -->
  <!-- en -->
  Sem's memory editor now asks before dropping unsaved changes.
  <!-- zh -->
  编辑 Sem 的记忆时，放弃未保存的修改前会先确认。
- f49a2f7: <!-- area: sem -->
  <!-- en -->
  Fixed a question asked from the command palette being lost when it couldn't be sent.
  <!-- zh -->
  修复从命令面板向 Sem 提问时，发送失败后问题丢失的问题。
- 3745adb: <!-- area: sem -->
  <!-- en -->
  Files added while Sem answers stay for your next message, and sent ones are not sent twice.
  <!-- zh -->
  修复 Sem 回答时新加的附件被清掉、已发送的附件重复发送的问题。
- 45f30d1: <!-- area: canvas -->
  <!-- en -->
  Fixed Canvas sign-in doing nothing when the address is missing or can't be read.
  <!-- zh -->
  修复未填写 Canvas 地址或地址无法识别时，点登录没有反应的问题。
- 45f30d1: <!-- area: canvas -->
  <!-- en -->
  Fixed Canvas sign-in failing with an address copied from the calendar, dashboard or inbox.
  <!-- zh -->
  修复填入从日历、仪表板或收件箱复制的地址后无法登录 Canvas 的问题。
- 45f30d1: <!-- area: ai -->
  <!-- en -->
  Fixed Save doing nothing when the concurrency limit under Advanced isn't valid.
  <!-- zh -->
  修复“高级”中并发数填写有误时，点保存没有反应的问题。
- 45f30d1: <!-- area: data -->
  <!-- en -->
  Fixed an uploaded backup being forgotten when its preview fails to load.
  <!-- zh -->
  修复备份预览读取失败时，已上传的备份被丢弃的问题。
- 45f30d1: <!-- area: canvas -->
  <!-- en -->
  Fixed course links loading forever when the connection settings fail to load.
  <!-- zh -->
  修复连接设置读取失败时，课程关联一直加载的问题。
- b781f1f: <!-- area: settings -->

  <!-- en -->

  Fixed: “Retry” and unsaved changes after switching to the settings of the level above.

  <!-- zh -->

  修复切换到上一级设置时“重试”失灵和改动丢失的问题

- da5a87a: <!-- area: self-hosting -->
  <!-- en -->
  Fixed the server not starting again after an interrupted upgrade.
  <!-- zh -->
  修复升级中断后服务器无法启动的问题
- 300450c: <!-- area: courses -->
  <!-- en -->
  Fixed changes to term breaks not saving while a new break was only half filled in.
  <!-- zh -->
  修复有未填完的假期时，其他假期的修改不会保存的问题。
- 8961a56: <!-- area: tasks -->
  <!-- en -->
  A new task that could not be saved comes back in full, notes, date and course included.
  <!-- zh -->
  修复新建待办保存失败后内容丢失的问题，备注、日期和课程都会保留。
- e1a0c14: <!-- area: files -->
  <!-- en -->
  Uploads go on when you leave the files page, and a failed one is always shown.
  <!-- zh -->
  修复离开文件页后上传中断的问题，上传失败时也会提示。
- 1fded34: <!-- area: self-hosting -->
  <!-- en -->
  Faster first load on self-hosted servers without HTTPS.
  <!-- zh -->
  优化没有使用 HTTPS 的自托管服务器的首次加载速度。
- 7e646a6: <!-- area: calendar -->
  <!-- en -->
  The week view shows classes and events outside your visible hours instead of leaving them out.
  <!-- zh -->
  修复周视图看不到显示时段以外的课和事件。
- @semestra/api-client@2.22.0
  - @semestra/desktop-bridge@2.22.0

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
- ddf2dce: <!-- improved -->
  <!-- area: settings -->
  <!-- en -->
  Settings are simpler: shorter text, controls that fit each setting, and one switch for a course to use its program's settings.
  <!-- zh -->
  设置更简洁：文字更短，每项用合适的控件，课程用一个开关就能使用 Program 的设置。

### Patch Changes

- 60222d4: <!-- area: desktop -->
  <!-- en -->
  More room at the top of the window, no more shifting buttons while resizing, and links and pictures no longer drag out as web addresses.
  <!-- zh -->
  优化窗口顶部留白，修复缩放窗口时按钮跳动和界面元素被拖成链接。
- ddf2dce: <!-- improved -->
  <!-- area: canvas -->
  <!-- en -->
  Add an LMS account from a program's or course's settings, see mistakes next to the field they're about, and choose the matching course from a full list.
  <!-- zh -->
  可以在 Program 或课程设置里直接添加 LMS 账号，填错时在对应的输入框下提示，关联和更换课程时在完整的列表里选择。
- ddf2dce: <!-- improved -->
  <!-- area: data -->
  <!-- en -->
  Restoring a backup shows what it holds at a glance, with a clear choice between merging and replacing.
  <!-- zh -->
  恢复备份时一眼就能看清备份内容，合并与替换的区别也更清楚。
- 8373cdb: <!-- area: data -->
  <!-- en -->
  Fixed: staying on the setup screen after restoring a backup from it.
  <!-- zh -->
  修复在新手引导中恢复备份后停在引导页。
- 60222d4: <!-- area: settings -->
  <!-- en -->
  Roomier settings titles, and pages no longer each carry a settings button; open Settings from the sidebar.
  <!-- zh -->
  优化设置标题留白，去掉各页面右上角的设置按钮，改从侧边栏进入。
- ddf2dce: <!-- improved -->
  <!-- area: imports -->
  <!-- en -->
  Choose the file to read course info from in a dialog that lists the likely syllabus first.
  <!-- zh -->
  从文件识别课程信息时，在对话框里选择文件，课程大纲排在最前面。
- @semestra/api-client@2.21.0
  - @semestra/desktop-bridge@2.21.0

## 2.20.0

### Minor Changes

- 7a77062: <!-- area: desktop -->
  <!-- en -->
  Semestra is now also a desktop app for macOS, Windows and Linux: no sign-up, and your data stays on your computer.
  <!-- zh -->
  新增 macOS、Windows 和 Linux 桌面应用：无需注册，数据只保存在你的电脑上
- d7f6d34: <!-- area: desktop -->
  <!-- en -->
  Connect AI clients and scripts to the desktop app: turn on the API and MCP server in Settings → AI → API & MCP, for this computer only or for your local network.
  <!-- zh -->
  桌面应用可以连接 AI 客户端和脚本：在设置 → AI → API 与 MCP 中启用 API 与 MCP 服务，可选择仅本机或局域网访问
- 2be0510: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  Searching files on your own computer is faster: it now uses the graphics card on Macs, Windows and Linux. There are two models to choose from, one small and one more accurate.
  <!-- zh -->
  在自己电脑上搜索文件内容更快：Mac、Windows 和 Linux 都能用显卡加速；模型精简为两个，一个小巧，一个更准确
- afd4edb: <!-- area: canvas -->
  <!-- en -->
  Your first term opens with its dates filled in from your Canvas courses.
  <!-- zh -->
  连接 Canvas 后，第一个学期的日期会按课程自动填好。
- afd4edb: <!-- area: data -->
  <!-- en -->
  Restore a backup right from the first setup step of a new account.
  <!-- zh -->
  新账户可以在新用户引导的第一步从备份恢复。
- afd4edb: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Go back a step in the interface tour, and see it again from Settings → About.
  <!-- zh -->
  界面导览可以回到上一步，也可以在设置 → 关于里重新查看。

### Patch Changes

- 99e6f30: <!-- area: overview -->
  <!-- en -->
  Fix the scroll bar covering text in the Course info card and unify card scrolling.
  <!-- zh -->
  优化课程信息、今天卡片的滚动，修复滚动条遮住文字。
- ca5c015: <!-- area: general -->
  <!-- en -->
  Fewer tooltips: buttons whose icon already says what they do no longer pop one up.
  <!-- zh -->
  优化按钮提示：含义明显的图标按钮不再弹出悬停提示。
- 4d4aec2: <!-- area: canvas -->

  <!-- en -->

  The LMS connections list is easier to read, with a button only where something needs your attention.

  <!-- zh -->

  优化 LMS 连接列表：状态写在名称下面，需要处理时才出现按钮。

- e17caed: <!-- area: api -->
  <!-- en -->
  Answers from course content in Claude, ChatGPT or another connected app no longer show stray citation marks.
  <!-- zh -->
  在 Claude、ChatGPT 等已连接的应用里根据课程内容回答时，不再出现多余的引用标记。
- afd4edb: <!-- area: general -->
  <!-- en -->
  Setup carries on where you left off after closing the tab, and can be finished when something fails to load. On a phone it ends on Today.
  <!-- zh -->
  优化新用户引导：关掉标签页后会接着上次的步骤，读取失败时也能继续，手机上完成后进入“今天”。
- @semestra/api-client@2.20.0
  - @semestra/desktop-bridge@2.20.0

## 2.19.2

### Patch Changes

- 138e7dc: <!-- area: general -->
  <!-- en -->
  Polished several interface details: the color picker's follow option, long file paths, long assessment notes, the routine count, the Sem start screen and AI provider errors.
  <!-- zh -->
  优化界面细节：颜色选择器的“跟随”选项、过长的文件路径、过长的考核备注、自动任务启用数量、Sem 新对话界面与 AI 服务商报错文案。
- @semestra/api-client@2.19.2

## 2.19.1

### Patch Changes

- 7ffc71d: <!-- area: general -->
  <!-- en -->
  The command palette keeps the previous search results on screen while the new ones load.
  <!-- zh -->
  优化命令面板搜索：换搜索词时保留上一次的结果
- fac4fc4: <!-- area: self-hosting -->
  <!-- en -->
  Improved error reporting: with a Sentry project configured, failed background jobs and page errors are reported without personal data. Request timings are only sent when you set a sample rate.
  <!-- zh -->
  优化错误上报：配置了 Sentry 项目后，后台任务失败和页面错误会上报，且不含个人数据；只有设置了采样率才会上报请求耗时。
- e2713d9: <!-- area: general -->
  <!-- en -->
  Speed up opening the app from the home screen.
  <!-- zh -->
  优化从主屏幕打开应用的速度
- 5fc635d: <!-- area: general -->
  <!-- en -->
  Progress bars keep moving during long AI steps instead of looking stuck.
  <!-- zh -->
  优化长任务的进度条：停顿时继续缓慢前进
- b4ef228: <!-- area: general -->
  <!-- en -->
  Faster saves: new items show and dialogs close as soon as they are saved, switches flip at once, and a dialog no longer keeps spinning when the connection drops right after saving.
  <!-- zh -->
  优化保存后的响应速度：新建的内容保存后立刻出现、对话框随即关闭，开关点了马上生效；保存后断网也不会让对话框一直转圈。
- 0930249: <!-- area: general -->
  <!-- en -->
  Going back to a page now returns you to where you were scrolled, and new pages open at the top.
  <!-- zh -->
  修复切换页面后的滚动位置：新页面从顶部开始，后退回到原处
- 181e903: <!-- area: sem -->
  <!-- en -->
  Faster first message in a new Sem conversation: it shows the moment you press Enter.
  <!-- zh -->
  优化 Sem 新对话：发送后立刻显示
- 8a9f1ac: <!-- area: courses -->
  <!-- en -->
  A course page opened for the first time now shows its header straight away instead of a spinner.
  <!-- zh -->
  优化课程页首次打开：页头立刻显示
- 350fe44: <!-- area: files -->
  <!-- en -->
  Faster file uploads: files show in the upload panel at once, upload three at a time, and a failed one can be retried.
  <!-- zh -->
  优化上传：立刻显示、同时上传多个文件，失败可重试
- @semestra/api-client@2.19.1

## 2.19.0

### Minor Changes

- 4856ed1: <!-- area: settings -->
  <!-- improved -->
  <!-- en -->
  Faster settings search with pinyin initials
  <!-- zh -->
  优化设置搜索：即时出结果，支持拼音首字母

### Patch Changes

- f893d7f: <!-- area: canvas -->
  <!-- en -->
  Fixed folded assignment groups still counting in the import selection
  <!-- zh -->
  修复折叠的作业分组仍计入导入勾选
- 39cdf06: <!-- area: general -->
  <!-- en -->
  Pages and cards open faster
  <!-- zh -->
  优化页面与卡片的打开速度
- 6ec3a16: <!-- area: general -->
  <!-- en -->
  Fixed request errors reported as server errors
  <!-- zh -->
  修复请求错误被误报为服务器出错
- f893d7f: <!-- area: files -->
  <!-- en -->
  Fixed modified-time columns sorting oldest first on the first click
  <!-- zh -->
  修复修改时间列首次点击先显示最旧的文件
- d320bcb: <!-- area: general -->
  <!-- en -->
  Switching pages and courses is faster
  <!-- zh -->
  优化切换页面和课程的速度
- 410c05e: <!-- area: files -->
  <!-- en -->
  Typing in file name search is faster
  <!-- zh -->
  优化文件名搜索的输入速度
- 440d55a: <!-- area: general -->
  <!-- en -->
  Fixed the sidebar and to-dos shifting when a page opens
  <!-- zh -->
  修复打开页面时侧边栏和待办跳动
- f893d7f: <!-- area: grades -->
  <!-- en -->
  Fixed course grade columns being sortable while grades are hidden
  <!-- zh -->
  修复隐藏成绩时成绩列仍可排序
- c246e05: <!-- area: general -->
  <!-- en -->
  Less background downloading
  <!-- zh -->
  优化后台下载量
- 039405c: <!-- area: general -->
  <!-- en -->
  Reopening the app is faster
  <!-- zh -->
  优化再次打开应用的速度
- 23eb7ad: <!-- area: general -->
  <!-- en -->
  Fixed a flaky connection breaking the whole app when opening settings or Sem
  <!-- zh -->
  修复网络不稳时打开设置或 Sem 导致整个应用出错
- 3424baf: <!-- area: overview -->
  <!-- en -->
  Improved the week strip on the phone Today page
  <!-- zh -->
  优化手机“今天”页的周条
- 55ba58d: <!-- area: general -->
  <!-- en -->
  Refreshing after edits is faster
  <!-- zh -->
  优化修改后的刷新
- 7756790: <!-- area: general -->
  <!-- en -->
  Pages load faster
  <!-- zh -->
  优化页面加载速度
- 831da96: <!-- area: general -->
  <!-- en -->
  Ticking rows in lists is more responsive
  <!-- zh -->
  优化列表勾选的响应速度
- 375c328: <!-- area: sem -->
  <!-- en -->
  Long Sem conversations are smoother
  <!-- zh -->
  优化 Sem 长对话的流畅度
- 4758c39: <!-- area: account -->
  <!-- en -->
  The sign-in page loads faster
  <!-- zh -->
  优化登录页加载速度
- 3424baf: <!-- area: canvas -->
  <!-- en -->
  Fixed empty values sorting first in the Canvas tab
  <!-- zh -->
  修复 Canvas 标签页排序时空值排在最前
- 3424baf: <!-- area: courses -->
  <!-- en -->
  Fixed sorting the course table by grade and GPA
  <!-- zh -->
  修复课程表按成绩和 GPA 排序
- 3424baf: <!-- area: grades -->
  <!-- en -->
  Fixed ungraded assessments sorting first in the gradebook
  <!-- zh -->
  修复成绩册排序时未评分的考核排在最前
- 902eec5: <!-- area: canvas -->
  <!-- en -->
  Improved refreshing while a large course syncs
  <!-- zh -->
  优化同步大课时的刷新
- 3424baf: <!-- area: settings -->
  <!-- en -->
  Program settings open faster
  <!-- zh -->
  优化 Program 设置的打开速度
- f893d7f: <!-- area: ai -->
  <!-- en -->
  Fixed unknown costs sorting first in the usage table
  <!-- zh -->
  修复用量表排序时未知费用排在最前
- @semestra/api-client@2.19.0

## 2.18.0

### Minor Changes

- d36596a: <!-- area: sem -->
  <!-- en -->
  Added conversation archiving.
  <!-- zh -->
  新增对话归档。

### Patch Changes

- 34ed2b8: <!-- area: sem -->
  <!-- en -->
  Fixed row hover corners in lists.
  <!-- zh -->
  修复列表行悬停时的圆角。
- a570924: <!-- area: canvas -->
  <!-- en -->
  Fixed the height of the "Use the Canvas value" button.
  <!-- zh -->
  修复“改回 Canvas 的值”按钮的高度。
- 9780938: <!-- area: tasks -->
  <!-- en -->
  Task notes show up to four lines, with no scroll bar.
  <!-- zh -->
  修复待办备注出现滚动条，备注最多显示四行。
- 9780938: <!-- area: sem -->
  <!-- en -->
  Tables in Sem's answers scroll with the app's slim scroll bar, and the icon on a question card lines up with its text.
  <!-- zh -->
  优化 Sem 回答中的表格滚动条，修正提问卡片图标与文字未对齐。
- 85fd914: <!-- area: general -->
  <!-- en -->
  Improved the message when a page fails to load.
  <!-- zh -->
  优化页面加载失败时的提示。
- 6d16655: <!-- area: sem -->
  <!-- en -->
  Improved routine run history.
  <!-- zh -->
  优化自动任务的运行记录。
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
- b55ea59: <!-- area: sem -->
  <!-- en -->
  Improved the Routines page.
  <!-- zh -->
  优化自动任务页面。
- c31d8b8: <!-- area: sem -->
  <!-- en -->
  Improved the routine limit hint.
  <!-- zh -->
  优化自动任务的启用上限提示。
- e41b172: <!-- area: tasks -->
  <!-- en -->
  A to-do list with only finished tasks now says it is empty instead of showing a blank page.
  <!-- zh -->
  只剩已完成待办的列表现在会显示空状态，不再是一片空白。
- @semestra/api-client@2.18.0

## 2.17.1

### Patch Changes

- 110eeac: <!-- area: canvas -->
  <!-- en -->
  Fixed the due badge overlapping the next column for work handed in off the platform.
  <!-- zh -->
  修复线下提交作业的截止标签压到下一栏。
- 982b60d: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  New term opens in a dialog and points out terms that overlap or share a name.
  <!-- zh -->
  优化新建学期，改为对话框，并提示日期重叠或重名的学期。
- 4b980aa: <!-- area: grades -->
  <!-- en -->
  Fixed plan mode counting assumed scores as earned.
  <!-- zh -->
  修复规划模式把假设分数算作已得。
- 0bc1791: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  To-do details open in a dialog.
  <!-- zh -->
  优化待办详情，改为对话框。
- 9ab9579: <!-- area: tasks -->
  <!-- en -->
  Fixed to-do details undoing changes made elsewhere while they were open.
  <!-- zh -->
  修复待办详情打开时别处的修改被保存覆盖。
- 5cd99da: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Optimized the Terms & courses page.
  <!-- zh -->
  优化学期与课程页面。
- @semestra/api-client@2.17.1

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

- baf53fc: <!-- area: courses -->
  <!-- en -->
  Fixed the current term not updating on a page left open past midnight.
  <!-- zh -->
  修复页面开着跨过午夜后当前学期不更新。
- 4004e2f: <!-- area: account -->
  <!-- en -->
  Fixed the email-change code not being resendable.
  <!-- zh -->
  修复更换邮箱时验证码无法重新发送。
- 53bef12: <!-- area: tasks -->
  <!-- en -->
  Fixed reopened assessment to-dos being checked off again, and overdue marks going stale on a page left open.
  <!-- zh -->
  修复考核待办重新打开后又被勾掉，以及页面开着时逾期标记不更新。
- 1861d82: <!-- area: plugins -->
  <!-- en -->
  Fixed habit cards not updating when Sem checks in a day.
  <!-- zh -->
  修复 Sem 帮你打卡后习惯卡片不更新。
- 043cae2: <!-- area: imports -->
  <!-- en -->
  Fixed a course's year-long change showing without its name in the import review.
  <!-- zh -->
  修复导入审核中课程“全年课”的变更不显示名称。
- 1676e9f: <!-- area: canvas -->
  <!-- en -->
  Fixed to-dos worth no points not being addable to the gradebook.
  <!-- zh -->
  修复没有分值的待办无法加入成绩册。
- dcf9347: <!-- area: canvas -->
  <!-- en -->
  Faster LMS syncing, and pages stay responsive while it runs.
  <!-- zh -->
  优化 LMS 同步时的速度与页面响应。
- 44ff3eb: <!-- area: canvas -->
  <!-- en -->
  Fixed paper assignments with no due date showing as waiting for a grade.
  <!-- zh -->
  修复没有截止日的纸面作业被显示为“等待评分”。
- 1861d82: <!-- area: general -->
  <!-- en -->
  Fewer repeated loads of the same data after you change something.
  <!-- zh -->
  优化自己改动之后的刷新：同一份数据不再重复加载。
- 3c4adfb: <!-- area: general -->
  <!-- en -->
  Fixed several search boxes missing a clear button and Esc to clear.
  <!-- zh -->
  修复部分搜索框缺少清除按钮和 Esc 清除。
- 1861d82: <!-- area: sem -->
  <!-- en -->
  Fixed Sem's memory and approval settings not updating after a change.
  <!-- zh -->
  修复 Sem 的记忆与审批设置修改后不更新。
- 1861d82: <!-- area: account -->
  <!-- en -->
  Fixed account settings not updating after a change on another device.
  <!-- zh -->
  修复在其他设备修改后账户设置不更新。
- 820c30b: <!-- area: files -->
  <!-- en -->
  Faster uploads of many files at once: each file shows as soon as it is in.
  <!-- zh -->
  优化一次上传多个文件：每个文件传完就显示在列表里。
- @semestra/api-client@2.17.0

## 2.16.1

### Patch Changes

- ac7e09f: <!-- area: sem -->
  <!-- en -->
  Copy and retry buttons under Sem's answers now match in size and alignment.
  <!-- zh -->
  Sem 回答下方的复制和重试按钮大小、对齐保持一致。
- @semestra/api-client@2.16.1

## 2.16.0

### Minor Changes

- 2e3a264: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  Better file previews: zoom pictures, find in text files, PDF bookmarks and clearer find.
  <!-- zh -->
  优化了文件预览：图片可缩放，文本文件可查找，PDF 可看书签，查找结果更醒目。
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
- 5bdd1b0: <!-- area: calendar -->
  <!-- en -->
  Fixed break names showing twice and the date box being cut off in the adjust-class dialog.
  <!-- zh -->
  修复了日历中假期名称重复显示、调课对话框日期框被截断的问题。
- 5bdd1b0: <!-- area: sem -->
  <!-- en -->
  Fixed Sem's page running off narrow windows and the / and @ menus missing in routine prompts.
  <!-- zh -->
  修复了窗口较窄时 Sem 页面超出屏幕、自动任务指令里 / 和 @ 菜单不显示的问题。
- Updated dependencies [5bdd1b0]
- Updated dependencies [b28d47a]
  - @semestra/api-client@2.16.0

## 2.15.0

### Minor Changes

- 5e3302b: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  Improved file preview: find in the file, page thumbnails, and zoom that follows the pointer.
  <!-- zh -->
  优化了文件预览：可在文件里查找，有页面缩略图，缩放跟随指针。
- ca242c0: <!-- area: settings -->
  <!-- en -->
  Polished the settings window.
  <!-- zh -->
  优化了设置界面。

### Patch Changes

- ca242c0: <!-- area: settings -->
  <!-- en -->
  Fixed the settings sidebar jumping when you pick a term or course.
  <!-- zh -->
  修复了选择学期或课程时设置侧边栏跳动的问题。
- @semestra/api-client@2.15.0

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

- 480e710: <!-- area: calendar -->
  <!-- en -->
  Faster response when clicking in the calendar.
  <!-- zh -->
  优化了日历点击的响应速度。
- 370454d: <!-- area: calendar -->
  <!-- en -->
  Calendar display settings now apply to all your programs.
  <!-- zh -->
  日历的显示设置改为对所有 Program 生效。
- 370454d: <!-- area: grades -->
  <!-- en -->
  Improved how the grading scale is shown and edited.
  <!-- zh -->
  优化了换算表的显示和编辑。
- 1f1a4cf: <!-- area: courses -->
  <!-- en -->
  Clearer page header buttons on term and course pages.
  <!-- zh -->
  优化了学期与课程页的页头按钮。
- 8d78dec: <!-- area: general -->
  <!-- en -->
  Faster response across the app.
  <!-- zh -->
  优化了各页面的响应速度。
- 370454d: <!-- area: sem -->
  <!-- en -->
  "Cache duration" moved to the Anthropic provider's settings.
  <!-- zh -->
  “缓存时长”移到了 Anthropic 服务商的设置里。
- 98668fe: <!-- area: courses -->
  <!-- en -->
  Pages in the sidebar are managed from a direct button, like on course pages.
  <!-- zh -->
  优化了侧边栏的管理页面入口。
- @semestra/api-client@2.14.0

## 2.13.0

### Minor Changes

- 51b2c94: <!-- area: sem -->
  <!-- en -->
  Choose how long Sem conversations stay cached with Anthropic.
  <!-- zh -->
  支持设置 Sem 对话在 Anthropic 的缓存时长。

### Patch Changes

- @semestra/api-client@2.13.0

## 2.12.0

### Patch Changes

- b5c26a0: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  AI usage details are kept for this month and the 12 full months before it.
  <!-- zh -->
  AI 用量明细保留本月和之前的 12 个完整月。
- edce5bc: <!-- area: general -->
  <!-- en -->
  Fixed screen readers not announcing the custom color button.
  <!-- zh -->
  修复了读屏软件读不出自定义颜色按钮的问题。
- a5e6fe1: <!-- area: general -->
  <!-- en -->
  Faster loading of pages and dialogs.
  <!-- zh -->
  优化了页面和对话框的打开速度。
- 7b45663: <!-- area: courses -->
  <!-- en -->
  Faster deletion of programs and terms.
  <!-- zh -->
  优化了删除 Program 和学期的速度。
- 6fff398: <!-- area: general -->
  <!-- en -->
  Smoother pages while files are processed.
  <!-- zh -->
  优化了处理文件时的页面流畅度。
- ecb6626: <!-- area: settings -->
  <!-- en -->
  Smoother settings search.
  <!-- zh -->
  优化了设置搜索的加载。
- @semestra/api-client@2.12.0

## 2.11.0

### Minor Changes

- 6a7cb6f: <!-- area: api -->
  <!-- improved -->
  <!-- en -->
  If you use an API token: a course result no longer has gradebook_enabled or manual_percentage; a grade you already know goes in final_override_percentage.
  <!-- zh -->
  如果你在用 API 令牌：课程成绩不再有 gradebook_enabled 和 manual_percentage，已经知道的成绩填在 final_override_percentage。
- 598bcdc: <!-- area: api -->
  <!-- improved -->
  <!-- en -->
  If you use an API token: an all-day event is now created and changed with its first and last day (start_date, end_date), and an assessment's deadline is set only with due_date and due_time, like a to-do's (due_at is no longer accepted; an empty due_time means a date only). Grade requests that send a field they don't take now get an error naming it instead of having it ignored.
  <!-- zh -->
  如果你在用 API 令牌：全天事件改用首末日期（start_date、end_date）创建和修改，考核的截止和待办一样只用 due_date、due_time 设置（不再接受 due_at，due_time 为空表示只有日期）。成绩相关的请求如果带了不接受的字段，会返回指明该字段的错误，不再静默忽略。
- 966f24e: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Before a course leaves a term, whether you remove it or delete the term, you're told which of its classes there will be deleted; Sem's confirmation says the same.
  <!-- zh -->
  课程离开学期前（移出课程或删除学期），会先写明它在该学期将被删除的课表；Sem 的确认卡片也一样。
- 3447243: <!-- area: courses -->
  <!-- en -->
  Year-long courses can now be in any terms of a program, including with a short term in between, and courses with a full-year code are recognized the same way however they are added.
  <!-- zh -->
  全年课可以属于 Program 中的任意学期，中间隔着短学期也不受影响；无论以哪种方式添加，全年课号都会被一致识别。
- 99a3aaa: <!-- area: grades -->
  <!-- en -->
  Every course has a gradebook, and a grade you already know is entered as the course's final grade.
  <!-- zh -->
  每门课都有成绩册，已经知道的成绩直接填为最终成绩。
- 6a7cb6f: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Once a course's final grade is in or the course is over, its grades page no longer shows the forecast, target or plan.
  <!-- zh -->
  出了最终成绩或课程结束后，成绩页不再显示预测、目标和规划。
- 99a3aaa: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  The forecast shows one bar from 0 to 100% with your earned and predicted grade and the target.
  <!-- zh -->
  预测改为一条 0–100% 的进度条，标出已得、预计再得与目标。
- 99a3aaa: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Whether a course counts toward GPA is now set in course settings → Grades, next to its grading.
  <!-- zh -->
  “计入 GPA”移到了课程设置的“成绩”里，和计分方式放在一起。
- 6a7cb6f: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Courses that had their gradebook turned off now use the grade you entered for them, or else the grade from their assessments, so some may start counting toward your GPA and credits.
  <!-- zh -->
  原来关掉成绩册的课程改用你填过的成绩，没填过的按已有考核计算，所以有些课可能开始计入 GPA 和学分。
- 99a3aaa: <!-- area: grades -->
  <!-- en -->
  Pass/fail courses keep a gradebook: they pass from a pass mark you can set per course, the forecast says whether you're on track to pass, and once every assessment is graded a course without an entered result passes or fails by its grade, which may change your earned credits.
  <!-- zh -->
  通过/不通过的课程也能记录考核：按可按课程设置的及格线判定，预测会告诉你是否有望通过；没有填写结果的课程在考核全部出分后按成绩判定通过与否，已获学分可能随之变化。
- 8851252: <!-- area: general -->
  <!-- en -->
  Holidays and the first and last day of a term bring a small greeting and a short animation; turn them off in Settings → Preferences.
  <!-- zh -->
  节日和学期的第一天、最后一天会有小问候和简短的动画，可在「设置 → 偏好」中关闭。
- 9448766: <!-- area: api -->
  <!-- improved -->
  <!-- en -->
  Confirmation forms in MCP clients read like Sem's cards: new tasks and classes show their due dates and class times, and priorities, repeats and weekdays are in words.
  <!-- zh -->
  MCP 客户端里的确认表单与 Sem 的确认卡片读起来一样：新建的待办和上课时间会写出截止时间与上课时间，优先级、重复规则、星期也不再是原始值。
- 0a52744: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Changes Sem asks you to approve are easier to read: several new items are listed one per row, with class times, due times and priorities spelled out.
  <!-- zh -->
  Sem 请你批准的修改更容易看懂：一次添加多项时逐条列出，上课时间、截止时间和优先级都写清楚。
- 6448127: <!-- area: api -->
  <!-- improved -->
  <!-- en -->
  If you use an API token or MCP: a task's priority is none, low, medium or high, as in the app; tasks that were urgent are now high.
  <!-- zh -->
  如果你在用 API 令牌或 MCP：待办的优先级与应用里一样只有无、低、中、高，原来为 urgent 的待办改为高。
- dfb151c: <!-- area: overview -->
  <!-- improved -->
  <!-- en -->
  Cards share one look: list rows, rings and headline numbers line up across cards, larger sizes show more (such as class locations), the habit tracker puts your streak first, and adding courses to a term card moves to its header.
  <!-- zh -->
  卡片风格统一：各卡片的列表行、进度环和主数字保持一致，大尺寸显示更多内容（如上课地点），习惯打卡突出连续天数，学期课程卡片的「添加课程」移到标题栏。

### Patch Changes

- ca8ecfa: <!-- area: settings -->
  <!-- en -->
  Model and course pickers keep a gap under their search box while the list is scrolled.
  <!-- zh -->
  模型、课程等下拉选择器在列表滚动时，搜索框下方不再与选项挤在一起。
- 7e993c6: <!-- area: calendar -->
  <!-- en -->
  Changing a program's time zone no longer moves due dates and all-day events to another day; synced assignments follow the platform's due time.
  <!-- zh -->
  更改 Program 时区后，截止日期和全天事件不再挪到另一天；同步来的作业按平台的截止时间换算。
- 99a3aaa: <!-- area: grades -->
  <!-- en -->
  Hidden grades roll in when you point to them, and the figure in the middle of the grade ring can be revealed too.
  <!-- zh -->
  隐藏的成绩悬停时以滚动动画显示，成绩环中间的数字也能悬停查看。
- 99a3aaa: <!-- area: grades -->
  <!-- en -->
  The Upcoming deadlines card on a term overview no longer sends you to Today.
  <!-- zh -->
  学期概览上的“即将截止”卡片不会再跳到“今天”。
- f8146a7: <!-- area: plugins -->
  <!-- en -->
  A plugin's details now have an Uninstall button at the bottom instead of a menu next to the close button.
  <!-- zh -->
  插件详情的底部现在直接有「卸载」按钮，不再是关闭按钮旁边的更多菜单。
- 9448766: <!-- area: sem -->
  <!-- en -->
  When you edit a change before approving it, choices such as priority are shown in words.
  <!-- zh -->
  在 Sem 卡片上修改后批准时，优先级等选项显示为文字，不再是原始值。
- 12c9fca: <!-- area: general -->
  <!-- en -->
  The sign-in page loads faster.
  <!-- zh -->
  登录页加载更快。
- 9f2f341: <!-- area: general -->
  <!-- en -->
  Pages share one layout: the toolbar, search box, side column and headings now line up across Calendar, Tasks, Files and Announcements.
  <!-- zh -->
  各页面布局统一：日历、待办、文件和公告的工具栏、搜索框、侧栏与标题现在对齐一致。
- @semestra/api-client@2.11.0

## 2.10.1

### Patch Changes

- dc7763e: <!-- area: general -->
  <!-- en -->
  The sign-in page loads faster.
  <!-- zh -->
  登录页加载更快。
- @semestra/api-client@2.10.1

## 2.10.0

### Minor Changes

- faa50c4: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  The monthly AI limit now covers every paid AI request. Once it's reached, each AI feature says so and links to the limit setting.
  <!-- zh -->
  每月 AI 上限现在涵盖所有付费 AI 调用。达到上限后，各 AI 功能会给出提示，并可直接前往上限设置。
- d9da239: <!-- area: canvas -->
  <!-- en -->
  Reading announcements for date changes is now a routine you can see, turn off and limit to some courses; failed reads can be run again.
  <!-- zh -->
  识别公告中的日期变化改为一个自动任务：可以查看运行记录、关闭，或只读取部分课程的公告；读取失败的可以重新运行。
- b18646d: <!-- area: canvas -->
  <!-- en -->
  Flag important announcements, search them, and add one to your to-dos.
  <!-- zh -->
  重要公告可以标记、搜索，也可以一键加入待办。
- 812600c: <!-- area: files -->
  <!-- en -->
  Search within the current folder, or widen it to the whole course or term.
  <!-- zh -->
  文件搜索可以限定在当前文件夹内，也可以扩大到整门课程或整个学期。
- e7243b1: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  Import reviews are a simpler list grouped by course: click any value to see the words it was read from and change it.
  <!-- zh -->
  导入审核改为按课程分组的简洁列表，点任意一个值即可查看它出自原文的哪句话并直接修改。
- 438447b: <!-- area: tasks -->
  <!-- en -->
  Text pasted into a new task is now read and reviewed right in the task list, and everything with a date becomes a new task.
  <!-- zh -->
  粘贴到新待办的文字现在直接在待办列表里读取和核对，读出的带日期内容都会成为新的待办。
- 11f001a: <!-- area: sem -->
  <!-- en -->
  Sem no longer stops after a fixed number of actions, so long tasks such as setting up a whole term can finish in one go.
  <!-- zh -->
  Sem 不再在执行固定数量的操作后停下，整个学期的设置这类长任务可以一次完成。
- 7ec2255: <!-- area: sem -->
  <!-- en -->
  Routines: have Sem run a prompt on a schedule or when something happens in your courses, choose what each routine may do on its own, start from ready-made presets, and get notified of the result.
  <!-- zh -->
  新增自动任务：让 Sem 按时或在课程有新动态时运行你的指令，可为每个任务设定权限，可从预设快速添加，并通知你结果。
- e4a48f9: <!-- area: tasks -->
  <!-- en -->
  Tasks can have a location, such as an exam room, which also syncs with Apple Reminders.
  <!-- zh -->
  待办可以记录地点（如考场），并与 Apple 提醒事项同步。

### Patch Changes

- 6c971cb: <!-- area: overview -->
  <!-- en -->
  "Add card" previews every size of a card, including the habit tracker.
  <!-- zh -->
  “添加卡片”中每个尺寸都显示实时预览，习惯打卡也有预览。
- 95ae4eb: <!-- area: imports -->
  <!-- en -->
  Importing something you have already imported, unchanged, now says there is nothing new instead of reporting that it couldn't be read.
  <!-- zh -->
  再次导入已导入且没有变化的内容时，现在提示没有新内容，不再误报读取失败。
- e28f3ba: <!-- area: general -->
  <!-- en -->
  Reordering pages in the manage dialog no longer makes the list jump.
  <!-- zh -->
  在管理页面对话框中调整顺序时，列表不再跳动。
- @semestra/api-client@2.10.0

## 2.9.0

### Minor Changes

- 6533749: <!-- area: overview -->
  <!-- improved -->
  <!-- en -->
  Add card now shows a live preview of each card with this page's data. Swipe through its sizes and add it at the one you want.
  <!-- zh -->
  添加卡片时可以用本页数据实时预览，左右滑动切换尺寸，选好后直接添加。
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
- df427db: <!-- area: calendar -->
  <!-- en -->
  Filter the calendar by class type, such as showing only lectures.
  <!-- zh -->
  日历可以按课程类型筛选，例如只显示讲座。
- 2142a14: <!-- area: notifications -->
  <!-- improved -->
  <!-- en -->
  The daily summary now names your first class, the tasks due today and upcoming exams, and reminders for LMS assignments note when you haven't submitted yet.
  <!-- zh -->
  每日摘要会列出第一节课、今天到期的待办和近期的考试；LMS 作业的截止提醒会注明尚未提交。
- 06f733b: <!-- area: imports -->
  <!-- en -->
  Drag a syllabus onto a course's gradebook or overview, or a calendar file or timetable screenshot onto its schedule, to start importing it.
  <!-- zh -->
  把课程大纲拖到课程的成绩册或概览上，或把日历文件、课表截图拖到课表上，即可开始导入。
- 2ddaf0e: <!-- area: imports -->
  <!-- en -->
  Importing a syllabus or text again shows changed tasks and events as updates, with each old and new value to accept or leave out.
  <!-- zh -->
  再次导入大纲或文字时，有变化的待办和事件显示为更新，逐项列出旧值和新值，可分别决定是否采用。
- 5fdf01f: <!-- area: notifications -->
  <!-- improved -->
  <!-- en -->
  Canvas calendar events, such as tutorials, office hours and exams, now get reminders like your own events.
  <!-- zh -->
  Canvas 日历上的辅导课、答疑时间和考试等事件，现在会和你自己的事件一样发出提醒。
- 749dd03: <!-- area: calendar -->
  <!-- en -->
  Office hours are now a class type: weekly office hours from a syllabus are imported into the timetable alongside lectures and tutorials.
  <!-- zh -->
  新增“答疑时间”课程类型：课程大纲里每周的答疑时间会与讲座、辅导课一同导入课表。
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
- ca94a2f: <!-- area: canvas -->
  <!-- en -->
  On a phone, the Courses tab shows the LMS sync status, where you can sync now and handle pending changes.
  <!-- zh -->
  手机上的“课程”标签显示 LMS 同步状态，可以立即同步并处理待确认的变更。
- a00fbe7: <!-- area: overview -->
  <!-- en -->
  On a phone, Today has a week strip on top: swipe through weeks and tap a day to see its classes, events and tasks.
  <!-- zh -->
  手机上的“今天”顶部新增周条，可以左右滑动翻看各周，点任意一天查看当天的课程、事件和待办。
- 2227f1c: <!-- area: tasks -->
  <!-- en -->
  Tasks can repeat daily, weekly, monthly or on a custom schedule; completing one adds the next. Repeats also sync with Apple Reminders.
  <!-- zh -->
  待办可以按天、周、月或自定义规则重复，完成一条后自动出现下一条；重复也会与 Apple 提醒事项同步。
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

- 6533749: <!-- area: general -->
  <!-- en -->
  Long dialogs now fit the window and scroll smoothly between their title and buttons.
  <!-- zh -->
  较长的对话框不再超出窗口，内容在标题与按钮之间平滑滚动。
- 405eb0b: <!-- area: tasks -->
  <!-- en -->
  Long course and page menus scroll cleanly inside the menu, and the task row now has a single, larger more button with the flag action inside it.
  <!-- zh -->
  较长的课程与页面菜单滚动更自然；待办行右侧只保留一个更大的「更多」按钮，标记操作收入其中。
- db80378: <!-- area: general -->
  <!-- en -->
  In the command palette, Enter opens the best match instead of asking Sem when results arrive after you type.
  <!-- zh -->
  命令面板里结果稍后出现时，回车会打开最匹配的一项，而不是去问 Sem。
- e9d40eb: <!-- area: imports -->
  <!-- en -->
  On a phone, opening an import's notification now reminds you to review it on a computer.
  <!-- zh -->
  在手机上打开导入通知时，会提示到电脑上审核。
- 4814b57: <!-- area: general -->
  <!-- en -->
  Picking days of the week now looks and works the same everywhere, in the order your week starts.
  <!-- zh -->
  各处选择星期的方式统一，顺序跟随一周起始日。
- @semestra/api-client@2.9.0

## 2.8.0

### Minor Changes

- b96cea2: <!-- area: canvas -->
  <!-- en -->
  New Canvas shortcut cards open the Canvas tab's announcements, modules, assignments and more straight from a course or term overview.
  <!-- zh -->
  新增 Canvas 快速入口卡片，在课程或学期概览上一键打开 Canvas 标签页里的公告、单元、作业与成绩等。
- 7c9582b: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  Picking course files now shows the course's folders and has a search box.
  <!-- zh -->
  选择课程文件时按文件夹浏览，也可以直接搜索。
- 546e0bb: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Link all of a program's courses to the LMS in one place, with suggested matches you can accept at once.
  <!-- zh -->
  在 Program 设置里一次关联所有课程，代码一致的课程可一键全部关联。
- 0a806f2: <!-- area: plugins -->
  <!-- improved -->
  <!-- en -->
  Plugins are grouped into installed and not installed, with full descriptions and a simpler way to uninstall.
  <!-- zh -->
  插件按已安装和未安装分组，显示完整简介，卸载入口更清晰。

### Patch Changes

- @semestra/api-client@2.8.0

## 2.7.5

### Patch Changes

- 031c181: <!-- area: files -->

  <!-- en -->

  Ask Sem about a file right beside its preview, with citations that turn to the cited page.

  <!-- zh -->

  预览文件时可以在旁边直接就这份文件向 Sem 提问，点回答里的出处即可翻到对应页面。

- f9cf3ad: <!-- area: grades -->
  <!-- en -->
  The gradebook now shows each Canvas assignment's submission status, filters by To do, Awaiting grade and Graded like the Canvas tab, sorts by score, and opens assignments in Canvas; excused assignments no longer count.
  <!-- zh -->
  成绩册新增 Canvas 作业的提交状态，可按待完成、待出分、已出分筛选（与 Canvas 页签一致）、按得分排序并在 Canvas 中打开作业；免交的作业不再计入成绩。
- 3acc5eb: <!-- area: general -->
  <!-- en -->
  Clearer, more consistent wording across the app in English and Chinese.
  <!-- zh -->
  统一并优化了多处界面文案，中英文表述更清晰一致。
- Updated dependencies [f9cf3ad]
  - @semestra/api-client@2.7.5

## 2.7.4

### Patch Changes

- 0e026b3: <!-- area: files -->
  <!-- en -->
  See the type, size, location and dates of a file or folder from its menu.
  <!-- zh -->
  可以在文件和文件夹的菜单中查看类型、大小、位置与时间。
- 9b09834: <!-- area: files -->
  <!-- en -->
  Formulas in a file's recognized text are now typeset.
  <!-- zh -->
  文件识别文字中的数学公式现在会排版显示。
- 733203b: <!-- area: canvas -->
  <!-- en -->
  Refined scrolling in the Canvas sync panel.
  <!-- zh -->
  优化了 Canvas 同步面板的滚动效果。
- 721db2c: <!-- area: overview -->
  <!-- en -->
  The Today card now marks the current time inside the class in progress.
  <!-- zh -->
  今日课程卡片会把当前时间标在正在进行的课程中间。
- @semestra/api-client@2.7.4

## 2.7.3

### Patch Changes

- 3cfa1e9: <!-- area: files -->
  <!-- en -->
  Search matches in file names and in the PDF preview are now highlighted cleanly, without extra gaps or shifted letters.
  <!-- zh -->
  文件名和 PDF 预览中的搜索高亮不再出现多余的间距或错位的文字。
- 849a4d7: <!-- area: files -->
  <!-- en -->
  Long files now scroll continuously in the recognized-text view, loading earlier and later pages as you go instead of asking you to show more.
  <!-- zh -->
  文件的识别文字视图现在可以连续滚动，前后页面随滚动自动加载，不再需要点击“显示更多页”。
- 18fb36a: <!-- area: canvas -->
  <!-- en -->
  The course syllabus and announcement attachments now sync into course files, along with course files linked from assignments, announcements and calendar events. You can choose which of these come in under Course materials settings.
  <!-- zh -->
  课程大纲和公告附件现在会同步到课程文件，作业、公告和日历事件中链接的课程文件也会一并带入。可在课程资料设置中选择要带入哪些。
- @semestra/api-client@2.7.3

## 2.7.2

### Patch Changes

- 0f74533: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  The sync status now lists everything not updated from Canvas with the reason and when it was last updated, and shows sync errors separately with an error ID to report. Canvas values Semestra can't hold no longer stop the sync.
  <!-- zh -->
  同步状态会列出没能从 Canvas 更新的内容，注明原因和上次更新的时间；同步出错单独列出，可复制错误编号反馈。Canvas 上超出 Semestra 范围的值不再导致同步出错。
- @semestra/api-client@2.7.2

## 2.7.1

### Patch Changes

- @semestra/api-client@2.7.1

## 2.7.0

### Minor Changes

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
- 008e862: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Import the grading scheme and dates from a course's syllabus on your LMS right from the gradebook.
  <!-- zh -->
  可以在成绩册里直接从 LMS 上的课程大纲导入评分方案和日期。
- 4422eac: <!-- area: canvas -->
  <!-- en -->
  When a teacher turns off an area on Canvas, its materials are no longer treated as deleted. They are listed under “Not syncing for now” in the sync status, where materials read from Canvas can be removed one by one or all at once.
  <!-- zh -->
  老师在 Canvas 上关闭某个栏目后，其中的资料不再被当作已删除，而是列在同步状态的“暂时无法同步”里，从 Canvas 读取的资料可以逐项或一次性移除。

### Patch Changes

- 008e862: <!-- area: canvas -->
  <!-- en -->
  Announcements in the Canvas tab show their attachments.
  <!-- zh -->
  Canvas 标签中的公告会显示附件。
- 2545142: <!-- area: canvas -->
  <!-- en -->
  Assignment status and due dates read the same in assignment details, to-dos and the Canvas tab; paper assignments stay under To do until they are due.
  <!-- zh -->
  作业状态与截止提示在作业详情、待办和 Canvas 标签中保持一致；纸质作业在截止前留在「待完成」中。
- 008e862: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab opens faster.
  <!-- zh -->
  Canvas 标签打开更快。
- 5487327: <!-- area: files -->
  <!-- en -->
  Files kept after a course material leaves Canvas or the course is unlinked are now fully your own, and files saved by Sem count as your own when checking for duplicates and organizing.
  <!-- zh -->
  课程资料从 Canvas 删除或取消关联后留下的文件完全成为你自己的文件；Sem 存下的文件在查重和整理时也按你自己的文件处理。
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
- @semestra/api-client@2.7.0

## 2.6.0

### Minor Changes

- 10a486e: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  File search now finds folders too, groups results by folder, file and content, and shows where each one is kept.
  <!-- zh -->
  文件搜索现在也能搜到文件夹，结果按文件夹、文件和内容分组，并标出所在位置。
- 2217955: <!-- area: files -->
  <!-- en -->
  Go back, forward or up one folder from buttons and keyboard shortcuts on the files page.
  <!-- zh -->
  文件页新增后退、前进和上一级按钮，并支持键盘快捷键。
- 36d41ab: <!-- area: canvas -->
  <!-- en -->
  Every gradebook assessment that comes from Canvas now has a button to open its assignment details, and it shows the teacher's feedback when there is some; in the Canvas tab, assignment names underline on hover.
  <!-- zh -->
  成绩册里来自 Canvas 的每个考核都有按钮可以打开作业详情，老师留了反馈时直接打开反馈；Canvas 页签里悬停作业时名称会加下划线。

### Patch Changes

- 05d8a3e: <!-- area: general -->
  <!-- en -->
  Lists in the announcements page, the move-to-folder dialog and the import review now use a slimmer scrollbar that stays clear of the rounded corners.
  <!-- zh -->
  公告页、移动到文件夹对话框和导入审核中的列表，滚动条更纤细，不再与圆角边框相互干扰。
- e38a82b: <!-- area: grades -->
  <!-- en -->
  On narrower windows a course's grade summary moves above the gradebook, so assessment names no longer get squeezed out of the table.
  <!-- zh -->
  窗口较窄时，课程的成绩摘要移到成绩册上方，考核名称不会再被挤得看不见。
- 7da1751: <!-- area: grades -->
  <!-- en -->
  Long category names now wrap in the category menu and are truncated in the gradebook table, so they no longer overflow or overlap other columns.
  <!-- zh -->
  成绩册中过长的分类名称在分类菜单里会换行显示，在表格中会截断，不再溢出或与相邻列重叠。
- 10a486e: <!-- area: general -->
  <!-- en -->
  Fixed the clear button in search boxes showing as an emoji-like cross on some browsers.
  <!-- zh -->
  修复部分浏览器中搜索框的清除按钮显示为类似表情符号的叉的问题。
- @semestra/api-client@2.6.0

## 2.5.0

### Minor Changes

- e3434d2: <!-- area: canvas -->
  <!-- en -->
  Assignment details: open any Canvas assignment where you see it (Canvas tab, gradebook, tasks, calendar, announcements, notifications) to read its instructions, your submission and your instructor's feedback. Imported assignments stay readable when Canvas can't be reached.
  <!-- zh -->
  作业详情：在 Canvas 标签页、成绩册、待办、日历、公告和通知中，都可以就地打开作业，查看作业说明、你的提交和老师的反馈。已导入的作业在 Canvas 无法访问时仍可查看。

### Patch Changes

- @semestra/api-client@2.5.0

## 2.4.1

### Patch Changes

- 6a500bd: <!-- area: canvas -->
  <!-- en -->
  Announcements open with the current list and unread marks, without first showing the ones from your last visit.
  <!-- zh -->
  打开公告时直接显示最新的列表和未读标记，不再先闪现上次看到的内容。
- 6a500bd: <!-- area: general -->
  <!-- en -->
  Lists that update live no longer stop one change short when several changes arrive in quick succession.
  <!-- zh -->
  接连发生多处变化时，实时更新的列表不会再停在倒数第二次变化。
- 6a500bd: <!-- area: general -->
  <!-- en -->
  The sign-in page loads less code.
  <!-- zh -->
  登录页需要加载的代码更少了。
- eb21958: <!-- area: canvas -->
  <!-- en -->
  Programs linked to an LMS open with less to download in the background.
  <!-- zh -->
  已绑定 LMS 的 Program 打开时，后台需要下载的内容更少。
- eb21958: <!-- area: files -->
  <!-- en -->
  Syncing many course materials at once puts less load on the app and server.
  <!-- zh -->
  一次同步大量课程资料时，应用和服务器的负担更小。
- b26c9fd: <!-- area: plugins -->
  <!-- en -->
  Pages with sticky notes load faster: the editor now loads only when you start editing a note.
  <!-- zh -->
  放有便签的页面加载更快：编辑器只在开始编辑便签时才加载。
- 1e80c49: <!-- area: files -->
  <!-- en -->
  Downloading several files as a zip reads each file only once, and large selections no longer hit a limit.
  <!-- zh -->
  多个文件打包下载时每个文件只读取一次，选中很多文件时也不再受数量限制。
- @semestra/api-client@2.4.1

## 2.4.0

### Minor Changes

- c7b9d66: <!-- area: canvas -->
  <!-- en -->
  Choose how course materials sync when you connect Canvas or set up Semestra, before the first sync. Materials left after turning the sync off can be removed in one step.
  <!-- zh -->
  连接 Canvas 或初次设置时，可在首次同步前选好课程资料的同步方式；关闭同步后留下的资料可一次移除。

### Patch Changes

- fedf070: <!-- area: general -->
  <!-- en -->
  Long file, folder and course names no longer push dialogs wider than the window; they are shortened or wrapped instead.
  <!-- zh -->
  较长的文件、文件夹和课程名称不再把对话框撑出窗口，而是省略或换行显示。
- 4365750: <!-- area: settings -->
  <!-- en -->
  Lists in settings, such as the import history, now fit the window: long names are shortened instead of pushing the last columns out of view.
  <!-- zh -->
  设置中的列表（如导入历史）不再超出窗口，较长的名称会省略显示，末尾的列不再被遮住。
- 353ae87: <!-- area: plugins -->
  <!-- en -->
  Links in sticky notes open with a single click; start writing with the note's edit button or a double-click.
  <!-- zh -->
  便签中的链接单击即可打开；点编辑按钮或双击文字即可开始书写。
- @semestra/api-client@2.4.0

## 2.3.0

### Minor Changes

- a08a0fb: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  With the sidebar collapsed, the Courses icon lists the term's courses, so any course is one click away.
  <!-- zh -->
  侧边栏折叠后，「课程」图标会列出本学期的课程，一步即可进入。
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

### Patch Changes

- @semestra/api-client@2.3.0

## 2.2.0

### Minor Changes

- 699bdf5: <!-- area: canvas -->
  <!-- en -->
  Course materials from Canvas now arrive in the same folders as on Canvas; use Organize to move materials synced earlier to match.
  <!-- zh -->
  Canvas 上的课程资料按原目录同步到课程文件中，之前同步的资料可以用「整理」移到对应位置。
- 699bdf5: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Canvas sync settings are now in one place, and each course can adjust its own course materials.
  <!-- zh -->
  Canvas 同步设置集中到一处，每门课程可以单独调整课程资料。
- 699bdf5: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  A clearer sync status, with progress when you sync now.
  <!-- zh -->
  同步状态更清晰，立即同步时显示进度。
- dce73ef: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  File processing now shows as one sidebar line, listing each file with the option to stop it.
  <!-- zh -->
  文件处理在侧边栏合为一行，可以查看每个文件并停止处理。
- 699bdf5: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  Organize puts loose files into your existing folders and moves materials that changed folders on Canvas.
  <!-- zh -->
  「整理」会把散落的文件放进已有文件夹，并移动在 Canvas 上换了位置的资料。
- 590efe3: <!-- area: canvas -->
  <!-- en -->
  Course materials now offer one simple choice: read them from Canvas, or save them in Semestra so they still open after they are deleted on Canvas.
  <!-- zh -->
  课程资料的保存方式更简单：从 Canvas 读取，或保存在 Semestra，在 Canvas 上删除后仍能打开。

### Patch Changes

- 38285c5: <!-- area: canvas -->
  <!-- en -->
  The announcements list and the open announcement now scroll separately, and the simplified view uses the full width of the page.
  <!-- zh -->
  公告列表与正文改为各自独立滚动，简洁样式下正文占满整个宽度。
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
- @semestra/api-client@2.2.0

## 2.1.0

### Minor Changes

- 2118f00: <!-- area: tasks -->
  <!-- en -->
  Self-hosted: sync your tasks with Apple Reminders on iPhone, iPad and Mac.
  <!-- zh -->
  自部署版可以把待办同步到 iPhone、iPad 和 Mac 上的“提醒事项”。
- 9f9f55c: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  Download several files at once as a zip.
  <!-- zh -->
  可以一次下载多个文件，打包成 zip。
- 320d5f6: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  The files page remembers the open folder and file: back, forward and reload return there, and the address can be bookmarked.
  <!-- zh -->
  文件页会记住打开的文件夹和文件：后退、前进或刷新都回到原处，也可以收藏这个地址。
- 31b0c13: <!-- area: files -->
  <!-- en -->
  Organize a course's loose files into folders such as Lectures and Past exams, and review every move before it happens.
  <!-- zh -->
  新增「整理」：把课程里零散的文件分进讲义、往年考试等文件夹，移动前可以逐个确认。
- 2b17d07: <!-- area: grades -->
  <!-- en -->
  Read your instructor's comments and rubric scores for LMS assessments right in the gradebook.
  <!-- zh -->
  在成绩册里直接查看 LMS 考核的老师评语和评分标准得分。
- 54068b4: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Announcements are kept in Semestra with their own unread marks and stay readable when Canvas can't be reached; links and attachments in them open in Semestra.
  <!-- zh -->
  公告保存在 Semestra 里，并单独标记未读，Canvas 连不上时也能阅读；公告中的链接和附件直接在 Semestra 里打开。
- f21921a: <!-- area: canvas -->
  <!-- en -->
  Courses and terms have an Announcements page for reading LMS announcements, with a course filter on terms and search from the command palette.
  <!-- zh -->
  课程和学期新增“公告”页，可阅读学习平台的公告；学期页可按课程筛选，也可在命令面板中搜索。
- 4aba272: <!-- area: canvas -->
  <!-- en -->
  The course info card lists the course's tools on other sites, such as Piazza and Gradescope.
  <!-- zh -->
  课程信息卡片会列出课程在其他网站上使用的工具，例如 Piazza 和 Gradescope。
- 78a6964: <!-- area: canvas -->
  <!-- en -->
  Course materials from Canvas, including files, pages and recordings, now appear in the course's files, sorted into folders by type. They are read from Canvas when opened, or can be kept as offline copies.
  <!-- zh -->
  Canvas 上的课程资料（文件、页面和录播）现在会出现在课程文件中，按类型放进文件夹，可以打开时从 Canvas 读取，也可以保存离线副本。
- 32a2587: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Instructor feedback from your LMS is saved in Semestra, so it stays readable after a course closes, and you're notified of new comments.
  <!-- zh -->
  LMS 上的老师评语保存在 Semestra 里，课程关闭后仍可查看；有新评语时会通知你。
- 5b079ef: <!-- area: canvas -->
  <!-- en -->
  Canvas materials whose type isn't clear from their name or place are now sorted into the right folder by your AI provider.
  <!-- zh -->
  从名称和位置看不出类型的 Canvas 资料，现在会由你设置的 AI 放进合适的文件夹。
- 45413cc: <!-- area: files -->
  <!-- en -->
  Course materials from your LMS can be read online or kept as a local copy. New and changed materials show up in the sync status, and new ones are marked until you open them.
  <!-- zh -->
  来自 LMS 的课程资料可以在线读取或保留本地副本；新增和更新的资料会出现在同步状态里，新资料在打开前会有标记。
- 1e4cf8f: <!-- area: sem -->
  <!-- en -->
  Ask Sem to organize a course's files: it shows where each file would go and moves them after you approve.
  <!-- zh -->
  可以让 Sem 整理课程文件：先列出每个文件要去的文件夹，你批准后才移动。
- 1e4cf8f: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Sem reads LMS files and pages from your course files and cites them, and can still read saved announcements and feedback when the LMS can't be reached.
  <!-- zh -->
  Sem 从课程文件读取 LMS 上的文件和页面并标出出处，LMS 连不上时也能读到已保存的公告和反馈。
- c0bde5e: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Sem keeps the current term's breaks and holidays in mind when answering about dates and making plans.
  <!-- zh -->
  Sem 在回答日期相关的问题和制定计划时会考虑当前学期的假期。
- 1a32329: <!-- area: sem -->
  <!-- en -->
  With a model that can see images, Sem can look at the pages of PDFs and images, for scans, charts, slides and handwriting that text alone misses.
  <!-- zh -->
  使用能看图的模型时，Sem 可以直接查看 PDF 和图片的页面，读懂扫描件、图表、幻灯片和手写内容。
- c64ad16: <!-- area: plugins -->
  <!-- en -->
  Sticky notes are redesigned: write and format right on the note, and add tables.
  <!-- zh -->
  便签全新设计：直接在便签上书写和排版，并支持表格。
- dec5725: <!-- area: files -->
  <!-- en -->
  Scanned pages in synced course materials are no longer read by AI automatically; turn it on in Files settings when you want it.
  <!-- zh -->
  同步来的课程资料中的扫描页不再自动交给 AI 识别，需要时可在文件设置中开启。

### Patch Changes

- a297ad5: <!-- area: files -->
  <!-- en -->
  Downloading several files now says when none of them could be read, and the zip lists any files it had to leave out.
  <!-- zh -->
  批量下载在所有文件都无法读取时会给出提示；部分文件读取不到时，压缩包里会附一份未下载文件的清单。
- 48e7b45: <!-- area: files -->
  <!-- en -->
  The organize status line opens the review again when clicked.
  <!-- zh -->
  点击侧边栏的「整理文件」状态行会重新打开核对窗口。
- 5645450: <!-- area: files -->
  <!-- en -->
  The file preview has one place to open a file elsewhere: in a new tab or on the course's LMS.
  <!-- zh -->
  文件预览把「在新标签页打开」和「在 LMS 中打开」合成一个入口。
- dec5725: <!-- area: files -->
  <!-- en -->
  Materials whose names fit more than one category are no longer filed into the wrong folder.
  <!-- zh -->
  名称可归入多个类别的资料不再被放进错误的文件夹。
- 06bf1df: <!-- area: general -->
  <!-- en -->
  Links to other sites in PDFs, announcements and course info now ask before opening, like links in course files, and a trusted site is remembered everywhere.
  <!-- zh -->
  PDF、公告和课程信息里通往其它网站的链接也会先确认再打开，与课程文件里的链接一致；信任的网站在各处通用。
- dec5725: <!-- area: canvas -->
  <!-- en -->
  Course syncs and Sync now no longer wait for newly synced materials to be read.
  <!-- zh -->
  课程同步与「立即同步」不再等待新同步资料读取完成。
- 73853e5: <!-- area: account -->
  <!-- en -->
  Resetting a password now checks the code first, so a password that doesn't meet the requirements can be changed without a new code.
  <!-- zh -->
  重置密码改为先验证验证码再设置新密码，新密码不符合要求时可直接修改，无需重新获取验证码。
- 7552574: <!-- area: sem -->
  <!-- en -->
  Sem reads long screenshots and images with transparent backgrounds more clearly, and large photos no longer make a reply fail.
  <!-- zh -->
  Sem 能更清楚地看懂长截图和透明背景的图片，附上较大的照片也不会再导致回复失败。
- @semestra/api-client@2.1.0

## 2.0.0

### Major Changes

- 85173ea: <!-- area: api -->
  <!-- en -->
  The unused endpoint for reordering assessments (PUT /courses/{course_id}/assessment-order) has been removed.
  <!-- zh -->
  移除了未使用的考核排序接口（PUT /courses/{course_id}/assessment-order）。

### Minor Changes

- a295909: <!-- area: account -->
  <!-- improved -->
  <!-- en -->
  Confirming it's you now starts with your easiest sign-in method, with other ways one click away.
  <!-- zh -->
  确认身份时默认使用最方便的方式，其他方式一键切换。
- a295909: <!-- area: account -->
  <!-- en -->
  Sign in and confirm it's you with a passkey, and manage your passkeys in account settings.
  <!-- zh -->
  支持用通行密钥登录和确认身份，并可在账户设置中管理通行密钥。
- 0629c7c: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Tables now add entries from a button beside their heading instead of a row at the bottom.
  <!-- zh -->
  表格的新建入口统一移到标题旁的按钮，不再放在表格末行。
- a49e533: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  When an AI feature can't run, it says why, such as no provider connected or a model that can't do it, with a direct way to fix it. A provider problem is pointed out without stopping you.
  <!-- zh -->
  AI 功能不可用时会说明原因（未连接服务商、模型不支持等），并直接带你去处理；服务商出问题时会提醒你，但不会挡住你。
- 75d9a15: <!-- area: canvas -->
  <!-- en -->
  Assessments added by hand can be bound to Canvas assignments, and importing an assignment of the same name binds it instead of adding a duplicate.
  <!-- zh -->
  手动添加的考核可以绑定到 Canvas 作业，导入同名作业时会绑定到已有考核，不再重复添加。
- ee1cb26: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Canvas events in the calendar carry a Canvas mark and open in Canvas from their details.
  <!-- zh -->
  日历中的 Canvas 事件带有 Canvas 标记，可从详情直接在 Canvas 中打开。
- 8d8f504: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Calendar item details open beside the item without covering the calendar, with clearer actions.
  <!-- zh -->
  日历条目的详情改为在条目旁弹出，不再遮挡日历，操作更清晰。
- 56d3ac2: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab combines assignments, quizzes and grades into one list; grades already on Canvas come along when importing to the gradebook.
  <!-- zh -->
  Canvas 页签把作业、测验和成绩合并为一个列表；导入到成绩簿时会带上 Canvas 上已有的成绩。
- 5d3aacd: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Canvas assignment groups are imported into the course's existing grade categories, and remember where you moved them.
  <!-- zh -->
  导入 Canvas 作业时，作业组会归入课程已有的成绩分类，并记住你调整过的归类。
- ec74a72: <!-- area: notifications -->
  <!-- en -->
  Notifications for new Canvas grades, assignment changes and announcements, and a daily reminder for habits.
  <!-- zh -->
  新增 Canvas 新成绩、作业变更与公告的通知，以及习惯打卡的每日提醒。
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
- 3cb1352: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab shows what you last saw right away and updates it in the background.
  <!-- zh -->
  Canvas 页签打开即显示上次的内容，并在后台更新为最新版本。
- 76adef9: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Canvas pages are easier to read, with clearer headings and tables, and modules show your progress at a glance.
  <!-- zh -->
  Canvas 页面更易阅读，标题和表格更清晰；单元一眼就能看到完成进度。
- fa5dbbf: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Page headers take less room, leaving more space for content.
  <!-- zh -->
  页面顶部更紧凑，内容区有更多空间。
- 3358bb5: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  A year-long course's terms are now chosen as a start and end term, and instructors are listed in their own table in course settings.
  <!-- zh -->
  跨学期课程改为选择开始与结束学期，课程设置中的授课教师改为独立表格。
- 9375f05: <!-- area: files -->
  <!-- en -->
  The file preview is larger, with the file's contents on the left, a search for this file, page and zoom controls, and a recognized-text view for PDFs.
  <!-- zh -->
  文件预览更大了：左侧显示文件目录，可在当前文件中搜索，支持翻页与缩放，PDF 还可切换查看识别出的文字。
- 1652960: <!-- area: files -->
  <!-- en -->
  Select several files and folders to move or delete them together, pick a destination from the folder tree, or drag them onto a folder.
  <!-- zh -->
  可以多选文件和文件夹一起移动或删除，从文件夹树中选择目标位置，也可以直接拖到文件夹上。
- e355327: <!-- area: grades -->
  <!-- en -->
  The gradebook has a To-do column for checking off assessments, and an assessment's to-do shows its weight and score with a link back to the gradebook.
  <!-- zh -->
  成绩册新增“待办”列，可直接勾选完成；考核的待办详情显示权重和成绩，并可跳回成绩册。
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
- 85173ea: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  Calendar files are read by term: full calendar app exports work, classes spanning two terms are added to each, and every-other-week classes across a reading week are recognized.
  <!-- zh -->
  日历文件按学期读取：支持日历应用的完整导出，跨两个学期的课会分别加入各学期，隔周课跨阅读周也能正确识别。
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
- c92f7be: <!-- area: api -->
  <!-- improved -->

  <!-- en -->

  Connect Cursor, Claude Code, VS Code, Codex and other MCP clients from Settings in two steps, with the API token already filled in.

  <!-- zh -->

  在设置中两步连接 Cursor、Claude Code、VS Code、Codex 等 MCP 客户端，API 令牌自动填好。

- 8523a69: <!-- area: api -->
  <!-- en -->
  See when a new MCP connection goes live, and review what each client has changed.
  <!-- zh -->
  新建 MCP 连接后可看到连接状态，并可查看每个客户端做过的修改。
- c160f2b: <!-- area: api -->
  <!-- improved -->

  <!-- en -->

  Connect an MCP client or create an API token from one "New connection" button, with each client's icon in the token list.

  <!-- zh -->

  连接 MCP 客户端与创建 API 令牌合并为一个「新建连接」入口，令牌列表显示各客户端的图标。

- 12d0b47: <!-- area: api -->
  <!-- en -->
  Connect Semestra to ChatGPT and Claude by signing in, with no API token.
  <!-- zh -->
  现在可以登录授权，把 Semestra 连接到 ChatGPT 和 Claude，无需 API 令牌。
- 1c7aeab: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Redesigned onboarding: connect AI and your learning platform before creating your first term, go back to any earlier step, and review everything on a summary page.
  <!-- zh -->
  重新设计新用户引导：创建第一个学期前即可连接 AI 和学习平台，可以返回上一步修改，最后在汇总页确认所有设置。
- 0629c7c: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  A course's schedule lists one row per section, expandable to its times; the section dialog edits times in a table and shows set weeks only when needed.
  <!-- zh -->
  课程课表改为每个教学班一行，可展开查看每节课；编辑教学班时上课时间以表格填写，周次需要时再设置。
- e419fab: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The course schedule groups sections by type, pre-fills the next section code, and can merge a section into an existing one with the same code.
  <!-- zh -->
  课程课表按教学班类型分组，新建时预填下一个编号，并可将教学班并入编号相同的已有教学班。
- 29d2459: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Weeks are now set per section, so all times of a section always run in the same weeks.
  <!-- zh -->
  周次改为按教学班设置，同一教学班的各节课周次始终一致。
- 3e5c369: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Selecting rows in tables is smoother and works the same way everywhere, with Clear selection next to the batch actions.
  <!-- zh -->
  表格多选更流畅，各处的操作方式一致，“取消选择”放在批量操作旁边。
- 1d48402: <!-- area: sem -->
  <!-- en -->
  Sem can ask you a question with a few options when it needs your choice, and its questions and change approvals now appear in place of the input box.
  <!-- zh -->
  Sem 需要你做选择时可以提问并给出选项，提问和修改确认现在都显示在输入框的位置。
- cd685d3: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Auto Dream tidies Sem's memories in the background at most once a day, after a number of new conversations you choose.
  <!-- zh -->
  Auto Dream 每天最多一次在后台整理 Sem 的记忆，频率按新对话数量可调。
- d1014b7: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Ask Sem to compact the conversation.
  <!-- zh -->
  可以直接让 Sem 压缩对话。
- e6e69a4: <!-- area: sem -->

  <!-- en -->

  Sem's page lists your conversations in a column beside the open one, like the Tasks page; the sidebar no longer shows recent chats.

  <!-- zh -->

  Sem 页面像待办页一样在左侧一栏列出所有对话，边栏不再显示最近对话。

- 06d10a2: <!-- area: sem -->
  <!-- en -->
  Reference course files with @, and use several skills in one message with /.
  <!-- zh -->
  可以用 @ 引用课程文件，一条消息里也能用 / 选择多个技能。
- d1014b7: <!-- area: sem -->
  <!-- en -->
  Sem can search and reference your earlier conversations, and link to the one it drew on.
  <!-- zh -->
  Sem 可以搜索并引用以前的对话，回答里会附上来源对话的链接。
- ccc294c: <!-- area: sem -->
  <!-- en -->
  Sem searches and reads everything in your Canvas courses, including page text, discussions and your teachers' feedback, and can tell you what is new across a term.
  <!-- zh -->
  Sem 可以搜索和读取 Canvas 课程里的全部内容（包括页面正文、讨论和老师的评语），还能告诉你整个学期有哪些新动态。
- 1529763: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Suggested questions in new conversations now come from your deadlines, classes and grades, and can be personalized by the light-task model (can be turned off in settings).
  <!-- zh -->
  新对话的推荐问题改为根据你的截止、课程和成绩生成，并可由轻量任务模型个性化改写（可在设置中关闭）。
- 66b0206: <!-- area: settings -->
  <!-- improved -->
  <!-- en -->
  API tokens, the MCP server and client permissions now share one API & MCP page; Integrations is renamed Learning platforms.
  <!-- zh -->
  API 令牌、MCP 服务与客户端权限合并到「API 与 MCP」一页，「集成」更名为「学习平台」。
- 459f19e: <!-- area: settings -->
  <!-- improved -->
  <!-- en -->
  Settings are easier to find: the top level is now called Global, and groups use the same names for programs, terms and courses.
  <!-- zh -->
  设置更好找：最上层改名为“全局”，学业项目、学期和课程使用同一套分组。
- be0d883: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  New tasks are created in the list with due date, priority, course and flag set as you add them, from the New task button on the Tasks page, on Today and list cards, and on phones.
  <!-- zh -->
  新待办改为在列表中直接添加，添加时即可设置截止日期、优先级、课程和标记；待办页、“今天”与列表卡片以及手机端都提供“新待办”按钮。
- 44ad318: <!-- area: tasks -->
  <!-- en -->
  New tasks recognize dates, times, priority marks and course codes typed in the title, such as “Fri 5pm APS105 lab report !!!”.
  <!-- zh -->
  新建待办时会识别标题里的日期、时间、优先级记号和课号，例如“周五下午5点 APS105 lab 报告 !!!”。
- 5802219: <!-- area: account -->
  <!-- improved -->
  <!-- en -->

  Confirming it's you for sensitive account actions now appears up front in place of the form, so the dialog no longer changes size.

  <!-- zh -->

  敏感账户操作的身份确认改为一打开就显示在表单的位置，对话框不再变高。

- 9e622fd: <!-- area: notifications -->
  <!-- en -->
  System notifications: reminders before classes, events and due to-dos, a daily summary, and alerts for imports, Sem approvals and new sign-ins, with quiet hours.
  <!-- zh -->
  新增系统通知：上课、事件和待办截止前提醒，每日摘要，以及导入、Sem 等待确认和新登录通知，支持免打扰时段。
- db96d79: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  Tasks now expand into place when added and collapse smoothly when completed, deleted or moved, on computers and phones.
  <!-- zh -->
  待办在添加时平滑展开，完成、删除或移走时平滑收起，电脑与手机端均已支持。
- d0ecead: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Redesigned the assessment dialog with grouped fields and a switch for leaving an assessment out of the grade.
  <!-- zh -->
  重新设计了考核对话框：字段分组排列，“不计入成绩”改为开关。
- d0ecead: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Redesigned the meeting, event and cancel-or-move dialogs with grouped fields, a weekday picker and one-line time ranges.
  <!-- zh -->
  重新设计了上课时间、单次事件和停课调课对话框：字段分组排列，星期一键选择，起止时间并为一行。
- 08d582e: <!-- area: calendar -->
  <!-- en -->
  To-dos appear in the calendar: check them off in place, drag them to another day, and create a to-do or an event from New.
  <!-- zh -->
  待办显示在日历中：可直接勾选完成、拖动改日期，“新建”可选择建事件或待办。

### Patch Changes

- 84a28c3: <!-- area: api -->
  <!-- en -->
  On servers without HTTPS, such as most self-hosted ones, Claude Desktop connects with an API token again.
  <!-- zh -->
  没有 HTTPS 的服务器（如多数自部署）可以再次用 API 令牌连接 Claude Desktop。
- 7357142: <!-- area: general -->
  <!-- en -->
  Pages fit beside the Sem panel on smaller screens instead of overflowing.
  <!-- zh -->
  在较小的屏幕上打开 Sem 面板时，页面会自动调整布局，不再超出边界。
- 7357142: <!-- area: tasks -->
  <!-- en -->
  On a phone, a task change that can't be saved now says so and goes back to what was saved.
  <!-- zh -->
  手机上待办的修改保存失败时会给出提示，并恢复为已保存的内容。
- 69436d7: <!-- area: general -->
  <!-- en -->
  Fixed sidebar status lines piling up several icons after their state changed.
  <!-- zh -->
  修复侧边栏状态行切换状态后叠加多个图标的问题。
- 7357142: <!-- area: courses -->
  <!-- en -->
  Terms & courses and the term calendar no longer shift down after they load.
  <!-- zh -->
  学期与课程页和学期日历加载后不再向下跳动。
- d95d08c: <!-- area: api -->
  <!-- en -->
  Import sessions report the waiting_files and up_to_date states, and Sem's approval cards report executing.
  <!-- zh -->
  导入会话新增 waiting_files 与 up_to_date 状态，Sem 的确认卡片新增 executing 状态。
- 4d69039: <!-- area: grades -->
  <!-- en -->
  Past-due assessments without a grade are no longer marked overdue; the upcoming card lists only deadlines still ahead.
  <!-- zh -->
  已过截止但未出分的考核不再标为逾期，“即将截止”卡片只列出尚未到期的考核。
- e80a1c2: <!-- area: data -->
  <!-- en -->
  Stopping a backup export or restore no longer reports an error; a stopped restore can be started again.
  <!-- zh -->
  停止导出或恢复备份不再显示出错，停止的恢复可以重新开始。
- 85173ea: <!-- area: general -->
  <!-- en -->
  Faster imports and updates involving many assessments or to-dos, and lighter calendar subscription refreshes.
  <!-- zh -->
  批量导入与更新考核、待办更快，日历订阅刷新的开销更小。
- 186dc09: <!-- area: general -->
  <!-- en -->
  Pages open faster, and less is downloaded again after an update.
  <!-- zh -->
  打开页面更快，更新后再次打开需要下载的内容更少。
- 9dc8362: <!-- area: calendar -->
  <!-- en -->
  Exported timetable images and PDFs now carry the Semestra mark.
  <!-- zh -->
  导出的课表图片和 PDF 现在带有 Semestra 标识。
- ccc294c: <!-- area: canvas -->
  <!-- en -->
  A part of a course the instructor hid in Canvas now says so instead of failing to load.
  <!-- zh -->
  老师在 Canvas 里隐藏的课程部分现在会直接说明，不再显示加载失败。
- 1af5abc: <!-- area: canvas -->
  <!-- en -->
  Long assignment names in the Canvas tab now stay on one line next to their icon instead of pushing it onto its own line.
  <!-- zh -->
  Canvas 页签中过长的作业名称现在与图标保持在同一行，不再把图标挤到单独一行。
- 363075e: <!-- area: canvas -->
  <!-- en -->
  After a course is linked to a different Canvas course, the previous course's content no longer shows.
  <!-- zh -->
  课程改绑到另一门 Canvas 课程后，不再显示原课程的内容。
- 5b0f752: <!-- area: canvas -->
  <!-- en -->
  The Canvas assignments table now says in words whether each assignment is in the gradebook, in to-dos or not added, with a link to it.
  <!-- zh -->
  Canvas 作业表直接用文字标明每项作业已加入成绩簿、已加入待办还是未加入，并可点击跳转。
- 85173ea: <!-- area: canvas -->
  <!-- en -->
  Fixed missed announcement notifications, all-day events landing on the previous day, and repeated assignment changes not being notified again.
  <!-- zh -->
  修复部分公告不通知、全天事件显示在前一天，以及作业再次改动时不再通知的问题。
- b52c221: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  The Clear selection button shows its Esc shortcut.
  <!-- zh -->
  “取消选择”按钮上直接显示 Esc 快捷键。
- f4f3825: <!-- area: general -->
  <!-- en -->
  Clearer, more consistent wording throughout the app: to-dos are now called tasks everywhere, and settings descriptions are shorter.
  <!-- zh -->
  界面文案更清晰统一：Program、Section 与 LMS 不再翻译，“AI 服务商”改称“模型服务商”，设置说明更简洁。
- a1c1c00: <!-- area: courses -->
  <!-- en -->
  The LMS line on the course info card now fits on one line, and the card size switcher no longer has a squared-off edge.
  <!-- zh -->
  课程信息卡片中的 LMS 一行现在只占一行，卡片尺寸切换条也不再有被裁成直角的边缘。
- 363075e: <!-- area: general -->
  <!-- en -->
  The sign-in page loads faster.
  <!-- zh -->
  登录页加载更快。
- d95d08c: <!-- area: files -->
  <!-- en -->
  Files whose processing was stopped or interrupted no longer stay in processing; they show why and can be processed again.
  <!-- zh -->
  处理被停止或中断的文件不再一直显示处理中，会显示原因并可重新处理。
- fc50828: <!-- area: grades -->
  <!-- en -->
  The forecast chart shows each assessment's full name without overlapping, labels the hidden GPA, and the grade breakdown's tooltip no longer slides in on hover.
  <!-- zh -->
  成绩预测图完整显示每项考核的名称、不再重叠，隐藏的 GPA 有了标注，成绩构成的提示框悬停时也不再滑动。
- 363075e: <!-- area: grades -->
  <!-- en -->
  Checking rows in the gradebook responds right away.
  <!-- zh -->
  成绩册勾选行的响应更快。
- 8523a69: <!-- area: grades -->
  <!-- en -->
  An empty gradebook offers to import from the syllabus.
  <!-- zh -->
  空成绩册可直接从课程大纲导入。
- 363075e: <!-- area: grades -->
  <!-- en -->
  With grades hidden, revealing a chart no longer changes the card's height.
  <!-- zh -->
  隐藏成绩时，悬停显示图表不再改变卡片高度。
- c786d14: <!-- area: grades -->
  <!-- en -->
  Hide grades now also masks percentages and shows a value when you hover over it, and gradebook due dates are shorter.
  <!-- zh -->
  隐藏成绩现在会同时隐藏百分制成绩，鼠标移上去即可查看，成绩册的截止日期也更简洁。
- 85173ea: <!-- area: imports -->
  <!-- en -->
  Fixed a calendar file import dropping a class whose time changed partway through the term.
  <!-- zh -->
  修复导入日历文件时，学期中途改时间的课只保留一个时间的问题。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  Syllabus dates such as "Week 5, Friday" or "Oct 3" now resolve when importing into a course, and dates far outside the term are flagged for review.
  <!-- zh -->
  导入到课程时可正确解析“第 5 周周五”“10 月 3 日”等大纲日期，远在学期之外的日期会在审核时标出。
- d95d08c: <!-- area: imports -->
  <!-- en -->
  Imports show when they are waiting for course files, and an import that found the course already up to date is no longer listed as failed.
  <!-- zh -->
  导入在等待课程文件处理时会显示出来，课程信息已是最新的导入不再在导入历史中显示为失败。
- 3358bb5: <!-- area: general -->
  <!-- en -->
  Dialogs keep their content while closing, expanding sections animate, and loading and error states look the same across the app.
  <!-- zh -->
  对话框关闭时内容不再提前消失，展开区域带过渡动画，各处的加载与出错状态保持一致。
- 80f7b4e: <!-- area: courses -->
  <!-- en -->
  After a program, term or course is deleted, including from Sem or another tab, the app moves straight to one that still exists, and your only program can no longer be deleted.
  <!-- zh -->
  删除 Program、学期或课程后（包括在 Sem 或其他标签页里删除），应用会立即跳到仍存在的页面；唯一的 Program 不能再被删除。
- 363075e: <!-- area: general -->
  <!-- en -->
  The page keeps its scroll position when the sidebar collapses, the Sem panel opens or the window is resized.
  <!-- zh -->
  收起侧边栏、打开 Sem 面板或调整窗口大小时，页面停留在原来的滚动位置。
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

- 8026738: <!-- area: api -->
  <!-- en -->
  The copy button for MCP connection settings now works on a self-hosted instance opened over http.
  <!-- zh -->
  通过 http 打开自托管实例时，MCP 连接配置的复制按钮也能使用。
- 4fa1812: <!-- area: tasks -->
  <!-- en -->
  Fixed section headings overlapping the previous group's last task on phones.
  <!-- zh -->
  修复手机上分组标题压住上一组最后一个待办的问题。
- c4651cf: <!-- area: tasks -->
  <!-- en -->
  The new task row is spaced from the task above it.
  <!-- zh -->
  新待办行与上方待办之间留出间距。
- 363075e: <!-- area: courses -->
  <!-- en -->
  A term that was just created opens from its link instead of returning to the Program.
  <!-- zh -->
  刚创建的学期可以直接从链接打开，不再回到 Program 页。
- f088b87: <!-- area: general -->
  <!-- en -->
  Addresses that don't exist now show a friendly not-found page with a way back home.
  <!-- zh -->
  访问不存在的地址时，会显示友好的“页面不存在”提示，并可一键回到首页。
- 66b0206: <!-- area: notifications -->
  <!-- en -->
  Turning notifications on or off for this device no longer shifts the settings layout.
  <!-- zh -->
  开关本设备通知时，设置页布局不再跳动。
- 61e922d: <!-- area: general -->
  <!-- en -->
  Fewer repeated requests after saving changes and when returning to the app.
  <!-- zh -->
  保存修改后和切回应用时不再重复请求数据。
- 61e922d: <!-- area: files -->
  <!-- en -->
  Uploading or processing files in one course no longer reloads the file lists of other courses.
  <!-- zh -->
  上传或处理某门课的文件时，不再重新加载其他课程的文件列表。
- 61e922d: <!-- area: general -->
  <!-- en -->
  Faster first load: less code is downloaded before the first page appears.
  <!-- zh -->
  首屏下载的代码更少，打开更快。
- 61e922d: <!-- area: tasks -->
  <!-- en -->
  The tasks page opens the last viewed list without loading other lists first.
  <!-- zh -->
  待办页直接打开上次查看的列表，不再先加载其他列表。
- 8523a69: <!-- area: ai -->
  <!-- en -->
  Adding a model provider links to its documentation, and unnamed compatible endpoints are named in your language.
  <!-- zh -->
  添加模型服务商时可直接查看文档，未命名的兼容接口按界面语言命名。
- cd3d559: <!-- area: calendar -->
  <!-- en -->
  Removed redundant hover tooltips from the calendar and timetable pages.
  <!-- zh -->
  去掉了日历与课表页面上多余的悬停提示。
- 61e922d: <!-- area: settings -->
  <!-- en -->
  Reduce motion now applies to all animations, including progress bars and card effects.
  <!-- zh -->
  “减少动画”现在对所有动画生效，包括进度条和卡片动效。
- e33ca74: <!-- area: notifications -->
  <!-- en -->
  Classes, events and to-dos moved to a new time are reminded again at the new time.
  <!-- zh -->
  课程、事件和待办改到新时间后，会按新时间再次提醒。
- 85173ea: <!-- area: notifications -->
  <!-- en -->
  Reminders now follow changes to term dates, breaks and the program time zone right away, and keep arriving after the browser renews its subscription.
  <!-- zh -->
  修改学期日期、假期或学业项目时区后提醒立即更新；浏览器更新推送订阅后通知不再中断。
- e419fab: <!-- area: calendar -->
  <!-- en -->
  Expanding a section in the course schedule no longer shifts the table, and its times slide open smoothly.
  <!-- zh -->
  展开课表中的教学班时表格不再跳动，上课时间平滑展开。
- eb15d29: <!-- area: self-hosting -->
  <!-- en -->
  A self-hosted instance opened over plain http from another device on the network now loads, and copy buttons and duplicate-upload detection work there too.
  <!-- zh -->
  从局域网其他设备用 http 打开自托管实例时可以正常加载，复制按钮和重复上传检测也能使用。
- d95d08c: <!-- area: sem -->
  <!-- en -->
  An approved change that is still being applied no longer briefly shows as failed in another tab.
  <!-- zh -->
  已批准、仍在执行的修改不再在其他标签页中短暂显示为失败。
- 423e864: <!-- area: sem -->
  <!-- en -->
  Unsent messages and attachments in Sem are kept when you open settings, switch pages or close the panel, and Sem reopens the conversation you were in.
  <!-- zh -->
  打开设置、切换页面或关闭面板时，Sem 中未发送的内容和附件会保留，再次打开时回到原来的对话。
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
- cc73b39: <!-- area: sem -->
  <!-- en -->
  When your session expires during a conversation, Sem asks you to sign in again and then continues.
  <!-- zh -->
  对话中登录过期时，Sem 会请你重新登录，然后继续。
- 351b499: <!-- area: settings -->
  <!-- en -->
  Settings groups now open with their content in place, without loading spinners or the page shifting as it loads.
  <!-- zh -->
  设置分组打开时内容一次到位，不再先显示加载动画、再随内容跳动。
- cd3d559: <!-- area: courses -->
  <!-- en -->
  The sidebar shows a course's full title on hover only when the row shows its alias or code.
  <!-- zh -->
  侧边栏的课程行只在显示别名或代码时，才在悬停时显示完整课程名称。
- 9dc8362: <!-- area: general -->
  <!-- en -->
  Fixed the loading screen with a collapsed sidebar and icon alignment in settings dropdowns.
  <!-- zh -->
  修复侧边栏收起时的加载画面，以及设置下拉菜单中图标未对齐的问题。
- 9dc8362: <!-- area: files -->
  <!-- en -->
  File preview now supports custom zoom levels and Ctrl/⌘ + scroll zoom, and wide tables no longer overflow.
  <!-- zh -->
  文件预览支持自定义缩放比例和 Ctrl/⌘ + 滚轮缩放，宽表格不再溢出。
- 353431a: <!-- area: canvas -->
  <!-- en -->
  The sidebar status lines now animate smoothly when their state changes.
  <!-- zh -->
  侧边栏状态行在状态切换时会平滑过渡。
- 3b4a0e3: <!-- area: general -->
  <!-- en -->
  Add buttons above lists and tables now use the accent color, so they are easier to find.
  <!-- zh -->
  列表和表格上方的添加按钮改用强调色，更容易找到。
- 3cefff2: <!-- area: general -->
  <!-- en -->
  Unified the look of file drop areas across imports, backup restore, files and Sem; backup restore now says why a file was refused.
  <!-- zh -->
  统一了导入、备份恢复、文件和 Sem 中拖放文件区域的外观；备份恢复会说明文件被拒收的原因。
- 56d3ac2: <!-- area: files -->
  <!-- en -->
  Course files and Canvas files open in the same preview, with actions at the bottom; a failed import shows a short message instead of a full-size error.
  <!-- zh -->
  课程文件和 Canvas 文件使用同一种预览，操作按钮统一放在底部；导入失败时显示简短说明，不再是占满窗口的报错。
- @semestra/api-client@2.0.0

## 2.0.0-beta.10

### Minor Changes

- a49e533: <!-- area: ai -->
  <!-- improved -->
  <!-- en -->
  When an AI feature can't run, it says why, such as no provider connected or a model that can't do it, with a direct way to fix it. A provider problem is pointed out without stopping you.
  <!-- zh -->
  AI 功能不可用时会说明原因（未连接服务商、模型不支持等），并直接带你去处理；服务商出问题时会提醒你，但不会挡住你。
- 76adef9: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Canvas pages are easier to read, with clearer headings and tables, and modules show your progress at a glance.
  <!-- zh -->
  Canvas 页面更易阅读，标题和表格更清晰；单元一眼就能看到完成进度。
- fa5dbbf: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Page headers take less room, leaving more space for content.
  <!-- zh -->
  页面顶部更紧凑，内容区有更多空间。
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

- 186dc09: <!-- area: general -->
  <!-- en -->
  Pages open faster, and less is downloaded again after an update.
  <!-- zh -->
  打开页面更快，更新后再次打开需要下载的内容更少。
- 363075e: <!-- area: canvas -->
  <!-- en -->
  After a course is linked to a different Canvas course, the previous course's content no longer shows.
  <!-- zh -->
  课程改绑到另一门 Canvas 课程后，不再显示原课程的内容。
- b52c221: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  The Clear selection button shows its Esc shortcut.
  <!-- zh -->
  “取消选择”按钮上直接显示 Esc 快捷键。
- f4f3825: <!-- area: general -->
  <!-- en -->
  Clearer, more consistent wording throughout the app: to-dos are now called tasks everywhere, and settings descriptions are shorter.
  <!-- zh -->
  界面文案更清晰统一：Program、Section 与 LMS 不再翻译，“AI 服务商”改称“模型服务商”，设置说明更简洁。
- 363075e: <!-- area: general -->
  <!-- en -->
  The sign-in page loads faster.
  <!-- zh -->
  登录页加载更快。
- 363075e: <!-- area: grades -->
  <!-- en -->
  Checking rows in the gradebook responds right away.
  <!-- zh -->
  成绩册勾选行的响应更快。
- 8523a69: <!-- area: grades -->
  <!-- en -->
  An empty gradebook offers to import from the syllabus.
  <!-- zh -->
  空成绩册可直接从课程大纲导入。
- 363075e: <!-- area: grades -->
  <!-- en -->
  With grades hidden, revealing a chart no longer changes the card's height.
  <!-- zh -->
  隐藏成绩时，悬停显示图表不再改变卡片高度。
- c786d14: <!-- area: grades -->
  <!-- en -->
  Hide grades now also masks percentages and shows a value when you hover over it, and gradebook due dates are shorter.
  <!-- zh -->
  隐藏成绩现在会同时隐藏百分制成绩，鼠标移上去即可查看，成绩册的截止日期也更简洁。
- 80f7b4e: <!-- area: courses -->
  <!-- en -->
  After a program, term or course is deleted, including from Sem or another tab, the app moves straight to one that still exists, and your only program can no longer be deleted.
  <!-- zh -->
  删除 Program、学期或课程后（包括在 Sem 或其他标签页里删除），应用会立即跳到仍存在的页面；唯一的 Program 不能再被删除。
- 363075e: <!-- area: general -->
  <!-- en -->
  The page keeps its scroll position when the sidebar collapses, the Sem panel opens or the window is resized.
  <!-- zh -->
  收起侧边栏、打开 Sem 面板或调整窗口大小时，页面停留在原来的滚动位置。
- 363075e: <!-- area: courses -->
  <!-- en -->
  A term that was just created opens from its link instead of returning to the Program.
  <!-- zh -->
  刚创建的学期可以直接从链接打开，不再回到 Program 页。
- 8523a69: <!-- area: ai -->
  <!-- en -->
  Adding a model provider links to its documentation, and unnamed compatible endpoints are named in your language.
  <!-- zh -->
  添加模型服务商时可直接查看文档，未命名的兼容接口按界面语言命名。
- 351b499: <!-- area: settings -->
  <!-- en -->
  Settings groups now open with their content in place, without loading spinners or the page shifting as it loads.
  <!-- zh -->
  设置分组打开时内容一次到位，不再先显示加载动画、再随内容跳动。
- 353431a: <!-- area: canvas -->
  <!-- en -->
  The sidebar status lines now animate smoothly when their state changes.
  <!-- zh -->
  侧边栏状态行在状态切换时会平滑过渡。
- @semestra/api-client@2.0.0-beta.10

## 2.0.0-beta.9

### Minor Changes

- 3e5c369: <!-- area: grades -->
  <!-- en -->
  Change several assessments at once: tick them to set a category or weight, split a total weight evenly, drop them from the grade, or delete them.
  <!-- zh -->
  可以一次修改多项考核：勾选后统一设置分类或权重、平分总权重、不计入成绩，或一起删除。
- 3e5c369: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Selecting rows in tables is smoother and works the same way everywhere, with Clear selection next to the batch actions.
  <!-- zh -->
  表格多选更流畅，各处的操作方式一致，“取消选择”放在批量操作旁边。
- 06d10a2: <!-- area: sem -->
  <!-- en -->
  Reference course files with @, and use several skills in one message with /.
  <!-- zh -->
  可以用 @ 引用课程文件，一条消息里也能用 / 选择多个技能。

### Patch Changes

- 9dc8362: <!-- area: calendar -->
  <!-- en -->
  Exported timetable images and PDFs now carry the Semestra mark.
  <!-- zh -->
  导出的课表图片和 PDF 现在带有 Semestra 标识。
- 9dc8362: <!-- area: general -->
  <!-- en -->
  Fixed the loading screen with a collapsed sidebar and icon alignment in settings dropdowns.
  <!-- zh -->
  修复侧边栏收起时的加载画面，以及设置下拉菜单中图标未对齐的问题。
- 9dc8362: <!-- area: files -->
  <!-- en -->
  File preview now supports custom zoom levels and Ctrl/⌘ + scroll zoom, and wide tables no longer overflow.
  <!-- zh -->
  文件预览支持自定义缩放比例和 Ctrl/⌘ + 滚轮缩放，宽表格不再溢出。
- @semestra/api-client@2.0.0-beta.9

## 2.0.0-beta.8

### Minor Changes

- 3cb1352: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab shows what you last saw right away and updates it in the background.
  <!-- zh -->
  Canvas 页签打开即显示上次的内容，并在后台更新为最新版本。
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

- 44ad318: <!-- area: tasks -->
  <!-- en -->
  New tasks recognize dates, times, priority marks and course codes typed in the title, such as “Fri 5pm APS105 lab report !!!”.
  <!-- zh -->
  新建待办时会识别标题里的日期、时间、优先级记号和课号，例如“周五下午5点 APS105 lab 报告 !!!”。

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

- 4fa1812: <!-- area: tasks -->
  <!-- en -->
  Fixed section headings overlapping the previous group's last task on phones.
  <!-- zh -->
  修复手机上分组标题压住上一组最后一个待办的问题。
- @semestra/api-client@2.0.0-beta.8

## 2.0.0-beta.7

### Minor Changes

- 9375f05: <!-- area: files -->
  <!-- en -->
  The file preview is larger, with the file's contents on the left, a search for this file, page and zoom controls, and a recognized-text view for PDFs.
  <!-- zh -->
  文件预览更大了：左侧显示文件目录，可在当前文件中搜索，支持翻页与缩放，PDF 还可切换查看识别出的文字。

### Patch Changes

- 1af5abc: <!-- area: canvas -->
  <!-- en -->
  Long assignment names in the Canvas tab now stay on one line next to their icon instead of pushing it onto its own line.
  <!-- zh -->
  Canvas 页签中过长的作业名称现在与图标保持在同一行，不再把图标挤到单独一行。
- a1c1c00: <!-- area: courses -->
  <!-- en -->
  The LMS line on the course info card now fits on one line, and the card size switcher no longer has a squared-off edge.
  <!-- zh -->
  课程信息卡片中的 LMS 一行现在只占一行，卡片尺寸切换条也不再有被裁成直角的边缘。
- @semestra/api-client@2.0.0-beta.7

## 2.0.0-beta.6

### Patch Changes

- 8026738: <!-- area: api -->
  <!-- en -->
  The copy button for MCP connection settings now works on a self-hosted instance opened over http.
  <!-- zh -->
  通过 http 打开自托管实例时，MCP 连接配置的复制按钮也能使用。
- eb15d29: <!-- area: self-hosting -->
  <!-- en -->
  A self-hosted instance opened over plain http from another device on the network now loads, and copy buttons and duplicate-upload detection work there too.
  <!-- zh -->
  从局域网其他设备用 http 打开自托管实例时可以正常加载，复制按钮和重复上传检测也能使用。
- @semestra/api-client@2.0.0-beta.6

## 2.0.0-beta.5

### Minor Changes

- 75d9a15: <!-- area: canvas -->
  <!-- en -->
  Assessments added by hand can be bound to Canvas assignments, and importing an assignment of the same name binds it instead of adding a duplicate.
  <!-- zh -->
  手动添加的考核可以绑定到 Canvas 作业，导入同名作业时会绑定到已有考核，不再重复添加。
- 5d3aacd: <!-- area: canvas -->
  <!-- improved -->
  <!-- en -->
  Canvas assignment groups are imported into the course's existing grade categories, and remember where you moved them.
  <!-- zh -->
  导入 Canvas 作业时，作业组会归入课程已有的成绩分类，并记住你调整过的归类。
- cd685d3: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Auto Dream tidies Sem's memories in the background at most once a day, after a number of new conversations you choose.
  <!-- zh -->
  Auto Dream 每天最多一次在后台整理 Sem 的记忆，频率按新对话数量可调。
- d0ecead: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Redesigned the assessment dialog with grouped fields and a switch for leaving an assessment out of the grade.
  <!-- zh -->
  重新设计了考核对话框：字段分组排列，“不计入成绩”改为开关。
- d0ecead: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Redesigned the meeting, event and cancel-or-move dialogs with grouped fields, a weekday picker and one-line time ranges.
  <!-- zh -->
  重新设计了上课时间、单次事件和停课调课对话框：字段分组排列，星期一键选择，起止时间并为一行。

### Patch Changes

- @semestra/api-client@2.0.0-beta.5

## 2.0.0-beta.4

### Minor Changes

- 8d8f504: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Calendar item details open beside the item without covering the calendar, with clearer actions.
  <!-- zh -->
  日历条目的详情改为在条目旁弹出，不再遮挡日历，操作更清晰。
- 1c7aeab: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Redesigned onboarding: connect AI and your learning platform before creating your first term, go back to any earlier step, and review everything on a summary page.
  <!-- zh -->
  重新设计新用户引导：创建第一个学期前即可连接 AI 和学习平台，可以返回上一步修改，最后在汇总页确认所有设置。

### Patch Changes

- @semestra/api-client@2.0.0-beta.4

## 2.0.0-beta.3

### Minor Changes

- c160f2b: <!-- area: api -->
  <!-- improved -->

  <!-- en -->

  Connect an MCP client or create an API token from one "New connection" button, with each client's icon in the token list.

  <!-- zh -->

  连接 MCP 客户端与创建 API 令牌合并为一个「新建连接」入口，令牌列表显示各客户端的图标。

- d1014b7: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Ask Sem to compact the conversation.
  <!-- zh -->
  可以直接让 Sem 压缩对话。
- d1014b7: <!-- area: sem -->
  <!-- en -->
  Sem can search and reference your earlier conversations, and link to the one it drew on.
  <!-- zh -->
  Sem 可以搜索并引用以前的对话，回答里会附上来源对话的链接。
- 5802219: <!-- area: account -->
  <!-- improved -->
  <!-- en -->

  Confirming it's you for sensitive account actions now appears up front in place of the form, so the dialog no longer changes size.

  <!-- zh -->

  敏感账户操作的身份确认改为一打开就显示在表单的位置，对话框不再变高。

### Patch Changes

- 3b4a0e3: <!-- area: general -->
  <!-- en -->
  Add buttons above lists and tables now use the accent color, so they are easier to find.
  <!-- zh -->
  列表和表格上方的添加按钮改用强调色，更容易找到。
- @semestra/api-client@2.0.0-beta.3

## 2.0.0-beta.2

### Minor Changes

- a9eb8c8: <!-- area: account -->
  <!-- improved -->
  <!-- en -->
  Sensitive account actions now confirm it's you in place, with your password, an email code or Google, instead of signing you out.
  <!-- zh -->
  敏感的账户操作改为就地确认身份（密码、邮箱验证码或 Google），不再需要退出重新登录。
- c92f7be: <!-- area: api -->
  <!-- improved -->

  <!-- en -->

  Connect Cursor, Claude Code, VS Code, Codex and other MCP clients from Settings in two steps, with the API token already filled in.

  <!-- zh -->

  在设置中两步连接 Cursor、Claude Code、VS Code、Codex 等 MCP 客户端，API 令牌自动填好。

- e419fab: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The course schedule groups sections by type, pre-fills the next section code, and can merge a section into an existing one with the same code.
  <!-- zh -->
  课程课表按教学班类型分组，新建时预填下一个编号，并可将教学班并入编号相同的已有教学班。
- ccc294c: <!-- area: sem -->
  <!-- en -->
  Sem searches and reads everything in your Canvas courses, including page text, discussions and your teachers' feedback, and can tell you what is new across a term.
  <!-- zh -->
  Sem 可以搜索和读取 Canvas 课程里的全部内容（包括页面正文、讨论和老师的评语），还能告诉你整个学期有哪些新动态。

### Patch Changes

- ccc294c: <!-- area: canvas -->
  <!-- en -->
  A part of a course the instructor hid in Canvas now says so instead of failing to load.
  <!-- zh -->
  老师在 Canvas 里隐藏的课程部分现在会直接说明，不再显示加载失败。
- fc50828: <!-- area: grades -->
  <!-- en -->
  The forecast chart shows each assessment's full name without overlapping, labels the hidden GPA, and the grade breakdown's tooltip no longer slides in on hover.
  <!-- zh -->
  成绩预测图完整显示每项考核的名称、不再重叠，隐藏的 GPA 有了标注，成绩构成的提示框悬停时也不再滑动。
- cd3d559: <!-- area: calendar -->
  <!-- en -->
  Removed redundant hover tooltips from the calendar and timetable pages.
  <!-- zh -->
  去掉了日历与课表页面上多余的悬停提示。
- e419fab: <!-- area: calendar -->
  <!-- en -->
  Expanding a section in the course schedule no longer shifts the table, and its times slide open smoothly.
  <!-- zh -->
  展开课表中的教学班时表格不再跳动，上课时间平滑展开。
- 423e864: <!-- area: sem -->
  <!-- en -->
  Unsent messages and attachments in Sem are kept when you open settings, switch pages or close the panel, and Sem reopens the conversation you were in.
  <!-- zh -->
  打开设置、切换页面或关闭面板时，Sem 中未发送的内容和附件会保留，再次打开时回到原来的对话。
- cd3d559: <!-- area: courses -->
  <!-- en -->
  The sidebar shows a course's full title on hover only when the row shows its alias or code.
  <!-- zh -->
  侧边栏的课程行只在显示别名或代码时，才在悬停时显示完整课程名称。
- @semestra/api-client@2.0.0-beta.2

## 2.0.0-beta.1

### Major Changes

- 85173ea: <!-- area: api -->
  <!-- en -->
  The unused endpoint for reordering assessments (PUT /courses/{course_id}/assessment-order) has been removed.
  <!-- zh -->
  移除了未使用的考核排序接口（PUT /courses/{course_id}/assessment-order）。

### Minor Changes

- 3358bb5: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  A year-long course's terms are now chosen as a start and end term, and instructors are listed in their own table in course settings.
  <!-- zh -->
  跨学期课程改为选择开始与结束学期，课程设置中的授课教师改为独立表格。
- 85173ea: <!-- area: imports -->
  <!-- improved -->
  <!-- en -->
  Calendar files are read by term: full calendar app exports work, classes spanning two terms are added to each, and every-other-week classes across a reading week are recognized.
  <!-- zh -->
  日历文件按学期读取：支持日历应用的完整导出，跨两个学期的课会分别加入各学期，隔周课跨阅读周也能正确识别。
- 66b0206: <!-- area: settings -->
  <!-- improved -->
  <!-- en -->
  API tokens, the MCP server and client permissions now share one API & MCP page; Integrations is renamed Learning platforms.
  <!-- zh -->
  API 令牌、MCP 服务与客户端权限合并到「API 与 MCP」一页，「集成」更名为「学习平台」。

### Patch Changes

- d95d08c: <!-- area: api -->
  <!-- en -->
  Import sessions report the waiting_files and up_to_date states, and Sem's approval cards report executing.
  <!-- zh -->
  导入会话新增 waiting_files 与 up_to_date 状态，Sem 的确认卡片新增 executing 状态。
- e80a1c2: <!-- area: data -->
  <!-- en -->
  Stopping a backup export or restore no longer reports an error; a stopped restore can be started again.
  <!-- zh -->
  停止导出或恢复备份不再显示出错，停止的恢复可以重新开始。
- 85173ea: <!-- area: general -->
  <!-- en -->
  Faster imports and updates involving many assessments or to-dos, and lighter calendar subscription refreshes.
  <!-- zh -->
  批量导入与更新考核、待办更快，日历订阅刷新的开销更小。
- 85173ea: <!-- area: canvas -->
  <!-- en -->
  Fixed missed announcement notifications, all-day events landing on the previous day, and repeated assignment changes not being notified again.
  <!-- zh -->
  修复部分公告不通知、全天事件显示在前一天，以及作业再次改动时不再通知的问题。
- d95d08c: <!-- area: files -->
  <!-- en -->
  Files whose processing was stopped or interrupted no longer stay in processing; they show why and can be processed again.
  <!-- zh -->
  处理被停止或中断的文件不再一直显示处理中，会显示原因并可重新处理。
- 85173ea: <!-- area: imports -->
  <!-- en -->
  Fixed a calendar file import dropping a class whose time changed partway through the term.
  <!-- zh -->
  修复导入日历文件时，学期中途改时间的课只保留一个时间的问题。
- c148c1b: <!-- area: imports -->
  <!-- en -->
  Syllabus dates such as "Week 5, Friday" or "Oct 3" now resolve when importing into a course, and dates far outside the term are flagged for review.
  <!-- zh -->
  导入到课程时可正确解析“第 5 周周五”“10 月 3 日”等大纲日期，远在学期之外的日期会在审核时标出。
- d95d08c: <!-- area: imports -->
  <!-- en -->
  Imports show when they are waiting for course files, and an import that found the course already up to date is no longer listed as failed.
  <!-- zh -->
  导入在等待课程文件处理时会显示出来，课程信息已是最新的导入不再在导入历史中显示为失败。
- 3358bb5: <!-- area: general -->
  <!-- en -->
  Dialogs keep their content while closing, expanding sections animate, and loading and error states look the same across the app.
  <!-- zh -->
  对话框关闭时内容不再提前消失，展开区域带过渡动画，各处的加载与出错状态保持一致。
- 66b0206: <!-- area: notifications -->
  <!-- en -->
  Turning notifications on or off for this device no longer shifts the settings layout.
  <!-- zh -->
  开关本设备通知时，设置页布局不再跳动。
- 61e922d: <!-- area: general -->
  <!-- en -->
  Fewer repeated requests after saving changes and when returning to the app.
  <!-- zh -->
  保存修改后和切回应用时不再重复请求数据。
- 61e922d: <!-- area: files -->
  <!-- en -->
  Uploading or processing files in one course no longer reloads the file lists of other courses.
  <!-- zh -->
  上传或处理某门课的文件时，不再重新加载其他课程的文件列表。
- 61e922d: <!-- area: general -->
  <!-- en -->
  Faster first load: less code is downloaded before the first page appears.
  <!-- zh -->
  首屏下载的代码更少，打开更快。
- 61e922d: <!-- area: tasks -->
  <!-- en -->
  The tasks page opens the last viewed list without loading other lists first.
  <!-- zh -->
  待办页直接打开上次查看的列表，不再先加载其他列表。
- 61e922d: <!-- area: settings -->
  <!-- en -->
  Reduce motion now applies to all animations, including progress bars and card effects.
  <!-- zh -->
  “减少动画”现在对所有动画生效，包括进度条和卡片动效。
- 85173ea: <!-- area: notifications -->
  <!-- en -->
  Reminders now follow changes to term dates, breaks and the program time zone right away, and keep arriving after the browser renews its subscription.
  <!-- zh -->
  修改学期日期、假期或学业项目时区后提醒立即更新；浏览器更新推送订阅后通知不再中断。
- d95d08c: <!-- area: sem -->
  <!-- en -->
  An approved change that is still being applied no longer briefly shows as failed in another tab.
  <!-- zh -->
  已批准、仍在执行的修改不再在其他标签页中短暂显示为失败。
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
- cc73b39: <!-- area: sem -->
  <!-- en -->
  When your session expires during a conversation, Sem asks you to sign in again and then continues.
  <!-- zh -->
  对话中登录过期时，Sem 会请你重新登录，然后继续。
- @semestra/api-client@2.0.0-beta.1

## 2.0.0-beta.0

### Minor Changes

- 0629c7c: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Tables now add entries from a button beside their heading instead of a row at the bottom.
  <!-- zh -->
  表格的新建入口统一移到标题旁的按钮，不再放在表格末行。
- ee1cb26: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Canvas events in the calendar carry a Canvas mark and open in Canvas from their details.
  <!-- zh -->
  日历中的 Canvas 事件带有 Canvas 标记，可从详情直接在 Canvas 中打开。
- 56d3ac2: <!-- area: canvas -->
  <!-- en -->
  The Canvas tab combines assignments, quizzes and grades into one list; grades already on Canvas come along when importing to the gradebook.
  <!-- zh -->
  Canvas 页签把作业、测验和成绩合并为一个列表；导入到成绩簿时会带上 Canvas 上已有的成绩。
- ec74a72: <!-- area: notifications -->
  <!-- en -->
  Notifications for new Canvas grades, assignment changes and announcements, and a daily reminder for habits.
  <!-- zh -->
  新增 Canvas 新成绩、作业变更与公告的通知，以及习惯打卡的每日提醒。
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
- 1652960: <!-- area: files -->
  <!-- en -->
  Select several files and folders to move or delete them together, pick a destination from the folder tree, or drag them onto a folder.
  <!-- zh -->
  可以多选文件和文件夹一起移动或删除，从文件夹树中选择目标位置，也可以直接拖到文件夹上。
- e355327: <!-- area: grades -->
  <!-- en -->
  The gradebook has a To-do column for checking off assessments, and an assessment's to-do shows its weight and score with a link back to the gradebook.
  <!-- zh -->
  成绩册新增“待办”列，可直接勾选完成；考核的待办详情显示权重和成绩，并可跳回成绩册。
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
- 0629c7c: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  A course's schedule lists one row per section, expandable to its times; the section dialog edits times in a table and shows set weeks only when needed.
  <!-- zh -->
  课程课表改为每个教学班一行，可展开查看每节课；编辑教学班时上课时间以表格填写，周次需要时再设置。
- 29d2459: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Weeks are now set per section, so all times of a section always run in the same weeks.
  <!-- zh -->
  周次改为按教学班设置，同一教学班的各节课周次始终一致。
- 1d48402: <!-- area: sem -->
  <!-- en -->
  Sem can ask you a question with a few options when it needs your choice, and its questions and change approvals now appear in place of the input box.
  <!-- zh -->
  Sem 需要你做选择时可以提问并给出选项，提问和修改确认现在都显示在输入框的位置。
- e6e69a4: <!-- area: sem -->

  <!-- en -->

  Sem's page lists your conversations in a column beside the open one, like the Tasks page; the sidebar no longer shows recent chats.

  <!-- zh -->

  Sem 页面像待办页一样在左侧一栏列出所有对话，边栏不再显示最近对话。

- 1529763: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Suggested questions in new conversations now come from your deadlines, classes and grades, and can be personalized by the light-task model (can be turned off in settings).
  <!-- zh -->
  新对话的推荐问题改为根据你的截止、课程和成绩生成，并可由轻量任务模型个性化改写（可在设置中关闭）。
- 459f19e: <!-- area: settings -->
  <!-- improved -->
  <!-- en -->
  Settings are easier to find: the top level is now called Global, and groups use the same names for programs, terms and courses.
  <!-- zh -->
  设置更好找：最上层改名为“全局”，学业项目、学期和课程使用同一套分组。
- be0d883: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  New tasks are created in the list with due date, priority, course and flag set as you add them, from the New task button on the Tasks page, on Today and list cards, and on phones.
  <!-- zh -->
  新待办改为在列表中直接添加，添加时即可设置截止日期、优先级、课程和标记；待办页、“今天”与列表卡片以及手机端都提供“新待办”按钮。
- 9e622fd: <!-- area: notifications -->
  <!-- en -->
  System notifications: reminders before classes, events and due to-dos, a daily summary, and alerts for imports, Sem approvals and new sign-ins, with quiet hours.
  <!-- zh -->
  新增系统通知：上课、事件和待办截止前提醒，每日摘要，以及导入、Sem 等待确认和新登录通知，支持免打扰时段。
- db96d79: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  Tasks now expand into place when added and collapse smoothly when completed, deleted or moved, on computers and phones.
  <!-- zh -->
  待办在添加时平滑展开，完成、删除或移走时平滑收起，电脑与手机端均已支持。
- 08d582e: <!-- area: calendar -->
  <!-- en -->
  To-dos appear in the calendar: check them off in place, drag them to another day, and create a to-do or an event from New.
  <!-- zh -->
  待办显示在日历中：可直接勾选完成、拖动改日期，“新建”可选择建事件或待办。

### Patch Changes

- 4d69039: <!-- area: grades -->
  <!-- en -->
  Past-due assessments without a grade are no longer marked overdue; the upcoming card lists only deadlines still ahead.
  <!-- zh -->
  已过截止但未出分的考核不再标为逾期，“即将截止”卡片只列出尚未到期的考核。
- 5b0f752: <!-- area: canvas -->
  <!-- en -->
  The Canvas assignments table now says in words whether each assignment is in the gradebook, in to-dos or not added, with a link to it.
  <!-- zh -->
  Canvas 作业表直接用文字标明每项作业已加入成绩簿、已加入待办还是未加入，并可点击跳转。
- c4651cf: <!-- area: tasks -->
  <!-- en -->
  The new task row is spaced from the task above it.
  <!-- zh -->
  新待办行与上方待办之间留出间距。
- f088b87: <!-- area: general -->
  <!-- en -->
  Addresses that don't exist now show a friendly not-found page with a way back home.
  <!-- zh -->
  访问不存在的地址时，会显示友好的“页面不存在”提示，并可一键回到首页。
- e33ca74: <!-- area: notifications -->
  <!-- en -->
  Classes, events and to-dos moved to a new time are reminded again at the new time.
  <!-- zh -->
  课程、事件和待办改到新时间后，会按新时间再次提醒。
- 3cefff2: <!-- area: general -->
  <!-- en -->
  Unified the look of file drop areas across imports, backup restore, files and Sem; backup restore now says why a file was refused.
  <!-- zh -->
  统一了导入、备份恢复、文件和 Sem 中拖放文件区域的外观；备份恢复会说明文件被拒收的原因。
- 56d3ac2: <!-- area: files -->
  <!-- en -->
  Course files and Canvas files open in the same preview, with actions at the bottom; a failed import shows a short message instead of a full-size error.
  <!-- zh -->
  课程文件和 Canvas 文件使用同一种预览，操作按钮统一放在底部；导入失败时显示简短说明，不再是占满窗口的报错。
- @semestra/api-client@2.0.0-beta.0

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
- 6eef61e: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  PDF previews scroll continuously through the whole document.
  <!-- zh -->
  PDF 预览可连续纵向滚动浏览整份文档。
- 9917b73: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  A term's files page shows each course as a folder, with one upload button for the open course.
  <!-- zh -->
  学期文件页改为按课程显示文件夹，进入课程后用同一个上传按钮上传。

### Patch Changes

- c057d39: <!-- area: grades -->
  <!-- en -->
  Grade breakdown details now appear below the chart instead of covering it, and the weight total warning is gone.
  <!-- zh -->
  成绩构成的明细提示改为显示在图表下方，不再遮挡图表；去掉了权重合计提示条。
- b4f8c84: <!-- area: general -->
  <!-- en -->
  The status bar no longer reports background tasks that finished together as failed.
  <!-- zh -->
  多个后台任务先后完成时，状态栏不再误报为失败。
- 0b6d03f: <!-- area: general -->
  <!-- en -->
  The Semestra icon now appears on browser tabs.
  <!-- zh -->
  浏览器标签页现在会显示 Semestra 图标。
- @semestra/api-client@1.15.0

## 1.14.1

### Patch Changes

- @semestra/api-client@1.14.1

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

- bd3a99e: <!-- area: general -->
  <!-- en -->
  Command palette submenu arrows now align to the right edge, and the ask row reads "Sem:".
  <!-- zh -->
  命令面板中子菜单箭头改为靠右对齐，提问一行改为显示「Sem：」。
- @semestra/api-client@1.14.0

## 1.13.0

### Patch Changes

- 8a5064b: <!-- area: calendar -->
  <!-- en -->
  Polished the calendar: rounded month and agenda views, cleaner all-day events and week numbers, and clearer date ranges.
  <!-- zh -->
  优化日历细节：月视图与日程视图改为圆角，全天事件与周次显示更简洁，日期范围更清晰。
- c9c83ad: <!-- area: general -->
  <!-- en -->
  Finished background tasks now stay in the status bar for about 15 seconds, and while the task list is open.
  <!-- zh -->
  后台任务完成后会在状态条保留约 15 秒，任务列表打开期间也不会消失。
- cdc4e1c: <!-- area: settings -->
  <!-- en -->
  Closing settings after following a link to another settings page now closes the dialog in one step.
  <!-- zh -->
  在设置内跳转到其他设置页后，点一次关闭即可退出设置。
- @semestra/api-client@1.13.0

## 1.12.0

### Minor Changes

- ec5ee42: <!-- area: settings -->
  <!-- en -->
  Search settings, with matching options shown and highlighted in place.
  <!-- zh -->
  设置支持搜索，匹配的选项会就地显示并高亮。
- b713e80: <!-- area: settings -->
  <!-- en -->
  Switch between light, dark and system themes from the account menu or the command palette.
  <!-- zh -->
  可以在账户菜单或命令面板中切换浅色、深色和跟随系统主题。

### Patch Changes

- bc6e7ca: <!-- area: plugins -->
  <!-- en -->
  Pressing Esc on the uninstall confirmation closes only the confirmation, never the plugin details behind it.
  <!-- zh -->
  在卸载确认框上按 Esc 只会关闭确认框，不会连带关闭后面的插件详情。
- @semestra/api-client@1.12.0

## 1.11.3

### Patch Changes

- 5c2e717: <!-- area: calendar -->
  <!-- en -->
  The calendar now runs on FullCalendar 7, and the agenda view no longer shows each course dot twice.
  <!-- zh -->
  日历升级到 FullCalendar 7，日程视图不再重复显示课程色点。
- @semestra/api-client@1.11.3

## 1.11.2

### Patch Changes

- 7a8cfbc: <!-- area: ai -->
  <!-- en -->
  Corrected the descriptions of the Sem and light-task purposes in model settings.
  <!-- zh -->
  更正模型设置里 Sem 与轻量任务的用途说明。
- @semestra/api-client@1.11.2

## 1.11.1

### Patch Changes

- 9f1ca3e: <!-- area: canvas -->
  <!-- en -->
  Self-hosted instances can connect Canvas with a school account instead of a personal access token.
  <!-- zh -->
  自托管实例可用学校账号连接 Canvas，无需个人访问令牌。
- @semestra/api-client@1.11.1

## 1.11.0

### Minor Changes

- 7af7a49: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Calendar export is now a menu with image or PDF (with a live preview), calendar file and subscription link.
  <!-- zh -->
  日历导出改为菜单，包含图片或 PDF（带实时预览）、日历文件和订阅链接。
- 7af7a49: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  Each program now has one calendar subscription link that you can copy any time, change what it includes, or reset.
  <!-- zh -->
  每个学业项目现在只有一个日历订阅链接，可随时复制、调整包含的内容，也能重置。
- 7af7a49: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The calendar week view now matches the timetable's look.
  <!-- zh -->
  日历周视图的样式与课表统一。
- 0134a8a: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  Card settings now look like the rest of Settings, and every form dialog has a Cancel button next to its main action.
  <!-- zh -->
  卡片设置改为与设置页一致的样式，所有表单弹窗都在主按钮旁提供“取消”。

### Patch Changes

- 7af7a49: <!-- area: calendar -->
  <!-- en -->
  Fixed the week number in the calendar, the day order in exported images for Sunday-start weeks, and the time format in month view.
  <!-- zh -->
  修正了日历中的周次、周日起始时导出图片的日期顺序，以及月视图的时间格式。
- fd9d879: <!-- area: general -->
  <!-- en -->
  Clearer, more consistent wording across the interface.
  <!-- zh -->
  统一并精简了界面文案。
- d0adf02: <!-- area: sem -->
  <!-- en -->
  Fixed an error when opening a confirmed step. Steps now open only to show what changed or why they failed.
  <!-- zh -->
  修复展开已确认的步骤时报错的问题；步骤只在有改动或失败原因时才可展开。
- @semestra/api-client@1.11.0

## 1.10.0

### Minor Changes

- c048933: <!-- area: overview -->
  <!-- improved -->
  <!-- en -->
  Cards make better use of their space: small cards drop the title row, long lists fade at the edge to show they scroll, and schedule entries open with a click.
  <!-- zh -->
  卡片更充分地利用空间：小卡片不再占用标题行，长列表在边缘渐隐提示可以滚动，课表条目点一下即可打开。
- c048933: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The week card now shows the coming days starting from yesterday, sized to fit your classes.
  <!-- zh -->
  本周课表卡片改为显示从昨天起的近几日课表，时间范围按课程自动适配。
- f228d2f: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Read a course's details from a file such as its syllabus in the course settings: pick a file, check the changes, apply.
  <!-- zh -->
  在课程设置里从文件识别课程信息：选一个文件，核对变化后应用。
- 654df9d: <!-- area: calendar -->
  <!-- improved -->
  <!-- en -->
  The course schedule is reorganized into weekly meetings, one-off events and cancellations, sections can be switched on or off as a whole, and you can now cancel or move a single class from it.
  <!-- zh -->
  课程课表按每周上课时间、单次事件和停课与调课重新整理，可按教学班整体开关，并可直接停课或调课。
- d52d1fd: <!-- area: files -->
  <!-- improved -->
  <!-- en -->
  Upload files from a term's Files page by choosing a course or dropping them on its section, and drop files on a folder to upload into it.
  <!-- zh -->
  学期的文件页可以选择课程上传，或把文件拖到课程分组上；文件也可以直接拖进文件夹。
- c048933: <!-- area: grades -->
  <!-- improved -->
  <!-- en -->
  Clearer GPA cards: the overview adds a GPA bar for each term, and the charts line up across terms.
  <!-- zh -->
  GPA 卡片更清晰：概览新增各学期的 GPA 条，图表在各学期之间对齐。
- c048933: <!-- area: plugins -->
  <!-- improved -->
  <!-- en -->
  The habit calendar is now part of the habit card: check in on the ring and review past weeks beside it. Existing calendar cards are converted automatically.
  <!-- zh -->
  习惯日历并入习惯打卡卡片：在圆环上打卡，旁边回顾最近几周的记录；已有的日历卡片会自动转换。
- cac0a03: <!-- area: general -->
  <!-- improved -->
  <!-- en -->
  The sidebar now holds the current term's pages and courses, with a term switcher above them; term pages no longer have a tab bar.
  <!-- zh -->
  侧边栏改为当前学期的工作区，直接列出学期页面与课程，并可在顶部切换学期；学期页面不再显示标签栏。
- cac0a03: <!-- area: settings -->
  <!-- en -->
  Choose which page Semestra opens on, including where you left off.
  <!-- zh -->
  可以设置打开 Semestra 时显示的页面，包括上次离开的页面。
- cac0a03: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  Task lists are shown in a column on the Tasks page instead of the sidebar.
  <!-- zh -->
  待办列表移到待办页面左侧，不再在侧边栏中展开。

### Patch Changes

- 5bd1758: <!-- area: files -->
  <!-- en -->
  Fixed a stray horizontal scrollbar under the file list.
  <!-- zh -->
  修复文件列表下方多出的横向滚动条。
- f8f2b1a: <!-- area: sem -->
  <!-- en -->
  Fixed the last characters of an edited message sometimes being dropped when it was sent with Enter.
  <!-- zh -->
  修复编辑消息后按 Enter 发送时，偶尔丢失最后几个字符的问题。
- @semestra/api-client@1.10.0

## 1.9.0

### Minor Changes

- 33aa7fe: <!-- area: api -->
  <!-- en -->
  MCP tools are streamlined: adding items always takes a list, and failed calls include a hint on what to do next.
  <!-- zh -->
  精简 MCP 工具：添加条目统一接受列表，调用失败时附带下一步提示。

### Patch Changes

- 6f8cc3a: <!-- area: sem -->
  <!-- en -->
  Token counts now show in k and M, and the context usage bar no longer shows stray lines.
  <!-- zh -->
  token 数统一以 k、M 显示，上下文用量条不再出现多余的分隔线。
- @semestra/api-client@1.9.0

## 1.8.0

### Minor Changes

- 928eee0: <!-- area: overview -->
  <!-- improved -->
  <!-- en -->
  Cards show a skeleton while they load.
  <!-- zh -->
  卡片加载时显示骨架占位。
- 0d06016: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  Every "Add course" button now offers the same choices as the new-term wizard: enter courses manually, continue a full-year course from last term, or import them from a calendar file, syllabus, screenshot, pasted text or your LMS.
  <!-- zh -->
  所有「添加课程」按钮都提供与新建学期向导相同的方式：手动填写、延续上学期的全年课，或从日历文件、Syllabus、截图、粘贴文本和 LMS 导入。

### Patch Changes

- 17bdc65: <!-- area: ai -->
  <!-- en -->
  The provider list in the Add provider dialog now fills the full width.
  <!-- zh -->
  “添加服务商”对话框中的服务商列表现在占满整行宽度。
- 9e2d0c8: <!-- area: sem -->
  <!-- en -->
  When no AI provider is set up, Sem shows the setup prompt directly instead of briefly showing the chat first.
  <!-- zh -->
  未配置 AI 服务商时，Sem 直接显示配置提示，不再先闪现聊天界面。
- abd5137: <!-- area: ai -->
  <!-- en -->
  When adding a known compatible service, its address, model and capabilities now sit under a lighter "Endpoint settings" section.
  <!-- zh -->
  添加已知的兼容服务时，接口地址、模型和能力改为放在更简洁的「接口设置」折叠区中。
- @semestra/api-client@1.8.0

## 1.7.0

### Minor Changes

- 4a27dc5: <!-- area: general -->
  <!-- en -->
  On a phone, Semestra opens a simpler app with Today, Tasks and Sem, and it can be added to your home screen.
  <!-- zh -->
  在手机上打开 Semestra 会进入更简单的界面，可以看今天的安排、处理待办、和 Sem 对话，也可以添加到主屏幕。

### Patch Changes

- @semestra/api-client@1.7.0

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

### Patch Changes

- @semestra/api-client@1.6.0

## 1.5.0

### Minor Changes

- d819cc5: <!-- area: files -->
  <!-- en -->
  You can turn off automatic indexing of new files for a Program or a course, and index a file only when you need it.
  <!-- zh -->
  可以为学业项目或单门课程关闭新文件的自动索引，需要时再为某个文件建立索引。
- 0e03ee2: <!-- area: courses -->
  <!-- improved -->
  <!-- en -->
  When you sign up you can choose "Add later" instead of creating your first term, and add it from Terms & courses once the term starts.
  <!-- zh -->
  注册时可以选择“稍后添加”跳过创建第一个学期，开学后再在“学期与课程”里添加。
- 8cc8873: <!-- area: sem -->
  <!-- improved -->
  <!-- en -->
  Hover the context ring to see what fills the conversation, and compact it from the bottom of that card; while it compacts, the messages being summarized fade in place.
  <!-- zh -->
  鼠标移到上下文圆环上可以看到对话的各部分占用，并在卡片底部压缩对话；压缩时，正在总结的消息会在原处变淡。
- d7b8797: <!-- area: tasks -->
  <!-- improved -->
  <!-- en -->
  A task you check off now stays in place for 5 seconds with a short animation before it moves to Completed, so you can uncheck it if you tapped by mistake.
  <!-- zh -->
  勾选完成的待办会带着一个简短的动画在原处停留 5 秒，再移到“已完成”，点错了可以直接取消勾选。

### Patch Changes

- d819cc5: <!-- area: files -->
  <!-- en -->
  When a file can't be processed, the file list says why next to the retry button.
  <!-- zh -->
  文件处理失败时，文件列表会在重试按钮旁写明原因。
- 2d7047d: <!-- area: files -->
  <!-- en -->
  While a file is being processed, the file list shows which step it is on (such as reading pages 12/48) next to its progress bar.
  <!-- zh -->
  文件处理中时，文件列表会在进度条旁显示当前步骤（例如“读取页面 12/48”）。
- f3f324d: <!-- area: account -->
  <!-- en -->
  The "Continue with Google" button on the sign-in page no longer overlaps the "or" divider or shows a white box in dark mode, and it now matches the width of the form.
  <!-- zh -->
  登录页的“使用 Google 继续”按钮不再压住“或”分隔线，深色模式下也不再有白色方底，宽度与表单一致。
- 0e03ee2: <!-- area: courses -->
  <!-- en -->
  The number of weeks shown next to a term's dates now counts calendar weeks, so a term that starts mid-week is no longer a week short.
  <!-- zh -->
  学期日期旁的周数现在按日历周计算，学期不从一周第一天开始时不再少算一周。
- @semestra/api-client@1.5.0

## 1.4.0

### Minor Changes

- 2522629: <!-- improved -->
  <!-- area: imports -->
  <!-- en -->
  Add from a syllabus, screenshot or calendar file right in each page's Add menu, read a file already in the course with "Read with AI…", and watch each file's upload progress.
  <!-- zh -->
  在各页的“添加”菜单里直接从 syllabus、截图或日历文件添加，课程里已有的文件可以用“用这个文件识别…”直接读取，上传时每个文件都有自己的进度。
- 1030b7e: <!-- improved -->
  <!-- area: settings -->
  <!-- en -->
  The "What's new" dialog and the release notes in Settings → About mark New, Improved and Fixed with their own icon and color, and within each, notes are listed under the part of the app they are about.
  <!-- zh -->
  「更新了什么」弹窗和设置 → 关于里的更新日志，新功能、改进和修复各有图标和颜色，每类里的条目再按模块分开列出。
- 6a5106e: <!-- improved -->
  <!-- area: canvas -->
  <!-- en -->
  Link a course to Canvas from its settings by searching one list, with the matching course suggested first, and see its status and actions in a single row.
  <!-- zh -->
  在课程设置里通过一个可搜索的列表把课程关联到 Canvas，代码对得上的课程排在最前，关联后的状态和操作都在一行里。
- b413c3c: <!-- improved -->
  <!-- area: courses -->
  <!-- en -->
  Creating a term now takes two steps: pick the term's dates in one range calendar that shows the number of weeks, edit breaks in a table, and create the term right from the course list, where continuing year-long courses and each imported course's source are shown. Date pickers now follow your language and first day of the week.
  <!-- zh -->
  新建学期改成两步：在一个日历里选好学期起止日期并直接看到周数，假期用表格编辑，在课程列表里直接创建学期，延续的全年课程和导入课程的来源都会显示。日期选择器现在跟随界面语言和每周起始日。

### Patch Changes

- 8c22188: <!-- area: overview -->
  <!-- en -->

  Cards on Today and on a term's overview show their content sooner.

  <!-- zh -->

  “今天”和学期概览页上的卡片内容显示得更快。

- e3fc326: <!-- area: general -->
  <!-- en -->
  While the app loads, an outline of the sidebar (or the Semestra logo) shows right away instead of a blank page.
  <!-- zh -->
  应用加载时会立即显示侧边栏轮廓（或 Semestra 标志），不再是一片空白。
- cb8d030: <!-- area: canvas -->
  <!-- en -->

  In the Canvas tab's assignments, the columns no longer shift when you open an assignment or fold a group.

  <!-- zh -->

  Canvas 页签的作业表里，展开作业或折叠分组时列不再左右移动。

- f55c7ab: <!-- area: canvas -->
  <!-- en -->

  In the Canvas tab, assignments you already imported now show a dimmed checkbox, so it is clear they can't be ticked again.

  <!-- zh -->

  Canvas 页签里已导入的作业，勾选框现在会变淡，一眼就能看出不能再勾选。

- 8d35540: <!-- area: general -->
  <!-- en -->
  The app downloads less code when it starts and asks for your data sooner, so it opens faster on slow connections.
  <!-- zh -->
  应用启动时下载的代码更少、数据请求发得更早，网络较慢时打开更快。
- bc3f36a: <!-- area: general -->
  <!-- en -->
  Pages opened from a link or after a refresh show their data sooner, and the term calendar shows a week's classes as soon as you move to it.
  <!-- zh -->
  从链接打开或刷新后，页面数据显示得更快；学期日历翻周时课程会立刻出现。
- 8542c96: <!-- area: general -->
  <!-- en -->
  Pages stay responsive in the seconds after they load, and changing a preference no longer reloads your preferences twice.
  <!-- zh -->
  页面加载后的几秒内操作更跟手；修改偏好设置时不再重复加载两次。
- 8c22188: <!-- area: sem -->
  <!-- en -->

  The Sem side panel opens faster, and the full Sem page shows your conversation list sooner.

  <!-- zh -->

  Sem 侧边面板打开得更快，Sem 全屏页的对话列表也显示得更早。

- bc3bb6b: <!-- area: tasks -->
  <!-- en -->
  Selecting and checking off tasks in a long list responds faster, and task due dates show weekdays in the app's language.
  <!-- zh -->
  在长待办列表里选中和勾选任务响应更快；待办截止日期里的星期按应用语言显示。
- @semestra/api-client@1.4.0

## 1.3.0

### Minor Changes

- 806fc09: <!-- improved -->
  <!-- en -->
  Settings: AI providers and LMS connections show brand logos and short statuses, adding DeepSeek, Kimi, Qwen or OpenRouter only asks for a key, and each AI task picks its model from one searchable list.
  <!-- zh -->
  设置：AI 服务商和 LMS 连接显示品牌 logo 和简短状态，添加 DeepSeek、Kimi、通义千问或 OpenRouter 只需填 key，每类 AI 任务在一个可搜索的列表里选模型。
- 273006a: <!-- improved -->
  <!-- en -->
  Settings: the Permissions page now covers both Sem and MCP clients. Choose whether Sem asks before every change, by module, or never, and turn on deleting for MCP clients in the same place.
  <!-- zh -->
  设置：权限页同时管理 Sem 和 MCP 客户端。可以选择 Sem 修改数据前每次批准、按模块设置或全部自动批准，MCP 客户端的删除权限也在这里开启。
- 4859615: <!-- en -->
  The AI usage page can now show just today's requests, tokens and estimated cost.
  <!-- zh -->
  AI 用量页现在可以只看今天的请求数、token 和估算费用。
- 6529097: <!-- en -->
  The theme previews in Settings → Preferences now show a more detailed mini app and follow your accent color in all three modes, and picking an accent color plays a short focus animation.

  <!-- zh -->

  设置 → 偏好里的主题预览更精致，三种模式都会跟随强调色，选择强调色时还有一个聚焦小动画。

- 08be812: <!-- improved -->
  <!-- en -->
  Overview and Today cards: drag a card's corner to resize it, click a card to change its size, settings or remove it, see card contents while editing, and get more columns on large screens instead of stretched cards.
  <!-- zh -->
  概览与今天页的卡片：拖动右下角即可改大小，点选卡片就能切换尺寸、打开设置或移除，编辑时也能看清卡片内容；大屏上会显示更多列，卡片不再被拉得又宽又扁。
- ca29291: <!-- improved -->
  <!-- en -->
  Canvas tab: files show their size and last update in columns and can be sorted by name, size or date.
  <!-- zh -->
  Canvas 页签：文件的大小和更新时间分列显示，可以按名称、大小或时间排序。
- 7301103: <!-- improved -->
  <!-- en -->
  Canvas tab: a cleaner course menu with icons and an "Open in Canvas" group, scores and status badges for assignments, quizzes and grades, overdue module items marked, and announcement previews.
  <!-- zh -->
  Canvas 页签：课程菜单更清爽，带图标和"在 Canvas 中打开"分组；作业、测验和成绩显示得分与状态标记；逾期的单元条目会标出；公告列表显示正文摘要。
- 0fde751: <!-- en -->
  Settings → Data now shows how much of your storage you use, what takes the space (by course or file type), and how much data your account holds.
  <!-- zh -->
  设置 → 数据 现在会显示存储空间用了多少、被哪些课程或文件类型占用，以及账户里各类数据的数量。
- 952d52d: <!-- en -->
  Sem: see how full a conversation is and compact it yourself, from the ring by the input or with /compact, keeping what you name. Compacted turns are marked and their summary can be opened.
  <!-- zh -->
  Sem：输入框旁的用量环会显示对话用掉了多少上下文，可以从这里或用 /compact 手动压缩，并写明想保留的重点；压缩过的部分会有分隔线，点开能看摘要。
- 2c0c8eb: <!-- en -->
  Sem: skills picked with / and courses or terms picked with @ now show as chips right in the text you type, and in your sent messages.
  <!-- zh -->
  Sem：用 / 选的技能和用 @ 引用的课程、学期会以标签的形式直接显示在输入的文字里，发出去的消息里也一样。
- abfc1fe: <!-- improved -->
  <!-- en -->
  Term grades: the page now matches the course gradebook, with a breakdown ring of each course's credits, the term GPA beside it, and a Plan mode where you type the final percentages you expect and set a term GPA to aim for.
  <!-- zh -->
  学期成绩：页面和课程成绩册统一，右侧环图显示各课程学分构成和学期 GPA；点「规划」后可以给未结课课程填预期最终成绩，并设一个目标学期 GPA。

### Patch Changes

- 25eebb7: <!-- en -->
  The add-provider dialog now scrolls on small windows instead of running off the screen.
  <!-- zh -->
  窗口较小时，添加服务商的弹窗可以滚动，不会再超出屏幕。
- 623b5f6: <!-- en -->
  AI import: long syllabi are no longer cut off and reported as having no useful information, and an AI provider account out of credit now says so.
  <!-- zh -->
  AI 导入：较长的课程大纲不再被截断并提示"没有找到可用的信息"；AI 服务商账户余额不足时会直接说明。
- cebde85: <!-- en -->
  Board editing: cards no longer wiggle, resizing from the corner is smoother, every card resizes from its bottom-right corner, and removing a card asks first.
  <!-- zh -->
  编辑看板：卡片不再晃动，拖角改尺寸更流畅，所有卡片都从右下角调整大小，移除卡片前会先确认。
- 9e9fafe: <!-- en -->
  Board editing: a dragged card now follows the pointer smoothly instead of jumping from cell to cell.
  <!-- zh -->
  编辑看板：拖动卡片时卡片会平滑地跟着鼠标走，不再一格一格地跳。
- 7301103: <!-- en -->
  Canvas tab: previewing, downloading and saving Canvas files works again, and images inside Canvas pages load.
  <!-- zh -->
  Canvas 页签：Canvas 文件又能正常预览、下载和保存到课程文件，Canvas 页面里的图片也能显示了。
- 8b9c371: <!-- en -->
  Course, habit and sticky-note color pickers now use the same animated swatches as the accent color, and the selection ring settles a little faster.

  <!-- zh -->

  课程、习惯和便签的颜色选择也换成了和强调色一样的动画色块，选中圆环收缩得更快一些。

- dc7743e: <!-- en -->
  Closing a dialog no longer makes the blurred background flash back for a moment.
  <!-- zh -->
  关闭弹窗时，背景模糊不会再闪一下。
- 3c5b649: <!-- en -->
  "Group by category" and "Count unfinished" in the gradebook are now switches, so it is clear whether they are on.

  <!-- zh -->

  成绩册里的「按分类分组」和「计入未结课」改成了开关，一眼能看出是否打开。

- be0564d: <!-- en -->
  GPA settings: the preset picker now shows the conversion table in use, and picking another preset switches the table after a confirmation.
  <!-- zh -->
  GPA 设置：预设下拉框会显示当前使用的换算表，选择其他预设并确认后即切换换算表。
- 1395329: <!-- en -->
  The "Add term" picker in the sidebar and the level path in settings keep a small gap between highlighted rows again.
  <!-- zh -->
  侧边栏的"添加学期"选择器和设置左上角的层级路径里，高亮的行之间重新留出了间距。
- 34799cc: <!-- en -->
  Changing the language, clock format or first day of the week in Settings no longer makes the settings window close and pop open again.

  <!-- zh -->

  在设置里切换语言、时间格式或一周起始日时，设置窗口不再关闭后重新弹出。

- 6649c42: <!-- en -->
  Sem: the slash commands in the skills menu now line up at the right edge.
  <!-- zh -->
  Sem：技能菜单里右侧的斜杠命令现在整齐靠右对齐。
- 798135c: <!-- en -->
  In the "Create API token" dialog, the permission and expiry options no longer sit in a track stretched across the whole dialog.

  <!-- zh -->

  「创建 API 令牌」对话框里，权限和有效期的选项不再被拉成一条横跨整个对话框的长条。

- @semestra/api-client@1.3.0

## 1.2.0

### Minor Changes

- 8988bab: <!-- improved -->
  <!-- en -->
  Grades: a course percentage is now rounded to a whole number before its letter grade and GPA are looked up (84.5% counts as 85%). You can turn this off in the Program's GPA settings.
  <!-- zh -->
  成绩：课程百分比现在先四舍五入到整数再定字母等级和绩点（84.5% 按 85% 算），可以在 Program 的 GPA 设置里关闭。
- 3b542f2: <!-- improved -->
  <!-- en -->
  Account security: creating an API token or changing your email asks for your password if you signed in more than 10 minutes ago, changing or resetting your password also revokes your API tokens, and your old address is told when your email changes.
  <!-- zh -->
  账户安全：登录超过 10 分钟后，创建 API 令牌或修改邮箱需要输入密码；修改或重置密码会同时撤销所有 API 令牌；邮箱更改后会通知原邮箱。
- f3b2d22: <!-- en -->
  Sem keeps working when you close or reload the page, and the conversation picks up where it is when you come back.
  <!-- zh -->
  关闭或刷新页面后 Sem 会继续工作，回来时对话会接着显示当前进度。

### Patch Changes

- f3c8c3d: <!-- en -->
  Files and imports: import uploads count toward your storage, unsubmitted imports are cleaned up after 30 days, and two commits of the same import can no longer both write. File processing is faster and more robust (first-page thumbnails only, scanned pages read in parallel and one bad page no longer fails the file, missing embeddings are retried). Search is quicker, long file lists scroll smoothly, and uploads show real progress. Syllabus imports wait for course files that are still processing, read GBK text and phone photos correctly, cancel classes on "no class" dates, and share category weights across their assessments.
  <!-- zh -->
  文件与导入：导入的上传计入存储空间，30 天没提交的导入会被清理，同一次导入不会被提交两次。文件处理更快更稳（只生成首页缩略图，扫描页并行识别，单页出错不再让整个文件失败，缺失的向量会自动补齐）。检索更快，长文件列表滚动流畅，上传显示真实进度。课程大纲导入会等待仍在处理的课程文件，能正确读取 GBK 文本和手机照片，"停课"日期会取消对应的上课时间，分类权重会分摊到各项考核。
- 8988bab: <!-- en -->
  Grades: with "Hide GPA" on, letter grades are hidden too.
  <!-- zh -->
  成绩：开启"隐藏 GPA"后字母等级也一起隐藏。
- 8988bab: <!-- en -->
  Calendar: opening an assessment deadline goes to the course's grades and highlights that assessment.
  <!-- zh -->
  日历：打开考核截止项会跳到课程成绩页并高亮这一项。
- 8988bab: <!-- en -->
  Grades: plan mode no longer shows the average so far as the planned grade; it says how many items still need an assumed score.
  <!-- zh -->
  成绩：计划模式不再把目前的平均分当作规划成绩显示，而是提示还有几项没有假设分数。
- 06efc04: <!-- en -->
  Canvas: pages load faster, Refresh fetches the course once instead of skipping the cache from then on, and the app no longer stalls while a Canvas file preview loads.
  <!-- zh -->
  Canvas：页面加载更快；"刷新"只重新获取一次这门课，之后照常使用缓存；预览 Canvas 文件时应用不再卡住。
- 3b542f2: <!-- en -->
  Restoring a large backup no longer makes other saves fail while its files are copied; the last 3 backups are kept, and a new upload replaces one you did not restore.
  <!-- zh -->
  恢复大备份时，复制文件期间其他保存不会再失败；只保留最近 3 份备份，新上传的备份会替换之前未恢复的那份。
- 3b542f2: <!-- en -->
  Fixed: the "manage devices" link in sign-in emails, signing up again right after deleting an account, and Sem turning Canvas writes or memory back on by itself. API: settings values moved to /me/settings.
  <!-- zh -->
  修复：登录通知邮件里的"管理设备"链接；删除账户后马上用同一邮箱注册；Sem 自己打开 Canvas 写入或记忆。API：设置值的接口改到 /me/settings。
- 3b542f2: <!-- en -->
  Live updates send fewer requests: changes arriving together refresh once, and reconnecting no longer reloads every page's data.
  <!-- zh -->
  实时刷新的请求更少：同时到达的多处变化只刷新一次，断线重连也不再重新加载所有数据。
- b9ea242: <!-- en -->
  Calendar export: exporting many weeks as PNG or PDF no longer fails.
  <!-- zh -->
  日历导出：一次导出很多周的 PNG 或 PDF 不再报错。
- b9ea242: <!-- en -->
  Calendar import: ICS files now keep moved and cancelled classes and every repeat rule. Importing the same file again keeps the sections you hid and your notes, removes cancellations the file no longer has, and no longer duplicates exams.
  <!-- zh -->
  日历导入：ICS 文件中的调课、停课和各种重复规则都能正确导入。重新导入同一文件会保留你隐藏的教学班和备注，撤销文件里已经取消的停课，考试也不会重复。
- b9ea242: <!-- en -->
  Course schedule: "Keep only this section" now keeps every weekly class of that section.
  <!-- zh -->
  课程课表：“只保留这个教学班”现在会保留这个教学班每周的全部上课时间。
- b9ea242: <!-- en -->
  Course schedule: moved classes show their new end time, and subscribed calendars in Outlook pick up changes to classes.
  <!-- zh -->
  课程课表：调课显示新的结束时间；Outlook 订阅的日历也能收到上课时间的修改。
- b9ea242: <!-- en -->
  Deleting a term now keeps the events of courses that continue in other terms.
  <!-- zh -->
  删除学期时，仍在其他学期继续的课程的日程会保留。
- f3b2d22: <!-- en -->
  Sem: changes you approved on a card no longer show as failed steps, update cards show what each field was before, and tidying Sem's memory no longer slows the app down.
  <!-- zh -->
  Sem：在卡片上批准的改动不再显示为失败的步骤，修改卡片会显示每个字段原来的值，整理 Sem 的记忆时不再拖慢应用。
- f3b2d22: <!-- en -->
  AI settings: the small model's purpose is now called "Light tasks", since it also summarizes long conversations and tidies Sem's memory.
  <!-- zh -->
  AI 设置：小模型的用途改名为「轻量任务」，因为它也负责压缩长对话和整理 Sem 的记忆。
- 82a1663: <!-- en -->
  Tasks: tasks made from assessments now follow course deletes and setting changes, the Completed section loads faster, and term lists show tasks from every term.
  <!-- zh -->
  待办：由考核生成的待办会随课程删除和设置变更正确更新，「已完成」加载更快，学期清单也能显示其他学期课程的待办。
- @semestra/api-client@1.2.0

## 1.1.1

### Patch Changes

- 1676790: <!-- en -->
  Calendar: exporting the weekly timetable right after opening Export no longer comes out empty, and editing a class from its details says so when it no longer exists.
  <!-- zh -->
  日历：打开导出后立即导出课表模板不会再是空白；从详情编辑已被删除的课程或日程时会给出提示。
- @semestra/api-client@1.1.1

## 1.1.0

### Minor Changes

- f355121: <!-- en -->
  Canvas tab: an opened assignment shows when it opens and closes, how to submit, how many attempts you have, why it is locked, and your grade with your teacher's comments and rubric. Modules show your progress, prerequisites and what each item needs, and quizzes show the time limit, attempts and your score.
  <!-- zh -->
  Canvas 页签：展开作业可以看到开放和关闭时间、提交方式、可提交次数、锁定原因，以及你的成绩、老师评语和评分标准。单元会显示你的完成进度、前置要求和每一项需要做什么，测验会显示限时、次数和你的得分。
- f355121: <!-- en -->
  Canvas tab: the Files tab is back, with folders and search by file name. Word, PowerPoint and Excel files can be previewed as text.
  <!-- zh -->
  Canvas 页签：新增“文件”页签，可以按文件夹浏览、按文件名搜索。Word、PowerPoint 和 Excel 文件可以预览文字内容。
- f355121: <!-- en -->
  Grades posted on Canvas for imported assignments now show up in "Review changes", so you can bring them into your gradebook.
  <!-- zh -->
  已导入的作业在 Canvas 上出了成绩时，会出现在“查看变化”里，确认后即可写入成绩册。
- f355121: <!-- en -->
  New setting under Integrations: allow changes on the platform. When it's on, opening an announcement here also marks it read on Canvas. It's off by default, and Semestra then only reads.
  <!-- zh -->
  集成设置新增“允许在平台上做修改”。打开后，在这里阅读公告会同时在 Canvas 上标为已读。默认关闭，此时 Semestra 只读取。

### Patch Changes

- afd8a0d: <!-- en -->
  Pages open faster: hovering a link gets the page ready, and the app loads less code and data up front.
  <!-- zh -->
  页面打开更快：鼠标悬停在链接上时就开始准备页面，应用启动时加载的代码和数据也更少。
- @semestra/api-client@1.1.0

## 1.0.0

### Major Changes

- e17427d: <!-- new -->
  <!-- en -->
  Semestra 1.0: terms and courses, schedule and calendar, tasks, grades and GPA planning, course files, imports from syllabi, calendars and Canvas, and Sem, an assistant that works across all of them and asks before it changes anything.
  <!-- zh -->
  Semestra 1.0：学期与课程、课表与日历、待办、成绩与 GPA 规划、课程文件，从课程大纲、日历和 Canvas 导入，以及能在这些地方帮你做事、改动前先征求你同意的助手 Sem。

### Patch Changes

- @semestra/api-client@1.0.0
