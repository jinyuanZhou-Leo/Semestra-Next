from datetime import date, datetime, time

from semestra.modules.tasks import rules


def local(day: str, clock: str) -> datetime:
    return datetime.fromisoformat(f"{day}T{clock}")


def test_overdue_needs_an_unfinished_task_past_its_due_moment():
    now = local("2026-01-15", "10:00")
    assert rules.is_overdue(date(2026, 1, 14), None, False, now)
    assert not rules.is_overdue(date(2026, 1, 14), None, True, now)
    assert not rules.is_overdue(None, None, False, now)
    assert not rules.is_overdue(date(2026, 1, 16), time(1, 0), False, now)


def test_a_date_without_time_is_due_until_the_day_ends():
    assert not rules.is_overdue(date(2026, 1, 15), None, False, local("2026-01-15", "23:59"))
    assert rules.is_overdue(date(2026, 1, 15), None, False, local("2026-01-16", "00:00"))


def test_a_timed_task_is_overdue_once_the_time_passes():
    due = (date(2026, 1, 15), time(9, 0))
    assert not rules.is_overdue(*due, False, local("2026-01-15", "08:59"))
    assert rules.is_overdue(*due, False, local("2026-01-15", "09:01"))


def test_position_between_neighbours():
    assert rules.position_between(None, None) == rules.POSITION_STEP
    assert rules.position_between(1.0, None) > 1.0
    assert rules.position_between(None, 1.0) < 1.0
    assert rules.position_between(1.0, 2.0) == 1.5


def test_a_used_up_gap_no_longer_fits():
    assert rules.fits_between(1.5, 1.0, 2.0)
    assert rules.fits_between(rules.position_between(None, 1.0), None, 1.0)
    low = 1.0
    high = low + 2e-16  # the next float after 1.0
    assert not rules.fits_between(rules.position_between(low, high), low, high)


def test_match_score_prefers_prefixes_and_ignores_spaces_and_case():
    assert rules.match_score("lab report", "Lab Report 2") > rules.match_score(
        "report", "Lab Report 2"
    )
    assert rules.match_score("LABREPORT2", "Lab report 2") == 1.0
    assert rules.match_score("zzz", "Lab report") < 0.35


def test_auto_title():
    assert rules.auto_title("APS105H1", "Midterm") == "APS105H1 · Midterm"
    assert rules.auto_title(None, "Midterm") == "Midterm"


def test_next_due_is_the_first_repeat_date_after_the_due_date_not_already_past():
    weekly = rules.RepeatRule("weekly")
    friday = date(2026, 11, 27)
    # Done early or on time: the next week.
    assert rules.next_due(weekly, friday, date(2026, 11, 25)) == date(2026, 12, 4)
    # Done three weeks late: the next one still to come, not one already past.
    assert rules.next_due(weekly, friday, date(2026, 12, 16)) == date(2026, 12, 18)
    # Due today counts as still to come.
    assert rules.next_due(weekly, friday, date(2026, 12, 18)) == date(2026, 12, 18)


def test_next_due_follows_weekdays_interval_and_end():
    mon_wed = rules.RepeatRule("weekly", weekdays=("mo", "we"))
    assert rules.next_due(mon_wed, date(2026, 11, 23), date(2026, 11, 23)) == date(2026, 11, 25)
    assert rules.next_due(mon_wed, date(2026, 11, 25), date(2026, 11, 25)) == date(2026, 11, 30)
    biweekly = rules.RepeatRule("weekly", interval=2)
    assert rules.next_due(biweekly, date(2026, 11, 27), date(2026, 11, 27)) == date(2026, 12, 11)
    monthly = rules.RepeatRule("monthly", until=date(2026, 12, 31))
    assert rules.next_due(monthly, date(2026, 11, 30), date(2026, 11, 30)) == date(2026, 12, 30)
    assert rules.next_due(monthly, date(2026, 12, 30), date(2026, 12, 30)) is None


def test_rules_round_trip_through_rrule_text_and_unknown_parts_are_refused():
    rule = rules.RepeatRule("weekly", 2, ("we", "mo"), date(2026, 12, 18))
    text = rules.rule_text(rule)
    assert text == "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261218"
    assert rules.parse_rule(text) == rules.RepeatRule("weekly", 2, ("mo", "we"), date(2026, 12, 18))
    # Apple Reminders writes UNTIL as a UTC time and a week start.
    assert rules.parse_rule("FREQ=DAILY;UNTIL=20261218T045959Z;WKST=MO") == rules.RepeatRule(
        "daily", until=date(2026, 12, 18)
    )
    for text in (
        "FREQ=MONTHLY;BYDAY=1MO",
        "FREQ=DAILY;COUNT=5",
        "FREQ=HOURLY",
        "FREQ=MONTHLY;BYDAY=MO",
    ):
        assert rules.parse_rule(text) is None


def test_month_end_repeats_fall_on_the_last_day_and_return_to_their_own_day():
    monthly = rules.RepeatRule("monthly")
    rule = rules.anchored(monthly, date(2027, 1, 31))
    assert rules.next_due(rule, date(2027, 1, 31), date(2027, 1, 31)) == date(2027, 2, 28)
    assert rules.next_due(rule, date(2027, 2, 28), date(2027, 2, 28)) == date(2027, 3, 31)
    # A rule written before the anchor existed takes it from the due date.
    assert rules.next_due(monthly, date(2027, 1, 30), date(2027, 1, 30)) == date(2027, 2, 28)
    # The last day of a short month keeps the anchor it had; another day replaces it.
    assert rules.anchored(monthly, date(2027, 2, 28), rule).month_day == 31
    assert rules.anchored(monthly, date(2027, 2, 27), rule).month_day is None
    leap = rules.anchored(rules.RepeatRule("yearly"), date(2028, 2, 29))
    assert rules.next_due(leap, date(2028, 2, 29), date(2028, 2, 29)) == date(2029, 2, 28)
    assert rules.next_due(leap, date(2029, 2, 28), date(2029, 2, 28)) == date(2030, 2, 28)
    assert rules.next_due(leap, date(2031, 2, 28), date(2031, 2, 28)) == date(2032, 2, 29)


def test_the_month_end_anchor_is_written_in_the_standard_rrule_form():
    rule = rules.anchored(rules.RepeatRule("monthly", 2), date(2027, 1, 31))
    assert rules.rule_text(rule) == "FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"
    assert rules.parse_rule(rules.rule_text(rule)) == rule
    leap = rules.anchored(rules.RepeatRule("yearly"), date(2028, 2, 29))
    assert rules.rule_text(leap) == "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"
    assert rules.parse_rule(rules.rule_text(leap)) == leap
    assert rules.parse_rule("FREQ=MONTHLY;BYMONTHDAY=15") is None
    assert rules.parse_rule("FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=1") is None
