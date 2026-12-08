---
name: schedule-routine
description: Use when the user wants Sem to do something later, on a schedule, or whenever something happens in their courses (a new announcement, a new grade, a file, a deadline coming up) that needs reading their data and thinking, or to change, pause or delete such a routine. Not for a plain reminder.
metadata:
  title: Schedule a routine
  title-zh-CN: 设置自动任务
  tools: >-
    agent.routine.list
    agent.routine.get
    agent.routine.create
    agent.routine.update
    agent.routine.delete
    agent.preset.list
    academics.course.find
---

# Scheduling a routine

A routine is a prompt Sem runs on its own, each time in a new conversation. A run notifies the
user only when its result needs their attention soon, as Sem judges it, unless the prompt says
when to notify (every time, only when something is missing, only on exam days, …): when the
user says when they want to hear from it, write that into the prompt. It runs either at set times (`schedule`) or when something happens in the
Program's courses (`event`), never both. It costs AI usage on every run, so only suggest one when the work
needs Sem to read data and think. A plain "remind me to…" is a to-do with a due time
(the `manage-tasks` skill), not a routine.

**What and when.** Settle what Sem should do and when before creating it. Ask only for what the
user's words leave open.

- At set times: how often (once, daily, weekly on which days, or monthly on which day) and the
  time. Times are wall-clock in the Program's time zone.
- On an event: which one, and for which courses (all of them unless the user names some).
  `announcement`, `assignment`, `grade` (a new grade or teacher feedback) and `due_changed` come
  from the {lms}'s background sync; `file` is a file the user uploads or the {lms} adds as course
  material; `due_soon` is an open to-do coming due within `lead` (`inbox: true` also counts the
  to-dos of no course). What happens close together is gathered into one run, and a routine runs
  on events a limited number of times a day. The run's message lists what happened, so the prompt
  should say what to do with "these" announcements, grades or files, and that nothing needs
  telling when there is nothing new (the run then stays out of the user's way).

**Presets.** `agent.preset.list` has ready-made routines (a daily plan, a weekly review, date
changes in announcements, …). When the user wants one of those, start from it and pass its id as
`preset`; adjust only what the user asks.

**Write the prompt to stand on its own.** The run doesn't see this conversation. Replace "that
course" or "the exam we talked about" with the course code and name (look them up with
`academics.course.find`) and the specifics the user gave. Write it as the user's request to Sem,
in the user's language, e.g. "List today's classes and anything due in the next three days, then
suggest an order to work in."

**Name it** with a few words the user will recognise in a list ("Weekday morning plan").

Then call `agent.routine.create`. The user confirms it before it is created; if the limit
of routines that are on is reached, tell them to turn one off or delete one first.

**Changing one.** Find it with `agent.routine.list` (or `agent.routine.get` for its prompt), then
`agent.routine.update` with only what changes; turning it off is `enabled: false`. Switching
between set times and an event means sending the new one and `null` for the other. Delete it with
`agent.routine.delete` only when the user asks to remove it; its past conversations are kept.
