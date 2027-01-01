# M03 成绩与 GPA（Gradebook）

> 依赖：M00、M02、M11、M10（Card 布局，可在 M10 前先用 M00 最小宿主）。被依赖：M04（考核 due 进日历）、M05（考核生成待办）、M08/M09（导入考核与成绩构成）、M12。
> 新版中成绩是**核心模块**（`kind: 'core'`），不再是插件。所有计算只在后端实现。

## 1. 目标与功能对齐
旧版功能（全部保留）：
- 课程成绩簿：考核分类（内置 Quiz/Exam/Assignment/Project/Lab/Presentation/Participation，可自定义名称和颜色、可归档）、考核项（标题、分类、截止日期、权重、百分比得分或"得分/满分"输入）、排序偏好。
- 权重合计必须正好 100% 才进行课程计算，否则提示差额。
- 当前成绩、GPA；**最终成绩**（成绩单出来后填写，优先于计算值；不需要任何考核，只知道最终成绩的课程直接填它）。
- 目标 GPA → 剩余考核所需平均分（最低需求）。
- 预测方式：`auto`（按分类历史均值预测剩余考核）与 `simple_minimum_needed`。
- 计划模式（What If）：给未出分的考核填假设分数，实时看结果；"自动填充建议分数"（按分类均值收缩到总体均值，K=3），目标用课程保存的目标绩点。
- 学期成绩视图：按学分加权的学期 GPA 与平均分；对未出分课程做 What If。
- 从 LMS 一次性导入作业为考核行（不做持续同步）。
- 考核截止日期出现在日历中。
- GPA 换算表（百分比区间 → 绩点），Program 级默认分类模板与默认预测方式。
- Program 概览 KPI 与按学期的 GPA/学分图表；全部课程表格的成绩/GPA 列和筛选；`hide_grades`（隐藏成绩：GPA 与百分制汇总）。
- 成绩簿小部件（学期/课程的学分、GPA、GPA 百分比）。

新版变化：
- 没有成绩簿的课程也能直接填写最终成绩（旧版 `course.grade_percentage`）；有成绩簿时最终成绩来自成绩簿或覆盖值。
- 年课只有一个最终成绩，GPA 只计一次，默认计入课程的**结束学期**（Program 设置可改为"按学期平分学分"）。
- 支持 Pass/Fail 课程（不计入 GPA，但计入已获学分）。
- 字母等级可选：换算表每档可带字母（A+、A…），用于显示。

## 2. 领域模型
```
grading_scales                       # 每个 Program 一张换算表
  id, user_id, program_id (unique),
  bands JSON [{min: 85, max: 100, points: 4.0, letter?: "A"}],  # 区间闭合 [min, max]，按 min 降序
  max_points (float, 默认 4.0),
  year_course_attribution ('end_term' | 'split_evenly', 默认 'end_term'),
  default_forecast_model ('auto' | 'simple_minimum_needed'),
  default_categories JSON [{key, name, color}],
  hide_grades (bool, 默认 false),
  updated_at

grading_course_results               # 每门课一行（创建课程时懒创建）
  course_id (PK), user_id,
  basis ('percentage' | 'pass_fail', 默认 'percentage'),
  final_override_percentage? (float, 最终成绩；界面叫“最终成绩”),
  pass_fail_result? ('pass' | 'fail', Pass/Fail 课程的最终结果),
  pass_threshold? (float, Pass/Fail 课程的及格线；空 = 换算表开始给绩点的那一档的下限，没有则 50),
  target_points? (float, 目标绩点, 默认 = scale.max_points),
  forecast_model ('auto' | 'simple_minimum_needed'),
  updated_at

grading_categories
  id, user_id, course_id, key, name, color (token 名或 hex), position, archived (bool)
  UNIQUE(course_id, key)

grading_assessments
  id, user_id, course_id, category_id? (ON DELETE SET NULL),
  title, due_date? (date), due_time? (time)   # Program 时区的日期与可选时刻，和待办同一种存法；没有时刻表示当天结束
  weight (float, 百分比 0-100),
  score_percentage? (float 0-100+，允许加分超过 100),
  points_earned?, points_possible?,     # 二者都有时 score_percentage 由服务端计算并存储（输入派生，不是汇总派生）
  dropped (bool, 默认 false，用于"最低分不计"手动标记), note?,
  source_kind? ('lms' | 'syllabus' | 'manual'), source_ref?,  UNIQUE(course_id, source_kind, source_ref)
  position, created_at, updated_at
```
内置分类：Quiz(blue)、Exam(amber)、Assignment(emerald)、Project(violet)、Lab(cyan)、Presentation(rose)、Participation(slate)。新课程按 `scale.default_categories` 初始化；Program 创建时 `default_categories` = 内置列表。

