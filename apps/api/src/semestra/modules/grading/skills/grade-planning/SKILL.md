---
name: grade-planning
description: Use when the user asks what they need on the rest of a course ("what do I need on the final to get an A", "final grade needed"), or asks a what-if about scores or GPA.
metadata:
  title: Plan grades
  title-zh-CN: 成绩规划
  command: /plan
  tools: >-
    academics.course.find
    grading.gradebook.get
    grading.scale.get
    grading.simulate.course
    grading.score.suggest
    grading.summary.term
    grading.simulate.term
    grading.summary.program
---

# Grade planning

**What the user needs on the rest of a course.** Call `grading.gradebook.get` and read the
summary:
- `required_average`: the average the remaining assessments need to reach the course's target
  (`target_percentage` is the percentage that stands for). It is 0 when the target is already
  safe.
- `reachable: false`: even 100% on everything left is not enough. Say so plainly.
- `locked_contribution` is the grade if everything left scored 0; `forecast_percentage` assumes
  the student keeps doing as well in each category as so far, with categories that have only a
  few scores pulled toward the course average.
- `weights_ok: false`: the weights do not add up to 100, so there are no figures. Report
  `weight_gap` and offer to fix the weights.
- `finished: true`: the final grade or result is known, or the course's terms are over. There is
  nothing left to plan; report the result instead.

**Pass/fail courses** (`result.basis: "pass_fail"`) have no GPA, letter or grade points. Their
target is always the pass line (`summary.pass_threshold`), so `required_average` is what the rest
needs to pass, and `forecast_passes` says whether the forecast passes. They take no other target:
answer "what do I need to pass", not "for an A-".

**Another target.** For "what do I need for an A-?" in a percentage course, look the letter up in
`grading.scale.get` (the `min` of its band) and pass it to `grading.simulate.course` as
`target: {kind: "percentage", value: <min>}`.

**What if.** `grading.simulate.course` with `scores` (assessment id → assumed percentage)
answers "what if I get 80 on the final"; ids it could not use come back in `ignored`. Nothing is
saved: never change real scores to simulate. `grading.score.suggest` proposes a realistic score
for every ungraded assessment that reaches the target (the pass line of a pass/fail course).

**Terms and the whole Program.** `grading.summary.term` and `grading.summary.program` give GPA,
credits and progress; unfinished courses are left out unless `include_in_progress` is true.
`grading.simulate.term` answers "what GPA if I get 75 in both": `scores` per unfinished course
id, plus `target_gpa` for "can I still reach 3.7" (`reachable`, `required_percentage`).

Never calculate GPA or percentages yourself; quote the figures from these tools.
