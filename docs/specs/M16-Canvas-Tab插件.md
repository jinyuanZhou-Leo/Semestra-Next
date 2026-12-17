# M16 Canvas Tab（插件）

> 依赖：M00、M09（LMS 读取接口）、M10（Page、安装）、M11、M07（文件预览组件）。被依赖：无。
> 插件（`kind: 'plugin'`，id `canvas-tab`，`default_installed: false`），对应旧版 `builtin-canvas-integration` 插件。**只有前端**，没有自己的数据表和后端 capability，所有数据都来自 M09。
> 连接、Program 绑定、课程关联、导入和日历叠加都属于 M09 核心模块，不安装本插件也能使用。

## 1. 目标与功能对齐
旧版功能（保留）：在课程中浏览 Canvas 内容，不必离开 Semestra。
- 左侧导航栏镜像 Canvas 课程菜单；首页遵循 Canvas 的 `default_view`。
- 公告、作业、成绩（原生视图）、单元及条目、文件预览和下载、页面、测验列表、syllabus。
- 成绩页显示推荐卡片，引导用户到成绩簿计算 GPA。
- 隐藏 files 和 discussions 页签；未知内部页签显示"在 Canvas 中打开"；外部工具页签显示启动提示。

新增：
- 作业列表可以多选导入（调用 M09 `lms.assignment.import`：有分值进成绩簿，没分值进待办）；只是待办的作业可以"加入成绩簿"。
- 单元中的文件条目可以"保存到课程文件"。
- Syllabus 页有"读取大纲"按钮（M09 `lms.syllabus.import`）。
- 记住浏览位置，带更新提示条。

## 2. 注册
```ts
defineModule({
  id: 'canvas-tab', kind: 'plugin',
  pages: [{
    id: 'canvas-tab.course', scope: 'course', title: 'Canvas', icon: canvasLogo,
    // 只有关联到 canvas provider 连接的课程才显示
    isAvailable: ({ course, lmsLink }) => lmsLink?.provider === 'canvas',
    component: lazy(() => import('./CanvasCoursePage')),
  }],
  commands: [{ id: 'canvas-tab.openInCanvas', scope: 'course', ... }],
})
```
- `isAvailable` 的数据来自 M09 `lms.course.link.list`（整个 Program 的关联一次取全，切课不再逐门请求）。
- 课程未关联时不显示 Page；课程设置中关联后自动出现（M10 Page 排序规则中排在末尾，可以拖动）。
- 插件详情页注明"需要先在设置中添加 Canvas 连接并关联课程"。

## 3. 页面结构
- 布局：左侧粘性导航栏（宽屏）或顶部下拉选择（窄屏），右侧内容区。没有单独的顶部栏（课程名已在 PageHeader 里，"Canvas"是页签名，所以导航栏顶部不再重复课程代码、学期和"Canvas"标签）：导航栏底部是"更新于…"（`overview.fetched_at`；作业视图显示的是镜像，取作业列表的 `as_of`，M09 §3.1）、"刷新"（调用 `lms.course.refresh`：清掉这门课的内存缓存并排一次 `force` 同步，作业与公告随同步更新）与"在 Canvas 中打开"两个图标按钮；窄屏时这组控件放在下拉旁边。
- 导航栏数据：`lms.course.overview.navigation`。显示规则：
  - 内置类型 `home`、`announcements`、`assignments`、`grades`、`modules`、`pages`、`quizzes`、`syllabus` 使用本插件的原生视图。
  - `files`、`discussions` 隐藏（与旧版一致）。
  - 原生视图带图标；`external` 与 `unknown` 放在分隔线下的"在 Canvas 中打开"一组，有地址时直接在新标签页打开 Canvas（窄屏下拉里同样分组）。
  - 通过链接或记住的位置进入 `external` 时显示启动提示卡（说明这是外部工具，按钮在新标签页中打开）；`unknown` 显示"此页面暂不支持在 Semestra 中显示"，带"在 Canvas 中打开"按钮。
- 当前位置 `{ tab, detailRef? }` 存在 `useUiPref('canvas-tab.location.<courseId>')`，离开再回来时恢复；同时同步到 URL search 参数，可以分享或刷新。