预设换算表（Program 创建时可选，M02 onboarding 扩展点 `academics.programSetupFields`）：
- `uoft_4_0`（旧版默认表：90-100→4.0、85-89→4.0、80-84→3.7、77-79→3.3、73-76→3.0、70-72→2.7、67-69→2.3、63-66→2.0、60-62→1.7、57-59→1.3、53-56→1.0、50-52→0.7、0-49→0.0，带字母 A+ A A- B+ B B- C+ C C- D+ D D- F）
- `us_4_0`（A 93+ 4.0、A- 90 3.7、B+ 87 3.3…）
- `us_4_33`（满分 4.33：A+ 97+ 4.33、A 93 4.0、A- 90 3.67、B+ 87 3.33、B 83 3.0 … D- 60 0.67、F 0）
- `standard_4_0`（A–F 每 10 分一档：90 A 4、80 B 3、70 C 2、60 D 1、F 0）
- `cn_100`（百分制直接显示，绩点 = 常见 4.0 映射：90-100→4.0、85-89→3.7、82-84→3.3、78-81→3.0、75-77→2.7、72-74→2.3、68-71→2.0、64-67→1.5、60-63→1.0、0-59→0）
- `au_7`（满分 7：85 HD 7、75 D 6、65 C 5、50 P 4、F 0）
- `kr_4_5`（满分 4.5：95 A+ 4.5、90 A0 4.0、85 B+ 3.5、80 B0 3.0、75 C+ 2.5、70 C0 2.0、65 D+ 1.5、60 D0 1.0、F 0；平时成绩单上的字母是 A0/B0/C0/D0）
- `custom`（一个 0–100 的单区间，由用户拆分）

## 3. 计算规则（`grading/engine.py`，纯函数，100% 单元测试覆盖）
记号：考核 i 的权重 wᵢ、得分 sᵢ（未出分为空），`dropped` 的考核不参与任何计算。
1. **权重完整性**：Σwᵢ（未 dropped）必须在 100 ± 0.01 之内，否则课程计算结果全部为空，并返回 `weight_total` 与 `weight_gap`。
2. **当前得分贡献** C = Σ(wᵢ·sᵢ)/100（已出分项）；已出分权重 W_g = Σwᵢ（已出分）。
3. **当前百分比**（"目前为止的表现"）P_now = C / W_g × 100（W_g=0 时为空）。另提供"已锁定贡献"C 本身（即剩余全拿 0 分时的最终成绩）。
4. **最终百分比**：有 `final_override_percentage` → 使用它；否则无剩余考核 → C；否则为空（未完结）。
5. **预测**：
   - `auto`：剩余考核 j 的预测分 = 所在分类已出分项的加权均值向整门课加权均值收缩 `(n·mean_cat + K·mean_all)/(n+K)`，K=3（与建议分数共用 `_expected_score`），这样分类里只有一两个分数时不会被它们完全左右；分类还没有出分时（n=0）就是整门课的加权均值，并把该分类列进 `missing_history_categories`。只要有一项出分就有预测：预测最终 = C + Σ(wⱼ·predⱼ)/100；一项都没出分时没有预测。
   - `simple_minimum_needed`：不预测，只给最低需求。
6. **最低需求平均分** R = (T − C) / W_r × 100，T 为目标绩点对应的最低百分比（换算表中 points ≥ target 的最低 min），W_r 为剩余权重；R ≤ 0 返回 0；W_r = 0 时若 C ≥ T 返回 0 否则不可达（`reachable=false`）；R > 100 返回值并标记 `reachable=false`。
7. **建议分数（What If 自动填充）**：对每个剩余考核，基准 = 收缩均值 `(n·mean_cat + K·mean_all)/(n+K)`，K=3；然后整体平移使最终成绩恰好达到目标 T（不足时向上取整到 0.5，最高 100）。
8. **百分比 → 绩点**：找到包含该百分比的区间（区间按 [min, max]，相邻整数区间视为连续：实现为"取 min ≤ p 的最高档"）。Program 设置 `round_before_lookup`（默认开，已有 Program 也是开）先把百分比按界面显示的方式取到 1 位小数，再四舍五入到整数（都是 .5 进位）后查表，所以 84.46（显示 84.5%）→ 85 → A、84.44 → 84；不先取 1 位小数的话 84.46 会显示 84.5% 却得 A-。关掉时按原值查，84.96 仍是 80–84 档。目标所需的最低百分比（第 6 条）与学期 What If 的所需平均分也按同样规则换算（开启时某档的门槛是 `min − 0.55`）。显示的百分比本身不取整。
9. **课程有效成绩**（供学期/Program 汇总）：
   - `pass_fail`：不计入 GPA；有最终结果时取它，否则成绩册的最终百分比（第 4 条）与及格线比较（按第 8 条的取整规则），还没有最终百分比时为"进行中"；`pass` 计入已获学分。它的目标就是及格线（所需平均分、可达性照第 6 条算；成绩册、模拟与建议分数都按它，不接受别的目标），不显示绩点与字母。
   - 其余课程：最终百分比（第 4 条）；未完结时为"进行中"，汇总时可选择包含进行中课程的当前百分比（`include_in_progress` 参数；学期汇总与学期 What If 不传时按 Program 设置 `grading.count_in_progress`，默认不包含；Program 汇总与课程列表不传时不包含）。
