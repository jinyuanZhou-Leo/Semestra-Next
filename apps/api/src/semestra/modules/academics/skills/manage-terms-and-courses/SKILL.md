---
name: manage-terms-and-courses
description: Use when the user wants to add, rename, re-date or delete a semester or course, set reading weeks and holidays, or make a course year-long. A course set up from its syllabus or timetable, as a file or pasted text, is imported instead (import-from-documents).
metadata:
  title: Manage terms and courses
  title-zh-CN: 管理学期与课程
  command: /terms
  tools: >-
    academics.program.get
    academics.program.update
    academics.program.set_subject_color
    academics.term.list
    academics.term.get
    academics.term.get_weeks
    academics.term.create
    academics.term.update
    academics.term.preview_delete
    academics.term.delete
    academics.course.find
    academics.course.list
    academics.course.get
    academics.course.create_many
    academics.course.add_terms
    academics.course.set_terms
    academics.course.update
    academics.course.delete
---

# Managing terms and courses

**Structure.** A Program (degree) has terms (semesters) and courses. A course runs in one term,
or in two or more terms (a year-long course, e.g. "MAT137Y1" from fall to winter).
There are no courses without a term.

**Finding things.** The work context gives the Program and usually the term. `academics.term.list`
returns every term with its dates and breaks and marks the current one (`is_current`).
`academics.course.list` lists the courses of a term; to find the one course the user named, use
`academics.course.find`.

**Creating.**
- A new semester: check `academics.term.list` first (it may exist), then `academics.term.create`
  with name and dates. Reading weeks and holidays go in `breaks`; they must lie inside the term
  and not overlap. Courses of the new term can be created in the same call (`courses`).
- Year-long courses still waiting for a term (`planned_terms` above their terms) go in `continue_course_ids` (ids from
  `academics.course.list` of that term).
- New courses, one or several: `academics.course.create_many`, each with `term_ids`. If a course
  is year-long but the next term does not exist yet, link only the current term and set
  `planned_terms: 2`.
- Credits default to the Program's default; the subject (e.g. "APS") is parsed from the code.
- Courses or dates in a document (a timetable, a syllabus), also one pasted into the chat as
  text, are imported instead: load
  `import-from-documents`. An import never creates a term, so create a missing term here first.

**Changing.**
- A term's name, dates, breaks or week numbering: `academics.term.update` (only the fields you
  send change; `breaks` replaces the whole list, so start from the list in `academics.term.list`).
  Never delete and re-create a term to change it: deleting takes its courses with it.
- "Which dates is week 6?" or "the Friday of week 3": `academics.term.get_weeks`.
- Course fields: `academics.course.update`. A subject's color for all its courses:
  `academics.program.set_subject_color`.
- Add terms to a course (e.g. the next term of a year-long course): `academics.course.add_terms`.
  Move it or take it out of a term: `academics.course.set_terms` with all its terms (any terms of
  the Program). Removing a term deletes the course's schedule in it; say so in one sentence first.
- Mark a course year-long whose next term does not exist yet: `academics.course.update` with
  `planned_terms: 2`; the next term can then continue it.

**Deleting** (cannot be undone). Tell the user in one sentence what goes with it. For a term,
get the counts from `academics.term.preview_delete` first: courses deleted, year-long courses kept,
and what those lose in this term (`deleted`: their sections, class times and so on there). Deleting a
course or Program also deletes its grades, files and schedule.