## 4. 各视图
| 视图 | 数据 | 内容 |
|---|---|---|
| 首页 | `overview.default_view` | `wiki` → 首页 page；`modules` / `syllabus` / `assignments` → 对应视图；`feed` → 公告列表 |
| 公告 | `lms.announcement.list` | 列表（标题、作者、时间、未读点），详情显示清洗后的 HTML；数据是同步保存在 Semestra 里的（M09 §4.3） |
| 作业 | `lms.assignment.list` | 表格（名称、分组、截止、分值、提交状态、Semestra），按分组折叠；多选"导入"，M08 审核；行点击显示描述 |
| 成绩 | `lms.grade.list` | Canvas 得分列表；顶部推荐卡片"在成绩簿中计算 GPA 与目标"，跳转到 M03 成绩 Page |
| 单元 | `lms.module.list` + `lms.module_item.list`（展开时懒加载） | 可展开的模块列表；条目内联渲染：页面（应用内打开）、文件（M07 预览组件 + 下载 + "保存到课程文件"）、外部链接（打开前确认）、作业（跳到作业视图对应行）、测验（跳到测验视图） |
| 页面 | `lms.page.list` / `lms.page.get` | 列表与详情；内部链接改写后在插件内跳转 |
| 测验 | `lms.quiz.list` | 列表（名称、截止、分值、题目数），在 Canvas 中打开 |
| Syllabus | `lms.syllabus.get` | 清洗后的 HTML；"读取大纲"按钮 → `lms.syllabus.import` → 打开 M08 审核 |

- 渲染 HTML 时使用共享组件 `<SafeHtml>`（M00），再次过一遍前端净化（DOMPurify），图片懒加载，表格横向滚动。
- 每个视图都有加载骨架、空状态和错误状态（`lms.invalid_credentials` 时引导到连接设置重新填写令牌；`lms.rate_limited` 时显示稍后重试）。

## 4a. 卡片（2026-11-27）
- **Canvas 快速入口**（`canvas-tab.shortcuts`，课程与学期，2×1 / 2×2，每个看板一张）：
  - 课程概览：按 Canvas 菜单顺序列出本插件能显示的视图（`navigation.ts` 的原生视图，不含隐藏项、讨论与外部工具；外部工具在课程信息卡片的「课程链接」里），图标 + 名称的格子，点开 `canvas?tab=<视图>`。公告格子的图标上显示这门课的未读数（`lms.announcement.unread`，与「公告」页签同一份数据）。
  - 学期概览：每门关联到 Canvas 的课一行；点课程名打开它的 Canvas 标签页（回到记住的位置），右侧是固定六列图标（公告、大纲、单元、作业与成绩、页面、文件，参照 Canvas 控制面板的课程卡片），各课同一列对齐，缺的视图留空位；菜单加载中每个位置是占位块，列不移动；菜单读不到时这一行显示「无法加载」。图标有提示，公告有未读时图标上是小圆点（课程卡片才显示数量）。行来自本学期的关联（`lms.course.link.list?term_id=`）。
  - 没有关联时显示空状态（课程：这门课还没有关联 Canvas；学期：本学期还没有关联 Canvas 的课程）；关联或菜单读取失败显示错误提示，不当作没有关联。没有设置项。
- **Canvas 单项入口**（`canvas-tab.shortcut`，只在课程，1×1，可放多张，`bleed`）：整张卡片是一个链接，图标 + 名称。设置 `place`：`last`（默认，上次看到的位置，显示「Canvas」）或一个原生视图；名称取这门课 Canvas 菜单里的叫法，老师隐藏了的视图仍能打开，用通用名称。选公告时显示未读数。
- 两张卡片的 `prefetch` 取关联与未读数，关联一到就预取各门课的菜单（`lms.course.overview`）。菜单不随关联列表返回：它是 Canvas 现场读取（服务器有缓存，浏览器经 `keptQueries` 存两周，与 Canvas 标签页共用），关联列表只有库里的数据，把菜单并进去就要在同步里另存一份。

## 5. 文案与可访问性
- 中英双语；导航栏使用 `nav` + `aria-current`；窄屏下拉可以用键盘操作。
- Canvas 标签页名称直接显示 Canvas 返回的标签（这是用户学校的语言），插件自己的文案走 i18n。