10. **学期 GPA** = Σ(绩点ᵢ × 学分ᵢ)/Σ学分ᵢ，仅计入 `include_in_gpa=true`、学分>0、有有效成绩的课程；平均百分比同理加权。年课：`end_term` 规则下只计入结束学期；`split_evenly` 规则下学分按关联学期数平分计入每个学期。
11. **累计 GPA（Program）**：所有课程按第 10 条规则合计，每门课只计一次。已获学分 = 有效成绩对应绩点 > 0 或 pass 的课程学分合计；与 `credit_requirement` 比较得出进度。
12. **学期 What If**：给未出最终成绩的课程填假设百分比，返回预测学期 GPA、平均分；可设学期目标 GPA，返回是否可达与差额。

所有结果数值保留 3 位小数，显示层再格式化。

## 4. Capabilities
| name | effect | http | 说明 |
|---|---|---|---|
| `grading.scale.get` | read | GET /programs/{program_id}/grading-scale | |
| `grading.scale.update` | write | PUT /programs/{program_id}/grading-scale | 校验区间不重叠、覆盖 0-100、points ≤ max_points、分数越高绩点不会更低 |
| `grading.scale.list_presets` | read | GET /grading/scale-presets | |
| `grading.gradebook.get` | read | GET /courses/{course_id}/gradebook | 分类、考核、course_result、**计算摘要**（第 3 节全部指标） |
| `grading.course_result.update` | write | PATCH /courses/{course_id}/grade | basis、override（最终成绩）、pass_fail_result、pass_threshold、target、forecast_model |
| `grading.category.create/update/delete/reorder` | write | /courses/{course_id}/grading-categories... | 删除分类时其考核变为未分类 |
| `grading.assessment.list` | read | GET /courses/{course_id}/assessments | 支持 `fields`、`status=graded|pending` |
| `grading.assessment.create` | write | POST /courses/{course_id}/assessments | |
| `grading.assessment.create_many` | write | POST /courses/{course_id}/assessments:batch | 导入用，按 `source_kind+source_ref` 去重（已存在则跳过并在结果中列出） |
| `grading.assessment.update` | write | PATCH /assessments/{assessment_id} | 记录分数主要用这个 |
| `grading.assessment.delete` | destructive | DELETE /assessments/{assessment_id} | 只给界面（Sem/MCP 用 `delete_many`） |
| `grading.assessment.update_many` | write | POST /courses/{course_id}/assessments:update | 同一门课的多项考核设相同的分类/权重/dropped，或 `total_weight` 平分（精确到 0.01，总和不变，`engine.split_weight`）；全部成功或全部不改 |
| `grading.assessment.delete_many` | destructive | POST /courses/{course_id}/assessments:delete | 同一门课的一项或多项考核，全部删除或全部不删 |
| `grading.assessment.find` | read | （agent/mcp） | 按课程 + 标题模糊查找（"Lab 3"、"期中"），跨课程查找时按 scope 优先 |
| `grading.simulate.course` | read | POST /courses/{course_id}/gradebook:simulate | 输入 what-if 分数表与目标，返回摘要；计划模式每次改动调用（前端 200ms 防抖） |
| `grading.score.suggest` | read | POST /courses/{course_id}/gradebook:suggest | 第 3 节第 7 条 |
| `grading.summary.term` | read | GET /terms/{term_id}/grade-summary | 学期 GPA、平均分、学分、每门课有效成绩与绩点 |
| `grading.simulate.term` | read | POST /terms/{term_id}/grade-summary:simulate | 学期 What If |
| `grading.summary.program` | read | GET /programs/{program_id}/grade-summary | 累计 GPA、已获学分、进度、按学期序列（图表用） |
| `grading.course_summary.list` | read | GET /programs/{program_id}/course-grades | 每门课的有效成绩、绩点、字母、状态（全部课程表格用） |

事件：`grading.assessment.created|updated|deleted`（payload 含 course_id、due_at 变化标记，M04/M05 订阅）、`grading.course_result.updated`、`grading.scale.updated`。
订阅：`academics.course.created`（事务内）→ 创建 course_result 与默认分类；`academics.course.deleting` → 删除本模块数据；`academics.program.created`（事务内）→ 按选择的预设创建 scale（默认 `uoft_4_0`）。这些行与 Program/课程在同一事务写入，写不成则创建失败；读取（换算表、成绩册）只读，不再补建（迁移 0115 给历史上漏建的数据补齐，旧备份恢复时同样补齐）。
前端失效：`grading.*` → `gradingGradebook*`、`gradingSummary*`、`gradingCourseSummaryList*`。

