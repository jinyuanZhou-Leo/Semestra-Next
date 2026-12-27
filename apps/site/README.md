# Semestra 官网（apps/site）

独立的静态站点，和应用（`apps/web`）分开部署。Astro 构建成纯 HTML；React 只在构建时用来渲染和应用相同的 shadcn 组件（`src/ui/` 里的 `Button`、`NavigationMenu`），运行时只有一段滚动动画脚本（`src/scripts/landing.ts`：进场动画、首屏窗口的 3D 摆正、分层视差和成绩卡片轮播）。

| 命令（仓库根目录）                     | 作用                                       |
| -------------------------------------- | ------------------------------------------ |
| `pnpm site:dev`                        | 本地预览（http://localhost:4321/landing/） |
| `pnpm site:build`                      | 构建到 `apps/site/dist/`                   |
| `pnpm --filter @semestra/site check`   | 类型检查                                   |
| `pnpm --filter @semestra/site capture` | 从真实应用重新截取产品画面                 |

- 路由：站点挂在 `/landing` 下（`astro.config.mjs` 的 `base`）：`/landing/` 英文，`/landing/zh/` 中文；桌面版下载页在各自的 `download/` 下（`src/components/Download.astro`）；文案在 `src/i18n.ts`。下载链接指向最新一次 Release 里的安装包，文件名与 `apps/desktop/electron-builder.yml` 的 `artifactName` 对应。
- 外链：应用和文档的地址在 `src/i18n.ts`（`APP_URL`、`DOCS_URL`）。默认是同源路径（`/login`、`/docs/<en|zh>/…`）；`site:dev` 时指向本地的应用（:5173）和文档站（:3001/docs）；构建时可用 `PUBLIC_APP_URL`、`PUBLIC_DOCS_URL`、`PUBLIC_SITE_URL` 覆盖。
- 引用 `public/` 里的文件要经过 `asset()`，带上 `/landing` 前缀。
- 主题：跟随系统，深色时给 `<html>` 加 `.dark`（和 shadcn 一致）；令牌在 `src/styles/theme.css`，复制自应用的 `apps/web/src/app/theme.css`，应用改了主题要同步。
- `src/ui/` 是 shadcn CLI 生成的文件，不手改；要新组件在本目录运行 `CI=1 pnpm dlx shadcn@latest add <组件> </dev/null`。

## 产品截图

页面里的应用画面全部是真实应用的截图，不手画：

- `public/shots/<画面>-<light|dark>-<en|zh>.webp`：整窗截图（首屏的"今天"页面、Sem 全屏对话）。
- `public/clips/<片段>-<light|dark>-<en|zh>.mp4`：录屏（`scripts/capture/video.mjs`：Chrome 截屏流逐帧录下脚本操作界面的过程，裁成局部，用 ffmpeg 编成每帧都是关键帧的 H.264，便于按滚动位置前后拖动）。组件里用 `src/components/Clip.astro`，放在 `.scrub` 块里，播放进度跟随滚动（`src/scripts/landing.ts`）；同一块里带 `data-beat="起,止"` 的文字在对应进度区间亮起。
- `docs/assets/screenshots/`：仓库 README 的整窗截图，与上面同一次截取（`cap.mjs` 的 `shots`，`convert.mjs` 写入）。
- `public/parts/<局部>-<light|dark>-<en|zh>.webp`：界面局部（今日课程卡片、周视图、命令面板、成绩册、Sem 的确认卡片等），由 `scripts/capture/parts.mjs` 截取。自带圆角的元素用 `part(…, { cut: true })` 连同圆角一起抠出，背景透明，页面上只加阴影不再套框；其余局部带一圈页面边距，页面上套圆角框。组件里用 `src/components/Shot.astro` 引用（`cut` 对应抠图），它按系统主题切换深浅色版本。

应用界面改版后重新截取：

1. 用一个空的本地数据库启动应用，并把后端的时钟拨到截图时刻：在 `apps/api` 下 `SEMESTRA_ALLOW_PRIVATE_EGRESS=true PYTHONPATH=../site/scripts/capture/clock uv run --with time-machine semestra dev`（`clock/sitecustomize.py` 用 time-machine 从 `CAPTURE_NOW` 前一小时开始走时：后端的“今天”和浏览器一致，截图过程中在后端发生的事（处理文件、读取 Canvas）又都早于浏览器的“现在”，否则刚完成的任务会一直留在状态栏里。启动后一小时内跑完截图；脚本模型和替身 Canvas 跑在 127.0.0.1，需要放开私有地址），另开一个终端 `pnpm --filter @semestra/web dev`。
2. 启动脚本模型：`python3 apps/site/scripts/capture/server.py`。它是一个只给截图用的 OpenAI 兼容服务，按固定剧本让 Sem 走完真实的工具调用和确认流程（`script.py`），不进生产代码。
3. 启动替身 Canvas：`python3 apps/site/scripts/capture/canvas.py`（127.0.0.1:9998）。它只实现应用读取的几个 Canvas REST 接口，数据是 Maya 这学期的 5 门课，ECE244 有本周新发布的作业。
4. 装好 ffmpeg（带 libx264），然后 `pnpm --filter @semestra/site capture`：创建示例账户 Maya Chen（UofT 计算机工程，5 门课）并灌入数据，上传 ECE216 的课件（`lecture.py` 生成），接上脚本模型，截取中英 × 深浅色全部画面和局部；再录制待办与 Sem 的片段（`video.mjs`，需要 ffmpeg）；最后（`lms.mjs`）连接替身 Canvas，截取首屏用的同步面板（`lmsparts.mjs`，放在最后是因为连上之后每个页面的侧边栏都会出现同步状态行），再录 LMS 片段（`video.mjs <主题> <语言> lms`：替身 Canvas 给 Lab 5 出分，“立即同步”把分数带进成绩册，再导入新作业 Lab 7；每次开录前先撤销上一次留下的改动，其中 Lab 5 的分数直接在数据库里清掉，然后等一分钟，因为“立即同步”两次之间至少隔一分钟），转成 WebP 写进 `public/`。只重截某一部分时，单独跑对应脚本后再跑 `node scripts/capture/convert.mjs`。

截图时间固定在 2026-10-21 08:40（多伦多时间，第 7 周周三）。浏览器时区也固定为 America/Toronto：Playwright 的假时钟和 `@date-fns/tz` 一起用时，浏览器时区和学业项目时区不同会让日历整体错位。中间文件在 `scripts/capture/.out/`（不提交）；再次运行会复用已灌好的账户，要重来就删掉这个目录并重置数据库。