## 6. 测试
- 导航镜像：内置、隐藏、external、unknown 四类页签的显示。
- `default_view` 各取值对应的首页。
- 位置恢复（UI 偏好与 URL）。
- 未关联或关联到非 canvas provider 时 Page 不可用。
- 导入、保存文件和智能导入按钮调用正确的 M09 capability（MSW mock）。

## 7. 验收
- 安装插件并关联课程后，在课程中能浏览公告、单元文件和 syllabus，体验与旧版 Canvas Tab 一致。
- 卸载插件后，M09 的连接、关联、导入和日历叠加不受影响。

## 实现说明（M16 落地时补充）
以下是实现时做出的取舍与对上文的细化，以代码为准。

**注册与可用性**
- 前端 `apps/web/src/modules/plugin-canvas-tab/`，Page id 为 `canvas`（课程地址 `/p/:id/c/:courseId/canvas`），`order: 1000` 排在最后；后端只在 `plugins_builtin/__init__.py` 里登记 `PluginInfo(id="canvas-tab", default_installed=False)`，没有表和 capability。
- **对 M10 的改动**：`PageContribution` 新增 `availabilityQuery(scope)`，`isAvailable(scope, data)` 多了第二个参数（该查询的数据）。查询走 TanStack Query 缓存，按 Program 取 `lms.course.link.list`，切换课程不会多发请求。新 hook `usePageStatuses(scope)` 给出每个 Page 的 `available / pending / unavailable`；`usePages` 只返回可用的；`ScopePage` 在 `pending` 时显示加载中，而不是"页面不可用"。课程切换快捷键用缓存里的数据判断，没有缓存时回到概览。
- 插件详情页的"使用前提"用 manifest 的 `requirements`。命令面板命令 `canvas-tab.open-in-canvas` 先读关联再打开 Canvas。

**位置与刷新**
- 课程 Page 路由（`_authed.p.$programId.c.$courseId.$page`）现在保留所有字符串 search 参数，属于 Page 自己；插件用 `?tab=&ref=`。`tab` 是原生视图名（`announcements` 等），外部工具和未知页签是 `tab:<external_id>`；原生视图即使在 Canvas 里隐藏了也能打开（单元条目可能指向它），找不到的页签回到首页。
- 位置同时存 `useUiPref('canvas-tab.location.<courseId>')`；URL 里有位置时以 URL 为准并记下来，没有时把记住的位置写回 URL（replace）。`canvas-tab.` 加入了 UI 状态预取前缀，避免先闪一下首页。
- "刷新"调用一次 `lms.course.refresh`（服务端清掉这门课的缓存），然后让这门课的 LMS 查询和 M09 的状态查询重新请求；查询键里不带 `refresh`，之后的读取照常走缓存（2026-10-23 评审修复，之前是切换为永久 `refresh=true`）。单元列表带了条目时直接显示，不再逐个单元请求。
- **先显示上次的内容**（2026-11-12）：概览和各视图从平台现场读的读取（作业与测验、单元及条目、页面、首页、大纲、文件夹、提交）由 M09 前端在 manifest 的 `keptQueries` 里声明（`modules/lms/queries.ts` 的 `LMS_KEPT_QUERIES`；机制在宿主的 `app/kept-queries.ts`，见 M00 §4.7：IndexedDB，保留两周，只存数据不存错误，升级后旧版本存的数据直接丢弃），保存在浏览器里，读同一数据的卡片、选择器也共用同一份。再次打开时先显示保存的数据，过了 `staleTime` 就在后台重新请求；菜单底部的刷新图标在概览或本课内容请求期间转动。存储属于一个账户，换账户或退出登录时清空（2.0 beta 用过的旧库 `semestra-lms` 在登录后删除）。课程改绑或解绑（`lms.course.linked`/`lms.course.unlinked`）时删掉这门课保存的内容，连接被删除（`lms.connection.deleted`）时全部删掉，不会先闪一下原来那门课的内容。文件预览与搜索不保存；公告由同步存进应用（M09 §4.3），读本地很快，也不保存，免得先显示旧列表和旧的未读点（2026-11-20）。`CanvasBoundary` 在已有数据时请求失败，把提示放在原内容上方，不再用提示替换内容。
- `default_view` 为空或未知时首页显示单元。`wiki` 首页用 `lms.page.get` 的保留 ref `@front`（M09 映射到 Canvas `GET /courses/:id/front_page`，一次请求，学生不能列出页面时也能用）；课程没有首页 page（`common.not_found`）时显示单元。
- 外部工具与未知页签的链接：Canvas Tab 对象的 `html_url` 是相对路径，M09 按连接的 `base_url` 补成绝对地址。