## 5. 前端
### 5.1 课程 Page `grades`（课程作用域）
- 考核表在得分列后、行菜单前显示扩展点 `grading.assessmentColumns`（`AssessmentColumn`：`id`、`header`、`Cell({assessment, programId})`，单元格自己加载数据，同一查询各行共用一个请求）贡献的列。M05 贡献“待办”列：考核的待办用与待办页相同的圆形勾选直接完成，没有截止日期（没有待办）时显示“—”。列可写 `query`（决定列是否出现的数据，进入成绩页时随成绩册预取，表格只读一次）和 `shownFor(assessments, data)`，只在它返回 true 的课程里出现；行菜单扩展点 `grading.assessmentActions` 的 `Dialog` 可省略（只是一个菜单项的操作不需要）。M09 贡献“提交状态”列（只在有考核对应平台作业时出现，见 M09 §4.5；2026-11-26 起与 Canvas 页签的作业列表对齐，M16 §4）：每个对应平台作业的考核先有一个图标按钮，平时是灰色的作业类型图标（作业 / 测验 / 讨论），即“查看作业”（打开 M09 的作业详情，M09 §7.3），老师留了评语或评分细则得分时换成强调色的“查看反馈”（打开详情的“提交与反馈”页签）；入口不放进行菜单（2026-11-20 owner 决定）。按钮后是与 Canvas 页签同一个组件（`lms/components/AssignmentStatus.tsx` 的 `SubmissionStatus`）给出的提交状态徽标、迟交/缺交标记和截止提示，作业被锁定时再加一把锁（悬停显示原因）。列还可以写 `progress(assessment, data)`：返回这一行在筛选里属于哪一类（`todo`/`awaiting`/`graded`，`null` 表示不属于任何一类，`undefined` 表示不知道），见下面的筛选。M09 的行菜单项“在 Canvas 中打开”（`lms.open`）对跟随平台作业的考核打开平台上的作业页。标题列吃掉剩余宽度并截断，但至少 10rem；课程成绩页在内容区宽到 `--container-page-gradebook`（76rem，约 1536 宽的窗口带侧边栏）时才把摘要放到表格右侧，更窄时摘要在表格上方，所以表格与摘要并排时不横向滚动、名称也不会被挤没（2026-11-20：原来 `@page-lg` 就并排，1280 宽时标题列只剩 0 宽）。
- 摘要：最终/当前百分比与 GPA（字母）、权重合计（不为 100 时计算指标显示"—"、规划不可用，不再单独显示警告条）、目标绩点与所需平均分、预测值（auto 模式）、"填写最终成绩"（覆盖值，可清除）。布局见实现说明（成绩构成卡 + 预测卡）。
- 考核表格（TanStack Table）：分类徽章、标题、截止（紧凑日期，如“Nov 20, 11:59 PM”，非当年才带年份，有时刻才显示时刻）、权重、得分（单元格内联编辑；输入 `18/20` 自动识别为分数制）、操作菜单。支持按截止/分类/权重/标题排序（偏好存 `useUiPref('grading.sort')`），按分类分组折叠。
- 添加考核：对话框；"添加"菜单下方的"从已有资料添加"分组（`components/ImportSourceItems.tsx`，每项带一行说明）列出扩展点 **`grading.assessmentImportSources`**（M09 贡献 LMS 作业，M08 贡献 syllabus 成绩构成）。
- **计划模式**开关：未出分的考核得分列变为假设输入（虚线框，占位显示预测分），预测卡变成"规划成绩"；"自动填充至目标"调用 `grading.score.suggest`；假设分数存 `useUiPref('grading.whatif.<courseId>')`。
- 课程设置分区（course 级）："成绩"：计分方式（百分比/Pass-Fail）、是否使用成绩簿（关闭则只填最终成绩）、预测方式、分类管理（增删改名、颜色、归档、排序）。

### 5.2 学期 Page `grades`（学期作用域）
- 表格：每门课 code/title、学分、计入 GPA、状态（进行中/已完成/Pass）、百分比、绩点/字母；点击课程跳到该课程 `grades` Page。
- 汇总：学期 GPA、平均分、计入学分、排除课程数（只算已完成但不计入 GPA 的课程；进行中的课程单独给 `in_progress_count`，显示在"排除"的提示里）。
- 学期 What If：对进行中课程填假设百分比，可设学期目标 GPA（不进规划也能设），显示是否可达与差额。

### 5.3 Cards
- `grading.courseSummary`（course，s/m）：当前/最终成绩、GPA（不计入时写“不计入”，Pass/Fail 显示及格线）、所需平均分（课程结束后不显示）；截止日期交给 `grading.upcoming`。
- `grading.termSummary`（term，s/m）：学期 GPA、学分、课程数。
- `grading.programKpis`（program，xl）：左边累计 GPA（主数字）、平均分、已获学分/要求学分进度条、已计分课程数；右边按学期（新的在上）的 GPA 条，点一行进入该学期。按卡片宽度（容器查询）而不是窗口宽度排版。
- `grading.programCharts`（program，l/xl）：按学期的 GPA 折线（含累计 GPA 线，虚线；没有成绩的学期不画点，线也不延伸过去）与带标题的学分柱状图，两图的 Y 轴占位相同，柱子对齐上方的点。图表配色使用 `--chart-*` token，提示框带颜色标记。
- `grading.upcoming`（term/course，m/l）：即将截止的考核列表，一次请求 `grading.assessment.upcoming`。
- `hide_grades=true`（界面叫“隐藏成绩”）时所有显示 GPA 和课程/学期/Program 汇总百分比（平均、预测、所需平均、分类平均）的位置改为显示"•••"，悬停（或键盘聚焦、触屏轻点）时显示；字母等级也一起隐藏（字母会泄露 GPA）。Pass/Fail 课程的结果（通过/未通过、预计通过/低于及格线，以及学期表格的状态徽章与构成图提示里的结果）也是成绩，一样遮住，未通过的红色也随之去掉；“待定”不是成绩，照常显示。逐条考核的得分（可编辑单元格）不隐藏。

