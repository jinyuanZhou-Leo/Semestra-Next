---
name: import-from-documents
description: Use when the user shares a syllabus, timetable, ICS file or screenshot, as a file or pasted into the chat as text, and wants its courses, grading scheme, class times or dates in the app ("import this", "import syllabus", "set up this course", "set up my courses from these"), or to finish an import an LMS tool started.
metadata:
  title: Import from documents
  title-zh-CN: 从文档导入
  command: /import
  tools: >-
    academics.course.find
    academics.term.list
    academics.term.create
    academics.term.update
    imports.session.create
    imports.session.get
    imports.item.update
    imports.item.decide_many
    imports.item.add_many
    imports.session.commit
    imports.session.discard
---

# Importing from documents

Everything a document brings in goes through one import, which the user reviews before anything
is written. Never "import" a document by calling the courses, grading, schedule or tasks create
tools one by one.

1. **Pick the target.** A course the user names: `{kind: "course", course_id}`. Otherwise the
   term of the work context: `{kind: "term", term_id}`; use another term only when the user
   names it. **An import never creates terms**: if the document is for a term that does not
   exist yet, create it first with `academics.term.create` (name and dates from the document or
   the user).
2. **Start the import.** `imports.session.create` with the files themselves whenever Semestra can
   get them, not their text copied into arguments: course files go in `file_item_ids`, files
   attached to this conversation in `attachment_ids` (the `id` of their `<attachment>` block) when
   the tool has that argument. `source_kind` is `syllabus` for course documents, `ics` for a
   calendar file (read exactly, with cancelled dates, without AI), `timetable_image` for a
   screenshot of a timetable, `text` only for text that is in no file Semestra can get (text the
   user pasted). When the user only wants the deadlines and dates in a
   text or document (not courses or a grade breakdown), add `source_meta: {only: "dates"}`.
   Mixed files: one import per kind. `ai.not_configured`: tell the user AI needs a model
   in the settings; ICS files work without one.
3. **Wait until it is ready.** AI sources start as `extracting` (`waiting_files` while course
   files are still being processed): call `imports.session.get` once with `wait_seconds` (up to
   25). If it is still not ready after that, tell the user it is still reading and stop. `failed` with `import.no_content`: the document had nothing usable;
   say so. A `source_refs` entry with `status: failed` means that one file could not be read;
   name it.
4. **Summarise.** Tell the user what was found per course (assessments with weights, class
   times, dates). `summary.issues` only counts open issues per code; to explain them, read the
   items with `imports.session.get` (`fields: ["issues", "data"]`) and say in plain words what is
   wrong: dates that could not be worked out, weights that do not add up to 100, courses or
   assessments that already exist. Fix what the user tells you with `imports.item.update`
   (`data` for fields, `decision: "reject"` to leave an item out) or `imports.item.decide_many`
   for many (rejecting a course rejects what belongs to it). A course item's `term_ids` decide
   which existing term it goes into, and its class times follow it.
5. **Commit.** These issues make their items fail: `import.date_unresolved`,
   `import.course_ref_missing`, `import.term_unresolved`, `import.outside_term`,
   `import.no_teaching_weeks`. Fix them from what you know, reject the item, or ask the user
   about them and stop. The others (`import.duplicate_*`, `import.date_outside_term`: most often a
   wrong year, weights that do not add up) only need mentioning. Then say what the commit
   will write (courses, class times, assessments per term, and what you left out) and call
   `imports.session.commit`. Report `created`, `updated` and `failed`; for failed items say why
   (`result.error_code`) and offer to fix and commit again (only the failed items are retried).
6. **Your own findings.** Only for what no importer reads (the user's own words, a format the
   importers refuse): create an import with `source_kind: "agent"`, add items with
   `imports.item.add_many` (each type has its own fields; a class's cancelled dates go in
   `exceptions`) and go through steps 4–5.
7. **Report what was left out.** Name anything in the documents that the import did not cover
   (dates it could not place, sections you skipped), so the user does not assume everything was
   taken in.

If the user changes their mind, `imports.session.discard`.