**视图**
- 共享组件 `components/SafeHtml.tsx`（DOMPurify 3）：后端已用 nh3 清洗，前端再净化一次，禁止 style/表单元素；图片 `loading=lazy`，表格横向滚动，链接新标签页打开；带 `data-lms-kind`/`data-lms-ref` 的链接在插件内跳转（page/assignment/quiz/module/announcement 切换视图，file 打开预览，discussion 仍去 Canvas）。 2026-11-18 起标题行（`ViewHeader`/`DetailHeader`）、显示方式菜单、`LmsHtml`（含课程文件图片走文件代理）、「在 {provider} 中打开」移到 M09 的 `modules/lms/content/`（`IconAction` 2026-11-20 起在 `components/IconAction.tsx`，各处带提示的图标按钮共用），与「公告」页共用；插件经 `LmsContentContext` 提供显示方式与链接处理，链接仍在插件内跳转。
- 公告列表的未读点是 Semestra 自己的已读状态（2026-11-18 起，M09 §4.3）：在这里或「公告」页读过就消失；允许修改平台时，同步也会带来 Canvas 上的已读。
- 作业表（TanStack Table）按作业组分组、可折叠，组标题显示数量与权重；工具栏常驻（不会因勾选改变高度），"导入到成绩簿"/"导入到待办"调用 `lms.assignment.import`（`as_kind`）后用 `openImport({ source: 'session' })` 进入 M08 审核；已导入的行不能勾选（Base UI 的勾选框是 span，生成样式里的 `disabled:` 匹配不到，所以调用方加 `data-disabled:` 让它变淡）。点击行在下方展开描述，`ref` 指向的行会展开并滚动到可见处。表格用 `table-fixed` 和固定列宽（名称列占剩余宽度），展开描述或折叠分组时列不移动。
- 成绩页顶部 `Alert` 引导到成绩簿（`grades` Page）。测验表每行"在 Canvas 中打开"。
- 单元条目：页面/作业/测验在插件内打开，点文件名打开预览，行尾有下载、"保存到课程文件"两个按钮，外部链接先弹确认框显示完整地址，外部工具和讨论在 Canvas 中打开。
- **文件预览**：M07 的 `PreviewDialog` 只认 M07 自己的文件条目（`itemId`），不能预览 LMS 文件，所以插件自带一个对话框，图片用 `<img>`，PDF 与纯文本用 iframe（后端以 `Content-Security-Policy: default-src 'none'` 和 nosniff 提供内容，因此 iframe 不加 sandbox，否则浏览器的 PDF 阅读器不工作），其它类型只提供下载。M07 的预览以后若支持任意内容地址，再改用它。M07 未安装时"保存到课程文件"返回 `lms.feature_unsupported`，界面提示"暂时无法保存到课程文件"。
- Syllabus 的"智能导入"用 `<AiAction>` 包在 `<AiRequired purpose="extraction">` 里，调用 `lms.syllabus.import` 后打开 M08 审核。
- 读接口出错用 `Alert`（不是空状态）：`lms.invalid_credentials`、`lms.credentials_missing` 带"打开连接设置"（设置 → LMS 账号）；`lms.forbidden` 在读接口上表示这一项内容对该账户不可见（课程关了 Pages、未解锁的文件等，M09 不会因此把连接标为出错），显示"你没有权限查看这项内容"和"在 Canvas 中打开"；其它错误（包括 `lms.rate_limited`，文案带秒数）用 destructive 样式，显示原因与"重试"。加载用骨架。
- 同一页签内打开或关闭条目（展开作业、打开公告）用 replace 更新 URL，切换页签才新增历史记录，所以"返回"直接离开当前页签。
- **学生视角补充（2026-10-22）**：
  - "文件"页签不再隐藏（讨论仍隐藏）：按文件夹浏览（`ref` 是文件夹 id，面包屑来自 `trail`）与按文件名搜索（至少 2 个字），文件行沿用单元里的预览/下载/保存按钮，锁定的文件只显示锁。列表是 TanStack Table（名称、大小、更新时间可排序，排序记在 `useUiPref('canvas-tab.files_sort')`），文件夹按 Canvas 的顺序排在文件前面。
  - 文件预览：Word、PowerPoint、Excel、CSV、Markdown 调 `lms.file.preview` 按页显示文字（注明不含排版与图片），不是渲染原样；PDF、图片、纯文本照旧。
  - 点作业行就地打开 M09 的作业详情（M09 §7.3，2026-11-20 起；原来的行内展开已删除）：说明、提交与反馈、截止与提交方式等都在那里。页面和单元里指向作业或测验的链接同样打开它；插件经 `lms.linkOpeners` 接住别处（作业说明、公告）指向页面与单元的链接。
  - 单元：标题行显示进度（已完成/进行中/未解锁），展开后说明前置单元和是否需按顺序完成；条目显示截止时间、分值、锁（悬停看 Canvas 给的原因）与完成要求（圆圈/对勾，悬停看要求）。
  - 测验表新增限时、次数（已用/允许）和我的得分（通过 `assignment_id` 对上作业列表里的 submission）；锁定的测验在标题后显示锁和原因。锁定页面在空状态里显示原因。
  - 打开未读公告时标为已读（2026-11-18 起总是本地标记，允许修改平台时再写回 Canvas），列表和课程看板上的未读点随之消失（直接改查询缓存）；失败不提示。