### 5.4 扩展贡献
- `academics.courseColumns`：成绩（百分比/字母）、GPA（`showInTermCard=true`），以及筛选器 GPA=满分、≥满分的 87.5%（4.0 制的 3.5）、≥满分的 75%（3.0）（阈值随 `max_points` 缩放）。
- `academics.programSetupFields`：GPA 换算预设选择。
- M04 日历源：考核截止事件（见 M04 的 `CalendarSourceContribution`），颜色取课程颜色，点击打开课程 `grades` Page 并高亮该行。
- Program 设置分区（program 级）："成绩"：换算表（只读：一条按绩点深浅着色的区间条 + 只读表格；预设用下拉切换并确认；“编辑换算表”打开对话框逐行编辑区间、绩点与字母，“保存”一次写入，删除尚未保存的行不确认；2026-12-07 起，之前是页面里直接编辑并单独“保存换算表”）、计算规则（年课计入规则、先取整再定等级、计入未结课，原来单独的“学期成绩”分区并入这里）、默认分类模板、默认预测模型、隐藏 GPA。

## 6. Agent 集成
- 全部 capability 暴露；读操作返回值必须精简（摘要字段可选）。
- Skills：
  - `record-grades.md`：用户说"我期中考了 82"时的流程：`academics.course.find` → `grading.assessment.find` → 找不到时询问是否新建 → `grading.assessment.update`。说明分数制输入（"18/20"）的处理。
  - `grade-planning.md`：回答"我期末要考多少才能拿 A"：`grading.gradebook.get` 读最低需求；需要假设时用 `grading.simulate.course`；**不要**为了模拟去修改真实分数。
  - `setup-gradebook.md`：根据 syllabus 的成绩构成建分类和考核（与 M08 的抽取结果配合），检查权重合计 100。

## 7. 错误码
`grading.scale_invalid`（params: reason）、`grading.weights_not_100`（仅在需要完整权重的 simulate/suggest 中作为错误返回；gradebook.get 中以字段表示）、`grading.points_invalid`（满分 ≤ 0 或得分为负）、`grading.category_key_conflict`。

## 8. 测试
- 引擎：每条规则的单元测试 + hypothesis 性质测试（权重 100 时最终成绩 ∈ [0, max]、override 优先、dropped 不影响、split_evenly 下每门课总学分不变）。
- 换算表：边界值（84.6、85、89.99、100、0）、字母映射、区间校验错误。
- 年课在两种规则下的学期 GPA 与累计 GPA（只计一次）。
- 导入去重：重复导入同一 LMS 作业不产生重复行。
- 前端：计划模式输入后摘要更新、权重不足警告、`18/20` 解析、hide_grades 悬停显示。

## 9. 验收
- 用户能在 1 分钟内为一门课建好成绩构成并录入分数，看到当前成绩与达标所需分数。
- 学期页与 Program 概览的 GPA 与手工计算一致（附测试数据集 `tests/fixtures/grading_cases.json`）。


## 实现说明（M03 落地时补充）
以下是实现时做出的取舍与对上文的细化，以代码为准。

