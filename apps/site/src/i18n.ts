export type Lang = 'zh-CN' | 'en'

// The app, the docs (/docs) and this site (/landing) share one origin in production, so links are
// plain paths there. `pnpm site:dev` points at the other local dev servers; builds can override both.
const env = import.meta.env
export const APP_URL: string = env.PUBLIC_APP_URL ?? (env.DEV ? 'http://localhost:5173' : '')
export const DOCS_URL: string =
  env.PUBLIC_DOCS_URL ?? (env.DEV ? 'http://localhost:3001/docs' : '/docs')
export const GITHUB_URL = 'https://github.com/jinyuanZhou-Leo/Semestra-Next'

/** A title and one line under it. */
type Item = [title: string, text: string]

export const copy = {
  'zh-CN': {
    title: 'Semestra：你的学业，一手掌握',
    description: 'Semestra 汇聚课表、待办、成绩与 LMS，AI Agent Sem 从规划到执行，替你一步步办妥。',
    nav: {
      product: '功能',
      open: '开源',
      download: '下载',
      docs: '文档',
      login: '登录',
      start: '免费开始',
      other: 'English',
    },
    hero: {
      badge: '为长程任务打造的学业 Agent',
      h1: ['你的学业，', '一手掌握。'],
      lede: '课表、待办、成绩与 LMS，汇于一处。AI Agent Sem 从规划到执行，替你一步步办妥。',
      start: '免费开始使用',
      explore: '了解产品',
      small: '开源 · 可私有化部署',
      desktop: '下载桌面版',
    },
    logos: '接入你常用的平台',
    today: {
      eyebrow: '今日概览',
      h2: '今日事，今日知。',
      sub: '今天的课与待办，一眼看全。',
      bullets: [
        ['实时时间线', '正在上什么，接下来是什么，心里有数。'],
        ['七日截止', '未来七天的截止，提前看见。'],
      ] as Item[],
    },
    calendar: {
      eyebrow: '日历',
      h2: '整个学期，历历在目。',
      week: [
        '课程、截止、待办，同框呈现',
        '拖一下就改期，周、月、列表与课表视图随心切换。',
      ] as Item,
      subscribe: ['订阅到你的日历', '一条链接，同步到 Google 日历、Apple 日历与 Outlook。'] as Item,
      import: ['轻松配置', '从 LMS、日历文件或课程大纲导入，不必手动填写。'] as Item,
    },
    grades: {
      eyebrow: '成绩与 GPA',
      h2: '每一分，都算数。',
      live: ['实时更新', '考核绑定 LMS，出分即同步。'] as Item,
      book: ['加权成绩册', '按分类与权重记录，总评不用手算。'] as Item,
      forecast: ['预测与模拟', '按已有成绩推算剩余考核，也能代入假设。'] as Item,
      plan: ['设立目标', '定下目标绩点，每项考核要考多少，一算便知。'] as Item,
      scales: ['国际通用', '内置多伦多大学、美国 4.0、澳大利亚 7 分制等标准，也可自定义。'] as Item,
      prev: '上一张',
      next: '下一张',
    },
    sem: {
      h2: '交给 Sem，你的学业助理。',
      sub: '它熟悉你的课程、成绩与安排，有问必答。',
      memory: ['越用，越懂你', '记住你的偏好与学习习惯。'] as Item,
      mcp: ['你熟悉的 AI，也懂你的学业', '通过 MCP 连接 ChatGPT、Claude、Cursor 等工具。'] as Item,
      routines: [
        '自动任务，按时开工',
        '让 Sem 按时或在课程有新动态时替你做事，只在需要你时才通知你。',
      ] as Item,
      models: ['模型，随你挑', '每个对话都能换一个模型。'] as Item,
      notes: [
        '无需解释，直奔主题。',
        'Sem 翻看你的课表，和每一个截止日期。',
        '每一处改动，都先经你确认。',
      ],
    },
    tasks: {
      eyebrow: '待办',
      h2: '让待办，不再待办。',
      bullets: [
        ['随手一写', '日期、优先级与课程，自动识别。'],
        ['自动完成', '在 LMS 提交或出分后，自动勾选。'],
        ['粘贴即导入', '把公告或邮件粘进来，里面的截止日期都成为待办。'],
      ] as Item[],
      cta: '开始使用',
    },
    lms: {
      eyebrow: 'LMS 深度集成',
      h2: '作业成绩，打包搞定。',
      sub: '课程绑定 LMS，作业、测验、公告与成绩自动同步。现已支持 Canvas。',
      notes: ['Canvas 上一出分，成绩册随即更新。', '新作业发布，一键导入成绩册。'],
      cards: [
        ['Sem 也读得懂', '关于课程的问题，Sem 会去 LMS 里找答案。'],
        ['课件，自动归档', '课程资料按原来的文件夹同步到文件，搜得到，Sem 也读得到。'],
        ['公告，不再错过', '重要公告标记、搜索，一键加入待办；截止有变，第一时间发现。'],
      ] as Item[],
    },
    files: {
      eyebrow: '课程资料',
      h2: '翻遍课件，只需一搜。',
      hit: '一搜',
      sub: '上传即可全文搜索，扫描件与手写笔记也不例外。Sem 引用时标明页码，一点直达原文。',
    },
    notify: {
      eyebrow: '通知',
      h2: '事事有提醒，时时不误事。',
      bullets: [
        ['上课与截止提醒', '提前多久，你说了算；每天早上，还有一份当日摘要。'],
        ['LMS 动态', '新成绩、作业变更与公告，及时送达。'],
      ] as Item[],
    },
    palette: {
      eyebrow: '命令面板',
      h2: '一键直达，键步如飞。',
      bullets: [
        ['全局搜索', 'Ctrl K，页面、课程与命令随叫随到，拼音也能搜。'],
        ['课程间一键切换', 'Ctrl ↑ / ↓ 切换课程，页面不变。'],
      ] as Item[],
    },
    more: {
      h2: '还有这些。',
      local: ['端侧 AI', '桌面版与私有化部署支持在本地完成文字识别与搜索。'] as Item,
      open: ['开源，可私有化部署', '一条 Docker 命令，部署到你自己的服务器。'] as Item,
      mobile: ['口袋里的今天', '在手机上看安排、清待办、问 Sem。'] as Item,
      plugins: ['看板，由你布置', '卡片随意排列，小工具按需添加。'] as Item,
      data: ['数据随时带走', '一键导出，随时恢复。'] as Item,
      reminders: [
        'Apple 提醒事项',
        '私有化部署时，待办与 iPhone、Mac 上的提醒事项双向同步。',
      ] as Item,
    },
    close: {
      h2: '下一个学期，从容开始。',
      sub: '提供网页版与桌面版，也支持私有化部署。',
      desktop: '下载桌面版',
    },
    footer: {
      about: '面向大学生的学期管理平台。',
      product: '产品',
      today: '今日概览',
      calendar: '日历',
      grades: '成绩与 GPA',
      lms: 'LMS 集成',
      open: '开源',
      selfHost: '私有化部署',
      desktop: '下载桌面版',
      docs: '文档',
      guide: '使用指南',
      mcp: 'MCP',
      api: 'API',
      plugins: '插件开发',
      account: '账户',
      login: '登录',
      signup: '注册',
    },
    download: {
      title: '下载 Semestra 桌面版',
      description: '适用于 macOS、Windows 和 Linux 的 Semestra 桌面版。无需注册，数据保存在本机。',
      h1: 'Semestra 桌面版',
      sub: '无需注册，数据保存在本机。',
      systems: {
        mac: { name: 'macOS', needs: 'macOS 14 或更高版本 · Apple 芯片', button: '下载 macOS 版' },
        windows: {
          name: 'Windows',
          needs: 'Windows 10 或更高版本 · 64 位',
          button: '下载 Windows 版',
        },
        linux: { name: 'Linux', needs: 'Ubuntu、Debian · 64 位', button: '下载 .deb' },
      },
      appImage: '其他发行版：下载 AppImage',
      first: '首次启动需联网下载组件（约 150 MB）。如遇系统安全提示，请参阅安装说明。',
      guide: '安装说明',
      features: [
        ['常驻菜单栏与托盘', '无需打开主窗口，即可查看下一节课、完成待办。'],
        ['离线可用', '完成初次设置后，无网络连接也可使用。'],
        ['连接 AI 工具', '通过 MCP 接入 Claude Code、Cursor 等工具。'],
      ] as Item[],
      web: '需要在手机上查看或订阅日历？',
      webLink: '使用网页版',
    },
  },
  en: {
    title: 'Semestra: your whole semester, handled',
    description:
      'Semestra brings your schedule, tasks, grades and LMS together, with Sem, an AI agent that plans the work and sees it through.',
    nav: {
      product: 'Product',
      open: 'Open source',
      download: 'Download',
      docs: 'Docs',
      login: 'Log in',
      start: 'Get started',
      other: '中文',
    },
    hero: {
      badge: 'An academic agent built for long-horizon work',
      h1: ['Your whole semester.', 'Handled.'],
      lede: 'Schedule, tasks, grades and your LMS, in one place. And Sem, an AI agent that plans the work and sees it through.',
      start: 'Get started for free',
      explore: 'Explore the product',
      small: 'Open source · Self-hostable',
      desktop: 'Get the desktop app',
    },
    logos: 'Works with the tools you already use',
    today: {
      eyebrow: 'Today',
      h2: "Where to be. What's due. At a glance.",
      sub: "Today's classes and tasks, all in one look.",
      bullets: [
        ['A live timeline', "Know what's on now, and what's next."],
        ['Seven days ahead', "See the week's deadlines coming."],
      ] as Item[],
    },
    calendar: {
      eyebrow: 'Calendar',
      h2: 'One calendar. The whole semester.',
      week: [
        'Classes, deadlines and tasks. Together.',
        'Drag to reschedule. Week, month, list or timetable, your call.',
      ] as Item,
      subscribe: [
        'On every calendar you use.',
        'One link syncs with Google Calendar, Apple Calendar and Outlook.',
      ] as Item,
      import: [
        "Import. Don't retype.",
        'Import from your LMS, a calendar file or a syllabus instead of typing it in.',
      ] as Item,
    },
    grades: {
      eyebrow: 'Grades and GPA',
      h2: "Know where you stand. See where you're headed.",
      live: [
        'Always current.',
        'Link assessments to your LMS and grades sync as they come in.',
      ] as Item,
      book: [
        'A gradebook that does the math.',
        'Record by category and weight. Never work out a course grade by hand again.',
      ] as Item,
      forecast: [
        'See it coming.',
        'Project the rest of the term from your grades so far, or try a what-if.',
      ] as Item,
      plan: [
        'Work back from your goal.',
        'Set a target and see what you need on every remaining assessment.',
      ] as Item,
      scales: [
        'Fluent in every scale.',
        'University of Toronto, US 4.0, Australian 7-point and more, or your own.',
      ] as Item,
      prev: 'Previous',
      next: 'Next',
    },
    sem: {
      h2: 'Hand it to Sem. Consider it done.',
      sub: 'Sem knows your courses, grades and schedule. Just ask.',
      memory: ['Gets to know you.', 'Sem remembers your preferences and study habits.'] as Item,
      mcp: [
        'Your AI tools, fluent in your semester.',
        'Connect ChatGPT, Claude, Cursor and more through MCP.',
      ] as Item,
      routines: [
        'Routines that run on their own.',
        'Have Sem work on a schedule or when a course changes. It only pings you when it needs you.',
      ] as Item,
      models: ['Your pick of models.', 'Switch models for any conversation.'] as Item,
      notes: [
        'Skip the explaining.',
        'It reads your schedule, and every deadline.',
        'Nothing changes until you approve it.',
      ],
    },
    tasks: {
      eyebrow: 'Tasks',
      h2: 'Jot it down. Watch it check itself off.',
      bullets: [
        ['Just type', 'Dates, priority and course fill themselves in.'],
        ['Checks itself off', 'Submit on your LMS or get a grade, and the task is done.'],
        [
          'Paste to import',
          'Paste an announcement or an email, and every deadline in it becomes a task.',
        ],
      ] as Item[],
      cta: 'Get started',
    },
    lms: {
      eyebrow: 'Deep LMS integration',
      h2: 'Your LMS. Built right in.',
      sub: 'Link your courses once. Assignments, quizzes, announcements and grades stay in sync. Canvas is supported today.',
      notes: ['Graded on Canvas. Updated here.', 'New assignments, one click into your gradebook.'],
      cards: [
        ['Sem reads it too', 'Ask about a course and Sem looks it up on your LMS.'],
        [
          'Course materials, filed for you',
          'Course files sync into Semestra in their original folders, searchable and readable by Sem.',
        ],
        [
          "Announcements you won't miss",
          'Flag, search and turn them into tasks. Moved deadlines are caught right away.',
        ],
      ] as Item[],
    },
    files: {
      eyebrow: 'Course files',
      h2: 'Every slide. One search away.',
      hit: 'One search',
      sub: "Upload and search every word, even in scans and handwritten notes. The page numbers in Sem's answers take you straight to the source.",
    },
    notify: {
      eyebrow: 'Notifications',
      h2: 'The nudge you need, right on time.',
      bullets: [
        [
          'Class and deadline reminders',
          'As early as you like, plus a summary of your day each morning.',
        ],
        ['LMS updates', 'New grades, changed assignments and announcements, as they happen.'],
      ] as Item[],
    },
    palette: {
      eyebrow: 'Command palette',
      h2: 'Everything. One shortcut away.',
      bullets: [
        ['Global search', 'Press Ctrl K to jump to any page, course or command.'],
        ['Switch courses in a keystroke', 'Ctrl ↑ / ↓ moves between courses and keeps your place.'],
      ] as Item[],
    },
    more: {
      h2: "And there's more.",
      local: [
        'On-device AI',
        'The desktop app and self-hosting support local text recognition and search.',
      ] as Item,
      open: [
        'Open source. Self-hostable.',
        'Deploy to your own server with one Docker command.',
      ] as Item,
      mobile: [
        'Today, in your pocket',
        'Check your day, clear tasks and ask Sem on your phone.',
      ] as Item,
      plugins: ['Your board, your way', 'Arrange cards and add the tools you want.'] as Item,
      data: ['Your data goes where you go', 'Export it all. Restore it anytime.'] as Item,
      reminders: [
        'Apple Reminders',
        'Self-host, and your tasks sync both ways with Reminders on iPhone and Mac.',
      ] as Item,
    },
    close: {
      h2: 'Next semester starts calmer.',
      sub: 'Available on the web and desktop, or self-hosted.',
      desktop: 'Get the desktop app',
    },
    footer: {
      about: 'The semester workspace for university students.',
      product: 'Product',
      today: 'Today',
      calendar: 'Calendar',
      grades: 'Grades and GPA',
      lms: 'LMS integration',
      open: 'Open source',
      selfHost: 'Self-hosting',
      desktop: 'Desktop app',
      docs: 'Docs',
      guide: 'Guides',
      mcp: 'MCP',
      api: 'API',
      plugins: 'Plugin development',
      account: 'Account',
      login: 'Log in',
      signup: 'Sign up',
    },
    download: {
      title: 'Download Semestra for desktop',
      description:
        'Semestra for macOS, Windows and Linux. No account required, and your data is stored on your computer.',
      h1: 'Semestra for desktop',
      sub: 'No account required. Your data is stored on your computer.',
      systems: {
        mac: {
          name: 'macOS',
          needs: 'macOS 14 or later · Apple silicon',
          button: 'Download for macOS',
        },
        windows: {
          name: 'Windows',
          needs: 'Windows 10 or later · 64-bit',
          button: 'Download for Windows',
        },
        linux: { name: 'Linux', needs: 'Ubuntu, Debian · 64-bit', button: 'Download .deb' },
      },
      appImage: 'Other distributions: AppImage',
      first:
        'The first launch downloads about 150 MB of components. If your system shows a security prompt, see the install guide.',
      guide: 'Install guide',
      features: [
        [
          'Menu bar and tray',
          'Check your next class and complete tasks without opening the main window.',
        ],
        [
          'Available offline',
          'After initial setup, no network connection is needed to use the app.',
        ],
        ['Connect AI tools', 'Use Claude Code, Cursor and other clients through MCP.'],
      ] as Item[],
      web: 'Need phone access or calendar subscriptions?',
      webLink: 'Use it on the web',
    },
  },
} satisfies Record<Lang, unknown>

/** The site's base path, without a trailing slash (`/landing`). */
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '')
export const home = (lang: Lang) => (lang === 'en' ? `${BASE}/` : `${BASE}/zh/`)
/** A file in `public/`, e.g. `asset('/parts/gpa-light-en.webp')`. */
export const asset = (path: string) => `${BASE}${path}`
/** A page of the docs site in the visitor's language, e.g. `docs('en', 'mcp')`. */
export const docs = (lang: Lang, section = '') =>
  `${DOCS_URL}/${lang === 'en' ? 'en' : 'zh'}${section ? `/${section}` : ''}`
export const download = (lang: Lang) => `${home(lang)}download/`
/** An installer of the latest release; the names are electron-builder's (`apps/desktop`). */
export const installer = (file: string) => `${GITHUB_URL}/releases/latest/download/${file}`
export const langName: Record<Lang, string> = { en: 'English', 'zh-CN': '简体中文' }
export const shotLang = (lang: Lang) => (lang === 'en' ? 'en' : 'zh')