- **界面调整（2026-10-27 界面评估后，标题区按方案乙）**：
  - 宽度 ≥ `xl` 时才显示左侧菜单列（1024 宽加上应用侧边栏后表格放不下），更窄时是下拉加控件。去掉内容区上方的大标题行；课程代码与学期放在左侧菜单顶部，"更新于…"（每 30 秒按当前时间重算）、刷新、在 Canvas 中打开放在菜单底部，窄屏时在下拉框旁边（图标按钮带 tooltip）。`CourseOverview` 新增 `fetched_at`：概览这次从平台读取的时间，随缓存一起存，刷新后更新。详情页（公告、页面、syllabus）的"在 Canvas 中打开"改为图标按钮。
  - 页面根是 `flex flex-col`，内容区是占满剩余高度的 flex 列，外部工具、锁定页面、空文件夹等空状态垂直居中。
  - 作业表列为 名称 / 截止 / 得分 / 提交：得分写成"8.5 / 10"（未出分"– / 10"），状态用 `Badge`（已评分、已提交、迟交、缺交为 destructive、7 天内截止显示"N 天后截止"），已导入改成名称后的徽章，锁定的作业名称后有锁（悬停看原因）。状态组件 `SubmissionStatus`、类型图标 `assignmentKind` 与锁 `LockMark` 在 `lms/components/AssignmentStatus.tsx`，与成绩册的“提交状态”列（M03 §5.1）共用；`ScoreText` 在 `views/common.tsx`。没勾选时两个导入按钮显示为禁用（`AiAction` 只在运行中与完成时保持满色，调用方传入的 `disabled` 照常变淡）。作业详情里没有值的事实格不显示。
  - 测验得分同样是"得分 / 满分"，缺交时加"缺交"徽章；"在 Canvas 中打开"带 tooltip。
  - 成绩页：总评作为表格上方的一行摘要（"当前成绩 84.6% · A-"），其余按作业组分组（组行显示权重），状态与作业页一致（数据来自作业列表，按 `external_id` 对应）。
  - 文件：表格（#139）加上圆角边框，按类型给图标（PDF、幻灯片、表格、压缩包、图片、视频），文件夹的大小列显示"N 项"（英文 "1 item" / "N items"，`canvas_tab_folder_item(s)`）。预览对话框副标题是"Word 文档 · 86 KB"这类类型名（`fileKindLabel`），不是 MIME。PDF、图片预览前先用 `?check=true` 问一次文件代理（后端照常打开文件、读到第一块就关闭，返回 204，错误码与正式请求相同），失败时显示和其它读取一样的 `Alert`，而不是 iframe 里的错误 JSON；元数据已标为锁定的文件直接显示锁定提示，不再请求。预览、下载、保存按钮的 tooltip 只写动作，读屏名称仍带文件名。
  - 单元：行尾分成固定宽度的两列（文件按钮/外链标记，完成状态），每行对齐；截止已过且未完成的条目圆圈变红并标"已逾期"；"进行中"的单元默认展开；文件名可以直接点开预览。
  - 公告列表：未读的标题加粗，前面有圆点（之前是行内 span，宽度为 0 不显示）；每条多一行正文摘要（前端从清洗后的 HTML 取文字）。
  - **Canvas 正文里的图片**：Canvas 的图片地址（`/courses/:id/files/:id/preview` 等）要 Canvas 登录才能看。M09 清洗 HTML 时，指向本课程文件的 `<img>` 和链接一样带上 `data-lms-kind="file"`/`data-lms-ref`，`SafeHtml` 新增 `imageSrc`，插件把这些图片指向文件代理 `/courses/{id}/lms/files/{fid}/content`。原地址存进 `data-original-src`，代理加载失败（别的课程的文件、学生的 Files API 读不到的文件）时换回原地址，已登录 Canvas 的浏览器仍可能显示。
  - **修复**：`FileMeta.download_url` 标了 `exclude=True`，而所有读接口都经 `service.cached()` 把 DTO 转成 JSON 再还原，下载地址因此丢失，Canvas 上的文件预览、下载和"保存到课程文件"一律报 `lms.forbidden`。缓存的 JSON 现在保留 `exclude=True` 的字段（只在服务端）：`Dto` 带一个 wrap 序列化器，序列化上下文 `dto.INTERNAL` 下补回这些字段（嵌套的 DTO 也会，如 `FolderListing.files`），对外的 schema 与输出仍不含它；测试用的假 provider 也像 Canvas 一样在没有下载地址时报错。
  - **原样显示**（2026-11-06）：页面（含首页）、公告、作业说明和课程大纲可以用“简洁”（应用排版，去掉内联样式，原来的做法）或“Canvas 样式”显示。M09 清洗时保留 `style`，但只留 `lms/html.py` 的 `STYLE_PROPERTIES`（颜色、字体、间距、边框、尺寸等；不留定位、层级、显示与背景图这类会遮挡页面或加载资源的属性），`SafeHtml` 在浏览器里按同一份清单再过滤一次（包括浏览器展开的分写属性）。Agent/MCP 拿到的是 Markdown，不受影响。`SafeHtml` 的 `original` 把内容放在浅色卡片里（`components/safe-html.css` 的 `.lms-original`：Canvas 的字体、文字色和链接色，补回 Tailwind preflight 去掉的标题、列表等默认样式），深色主题下也保持浅色，因为作者的颜色按浅色页面挑选。学校主题文件里按 class 套用的样式拿不到。默认方式原是插件设置 `plugin.canvas-tab` 的 `display`，2026-11-18 起是 LMS 的账户设置 `lms.display`（M09 §4.3，与「公告」页共用），各视图标题旁的下拉菜单（`DisplayMenu`）只改当前打开的页面，不保存。已缓存的读取在刷新或过期（五分钟）前仍是去掉样式的版本。