**后端**（`apps/api/src/semestra/modules/grading/`）
- 计算全部在 `engine.py`（纯函数 + dataclass，结果四舍五入到 3 位小数）：换算表校验与查表、`compute_course`（第 3 节规则 1–6）、`suggest_scores`（整体平移二分 + 向上取 0.5 + K=3 收缩）、年课学分归属、学期/Program 汇总与序列、学期 What If。`service/` 只负责读库、组装与事件，按对象分文件（`scales`、`courses`、`categories`、`assessments`、`gradebook`、`summaries`，共用部分在 `common`）。
- 表 `grading_scales`（每个 Program 一行）、`grading_course_results`（主键 `course_id`）、`grading_categories`、`grading_assessments`；跨模块的 id 都是普通字符串，不建外键，清理靠订阅 `academics.course.deleting` / `academics.program.deleting`（同事务）。分类删除时考核的 `category_id` 置空。
- 预设 `uoft_4_0`、`us_4_0`、`us_4_33`、`standard_4_0`、`cn_100`、`au_7`、`kr_4_5`、`custom`，每个预设有自己的满分（`max_points`，如 4.33、7、4.5，其余 4.0）；预设只在创建时把区间复制进 `grading_scales.bands`，不记预设 id；`custom` 起点只有一个 0–100 的单区间，由用户自己拆分。预设与默认分类模板的文本都在 `presets.py`，分类颜色是调色板格 `subject-<n>` 或 `#rrggbb`，用 M00 §4.6 的 `ColorPickerButton` 选（2026-11-29 起；此前存的是名称 blue、amber、emerald、violet、cyan、rose、slate，接口仍接受，前端映射到对应的格）。
- 考核的截止存 Program 时区的日期 + 可选时刻（`due_date`/`due_time`，2026-12-03 起，迁移 0095；此前存 UTC 时刻 + `due_has_time`，“只有日期”伪造成当天 23:59）。改 Program 时区后截止仍是同一天同一时刻，考核的待办直接拷贝这两个值，不再换算（owner 2026-12-03 选 T）。输入只有 `due_date` + 可选 `due_time`，和待办一样（2026-12-04 owner 决定去掉 `due_at` 输入：输出的 `due_at` 是派生值，Sem/MCP“读出来再写回”会把只有日期的截止变成 23:59，且它会静默压过 `due_date`）；成绩模块的输入模型都拒收不认识的字段（`extra="forbid"`，回 422 `common.validation` 并指出字段，capability 的 HTTP body 跟随输入模型的设置），所以还在传 `due_at` 或 #538 去掉的字段的客户端会得到明确的错误，而不是值被静默丢掉；输出的 `due_at` 是派生值（按 Program 当前时区算出的时刻，没有时刻按 23:59），用于排序与和当前时间比较，不入库。`grading.assessment.find` 的候选同样给出 `due_date`/`due_time`，界面按它们显示截止日（`display.dueText`），不按浏览器时区换算 `due_at`。事件的 `changed` 用 `due_date`/`due_time`。迁移与旧备份（`register_reshape("0095", "grading")`）按 Program 当前时区换算；只有日期、且有待办的考核取待办的日期（owner 2026-12-04 决定）：改过时区的 Program 里，待办存的是建立时的那天，即用户此前看到的那天，按当前时区读会差一天。
- 分数输入：`points_earned` + `points_possible` 优先并换算出百分比；只给 `score_percentage` 会清除分数制；`points_earned: null` 清除分数。`score_percentage` 与 `points_*` 同时给，或给纯百分比分数只改 `points_possible`，返回 `grading.points_invalid`（reason `conflicting_score`）。`status` 由服务端算出（`graded` / `pending`）。过了截止还没出分仍是 `pending`（等待出分，不是逾期；owner 2026-11-07），错过截止由考核的待办表示（M05）；“即将截止”卡片（`grading.assessment.upcoming`）只列截止还没到的。
- 事件：除第 4 节列出的三类外，删除考核前在事务内发 `grading.assessment.deleting`；`created|updated` 的 payload 带 `changed`（变化的字段名），`deleted` 的 `changed` 为空。考核事件一律带 `assessment_ids`（同一门课），批量创建、批量修改（`update_many`）、批量删除（`delete_many`）各只发一个事件（`deleting` 与 `deleted` 也一样），订阅方按列表处理；批量修改与删除一次读出全部行、在内存里改完后一次写入。分类的增删改发 `grading.course_result.updated`。`calendar.changed` 只在显示在日历上的字段（标题、截止、分数、dropped、备注）变化时发。
- `grading.assessment.upcoming`（GET `/programs/{program_id}/upcoming-assessments`，可选 `term_id` / `course_id`，`limit` ≤ 50）：未出分、未 dropped、有截止的考核，按截止排序，给 upcoming 卡片与 agent。
- 别的模块读考核的分数与权重走 `grading.service.assessment_snapshots(ids)`（M09 的更新审阅用），不直接查 `grading_assessments`。
- `GradebookSummary.categories`：每个分类（`category_id` 为空的是未分类）的权重、已出分权重、平均分、贡献，由 engine 计算；成绩构成卡与分组标题行直接用它，前端不再自己算。
- 考核的截止日期在日历里只经它的待办显示（M05：每个有截止日期的考核恰好有一个任务，`tasks_items.assessment_id`），本模块不注册日历源。课程的 `grades` Page 接受 `?assessment=<id>`：该行滚动到可见处并短暂高亮，随后参数从地址栏移除（日历里点开考核的待办“打开来源”就到这里）。
- 最终成绩（`final_override_percentage`）即使权重不足 100、没有任何考核也生效（用户已经知道最终成绩）；此时不给 `required_average` 与 `reachable`。`include_in_gpa=false` 的课程不进 GPA，但已完成的学分仍计入"已获学分"。
- 错误码 `grading.scale_invalid` 的 `reason` 为 `empty`、`range_invalid`、`overlap`、`not_monotonic`、`not_from_zero`、`not_to_hundred`、`points_out_of_range`、`max_points_invalid`、`category_key_duplicate`；`grading.points_invalid` 的 `reason` 为 `points_possible_missing`、`above_scale_maximum`、`conflicting_score`。前端对每个码只给一条文案，不按 reason 细分。

