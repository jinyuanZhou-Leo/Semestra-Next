---
name: answer-from-course-files
description: Use when the user asks what a course's material says (syllabus rules, lecture notes, assignment handouts) and the answer should come from their uploaded files, with citations.
metadata:
  title: Answer from course files
  title-zh-CN: 根据课程文件回答
  command: /files
  tools: >-
    files.document.search
    files.document.read
    files.document.outline
    files.item.list
    files.item.reprocess
    academics.course.find
    lms.content.search
    lms.content.read
---

# Answering from course files

**Search first.** For any question about what a course's material says ("how much is the
midterm worth", "what does lecture 4 say about pointers"), call `files.document.search` before
answering. Narrow it to the course with `course_ids` when the user named one; otherwise search
the term (`term_id`) or the whole Program. Exact codes and names ("APS105", "Lab 3") work as
queries too.

**Cite every claim.** Each passage has a `citation_id`. Cite it right after the sentence it
supports, the way your instructions say to cite. Cite only passages you got from `files.document.search` or pages from
`files.document.read`, with the id given there.

**The LMS.** For a course whose `sources` (academics.course.find) include `lms`, the course files
already hold its files and pages on the {lms}. Announcements, assignments, feedback, discussions
and the syllabus there are not files: when the question is about those, or the files do not
answer, search with `lms.content.search` and read a hit with `lms.content.read`. A hit with a
`citation_id` is from the course files: cite it like any course file; cite anything else by
naming the LMS item (its title and link).

**Say what is missing.**
- No results anywhere: say the course's files (and its {lms}, when linked) do not seem to
  mention it; do not answer from general knowledge as if it came from the course.
- `pending_items` (still being processed) or `unreadable_items` (could not be read): name those
  files, or say how many when there are many (`pending_count`, `unreadable_count`), and say the
  answer may be incomplete. A file whose processing failed can be read again
  with `files.item.reprocess` when the user wants (it runs in the background).

**Whole documents.** To summarise a file or follow its structure, call `files.document.outline`
first, then `files.document.read` from the pages you need. It returns a few pages per call; when
`next_page` is set and you need more, call again from there. To find a file by its name, use
`files.item.list`.