- **理顺界面（2026-11-07）**：
  - **作业与成绩合并**：Canvas 菜单里的作业、测验、成绩三项合成一项“作业与成绩”（`navigation.ts` 的 `MERGED`，放在三者中第一个的位置），`?tab=grades|quizzes` 跳到 `assignments`。一张表：计分测验并到对应作业行（名称前有测验图标，作业详情里多次数、题目数、限时），练习测验单独成组放最后（不能勾选、不显示反馈）。去掉成绩页的总评卡片和引导 `Alert`，删掉 `GradesView`、`QuizzesView`。
  - 表格用 TanStack 的排序（名称、截止、得分；空值无论升序降序都排最后，得分按得分率；文件页的大小与更新时间同样）和选择（`enableRowSelection` 排除已导入与练习测验）；表头有全选，分组行有本组勾选。勾选状态经 context 传给单元格（React Compiler 会缓存 `row` 不变的单元格，直接读 `row.getIsSelected()` 不会刷新）。展开详情里评分标准表加圆角边框与表头底色，老师评语用 shadcn `Item`。评语与评分标准的渲染在 M09 的 `modules/lms/components/SubmissionFeedback.tsx`，与成绩册的“反馈”对话框共用。
  - 表格上方一行工具栏（固定 2rem 高）：左边筛选（全部 / 待完成 / 待出分 / 已出分，`lib/segmented.ts` 分段样式，与成绩页同四项、同一条规则 `lms/assignment/status.ts` 的 `progressOf`：未提交、缺交、线下且未到截止或没有截止日为待完成（没有截止日：owner 2026-12-11 / #696），已提交、线下且已过截止为待出分，免交只在“全部”里；2026-11-26 起，原来的“缺交”去掉，缺交的作业在待完成里显示红色徽章）和按名称搜索，右边“导入 ▾”（有勾选时写“导入 N 项”，只导入当前筛选与搜索列出、且分组未折叠的已勾选行，规则同 M00 §4.8；折叠的分组不显示本组勾选，展开后勾选仍在）；筛选后没有结果时显示 `SearchX` 空状态与“清除筛选”。分组行：名称、数量 `Badge`、“权重 N%” outline `Badge`，得分列显示本组已评部分的得分率；没有匹配行的分组隐藏。每行名称前有类型图标（测验 `ListChecks`、讨论 `MessagesSquare`、其余作业 `FileText`，按 `submission_types` 判断）。数据行固定 `h-10`、分组行 `h-11`，不同状态徽章不会让行高变化。
  - 导入只有一个主按钮“导入 ▾”（导入到成绩簿 / 导入到待办），不再用 `AiAction`（这不是 AI 操作）；已导入的行在名称后标“已在成绩簿”或“已在待办”，不能再勾选（每个作业只导入一次）。导入到成绩簿时 Canvas 上已出的成绩一起带入（M09）。
  - **统一页面头**：各视图用 `views/common.tsx` 的 `ViewHeader`（标题取 Canvas 菜单里的名称；右侧依次是工具、显示方式图标菜单、在 Canvas 中打开图标，最后是唯一的主按钮）；详情页是返回按钮 + `ViewHeader`。
  - **统一预览**：`files/components/PreviewShell.tsx` 是课程文件预览和 Canvas 文件预览共用的外框（标题、“类型 · 大小”副标题、底部按钮）。Canvas 预览底部是“保存到课程文件”和“下载”，课程文件预览是“在新标签页打开”和“下载”。Canvas 的 PDF 改用 M07 的 `PdfViewer`（不再用浏览器 iframe）。类型名函数移到 `files/kinds.ts` 的 `fileKindName`，文案前缀改为 `files_kind_*`。
  - M08 导入会话失败（例如没有可导入的内容）时，`SessionView` 显示 `Empty` + 原因 + “关闭”，不再是撑满对话框的红色 `Alert`。
