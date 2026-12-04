---
"@semestra/web": minor
---

<!-- area: api -->
<!-- improved -->
<!-- en -->
If you use an API token: an all-day event is now created and changed with its first and last day (start_date, end_date), and an assessment's deadline is set only with due_date and due_time, like a to-do's (due_at is no longer accepted; an empty due_time means a date only). Grade requests that send a field they don't take now get an error naming it instead of having it ignored.
<!-- zh -->
如果你在用 API 令牌：全天事件改用首末日期（start_date、end_date）创建和修改，考核的截止和待办一样只用 due_date、due_time 设置（不再接受 due_at，due_time 为空表示只有日期）。成绩相关的请求如果带了不接受的字段，会返回指明该字段的错误，不再静默忽略。