**前端**（`apps/web/src/modules/grading/`）
- 页面 `grades`（manifest 的 `component` 按作用域给出 `pages/CourseGradesPage.tsx` 与 `pages/TermGradesPage.tsx`，两边分块，学期页不下载成绩册）；卡片 `grading.courseSummary`、`termSummary`、`programKpis`、`programCharts`（shadcn Chart（Recharts）折线 + 柱状，颜色用 `--chart-*`，每张图带读屏用的逐学期数值）、`upcoming`；设置分区 `program-grading`（换算表编辑器、预设重置、年课规则、默认预测模型、隐藏 GPA、默认分类）与 `course-grading`（计分方式、计入 GPA 或及格线、预测模型、分类管理）。
- 考核表与学期课程表都用 TanStack Table v9。**列定义必须放在组件外**（单元格里是会输入的 `InlineInput`，列在渲染时重新创建会让单元格每次渲染都被重新挂载、丢掉正在输入的内容），单元格需要的回调通过 context 传入。
- 分数单元格输入 `82` / `82%` 为百分比，`18/20` 为分数制（`score.ts` 的 `parseScore`），空为清除，无法识别时标红不发送。
- 计划模式：假设分数存 `useUiPref('grading.whatif', …, { scope: courseId })`（学期是 `grading.term.whatif`，按学期；两页共用 `use-what-if.ts` 的 `useWhatIf`：开关、设/清假设、清空后 toast 撤销，旧值缺的字段取默认值），只保留仍未出分的考核；200ms 防抖调用 `grading.simulate.course`，结果只显示不保存；目标就是课程保存的目标绩点（`target: null`）；"自动填充"调用 `grading.score.suggest` 并把结果写进假设分数。权重不足 100 时计划模式不可用（服务端也会拒绝）。学期 What If 同理（`grading.term.whatif`，按学期保存）。
- 课程成绩页布局（2026-11-07 第六轮重新设计）：表格上方一行工具栏，左边是状态筛选（全部 / 待完成 / 待出分 / 已出分，分段控件，与 Canvas 页签相同的四项；2026-11-26 起，原来是全部/已出分/未出分）和按标题搜索。已出分 = 成绩册里有分数，只此一种；其余按扩展列的 `progress` 判断（M09：未提交、缺交、线下且未到截止为待完成，已提交、线下且已过截止为待出分，平台已评分但分数还没进成绩册（关了跟随成绩、或冲突待回答）也算待出分，免交不属于任何一类，只在“全部”里；同步还没读到提交时返回“不知道”）；扩展列不知道的考核按截止日期：没有截止或还没到为待完成，已过截止为待出分。规划模式不显示筛选与搜索，也不套用它们（所有考核都在，退出后恢复）。得分列可排序（按百分比，和其他数字列一样先从高到低），右边是「规划」（secondary）、「添加」（主按钮）和 ⋯ 菜单（「按分类分组」勾选项、填写/清除最终成绩（Pass/Fail 课程是最终结果））；表格本身只有表头（TanStack 默认样式，可排序列显示排序图标），筛选无结果时显示 `SearchX` 空状态与「清除筛选」。不再有行内快速添加。右边一列是"成绩构成"卡（环形图按分类权重分段，只显示真实成绩）和"预测"卡（`ForecastCard`：预测/最终百分比与 GPA，下面是每个剩余考核预测分的横向条形图（2026-11-08 起每行是“名称 … 分数”一行加下方的细条，名称单行截断、不再放在 Y 轴上，条有 0–100% 底轨），颜色为分类色，提示里说明来源（分类均值或课程均值），每条上的刻度是目标所需平均分，图下一行图例；卡片底部是目标：shadcn `Select` 选换算表中的某一档（同绩点只保留一档，显示"3.7 · A- (≥ 80%)"），保存为课程目标，下面一行是所需平均分。`hide_grades` 时标题旁的遮罩前加小号“GPA”标签，目标改名“目标成绩”、选项只显示百分比门槛）。
- 计划模式原地切换：工具栏整行换成"规划中"+ 说明 +「清空假设」（可撤销的 toast）+「退出规划」（都是 destructive）；撤销清空只恢复假设分数；规划时预测卡变成"规划成绩"（假设的条实心、预测的条半透明），目标下面多一个「自动填充至目标」；成绩构成卡不变。
- 学期成绩页与课程成绩页同一套布局：工具栏是筛选（全部/进行中/已结课）+ 搜索（代码、名称、别名）+「规划」；右边是"成绩构成"卡和学期目标卡（`TermTargetCard`：目标学期 GPA 输入框（不保存），未结课课程当前平均分或假设分的条形图，以及已达标 / 差多少 / 不可达和其余课程所需平均分；规划时标题变成"规划 GPA"）。未结课课程是否按当前平均分计入学期 GPA 是 Program 级设置（命名空间 `grading`，字段 `count_in_progress`，默认关，设置分区"成绩 → 学期成绩"），不再是页面上的开关；后端在学期汇总与学期 What If 不传 `include_in_progress` 时读取它，所以看板卡片和 Sem/MCP 得到同样的结果，设置变化时（`settings.values.updated`，namespace `grading`）前端刷新学期汇总。规划模式列出全部课程，不套用进入前的筛选与搜索。表格行高固定，进出规划不跳动。两页的模拟都是按防抖后的参数做 key 的查询（`use-plan.ts`），下一次结果回来前保留上一次的结果，规划数字不会在每次输入后闪成"—"；进入规划时立即模拟一次。
- `hide_grades`：页面或卡片用 `<HideGrades hidden>` 提供一次（`components/GradeValue.tsx`），GPA 通过 `GpaValue`、汇总百分比通过 `PercentValue`、句子里的数字用 `Concealed` 包起来、预测类图表用 `ConcealedChart`（图表始终渲染，隐藏时 `invisible` + `aria-hidden` 并盖上一层虚线占位，悬停或聚焦时撤掉：占位天然与内容等高，卡片高度不变，图表也不用每次悬停重新挂载），下面各处用 `useHideGrades()`；隐藏时显示“•••”，悬停/聚焦才显示（不做点击揭示）；字母等级作为 `GpaValue` 的 `letter` 一起遮住，只显示字母的地方（课程列、预测）在开启时不显示字母。
- 计划模式中间的规划值只取模拟结果的最终成绩或预测；两者都没有时显示"—"和"还有 N 项没有假设分数"，不拿已出分部分的平均冒充规划成绩。
- 所有数字输入（权重、目标、最终成绩、及格线、学期目标 GPA）用 `score.ts` 的 `parseDecimal`：只接受数字、小数点或逗号和可选的 `%`。
- 内置分类名（Quiz、Exam…）没改过名时按界面语言显示；改过名就显示用户的名字。
- 新增扩展点 **`grading.assessmentImportSources`**（`types.ts`）：`{ id, title, Title?, query?, icon, description?, launch({programId, courseId}) → AssessmentDraft[] }`，成绩页"添加"菜单的"从已有资料添加"分组列出所有贡献，选择后调用 `create_many`（按 `source_kind` + `source_ref` 去重）。目前没有贡献者，菜单不显示；M09、M08 落地时贡献。
- 对 M02 契约的补充：`academics.courseColumns` 的 `CourseColumn` 多了可选的 `query(programId)`，列需要别的模块的数据时（成绩、GPA）由全部课程表与学期课程卡片统一用 `useQueries` 加载，结果作为第二个参数 `data` 传给 `cell`、`sortValue` 和筛选器的 `test`。GPA 筛选器（满分、≥3.5、≥3.0）的阈值按 `max_points / 4` 缩放，所以标签写成与满分无关的比例：「≥ 满分的 87.5%」「≥ 满分的 75%」。
- UI 全部直接用 `@/ui/*` 的 shadcn 官方组件（`Field`、`Item`、`ToggleGroup`、`Progress`、`Table` 等），不再有手写副本；设置分区里的 `SettingRow`（`grading/settings/rows.tsx`）只是 `Item` 的模块内组合。
- 前端测试：`score.test.ts`（输入解析）、`sort.test.ts`、`grading.test.tsx`（摘要、权重警告、`18/20` 保存为分数制、非法输入不发送、计划模式摘要更新且不保存、`hide_grades` 遮罩）。
- 批量管理（2026-11-13）：成绩册首列复选框（分组视图的分类行勾整组，规划模式不显示），勾选后工具栏左侧换成 `SelectionToolbar`：分类▾、权重（对话框：每项 / 平分总权重）、不计入↔计入成绩、删除（确认），走 `update_many` / `delete_many`。只对当前显示的行生效（筛选掉的、折叠分组里的都不算）；进入规划时清空选择。Esc 清空选择，但有对话框、菜单或弹层打开时 Esc 只关闭它。平分总权重只分给计入成绩的项（都不计入时分给全部），不计入的保持原权重，总权重最多两位小数；所选权重不同时输入框留空。
- 成绩页打磨（2026-12-04）：
  - **每门课都有成绩册**：去掉“使用成绩册”开关与手填成绩（`gradebook_enabled`、`manual_percentage`，迁移 0097 把关掉成绩册的课程的手填成绩转成 `final_override_percentage`，旧备份同样转换；关掉成绩册但没有手填成绩的课程改为按已有考核计算，owner 2026-12-04 接受）。已经知道最终成绩时在 ⋯ 菜单里“填写最终成绩”，不需要任何考核；环中心的标签是“最终”。
  - **Pass/Fail 也记录考核**：结果 = 最终结果（`pass_fail_result`）或成绩册的最终百分比对及格线（`pass_threshold`，迁移 0096；空 = 换算表的线 `scale.pass_line`，界面上留空并以它为占位）；按第 8 条的取整读法判定，目标是取整后刚好到线的值（如 49.45），预测是否通过由后端给出（`summary.forecast_passes`）；只属于另一种计分方式的字段写入会 422（`grading.not_for_basis`：百分比课的最终成绩与目标 `target_points`，Pass/Fail 课的结果与及格线；对 Pass/Fail 课的模拟与建议分数传 `target` 同样 422），目标由 `service/gradebook.course_target` 一处决定；切换计分方式时清除另一种的最终成绩或结果（界面给撤销），及格线与目标是设置，保留到切回来；没出结果前预测卡与目标都按及格线算，显示“预计通过 / 低于及格线”，不显示 GPA。及格线在课程设置“成绩”分组里改，课程页目标处也能直接改。
  - **结课后不再预测**：最终成绩或最终结果已知、或课程的学期都已结束时（后端给出 `Gradebook.finished`，页面、卡片、Sem/MCP 共用这一条），课程页不显示预测卡、目标与“规划”；学期结束（`TermGrades.ended`）时学期页不显示学期目标与“规划”。
  - **预测卡**：取代每行一条的条形图，改为一条 0–100% 的轨道（已得实色、预计再得浅色、目标刻度自带标签），下面是剩余考核的文字列表（权重、预测或规划中的假设）；避免百分比被读成刻度处的数值。
  - **计分设置集中**：“计入 GPA”从课程“常规”移到课程设置“成绩”分组，与“计分方式”相邻（Pass/Fail 时换成“及格线”）；`Gradebook.include_in_gpa` 随成绩册返回，成绩构成卡在不计入时显示“不计入”并可直接打开该设置。
  - 隐藏的成绩悬停时用滚动数字动画显示（`Concealed` 的 `text` → `AnimatedText`）；成绩构成环中心的数字可以悬停。