- 课程作业打通第 3 步（2026-11-07，PR #255）：导入只剩一个"导入 N 项"按钮（`importAssignments`，打开 M08 审核）；"Semestra"一列用文字写去向："已加入成绩簿"（链接到成绩簿并定位该考核）/"已加入待办"（链接到课程待办页）/灰色"未加入"，练习测验留空（2026-11-08 起，此前是图标与待办勾选圈，用户看不懂）；行末 `RowMenu`："加入成绩簿"（仅导入为待办的作业，`lms.assignment.add_to_gradebook`）、"在 Canvas 中打开"。页面顶部（更新提示下）显示 M09 的新作业提示。
- **阅读排版与单元（2026-11-13）**：
  - 左侧菜单顶部去掉"Canvas"小标签和课程代码、学期（页面头和页签名已经写了）。
  - "简洁"显示改用 `@tailwindcss/typography`（`prose`，在 `theme.css` 用 `@plugin` 引入），`components/safe-html.css` 的 `.lms-simplified` 把 prose 的颜色变量映射到主题令牌（暗色下链接混入前景色以保证对比度），标题用 Figtree 并比视图标题低一级；任意层级的正文块（段落、列表、标题、引用；表格和列表里的除外）每行最多约 72 个字符，表格、图片、代码块可以用满宽度。表格是圆角外框 + 行分隔线 + 浅灰表头，放不下时横向滚动。
  - `SafeHtml` 在简洁模式下净化后整理一次结构（`restoreStructure`）：去掉只有空白/`&nbsp;`/换行的段落，整段只有一个加粗（不在表格、列表里，不含链接，80 字以内，不以句号、问号、感叹号结尾）的段落换成 `h3`，首行至少一个单元格加粗、其余为加粗或空且没有表头的表格把首行变成 `thead > th`。Canvas 样式不做这些改动。
  - 单元：所有单元放在一个圆角列表里（分隔线分开，方案 A）；展开状态提到视图里，标题行右侧有"全部展开/全部收起"。单元标题行右侧显示状态：未解锁是锁 + 解锁日期，完成是对勾 +"已完成"，有完成要求的显示细进度条 + "完成数/总数"（列表没带条目时，用展开后加载的条目计算），否则是条目数；`unlock_at` 在未来时总是显示解锁日期（非学生身份没有 `state`）；去掉"已完成/进行中/未解锁"徽章。条目的截止日期只显示月日（悬停看完整时间），已逾期只把文字标红，0 分不显示分值；子标题与条目标题对齐。
  - 文件行只有"下载"和"保存到课程文件"两个按钮：点文件名打开预览（单元和"文件"页一致），不再有单独的预览按钮。
  - "Canvas 样式"不对表格做任何美化：Canvas 自己只在没有 `cellspacing` 时合并边框（有 `cellspacing` 时是 `separate`，否则 preflight 的 collapse 会吃掉间距），网格来自编辑器的 `border` 属性。M09 清洗时保留 `table` 的 `border`/`cellpadding`/`cellspacing`；`.lms-original` 按浏览器的做法补回 `border` 属性画的网格（Tailwind preflight 会把它清掉），`cellpadding` 由 `SafeHtml` 转成单元格内联 padding（只补作者没写的方向），单元格默认 1px 内边距。旧缓存在刷新或过期前仍没有这些属性。
