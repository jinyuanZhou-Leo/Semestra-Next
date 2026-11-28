"""The calendar sources (M04) that reminders and the daily summary read, one list for both."""

# Deadlines are reminded through the to-dos, not the calendar: an assessment's deadline is its
# to-do's, and checking that to-do off (handed in) must stop the reminder.
CALENDAR = ("schedule.meetings", "schedule.events")
