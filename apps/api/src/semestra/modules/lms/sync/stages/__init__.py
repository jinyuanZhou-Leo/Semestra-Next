"""The stages of a course's sync (M09 §4.1), in the order they run.

The course first: when it can't be read, nothing else is (table 5b, row 1). The files last: they
follow the links in the texts the assignments, announcements and calendar stages keep (table 4d)
and judge by what those read this round.
"""

from semestra.modules.lms.sync.stage import SyncStage
from semestra.modules.lms.sync.stages.announcements import ANNOUNCEMENTS
from semestra.modules.lms.sync.stages.assignments import ASSIGNMENTS
from semestra.modules.lms.sync.stages.calendar import CALENDAR
from semestra.modules.lms.sync.stages.course import COURSE
from semestra.modules.lms.sync.stages.files import FILES

STAGES: tuple[SyncStage, ...] = (COURSE, ASSIGNMENTS, ANNOUNCEMENTS, CALENDAR, FILES)