- **整理（2026-11-22，LMS 评审后）**：
  - 大纲导入搬进 M09 核心：按钮是 `lms/import/syllabus.tsx` 的 `SyllabusImportButton`，成绩册的导入来源 `lms.syllabus` 走同一个导入，卸载插件后仍可在成绩册里导入大纲。名称统一：按钮都叫“读取大纲”（原“智能导入”），对话框标题都是“{平台} 课程大纲”；Canvas 上没有大纲时两个入口都不给开始按钮（成绩册入口读同一个 `lms.syllabus.get`）。
  - 预取的位置与页面同一条规则（`navigation.ts` 的 `canvasLocation`：地址的 `?tab=&ref=` 优先，其次记住的位置，再次首页；M10 页面 `prefetch` 的 options 新增 `search`），各视图首屏读取的 options 只在 `queries.ts` 的 `viewQueries` 定义一次，视图与预取（`placeQueries`）共用。
  - 公告阅读视图显示附件，与「公告」页共用 `lms/content/Attachments.tsx`（课程文件里有的在文件预览中打开，其余在新标签页经 Semestra 打开）。
  - 文件图标与课程文件共用 `files/components/FileIcon`；测验的 `quiz:` 编码只在 `lms/assignment/queries.ts` 的 `quizRef`。
  - 作业表的勾选改用 `useRowSelection` + `SelectionToolbar` + memo 行（行用 `useRowSelected` 订阅自己），勾选时只重绘该行的复选框，不重绘作业表；`useAssignmentDetails` 不再订阅地址，点开时才读路由。
  - 页面 `prefetch`（`prefetch.ts`）：与概览并行预取要打开的视图的数据，首次打开不再先等概览再发列表请求。
- **提交状态**：徽章、标记、截止提示与筛选都按 M09 表 3b（`state`、筛选列、缺交/迟交标记）与表 3d（`due_state`）显示，本插件不另写规则。
