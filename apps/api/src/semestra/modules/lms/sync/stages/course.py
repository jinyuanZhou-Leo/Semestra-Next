"""The course stage of the course sync (M09 §4.1)."""

from semestra.core.context import Ctx, SyncCtx
from semestra.modules.lms.connection import link_rows
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import LmsCourseLink
from semestra.modules.lms.schemas.dto import LmsCourse
from semestra.modules.lms.sync.round import SyncRound
from semestra.modules.lms.sync.stage import Part, StageResult, SyncStage, hold, one_item


async def course(ctx: Ctx, link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> StageResult:
    """Reads the course itself first: a course the platform does not give (ended, the user
    removed from it, deleted; M09 table 2, row 2) raises, and the round ends judging nothing.
    Writing its details is an item of its own (table 5b, row 7): the course was read, so the
    other stages go on if it fails."""
    external = await link_rows.read_course(ctx, link, b)
    sync_round.part("course", "whole")
    return await ctx.run(_write, link, b, external)


def _write(ctx: SyncCtx, link: LmsCourseLink, b: Bound, external: LmsCourse) -> StageResult:
    result = StageResult()
    hold(ctx, link, b.row)
    with one_item(ctx, link, result, "course", link.external_course_id):
        link_rows.refresh_link(ctx, link, b, external)
    return result


COURSE = SyncStage("course", course, parts=(Part("course"),), after_term=True)
