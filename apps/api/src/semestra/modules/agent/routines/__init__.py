"""Routines (M12 自动任务): a prompt Sem runs on its own at set times or when something happens.

* A routine belongs to a Program; its schedule is wall-clock time in the Program's time zone
  (`rules`), or it runs on what happens in the Program's courses (`rules.EventTrigger`, offered
  to it by `triggers`). Set up in `editing`, by the user or by Sem after a card (`previews`,
  `capabilities`); `presets` are ready-made ones, and `offers` adds the announcement one to a
  Program bound to a learning platform.
* `scheduling` starts the runs that are due every minute and watches those going; `running`
  opens a run's conversation, has an ordinary turn there and records how it ended. A run's
  states and the only ways it moves between them are in `states`.
* A run is an ordinary turn in a new conversation: the same loop, tools and the same monthly AI
  limit (M06 §7.1) as a conversation the user starts, but no cards: what it may do is set by the
  routine's permission (`rules.allows`, `loop`). Its message carries the routine and either the
  previous run's answer (so "what is new since last time" works) or, for an event's run, what
  happened.
* Sem decides whether what a run found is worth a notification (`agent.notification.send`); the
  app itself only tells of a run that failed or skipped what it may not do. Sem marks a run with
  nothing to tell (`agent.routine.quiet`): its conversation is archived (still opened from the
  routine's runs).

The package imports none of its files: they register on import from the module
(`agent/__init__.py`), so the session service and the loop can use `states` and `rules` without
depending on the rest (which depends on them).
"""
