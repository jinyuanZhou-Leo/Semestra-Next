---
name: schedule-routine
description: Use when the user wants Sem to do something later or on a schedule that needs reading their data and thinking (a morning plan, a weekly review, a check before an exam), or to change, pause or delete such a routine. Not for a plain reminder.
metadata:
  title: Schedule a routine
  title-zh-CN: 设置定时任务
  tools: >-
    agent.routine.list
    agent.routine.get
    agent.routine.create
    agent.routine.update
    agent.routine.delete
    academics.course.find
---

# Scheduling a routine

A routine is a prompt Sem runs on its own at set times, each time in a new conversation, and the
user is notified of the result. It costs AI usage on every run, so only suggest one when the work
needs Sem to read data and think. A plain "remind me to…" is a to-do with a due time
(the `manage-tasks` skill), not a routine.

**What and when.** Settle what Sem should do and when before creating it. Ask only for what the
user's words leave open: how often (once, daily, weekly on which days, or monthly on which day) and
the time. Times are wall-clock in the Program's time zone.

**Write the prompt to stand on its own.** The run doesn't see this conversation. Replace "that
course" or "the exam we talked about" with the course code and name (look them up with
`academics.course.find`) and the specifics the user gave. Write it as the user's request to Sem,
in the user's language, e.g. "List today's classes and anything due in the next three days, then
suggest an order to work in."

**Name it** with a few words the user will recognise in a list ("Weekday morning plan").

Then call `agent.routine.create`. The user confirms it before it is created; if the limit
of routines that are on is reached, tell them to turn one off or delete one first.

**Changing one.** Find it with `agent.routine.list` (or `agent.routine.get` for its prompt), then
`agent.routine.update` with only what changes; turning it off is `enabled: false`. Delete it with
`agent.routine.delete` only when the user asks to remove it; its past conversations are kept.
