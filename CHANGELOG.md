# Changelog

Generated from `release-notes/*.json` by `scripts/release.mjs`; do not edit by hand.
The same notes in Chinese are in the JSON files and on the docs site.

## 2.22.0 (2027-01-02)

### New

- **Desktop app:** The desktop app now updates itself completely when you restart it. Download and install this version by hand once to get this; the Linux .deb still updates by hand.

### Improved

- **General:** Redesigned holiday touches, with new animations for every holiday and greetings in its colors. Christmas now lasts until December 30, with snow on top of your cards.

### Fixed

- **General:** Error messages no longer say "undefined" where a name should be.
- **General:** Typing in a window or panel right after it opens for the first time no longer loses the cursor after the first character.
- **General:** Fixed a server error when a web address or list position was malformed.
- **General:** On a phone, pages that fail to load now say why and offer a retry instead of showing grey placeholders.
- **General:** Fixed Safari submitting what you were typing when Enter or Esc was only meant to pick or drop an input method's suggestion.
- **General:** Fixed a server error when the same thing was created twice at once.
- **General:** Fixed slow or failing pages when a date was in a year like 1 or 9999.
- **Sem:** Fixed the server sometimes crashing when Sem was stopped.
- **Sem:** Asking Sem from a file's find box now includes that file and uses its course's term, and starting a new conversation no longer asks the old question again.
- **Sem:** Fixed empty confirmation cards for sticky notes, habit check-ins and cards.
- **Sem:** Fixed "Approve all" also approving changes whose conflicts you hadn't seen.
- **Sem:** Sem now says when files are left out because a message already has 10 attachments.
- **Sem:** Sem's memory editor now asks before dropping unsaved changes.
- **Sem:** Fixed a question asked from the command palette being lost when it couldn't be sent.
- **Sem:** Files added while Sem answers stay for your next message, and sent ones are not sent twice.
- **Overview & Today:** Fixed card layout changes being lost when the tab or window was closed while still editing.
- **Terms & courses:** Fixed changes to term breaks not saving while a new break was only half filled in.
- **Grades:** Fixed archived categories showing up when moving several assessments to a category.
- **Grades:** Plan mode now lists everything you can plan, even when the table was filtered before you turned it on.
- **Grades:** Fixed the planned grade not updating after a grading scale or category changed.
- **Calendar:** Fixed event times: moving the start date now moves the end date too, and an end time typed without an end date counts on the start date.
- **Calendar:** Fixed an all-day event turned into a timed one ending the moment it starts.
- **Calendar:** Fixed moving a class with an empty start time showing an unclear error.
- **Calendar:** Fixed a rescheduled class ending before it starts after its weekly time changed.
- **Calendar:** The week view shows classes and events outside your visible hours instead of leaving them out.
- **Tasks:** If the list you were looking at was deleted on another device, To-dos now shows All instead of an empty, untitled page.
- **Tasks:** Fixed a course's overview on phones leaving out to-dos when the course had more than 50.
- **Tasks:** Fixed a reminder showing up twice after moving it between two programs in Apple Reminders.
- **Tasks:** Fixed dates in new to-do titles being ignored until reload after one failed load.
- **Tasks:** A new task that could not be saved comes back in full, notes, date and course included.
- **Notifications:** Fixed notifications showing as off on this device after a network glitch.
- **Notifications:** Fixed notifications not turning on until reload after they failed to start once.
- **Notifications:** Fixed repeated "starts now" reminders and daily summaries that were sometimes not sent.
- **Files:** Faster deletion of Programs and courses with many files; other changes no longer fail meanwhile.
- **Files:** Faster file processing, most of all in the desktop app on Windows.
- **Files:** Uploads go on when you leave the files page, and a failed one is always shown.
- **Import:** Fixed an import going ahead when a change you had made in the review could not be saved.
- **Import:** Fixed calendar file imports leaving out some events.
- **Import:** An unfinished term import opened from import history now says where to continue it.
- **Import:** Fixed an event's editor closing or losing fields when changing All day or setting a time while reviewing an import.
- **Import:** Fixed recognizing content from long course files and from files that were not indexed.
- **Canvas:** Fixed Canvas sign-in doing nothing when the address is missing or can't be read.
- **Canvas:** Fixed Canvas sign-in failing with an address copied from the calendar, dashboard or inbox.
- **Canvas:** Fixed course links loading forever when the connection settings fail to load.
- **Canvas:** Fixed an error when listing announcements after a time given without a time zone.
- **Plugins:** Number boxes in card settings can be cleared and typed again.
- **Plugins:** Fixed pinned items and other remembered layout being lost after uninstalling a plugin and deleting its data.
- **Plugins:** Removing a pomodoro card now also removes its timer from the sidebar.
- **AI:** Fixed Save doing nothing when the concurrency limit under Advanced isn't valid.
- **Settings:** Fixed settings changed in quick succession, or reopened right after a change, going back to older values.
- **Settings:** Fixed: “Retry” and unsaved changes after switching to the settings of the level above.
- **Account:** Fixed an action still going ahead after you closed it during the identity check.
- **Data:** Faster backup exports that include files.
- **Data:** Fixed an uploaded backup being forgotten when its preview fails to load.
- **Desktop app:** Better progress bar while the app starts.
- **Desktop app:** Fixed closing windows and quitting when the disk is full.
- **Desktop app:** Fixed an error message that could appear when a window closed just as its page crashed.
- **Self-hosting:** Fixed failed backups leaving files that fill up the disk.
- **Self-hosting:** Fixed Semestra no longer loading with seven or more tabs open over plain `http://`.
- **Self-hosting:** Fixed the server not starting again after an interrupted upgrade.
- **Self-hosting:** Faster first load on self-hosted servers without HTTPS.

## 2.21.0 (2026-12-27)

### New

- **Data:** Backups now include your AI usage records; restoring a backup never counts them twice.
- **Data:** Backups can now include your API keys and LMS sign-ins, encrypted with a password you choose, so you don't have to enter them again after restoring.
- **Data:** Backups with files now carry the text read from them, scans included, so restored files, LMS files too, are searchable without being read again.

### Improved

- **Import:** Choose the file to read course info from in a dialog that lists the likely syllabus first.
- **Canvas:** Add an LMS account from a program's or course's settings, see mistakes next to the field they're about, and choose the matching course from a full list.
- **Settings:** Settings are simpler: shorter text, controls that fit each setting, and one switch for a course to use its program's settings.
- **Data:** Restoring a backup shows what it holds at a glance, with a clear choice between merging and replacing.

### Fixed

- **Settings:** Roomier settings titles, and pages no longer each carry a settings button; open Settings from the sidebar.
- **Data:** Fixed: staying on the setup screen after restoring a backup from it.
- **Desktop app:** More room at the top of the window, no more shifting buttons while resizing, and links and pictures no longer drag out as web addresses.

## 2.20.0 (2026-12-26)

### New

- **Canvas:** Your first term opens with its dates filled in from your Canvas courses.
- **Data:** Restore a backup right from the first setup step of a new account.
- **Desktop app:** Semestra is now also a desktop app for macOS, Windows and Linux: no sign-up, and your data stays on your computer.
- **Desktop app:** Connect AI clients and scripts to the desktop app: turn on the API and MCP server in Settings → AI → API & MCP, for this computer only or for your local network.

### Improved

- **General:** Go back a step in the interface tour, and see it again from Settings → About.
- **AI:** Searching files on your own computer is faster: it now uses the graphics card on Macs, Windows and Linux. There are two models to choose from, one small and one more accurate.

### Fixed

- **General:** Fewer tooltips: buttons whose icon already says what they do no longer pop one up.
- **General:** Setup carries on where you left off after closing the tab, and can be finished when something fails to load. On a phone it ends on Today.
- **Overview & Today:** Fix the scroll bar covering text in the Course info card and unify card scrolling.
- **Files:** Announcement attachments no longer disappear from course files when a sync only partly succeeds.
- **Files:** Course files now download while earlier files are being read, and interrupted downloads retry automatically.
- **Canvas:** LMS sync is faster.
- **Canvas:** The LMS connections list is easier to read, with a button only where something needs your attention.
- **API & MCP:** AI apps connected over MCP make fewer mistakes: a wrong argument is reported instead of ignored, and long results come in pages.
- **API & MCP:** Answers from course content in Claude, ChatGPT or another connected app no longer show stray citation marks.
- **API & MCP:** Fixed importing from AI apps connected over MCP: a syllabus shared in the chat can now be imported, without allowing the app to delete data.
- **Self-hosting:** The server starts faster and uses less memory.

## 2.19.2 (2026-12-20)

### Fixed

- **General:** Polished several interface details: the color picker's follow option, long file paths, long assessment notes, the routine count, the Sem start screen and AI provider errors.

## 2.19.1 (2026-12-18)

### Fixed

- **General:** The command palette keeps the previous search results on screen while the new ones load.
- **General:** Speed up opening the app from the home screen.
- **General:** Reduced server memory use.
- **General:** Improved server response speed.
- **General:** Progress bars keep moving during long AI steps instead of looking stuck.
- **General:** Fixed changes occasionally failing to save when the server is busy.
- **General:** Faster saves: new items show and dialogs close as soon as they are saved, switches flip at once, and a dialog no longer keeps spinning when the connection drops right after saving.
- **General:** Going back to a page now returns you to where you were scrolled, and new pages open at the top.
- **Sem:** Faster first message in a new Sem conversation: it shows the moment you press Enter.
- **Terms & courses:** A course page opened for the first time now shows its header straight away instead of a spinner.
- **Files:** Faster file uploads: files show in the upload panel at once, upload three at a time, and a failed one can be retried.
- **Canvas:** Faster Canvas syncs.
- **Self-hosting:** Improved error reporting: with a Sentry project configured, failed background jobs and page errors are reported without personal data. Request timings are only sent when you set a sample rate.
- **Self-hosting:** Lower server memory use over long uptimes.

## 2.19.0 (2026-12-17)

### Improved

- **Settings:** Faster settings search with pinyin initials

### Fixed

- **General:** Pages and cards open faster
- **General:** Fixed request errors reported as server errors
- **General:** Switching pages and courses is faster
- **General:** Fixed the sidebar and to-dos shifting when a page opens
- **General:** Less background downloading
- **General:** Reopening the app is faster
- **General:** Fixed a flaky connection breaking the whole app when opening settings or Sem
- **General:** Refreshing after edits is faster
- **General:** Pages load faster
- **General:** Ticking rows in lists is more responsive
- **Sem:** Long Sem conversations are smoother
- **Overview & Today:** Improved the week strip on the phone Today page
- **Terms & courses:** Fixed sorting the course table by grade and GPA
- **Grades:** Fixed course grade columns being sortable while grades are hidden
- **Grades:** Fixed ungraded assessments sorting first in the gradebook
- **Files:** Fixed modified-time columns sorting oldest first on the first click
- **Files:** Typing in file name search is faster
- **Canvas:** Fixed folded assignment groups still counting in the import selection
- **Canvas:** Fixed empty values sorting first in the Canvas tab
- **Canvas:** Improved refreshing while a large course syncs
- **AI:** Fixed unknown costs sorting first in the usage table
- **Settings:** Program settings open faster
- **Account:** The sign-in page loads faster

## 2.18.0 (2026-12-14)

### New

- **Sem:** Added conversation archiving.

### Fixed

- **General:** Improved the message when a page fails to load.
- **Sem:** Fixed row hover corners in lists.
- **Sem:** Tables in Sem's answers scroll with the app's slim scroll bar, and the icon on a question card lines up with its text.
- **Sem:** Improved routine run history.
- **Sem:** Routine runs no longer fill the conversation list.
- **Sem:** Improved the routine dialog.
- **Sem:** Improved the Routines page.
- **Sem:** Improved the routine limit hint.
- **Tasks:** Task notes show up to four lines, with no scroll bar.
- **Tasks:** A to-do list with only finished tasks now says it is empty instead of showing a blank page.
- **Canvas:** Fixed the height of the "Use the Canvas value" button.

## 2.17.1 (2026-12-13)

### Improved

- **Terms & courses:** New term opens in a dialog and points out terms that overlap or share a name.
- **Terms & courses:** Optimized the Terms & courses page.
- **Tasks:** To-do details open in a dialog.

### Fixed

- **Grades:** Fixed plan mode counting assumed scores as earned.
- **Tasks:** Fixed to-do details undoing changes made elsewhere while they were open.
- **Canvas:** Fixed the due badge overlapping the next column for work handed in off the platform.

## 2.17.0 (2026-12-12)

### Improved

- **Calendar:** The first day of the week is now an account setting, and week numbers follow it on the web, in calendar subscriptions and in reminders. "Follow language" is gone: Chinese accounts keep Monday and others start on Sunday; if your interface language is "Follow browser", check it in Settings → Language and time.
- **Tasks:** A to-do's term now follows its course and due date automatically; to-dos with no course and no due date show in every term.
- **Canvas:** Add an assignment to the gradebook from its details.

### Fixed

- **General:** Fixed background work that could fail after pausing for a few seconds.
- **General:** Fewer repeated loads of the same data after you change something.
- **General:** Fixed several search boxes missing a clear button and Esc to clear.
- **Sem:** Fixed Sem's memory and approval settings not updating after a change.
- **Terms & courses:** Fixed the current term not updating on a page left open past midnight.
- **Terms & courses:** Fixed new programs sometimes losing the grading scale chosen at setup or their class types.
- **Tasks:** Fixed reopened assessment to-dos being checked off again, and overdue marks going stale on a page left open.
- **Tasks:** Apple Reminders now syncs every task in Inbox and in lists for every term, including next term's, and leaves out only tasks for courses that are over.
- **Notifications:** Fixed reminders still coming for a deleted course or term, and after restoring a backup.
- **Notifications:** Faster saving while reminders are being planned.
- **Files:** Faster uploads of many files at once: each file shows as soon as it is in.
- **Import:** Fixed a course's year-long change showing without its name in the import review.
- **Import:** Fixed a syllabus that doesn't say how long the course runs proposing to shorten a full-year course.
- **Import:** Fixed deadlines read from a syllabus losing their place.
- **Canvas:** Fixed to-dos worth no points not being addable to the gradebook.
- **Canvas:** Fixed course link suggestions picking the wrong term's Canvas course, including when the course opens a few days before the term.
- **Canvas:** Faster LMS syncing, and pages stay responsive while it runs.
- **Canvas:** Fixed paper assignments with no due date showing as waiting for a grade.
- **Plugins:** Fixed habit cards not updating when Sem checks in a day.
- **AI:** Lower server memory use.
- **Account:** Fixed the email-change code not being resendable.
- **Account:** Fixed account settings not updating after a change on another device.

## 2.16.1 (2026-12-10)

### Fixed

- **Sem:** Copy and retry buttons under Sem's answers now match in size and alignment.
- **Files:** More accurate file search.

## 2.16.0 (2026-12-09)

### New

- **Sem:** Pick the model for each Sem conversation.
- **Sem:** Sem can send you notifications; routines notify you only when something needs you.

### Improved

- **Sem:** Better Sem answers: clearer formulas, headings, tables and sources, and Retry when an answer stops or fails.
- **Sem:** Better Sem approvals: its changes are listed under the answer, and deletes say what goes with them.
- **Files:** Better file previews: zoom pictures, find in text files, PDF bookmarks and clearer find.

### Fixed

- **Sem:** Fixed Sem's page running off narrow windows and the / and @ menus missing in routine prompts.
- **Calendar:** Fixed break names showing twice and the date box being cut off in the adjust-class dialog.
- **Files:** Faster file content search.
- **AI:** Updated the recommended OpenAI and Gemini models; model lists show only models that fit each use.

## 2.15.0 (2026-12-08)

### New

- **Settings:** Polished the settings window.

### Improved

- **Files:** Improved file preview: find in the file, page thumbnails, and zoom that follows the pointer.

### Fixed

- **Settings:** Fixed the settings sidebar jumping when you pick a term or course.

## 2.14.0 (2026-12-07)

### Improved

- **Canvas:** Course material settings are now set per program.
- **Settings:** Settings are easier to find: one sidebar lists your account, AI, your program, terms and courses, and search finds any setting.

### Fixed

- **General:** Faster response across the app.
- **Sem:** "Cache duration" moved to the Anthropic provider's settings.
- **Terms & courses:** Clearer page header buttons on term and course pages.
- **Terms & courses:** Pages in the sidebar are managed from a direct button, like on course pages.
- **Grades:** Improved how the grading scale is shown and edited.
- **Calendar:** Faster response when clicking in the calendar.
- **Calendar:** Calendar display settings now apply to all your programs.

## 2.13.0 (2026-12-06)

### New

- **Sem:** Choose how long Sem conversations stay cached with Anthropic.

### Improved

- **General:** Faster server responses and lower memory use.

### Fixed

- **Files:** Fixed files sometimes failing to be read.
- **AI:** Faster opening of the AI models settings.
- **AI:** More accurate AI cost estimates.
- **Self-hosting:** Fixed the server sometimes not stopping when restarted.
- **Self-hosting:** Faster queries on older SQLite versions.

## 2.12.0 (2026-12-05)

### Improved

- **Tasks:** Self-hosted: manage lists from Apple Reminders.
- **AI:** AI usage details are kept for this month and the 12 full months before it.

### Fixed

- **General:** Fixed screen readers not announcing the custom color button.
- **General:** Faster loading of pages and dialogs.
- **General:** Smoother pages while files are processed.
- **Sem:** Faster Sem replies in conversations with long attached documents.
- **Terms & courses:** Faster deletion of programs and terms.
- **Calendar:** Faster update checks for calendar subscriptions.
- **Tasks:** Faster syncing with Apple Reminders.
- **Files:** Faster uploads of several files at once.
- **Files:** Faster loading of the “Processing files” status.
- **Files:** Faster re-reading of updated course files, with less AI usage.
- **Files:** Faster search for short words in course files.
- **Import:** Faster imports and bulk adding.
- **Import:** Faster edits while reviewing an import.
- **Canvas:** Faster Canvas sync and sync status.
- **Settings:** Smoother settings search.
- **Self-hosting:** Lower server CPU usage when idle.
- **Self-hosting:** Fixed a memory leak in Sem.
- **Self-hosting:** Lower disk usage of the database log.

## 2.11.0 (2026-12-04)

### New

- **General:** Holidays and the first and last day of a term bring a small greeting and a short animation; turn them off in Settings → Preferences.
- **Terms & courses:** Year-long courses can now be in any terms of a program, including with a short term in between, and courses with a full-year code are recognized the same way however they are added.
- **Grades:** Every course has a gradebook, and a grade you already know is entered as the course's final grade.
- **Grades:** Pass/fail courses keep a gradebook: they pass from a pass mark you can set per course, the forecast says whether you're on track to pass, and once every assessment is graded a course without an entered result passes or fails by its grade, which may change your earned credits.

### Improved

- **Sem:** Changes Sem asks you to approve are easier to read: several new items are listed one per row, with class times, due times and priorities spelled out.
- **Overview & Today:** Cards share one look: list rows, rings and headline numbers line up across cards, larger sizes show more (such as class locations), the habit tracker puts your streak first, and adding courses to a term card moves to its header.
- **Terms & courses:** Before a course leaves a term, whether you remove it or delete the term, you're told which of its classes there will be deleted; Sem's confirmation says the same.
- **Grades:** Once a course's final grade is in or the course is over, its grades page no longer shows the forecast, target or plan.
- **Grades:** The forecast shows one bar from 0 to 100% with your earned and predicted grade and the target.
- **Grades:** Whether a course counts toward GPA is now set in course settings → Grades, next to its grading.
- **Grades:** Courses that had their gradebook turned off now use the grade you entered for them, or else the grade from their assessments, so some may start counting toward your GPA and credits.
- **API & MCP:** If you use an API token: a course result no longer has gradebook_enabled or manual_percentage; a grade you already know goes in final_override_percentage.
- **API & MCP:** If you use an API token: an all-day event is now created and changed with its first and last day (start_date, end_date), and an assessment's deadline is set only with due_date and due_time, like a to-do's (due_at is no longer accepted; an empty due_time means a date only). Grade requests that send a field they don't take now get an error naming it instead of having it ignored.
- **API & MCP:** Confirmation forms in MCP clients read like Sem's cards: new tasks and classes show their due dates and class times, and priorities, repeats and weekdays are in words.
- **API & MCP:** If you use an API token or MCP: a task's priority is none, low, medium or high, as in the app; tasks that were urgent are now high.

### Fixed

- **General:** The sign-in page loads faster.
- **General:** Pages share one layout: the toolbar, search box, side column and headings now line up across Calendar, Tasks, Files and Announcements.
- **Sem:** When you edit a change before approving it, choices such as priority are shown in words.
- **Grades:** Hidden grades roll in when you point to them, and the figure in the middle of the grade ring can be revealed too.
- **Grades:** The Upcoming deadlines card on a term overview no longer sends you to Today.
- **Calendar:** Changing a program's time zone no longer moves due dates and all-day events to another day; synced assignments follow the platform's due time.
- **Canvas:** When the same LMS course is linked in two Programs, each Program now gets its own to-dos for its assignments.
- **Plugins:** A plugin's details now have an Uninstall button at the bottom instead of a menu next to the close button.
- **Settings:** Model and course pickers keep a gap under their search box while the list is scrolled.

## 2.10.1 (2026-12-02)

### Fixed

- **General:** The sign-in page loads faster.

## 2.10.0 (2026-12-02)

### New

- **Sem:** Sem no longer stops after a fixed number of actions, so long tasks such as setting up a whole term can finish in one go.
- **Sem:** Routines: have Sem run a prompt on a schedule or when something happens in your courses, choose what each routine may do on its own, start from ready-made presets, and get notified of the result.
- **Tasks:** Text pasted into a new task is now read and reviewed right in the task list, and everything with a date becomes a new task.
- **Tasks:** Tasks can have a location, such as an exam room, which also syncs with Apple Reminders.
- **Files:** Search within the current folder, or widen it to the whole course or term.
- **Canvas:** Reading announcements for date changes is now a routine you can see, turn off and limit to some courses; failed reads can be run again.
- **Canvas:** Flag important announcements, search them, and add one to your to-dos.

### Improved

- **Import:** Import reviews are a simpler list grouped by course: click any value to see the words it was read from and change it.
- **AI:** The monthly AI limit now covers every paid AI request. Once it's reached, each AI feature says so and links to the limit setting.

### Fixed

- **General:** Reordering pages in the manage dialog no longer makes the list jump.
- **Overview & Today:** "Add card" previews every size of a card, including the habit tracker.
- **Import:** Importing something you have already imported, unchanged, now says there is nothing new instead of reporting that it couldn't be read.

## 2.9.0 (2026-11-29)

### New

- **General:** Search tasks, assessments and files from the command palette (⌘K), grouped by kind.
- **General:** One color picker everywhere, with clearer colors that are easier to tell apart, a built-in custom color panel, and more colors for grade categories, habits and sticky notes.
- **Sem:** When Sem applies an import that differs from what you already have, you can choose item by item whether to keep it or take the import.
- **Overview & Today:** On a phone, Today has a week strip on top: swipe through weeks and tap a day to see its classes, events and tasks.
- **Terms & courses:** On a phone, a new Courses tab shows your GPA and this term's courses; each course opens its overview, grades, files and announcements, and notifications open there.
- **Calendar:** Filter the calendar by class type, such as showing only lectures.
- **Calendar:** Office hours are now a class type: weekly office hours from a syllabus are imported into the timetable alongside lectures and tutorials.
- **Tasks:** Paste an announcement or email into a new task to import the deadlines and events in it, checked before they're added.
- **Tasks:** Tasks can repeat daily, weekly, monthly or on a custom schedule; completing one adds the next. Repeats also sync with Apple Reminders.
- **Import:** Drag a syllabus onto a course's gradebook or overview, or a calendar file or timetable screenshot onto its schedule, to start importing it.
- **Import:** Importing a syllabus or text again shows changed tasks and events as updates, with each old and new value to accept or leave out.
- **Canvas:** When an announcement moves a deadline, a class or an exam, the change is listed in the sync status for you to review and import.
- **Canvas:** On a phone, the Courses tab shows the LMS sync status, where you can sync now and handle pending changes.
- **Plugins:** On a phone, Today lists your habits so you can check them in with a tap.
- **AI:** Set a monthly AI spending limit. Once it is reached, background AI work pauses until next month, while everything you start yourself keeps working.
- **API & MCP:** In MCP clients that support forms, Semestra asks you to confirm deletions, batch changes and imports, lets you pick a course when it is unclear, and lets you settle import conflicts item by item.

### Improved

- **Overview & Today:** Add card now shows a live preview of each card with this page's data. Swipe through its sizes and add it at the one you want.
- **Notifications:** The daily summary now names your first class, the tasks due today and upcoming exams, and reminders for LMS assignments note when you haven't submitted yet.
- **Notifications:** Canvas calendar events, such as tutorials, office hours and exams, now get reminders like your own events.

### Fixed

- **General:** Long dialogs now fit the window and scroll smoothly between their title and buttons.
- **General:** In the command palette, Enter opens the best match instead of asking Sem when results arrive after you type.
- **General:** Picking days of the week now looks and works the same everywhere, in the order your week starts.
- **Tasks:** Long course and page menus scroll cleanly inside the menu, and the task row now has a single, larger more button with the flag action inside it.
- **Import:** On a phone, opening an import's notification now reminds you to review it on a computer.
- **Import:** Dates pasted as text now update events imported earlier from a syllabus or timetable image instead of adding duplicates.

## 2.8.0 (2026-11-27)

### New

- **Files:** Handwritten notes and notes written on slides are now recognized and searchable; PDFs read before can be read again from AI settings.
- **Canvas:** New Canvas shortcut cards open the Canvas tab's announcements, modules, assignments and more straight from a course or term overview.
- **API & MCP:** MCP clients that can see images can now view the pages of course files.

### Improved

- **Files:** Picking course files now shows the course's folders and has a search box.
- **Canvas:** Link all of a program's courses to the LMS in one place, with suggested matches you can accept at once.
- **Plugins:** Plugins are grouped into installed and not installed, with full descriptions and a simpler way to uninstall.

### Fixed

- **Sem:** Fixed math in answers that was shown as raw LaTeX.

## 2.7.5 (2026-11-26)

### Fixed

- **General:** Clearer, more consistent wording across the app in English and Chinese.
- **Grades:** The gradebook now shows each Canvas assignment's submission status, filters by To do, Awaiting grade and Graded like the Canvas tab, sorts by score, and opens assignments in Canvas; excused assignments no longer count.
- **Files:** Ask Sem about a file right beside its preview, with citations that turn to the cited page.
- **Canvas:** LMS sync is faster: several courses sync side by side and each course needs fewer requests.

## 2.7.4 (2026-11-24)

### Fixed

- **Overview & Today:** The Today card now marks the current time inside the class in progress.
- **Files:** See the type, size, location and dates of a file or folder from its menu.
- **Files:** Formulas in a file's recognized text are now typeset.
- **Canvas:** Refined scrolling in the Canvas sync panel.

## 2.7.3 (2026-11-24)

### Fixed

- **Files:** Search matches in file names and in the PDF preview are now highlighted cleanly, without extra gaps or shifted letters.
- **Files:** Long files now scroll continuously in the recognized-text view, loading earlier and later pages as you go instead of asking you to show more.
- **Canvas:** Course materials linked only from a course's front page now sync, even when the instructor hides Files and Pages.
- **Canvas:** The course syllabus and announcement attachments now sync into course files, along with course files linked from assignments, announcements and calendar events. You can choose which of these come in under Course materials settings.

## 2.7.2 (2026-11-23)

### Improved

- **Canvas:** The sync status now lists everything not updated from Canvas with the reason and when it was last updated, and shows sync errors separately with an error ID to report. Canvas values Semestra can't hold no longer stop the sync.

### Fixed

- **Canvas:** Courses whose instructor hid the quizzes no longer show their assignments as failing to sync.
- **Canvas:** A problem with one item no longer stops the rest of a course from syncing.

## 2.7.1 (2026-11-23)

### Fixed

- **Canvas:** Syncing a course where you ignored an assignment no longer fails to update its assignments and grades.

## 2.7.0 (2026-11-23)

### New

- **Canvas:** Canvas calendar events are saved with each sync, show up even when Canvas can't be reached, and now include events for your section.
- **Canvas:** When a teacher turns off an area on Canvas, its materials are no longer treated as deleted. They are listed under “Not syncing for now” in the sync status, where materials read from Canvas can be removed one by one or all at once.
- **API & MCP:** The HTTP-only grade list endpoint of the LMS integration is removed, and dismissing new assignments in the sync now takes assignment ids.

### Improved

- **Grades:** Import the grading scheme and dates from a course's syllabus on your LMS right from the gradebook.
- **Canvas:** Canvas assignments are saved in Semestra with each sync, so assignment details open instantly and stay available when Canvas can't be reached.

### Fixed

- **Files:** Files kept after a course material leaves Canvas or the course is unlinked are now fully your own, and files saved by Sem count as your own when checking for duplicates and organizing.
- **Canvas:** Announcements in the Canvas tab show their attachments.
- **Canvas:** Assignment status and due dates read the same in assignment details, to-dos and the Canvas tab; paper assignments stay under To do until they are due.
- **Canvas:** Files that only appear in modules while the Files tab is closed no longer flicker in and out of “Not syncing for now”.
- **Canvas:** The Canvas tab opens faster.
- **Canvas:** Faster course material sync: large courses come in with the first sync, saved files are downloaded only once, and the Canvas tab opens saved files from Semestra.
- **Canvas:** Course materials deleted on Canvas are now removed even when the course hides its Files or Pages page.
- **Canvas:** Sem, MCP and the app now agree on where each assignment stands: missing only when Canvas marks it missing, work handed in on paper is not counted as unsubmitted, and missing work that was later graded counts as graded.
- **Canvas:** Assignments now show every missing or late mark Canvas gives them, including work not yet submitted or handed in on paper, the same in assignment details, tasks, the Canvas tab and Sem.
- **Canvas:** When a course hides both its files and its pages, the sync now checks the pages too instead of spending every round on the files.
- **Self-hosting:** On servers shared by several people, background work now takes turns between users, so one person's large sync no longer delays everyone else.

## 2.6.0 (2026-11-20)

### New

- **Files:** Go back, forward or up one folder from buttons and keyboard shortcuts on the files page.
- **Canvas:** Every gradebook assessment that comes from Canvas now has a button to open its assignment details, and it shows the teacher's feedback when there is some; in the Canvas tab, assignment names underline on hover.

### Improved

- **Files:** File search now finds folders too, groups results by folder, file and content, and shows where each one is kept.

### Fixed

- **General:** Lists in the announcements page, the move-to-folder dialog and the import review now use a slimmer scrollbar that stays clear of the rounded corners.
- **General:** Fixed the clear button in search boxes showing as an emoji-like cross on some browsers.
- **Grades:** On narrower windows a course's grade summary moves above the gradebook, so assessment names no longer get squeezed out of the table.
- **Grades:** Long category names now wrap in the category menu and are truncated in the gradebook table, so they no longer overflow or overlap other columns.

## 2.5.0 (2026-11-20)

### New

- **Canvas:** Assignment details: open any Canvas assignment where you see it (Canvas tab, gradebook, tasks, calendar, announcements, notifications) to read its instructions, your submission and your instructor's feedback. Imported assignments stay readable when Canvas can't be reached.

## 2.4.1 (2026-11-20)

### Fixed

- **General:** Lists that update live no longer stop one change short when several changes arrive in quick succession.
- **General:** The sign-in page loads less code.
- **Sem:** Sem looks at LMS files through your course files, using the copy saved in Semestra when there is one.
- **Tasks:** Apple Reminders now connects to self-hosted servers that use plain http.
- **Files:** Saving course materials in Semestra no longer holds up syncing your other courses, and the list of files being read loads faster.
- **Files:** Switching a course back to reading materials from the LMS now stops copies that were still waiting to be saved.
- **Files:** Syncing many course materials at once puts less load on the app and server.
- **Files:** Downloading several files as a zip reads each file only once, and large selections no longer hit a limit.
- **Canvas:** The Canvas content display chosen in 2.0 is kept after upgrading and when restoring a 2.0 backup.
- **Canvas:** Course materials sync again when a Canvas title contains a slash or a link points to an email address, and names keep their full title.
- **Canvas:** Files saved from the Canvas page in 2.0 now follow the platform like other course materials and no longer appear twice.
- **Canvas:** Announcements open with the current list and unread marks, without first showing the ones from your last visit.
- **Canvas:** Programs linked to an LMS open with less to download in the background.
- **Plugins:** Pages with sticky notes load faster: the editor now loads only when you start editing a note.
- **Data:** Course materials restored from a backup keep following renames on the platform.

## 2.4.0 (2026-11-20)

### New

- **Canvas:** Choose how course materials sync when you connect Canvas or set up Semestra, before the first sync. Materials left after turning the sync off can be removed in one step.
- **API & MCP:** AI tools connected over MCP now use Sem's skills and working rules, so they follow the same steps as Sem.

### Fixed

- **General:** Long file, folder and course names no longer push dialogs wider than the window; they are shortened or wrapped instead.
- **Plugins:** Links in sticky notes open with a single click; start writing with the note's edit button or a double-click.
- **Settings:** Lists in settings, such as the import history, now fit the window: long names are shortened instead of pushing the last columns out of view.
- **Account:** Signing in again in the same browser no longer leaves an extra entry under signed-in devices.

## 2.3.0 (2026-11-19)

### New

- **Files:** The file list shows whether each course material is read from the LMS, being saved, saved, or saved as an older version, and why a save failed. Changing a course's storage setting now applies to all of its materials.
- **Canvas:** Course materials follow Canvas more reliably: renamed files keep your name through updates, files locked on Canvas stay until they open, removed materials can be restored all at once, and materials published again on Canvas come back.

### Improved

- **Sem:** Sem can save course materials in Semestra or stop saving them, process a file again and rename folders.
- **Sem:** Ask Sem which course materials were posted or updated on your LMS lately.
- **Terms & courses:** With the sidebar collapsed, the Courses icon lists the term's courses, so any course is one click away.

### Fixed

- **Files:** Files changed again before they are read are now read once, for the latest version, and restored backups only re-index files that were indexed before.

## 2.2.0 (2026-11-18)

### New

- **Canvas:** Course materials from Canvas now arrive in the same folders as on Canvas; use Organize to move materials synced earlier to match.
- **Canvas:** Course materials now offer one simple choice: read them from Canvas, or save them in Semestra so they still open after they are deleted on Canvas.

### Improved

- **Files:** File processing now shows as one sidebar line, listing each file with the option to stop it.
- **Files:** Organize puts loose files into your existing folders and moves materials that changed folders on Canvas.
- **Canvas:** Canvas sync settings are now in one place, and each course can adjust its own course materials.
- **Canvas:** A clearer sync status, with progress when you sync now.

### Fixed

- **Files:** Uploading a file the course already has now asks first, including Canvas materials read online and files still uploading.
- **Files:** Creating or renaming a folder to a name already used there shows a clear error on the name.
- **Import:** Importing a syllabus again no longer saves a second copy to the course files.
- **Canvas:** The announcements list and the open announcement now scroll separately, and the simplified view uses the full width of the page.
- **Canvas:** Sync status marks new course materials that match a file you uploaded yourself.

## 2.1.0 (2026-11-18)

### New

- **Sem:** Ask Sem to organize a course's files: it shows where each file would go and moves them after you approve.
- **Sem:** With a model that can see images, Sem can look at the pages of PDFs and images, for scans, charts, slides and handwriting that text alone misses.
- **Grades:** Read your instructor's comments and rubric scores for LMS assessments right in the gradebook.
- **Tasks:** Self-hosted: sync your tasks with Apple Reminders on iPhone, iPad and Mac.
- **Files:** Organize a course's loose files into folders such as Lectures and Past exams, and review every move before it happens.
- **Files:** Course materials from your LMS can be read online or kept as a local copy. New and changed materials show up in the sync status, and new ones are marked until you open them.
- **Files:** Scanned pages in synced course materials are no longer read by AI automatically; turn it on in Files settings when you want it.
- **Canvas:** Courses and terms have an Announcements page for reading LMS announcements, with a course filter on terms and search from the command palette.
- **Canvas:** The course info card lists the course's tools on other sites, such as Piazza and Gradescope.
- **Canvas:** Course materials from Canvas, including files, pages and recordings, now appear in the course's files, sorted into folders by type. They are read from Canvas when opened, or can be kept as offline copies.
- **Canvas:** Canvas materials whose type isn't clear from their name or place are now sorted into the right folder by your AI provider.
- **Plugins:** Sticky notes are redesigned: write and format right on the note, and add tables.
- **Account:** Redesigned account emails, with verification codes that are easier to read and copy, including in dark mode.

### Improved

- **Sem:** Sem reads LMS files and pages from your course files and cites them, and can still read saved announcements and feedback when the LMS can't be reached.
- **Sem:** Sem keeps the current term's breaks and holidays in mind when answering about dates and making plans.
- **Grades:** Instructor feedback from your LMS is saved in Semestra, so it stays readable after a course closes, and you're notified of new comments.
- **Files:** Download several files at once as a zip.
- **Files:** The files page remembers the open folder and file: back, forward and reload return there, and the address can be bookmarked.
- **Canvas:** Announcements are kept in Semestra with their own unread marks and stay readable when Canvas can't be reached; links and attachments in them open in Semestra.

### Fixed

- **General:** Links to other sites in PDFs, announcements and course info now ask before opening, like links in course files, and a trusted site is remembered everywhere.
- **Sem:** Sem reads long screenshots and images with transparent backgrounds more clearly, and large photos no longer make a reply fail.
- **Files:** Downloading several files now says when none of them could be read, and the zip lists any files it had to leave out.
- **Files:** The organize status line opens the review again when clicked.
- **Files:** The file preview has one place to open a file elsewhere: in a new tab or on the course's LMS.
- **Files:** Materials whose names fit more than one category are no longer filed into the wrong folder.
- **Canvas:** Course syncs and Sync now no longer wait for newly synced materials to be read.
- **Account:** Resetting a password now checks the code first, so a password that doesn't meet the requirements can be changed without a new code.

## 2.0.0 (2026-11-15)

### New

- **Sem:** Sem can ask you a question with a few options when it needs your choice, and its questions and change approvals now appear in place of the input box.
- **Sem:** Sem's page lists your conversations in a column beside the open one, like the Tasks page; the sidebar no longer shows recent chats.
- **Sem:** Reference course files with @, and use several skills in one message with /.
- **Sem:** Sem can search and reference your earlier conversations, and link to the one it drew on.
- **Sem:** Sem searches and reads everything in your Canvas courses, including page text, discussions and your teachers' feedback, and can tell you what is new across a term.
- **Grades:** The gradebook has a To-do column for checking off assessments, and an assessment's to-do shows its weight and score with a link back to the gradebook.
- **Grades:** Change several assessments at once: tick them to set a category or weight, split a total weight evenly, drop them from the grade, or delete them.
- **Grades:** Redesigned the grades page: filter and search assessments, see a forecast chart for the remaining work, and pick a target GPA from your scale. Forecasts now appear as soon as anything is graded.
- **Calendar:** To-dos appear in the calendar: check them off in place, drag them to another day, and create a to-do or an event from New.
- **Tasks:** New tasks recognize dates, times, priority marks and course codes typed in the title, such as “Fri 5pm APS105 lab report !!!”.
- **Notifications:** Notifications for new Canvas grades, assignment changes and announcements, and a daily reminder for habits.
- **Notifications:** System notifications: reminders before classes, events and due to-dos, a daily summary, and alerts for imports, Sem approvals and new sign-ins, with quiet hours.
- **Files:** The file preview is larger, with the file's contents on the left, a search for this file, page and zoom controls, and a recognized-text view for PDFs.
- **Files:** Select several files and folders to move or delete them together, pick a destination from the folder tree, or drag them onto a folder.
- **Canvas:** Assessments added by hand can be bound to Canvas assignments, and importing an assignment of the same name binds it instead of adding a duplicate.
- **Canvas:** The Canvas tab combines assignments, quizzes and grades into one list; grades already on Canvas come along when importing to the gradebook.
- **Canvas:** A notification points out new Canvas assignments, with one click to import or ignore them.
- **Canvas:** Importing Canvas assignments puts those worth points in the gradebook and the rest in to-dos, and saves right away unless something needs checking; a to-do can be added to the gradebook later.
- **Canvas:** To-dos of imported assignments are checked off once Canvas shows them submitted; this can be turned off in the integration settings.
- **Canvas:** The Canvas tab shows what you last saw right away and updates it in the background.
- **Canvas:** Linked courses now sync in the background: imported assignments follow Canvas, and you're only asked about new assignments, values changed on both sides, and the kinds of change you choose to review first. The sync's status, updates you can undo and a manual sync are in the sidebar.
- **Canvas:** Values you changed that no longer match Canvas are now easy to find and restore, from the sync panel or right where you edit them.
- **Account:** Sign in and confirm it's you with a passkey, and manage your passkeys in account settings.
- **Data:** Self-hosted servers: see, download and delete local OCR and search models under Settings → Data.
- **API & MCP:** See when a new MCP connection goes live, and review what each client has changed.
- **API & MCP:** Connect Semestra to ChatGPT and Claude by signing in, with no API token.
- **API & MCP:** The unused endpoint for reordering assessments (PUT /courses/{course_id}/assessment-order) has been removed.
- **API & MCP:** Schedule endpoints and MCP tools are organized by section: weekly times are listed and added through schedule.section.*, and integrations that used schedule.meeting.list or schedule.meeting.create_many need updating.
- **Self-hosting:** The `-ocr` image tags are no longer published; use the `-local` tags instead.
- **Self-hosting:** Behind the bundled Caddy or another reverse proxy, set SEMESTRA_TRUSTED_PROXY_HOPS=1 so sign-in limits see the real client address; FORWARDED_ALLOW_IPS is no longer used.

### Improved

- **General:** Tables now add entries from a button beside their heading instead of a row at the bottom.
- **General:** Page headers take less room, leaving more space for content.
- **General:** Redesigned onboarding: connect AI and your learning platform before creating your first term, go back to any earlier step, and review everything on a summary page.
- **Sem:** Auto Dream tidies Sem's memories in the background at most once a day, after a number of new conversations you choose.
- **Sem:** Ask Sem to compact the conversation.
- **Sem:** Suggested questions in new conversations now come from your deadlines, classes and grades, and can be personalized by the light-task model (can be turned off in settings).
- **Terms & courses:** The Clear selection button shows its Esc shortcut.
- **Terms & courses:** A year-long course's terms are now chosen as a start and end term, and instructors are listed in their own table in course settings.
- **Terms & courses:** Selecting rows in tables is smoother and works the same way everywhere, with Clear selection next to the batch actions.
- **Grades:** Every assessment with a due date has a to-do that follows it and is finished when the assessment is graded; the calendar shows each deadline once.
- **Grades:** Redesigned the assessment dialog with grouped fields and a switch for leaving an assessment out of the grade.
- **Calendar:** Canvas events in the calendar carry a Canvas mark and open in Canvas from their details.
- **Calendar:** Calendar item details open beside the item without covering the calendar, with clearer actions.
- **Calendar:** A course's schedule lists one row per section, expandable to its times; the section dialog edits times in a table and shows set weeks only when needed.
- **Calendar:** The course schedule groups sections by type, pre-fills the next section code, and can merge a section into an existing one with the same code.
- **Calendar:** Weeks are now set per section, so all times of a section always run in the same weeks.
- **Calendar:** Redesigned the meeting, event and cancel-or-move dialogs with grouped fields, a weekday picker and one-line time ranges.
- **Tasks:** New tasks are created in the list with due date, priority, course and flag set as you add them, from the New task button on the Tasks page, on Today and list cards, and on phones.
- **Tasks:** Tasks now expand into place when added and collapse smoothly when completed, deleted or moved, on computers and phones.
- **Import:** Calendar files are read by term: full calendar app exports work, classes spanning two terms are added to each, and every-other-week classes across a reading week are recognized.
- **Import:** The import review is one table by course, with problems marked where they occur and weight totals that include the gradebook. Closing the dialog keeps the import, and opening the same import again picks it up.
- **Import:** Imports keep going when you close them: the sidebar shows their progress, or why a file couldn't be read, and takes you back to where you left off. Nothing pops up when reading finishes.
- **Import:** The import review underlines values worth a second look, with the source text a click away.
- **Canvas:** Canvas assignment groups are imported into the course's existing grade categories, and remember where you moved them.
- **Canvas:** Canvas pages are easier to read, with clearer headings and tables, and modules show your progress at a glance.
- **AI:** When an AI feature can't run, it says why, such as no provider connected or a model that can't do it, with a direct way to fix it. A provider problem is pointed out without stopping you.
- **Settings:** API tokens, the MCP server and client permissions now share one API & MCP page; Integrations is renamed Learning platforms.
- **Settings:** Settings are easier to find: the top level is now called Global, and groups use the same names for programs, terms and courses.
- **Account:** Confirming it's you now starts with your easiest sign-in method, with other ways one click away.
- **Account:** Sensitive account actions now confirm it's you in place, with your password, an email code or Google, instead of signing you out.
- **Account:** Confirming it's you for sensitive account actions now appears up front in place of the form, so the dialog no longer changes size.
- **Data:** Backups made with 1.x can be restored.
- **API & MCP:** Connect Cursor, Claude Code, VS Code, Codex and other MCP clients from Settings in two steps, with the API token already filled in.
- **API & MCP:** Connect an MCP client or create an API token from one "New connection" button, with each client's icon in the token list.

### Fixed

- **General:** Pages fit beside the Sem panel on smaller screens instead of overflowing.
- **General:** Fixed sidebar status lines piling up several icons after their state changed.
- **General:** Performance improvements.
- **General:** Faster imports and updates involving many assessments or to-dos, and lighter calendar subscription refreshes.
- **General:** Pages open faster, and less is downloaded again after an update.
- **General:** Clearer, more consistent wording throughout the app: to-dos are now called tasks everywhere, and settings descriptions are shorter.
- **General:** Deleting terms, programs, folders and Sem conversations is faster, and uploading a backup no longer holds up other changes.
- **General:** The sign-in page loads faster.
- **General:** Dialogs keep their content while closing, expanding sections animate, and loading and error states look the same across the app.
- **General:** The page keeps its scroll position when the sidebar collapses, the Sem panel opens or the window is resized.
- **General:** Addresses that don't exist now show a friendly not-found page with a way back home.
- **General:** Fewer repeated requests after saving changes and when returning to the app.
- **General:** Faster first load: less code is downloaded before the first page appears.
- **General:** Fixed the loading screen with a collapsed sidebar and icon alignment in settings dropdowns.
- **General:** Add buttons above lists and tables now use the accent color, so they are easier to find.
- **General:** Unified the look of file drop areas across imports, backup restore, files and Sem; backup restore now says why a file was refused.
- **Sem:** An approved change that is still being applied no longer briefly shows as failed in another tab.
- **Sem:** Files you mention with @ count toward your storage, and mentioning the same file again in a chat takes no extra space.
- **Sem:** Fixed Sem and MCP clients failing to look up assessments by name in courses that use grading categories.
- **Sem:** Unsent messages and attachments in Sem are kept when you open settings, switch pages or close the panel, and Sem reopens the conversation you were in.
- **Sem:** Sem keeps conversation summaries after a failed request, handles long reading sessions better, and no longer loses a streaming answer when a conversation is renamed or pinned.
- **Sem:** Older conversations started on a course page now work in that course's term.
- **Sem:** When your session expires during a conversation, Sem asks you to sign in again and then continues.
- **Terms & courses:** Terms & courses and the term calendar no longer shift down after they load.
- **Terms & courses:** The LMS line on the course info card now fits on one line, and the card size switcher no longer has a squared-off edge.
- **Terms & courses:** After a program, term or course is deleted, including from Sem or another tab, the app moves straight to one that still exists, and your only program can no longer be deleted.
- **Terms & courses:** A term that was just created opens from its link instead of returning to the Program.
- **Terms & courses:** The sidebar shows a course's full title on hover only when the row shows its alias or code.
- **Grades:** Past-due assessments without a grade are no longer marked overdue; the upcoming card lists only deadlines still ahead.
- **Grades:** The forecast chart shows each assessment's full name without overlapping, labels the hidden GPA, and the grade breakdown's tooltip no longer slides in on hover.
- **Grades:** Grade forecasts are steadier when a category has only a few scores so far.
- **Grades:** Checking rows in the gradebook responds right away.
- **Grades:** An empty gradebook offers to import from the syllabus.
- **Grades:** With grades hidden, revealing a chart no longer changes the card's height.
- **Grades:** Hide grades now also masks percentages and shows a value when you hover over it, and gradebook due dates are shorter.
- **Calendar:** Exported timetable images and PDFs now carry the Semestra mark.
- **Calendar:** Removed redundant hover tooltips from the calendar and timetable pages.
- **Calendar:** Changing a section to a code that is already taken no longer fails with an unknown error.
- **Calendar:** Expanding a section in the course schedule no longer shifts the table, and its times slide open smoothly.
- **Tasks:** On a phone, a task change that can't be saved now says so and goes back to what was saved.
- **Tasks:** Fixed section headings overlapping the previous group's last task on phones.
- **Tasks:** The new task row is spaced from the task above it.
- **Tasks:** The tasks page opens the last viewed list without loading other lists first.
- **Notifications:** Turning notifications on or off for this device no longer shifts the settings layout.
- **Notifications:** Classes, events and to-dos moved to a new time are reminded again at the new time.
- **Notifications:** Reminders now follow changes to term dates, breaks and the program time zone right away, and keep arriving after the browser renews its subscription.
- **Files:** Headings and search snippets from PDFs no longer show Markdown symbols such as asterisks.
- **Files:** Files that finish processing while you switch search models are indexed again with the new model.
- **Files:** Files whose processing was stopped or interrupted no longer stay in processing; they show why and can be processed again.
- **Files:** Fixed scanned files failing to process with on-server OCR.
- **Files:** Uploading or processing files in one course no longer reloads the file lists of other courses.
- **Files:** Searching selected files now stays within the current term or course.
- **Files:** File preview now supports custom zoom levels and Ctrl/⌘ + scroll zoom, and wide tables no longer overflow.
- **Files:** Course files and Canvas files open in the same preview, with actions at the bottom; a failed import shows a short message instead of a full-size error.
- **Files:** Storage quota is enforced the same way for course files, import uploads and Sem attachments, including uploads made at the same time.
- **Import:** Fixed a calendar file import dropping a class whose time changed partway through the term.
- **Import:** Importing the same syllabus again no longer duplicates its deadline tasks and calendar events.
- **Import:** An interrupted import resumes without reading files it already read, avoiding repeat AI charges.
- **Import:** Sources quoted from scanned pages of an imported document now point to the right page.
- **Import:** Syllabus dates such as "Week 5, Friday" or "Oct 3" now resolve when importing into a course, and dates far outside the term are flagged for review.
- **Import:** Imports show when they are waiting for course files, and an import that found the course already up to date is no longer listed as failed.
- **Canvas:** A part of a course the instructor hid in Canvas now says so instead of failing to load.
- **Canvas:** Long assignment names in the Canvas tab now stay on one line next to their icon instead of pushing it onto its own line.
- **Canvas:** Links and images in Canvas pages and announcements now open on Canvas instead of a "Page not found" screen.
- **Canvas:** After a course is linked to a different Canvas course, the previous course's content no longer shows.
- **Canvas:** The Canvas assignments table now says in words whether each assignment is in the gradebook, in to-dos or not added, with a link to it.
- **Canvas:** Fixed missed announcement notifications, all-day events landing on the previous day, and repeated assignment changes not being notified again.
- **Canvas:** Ignored assignments no longer reappear in courses with many assignments.
- **Canvas:** Importing assignments from Canvas always opens the import review first, so you can choose each one's category and edit it before anything is saved. The sync panel also shows a clear Reconnect button when the connection has expired.
- **Canvas:** Sync questions are now answered one field at a time, and a value you keep can still be restored to the Canvas value later.
- **Canvas:** The sidebar status lines now animate smoothly when their state changes.
- **AI:** AI providers are no longer marked unreachable by errors unrelated to the provider, and model lists load faster.
- **AI:** Adding a model provider links to its documentation, and unnamed compatible endpoints are named in your language.
- **Settings:** Reduce motion now applies to all animations, including progress bars and card effects.
- **Settings:** Settings groups now open with their content in place, without loading spinners or the page shifting as it loads.
- **Data:** Stopping a backup export or restore no longer reports an error; a stopped restore can be started again.
- **Data:** Restoring an older backup keeps your Hide grades setting.
- **API & MCP:** On servers without HTTPS, such as most self-hosted ones, Claude Desktop connects with an API token again.
- **API & MCP:** Import sessions report the waiting_files and up_to_date states, and Sem's approval cards report executing.
- **API & MCP:** Added an endpoint that lists all course links of a program, and an option to include active jobs when listing jobs.
- **API & MCP:** The copy button for MCP connection settings now works on a self-hosted instance opened over http.
- **API & MCP:** API tokens follow the same limits on REST endpoints as over MCP: deleting needs the "Delete data" permission, and settings only you may change stay protected.
- **API & MCP:** When a tool fails on the server, Sem and MCP clients are told to get the information another way instead of retrying.
- **Self-hosting:** Lower memory use with local embedding, and faster repeated searches and attachment cleanup.
- **Self-hosting:** LMS syncing runs on workers of its own (`SEMESTRA_JOB_BACKGROUND_CONCURRENCY`), so uploads and imports never wait behind it.
- **Self-hosting:** Self-hosted servers use less memory, and the images are slightly smaller.
- **Self-hosting:** A local embedding model that fails no longer interrupts search and indexing for other users of the server.
- **Self-hosting:** Link-local and cloud metadata addresses are now always blocked for outbound requests, even when private network access is allowed.
- **Self-hosting:** A self-hosted instance opened over plain http from another device on the network now loads, and copy buttons and duplicate-upload detection work there too.

## 2.0.0-beta.10 (2026-11-14)

### New

- **API & MCP:** See when a new MCP connection goes live, and review what each client has changed.
- **API & MCP:** Connect Semestra to ChatGPT and Claude by signing in, with no API token.

### Improved

- **General:** Page headers take less room, leaving more space for content.
- **Terms & courses:** The Clear selection button shows its Esc shortcut.
- **Import:** Imports keep going when you close them: the sidebar shows their progress, or why a file couldn't be read, and takes you back to where you left off. Nothing pops up when reading finishes.
- **Import:** The import review underlines values worth a second look, with the source text a click away.
- **Canvas:** Canvas pages are easier to read, with clearer headings and tables, and modules show your progress at a glance.
- **AI:** When an AI feature can't run, it says why, such as no provider connected or a model that can't do it, with a direct way to fix it. A provider problem is pointed out without stopping you.

### Fixed

- **General:** Performance improvements.
- **General:** Pages open faster, and less is downloaded again after an update.
- **General:** Clearer, more consistent wording throughout the app: to-dos are now called tasks everywhere, and settings descriptions are shorter.
- **General:** The sign-in page loads faster.
- **General:** The page keeps its scroll position when the sidebar collapses, the Sem panel opens or the window is resized.
- **Sem:** Files you mention with @ count toward your storage, and mentioning the same file again in a chat takes no extra space.
- **Terms & courses:** After a program, term or course is deleted, including from Sem or another tab, the app moves straight to one that still exists, and your only program can no longer be deleted.
- **Terms & courses:** A term that was just created opens from its link instead of returning to the Program.
- **Grades:** Checking rows in the gradebook responds right away.
- **Grades:** An empty gradebook offers to import from the syllabus.
- **Grades:** With grades hidden, revealing a chart no longer changes the card's height.
- **Grades:** Hide grades now also masks percentages and shows a value when you hover over it, and gradebook due dates are shorter.
- **Canvas:** After a course is linked to a different Canvas course, the previous course's content no longer shows.
- **Canvas:** Ignored assignments no longer reappear in courses with many assignments.
- **Canvas:** The sidebar status lines now animate smoothly when their state changes.
- **AI:** Adding a model provider links to its documentation, and unnamed compatible endpoints are named in your language.
- **Settings:** Settings groups now open with their content in place, without loading spinners or the page shifting as it loads.
- **Data:** Restoring an older backup keeps your Hide grades setting.
- **Self-hosting:** LMS syncing runs on workers of its own (`SEMESTRA_JOB_BACKGROUND_CONCURRENCY`), so uploads and imports never wait behind it.

## 2.0.0-beta.9 (2026-11-12)

### New

- **Sem:** Reference course files with @, and use several skills in one message with /.
- **Grades:** Change several assessments at once: tick them to set a category or weight, split a total weight evenly, drop them from the grade, or delete them.

### Improved

- **Terms & courses:** Selecting rows in tables is smoother and works the same way everywhere, with Clear selection next to the batch actions.

### Fixed

- **General:** Fixed the loading screen with a collapsed sidebar and icon alignment in settings dropdowns.
- **Calendar:** Exported timetable images and PDFs now carry the Semestra mark.
- **Files:** File preview now supports custom zoom levels and Ctrl/⌘ + scroll zoom, and wide tables no longer overflow.

## 2.0.0-beta.8 (2026-11-12)

### New

- **Tasks:** New tasks recognize dates, times, priority marks and course codes typed in the title, such as “Fri 5pm APS105 lab report !!!”.
- **Canvas:** The Canvas tab shows what you last saw right away and updates it in the background.
- **Canvas:** Linked courses now sync in the background: imported assignments follow Canvas, and you're only asked about new assignments, values changed on both sides, and the kinds of change you choose to review first. The sync's status, updates you can undo and a manual sync are in the sidebar.
- **Canvas:** Values you changed that no longer match Canvas are now easy to find and restore, from the sync panel or right where you edit them.

### Fixed

- **Tasks:** Fixed section headings overlapping the previous group's last task on phones.
- **Canvas:** Importing assignments from Canvas always opens the import review first, so you can choose each one's category and edit it before anything is saved. The sync panel also shows a clear Reconnect button when the connection has expired.
- **Canvas:** Sync questions are now answered one field at a time, and a value you keep can still be restored to the Canvas value later.

## 2.0.0-beta.7 (2026-11-11)

### New

- **Files:** The file preview is larger, with the file's contents on the left, a search for this file, page and zoom controls, and a recognized-text view for PDFs.

### Fixed

- **Terms & courses:** The LMS line on the course info card now fits on one line, and the card size switcher no longer has a squared-off edge.
- **Grades:** Grade forecasts are steadier when a category has only a few scores so far.
- **Files:** Headings and search snippets from PDFs no longer show Markdown symbols such as asterisks.
- **Canvas:** Long assignment names in the Canvas tab now stay on one line next to their icon instead of pushing it onto its own line.

## 2.0.0-beta.6 (2026-11-10)

### Fixed

- **API & MCP:** The copy button for MCP connection settings now works on a self-hosted instance opened over http.
- **Self-hosting:** A self-hosted instance opened over plain http from another device on the network now loads, and copy buttons and duplicate-upload detection work there too.

## 2.0.0-beta.5 (2026-11-10)

### New

- **Canvas:** Assessments added by hand can be bound to Canvas assignments, and importing an assignment of the same name binds it instead of adding a duplicate.
- **Self-hosting:** The `-ocr` image tags are no longer published; use the `-local` tags instead.

### Improved

- **Sem:** Auto Dream tidies Sem's memories in the background at most once a day, after a number of new conversations you choose.
- **Grades:** Redesigned the assessment dialog with grouped fields and a switch for leaving an assessment out of the grade.
- **Calendar:** Redesigned the meeting, event and cancel-or-move dialogs with grouped fields, a weekday picker and one-line time ranges.
- **Canvas:** Canvas assignment groups are imported into the course's existing grade categories, and remember where you moved them.

### Fixed

- **Sem:** Fixed Sem and MCP clients failing to look up assessments by name in courses that use grading categories.
- **API & MCP:** When a tool fails on the server, Sem and MCP clients are told to get the information another way instead of retrying.
- **Self-hosting:** Self-hosted servers use less memory, and the images are slightly smaller.

## 2.0.0-beta.4 (2026-11-09)

### Improved

- **General:** Redesigned onboarding: connect AI and your learning platform before creating your first term, go back to any earlier step, and review everything on a summary page.
- **Calendar:** Calendar item details open beside the item without covering the calendar, with clearer actions.

## 2.0.0-beta.3 (2026-11-08)

### New

- **Sem:** Sem can search and reference your earlier conversations, and link to the one it drew on.

### Improved

- **Sem:** Ask Sem to compact the conversation.
- **Account:** Confirming it's you for sensitive account actions now appears up front in place of the form, so the dialog no longer changes size.
- **API & MCP:** Connect an MCP client or create an API token from one "New connection" button, with each client's icon in the token list.

### Fixed

- **General:** Add buttons above lists and tables now use the accent color, so they are easier to find.

## 2.0.0-beta.2 (2026-11-08)

### New

- **Sem:** Sem searches and reads everything in your Canvas courses, including page text, discussions and your teachers' feedback, and can tell you what is new across a term.

### Improved

- **Calendar:** The course schedule groups sections by type, pre-fills the next section code, and can merge a section into an existing one with the same code.
- **Account:** Sensitive account actions now confirm it's you in place, with your password, an email code or Google, instead of signing you out.
- **API & MCP:** Connect Cursor, Claude Code, VS Code, Codex and other MCP clients from Settings in two steps, with the API token already filled in.

### Fixed

- **Sem:** Unsent messages and attachments in Sem are kept when you open settings, switch pages or close the panel, and Sem reopens the conversation you were in.
- **Terms & courses:** The sidebar shows a course's full title on hover only when the row shows its alias or code.
- **Grades:** The forecast chart shows each assessment's full name without overlapping, labels the hidden GPA, and the grade breakdown's tooltip no longer slides in on hover.
- **Calendar:** Removed redundant hover tooltips from the calendar and timetable pages.
- **Calendar:** Changing a section to a code that is already taken no longer fails with an unknown error.
- **Calendar:** Expanding a section in the course schedule no longer shifts the table, and its times slide open smoothly.
- **Canvas:** A part of a course the instructor hid in Canvas now says so instead of failing to load.

## 2.0.0-beta.1 (2026-11-08)

### New

- **API & MCP:** The unused endpoint for reordering assessments (PUT /courses/{course_id}/assessment-order) has been removed.
- **Self-hosting:** Behind the bundled Caddy or another reverse proxy, set SEMESTRA_TRUSTED_PROXY_HOPS=1 so sign-in limits see the real client address; FORWARDED_ALLOW_IPS is no longer used.

### Improved

- **Terms & courses:** A year-long course's terms are now chosen as a start and end term, and instructors are listed in their own table in course settings.
- **Import:** Calendar files are read by term: full calendar app exports work, classes spanning two terms are added to each, and every-other-week classes across a reading week are recognized.
- **Settings:** API tokens, the MCP server and client permissions now share one API & MCP page; Integrations is renamed Learning platforms.

### Fixed

- **General:** Faster imports and updates involving many assessments or to-dos, and lighter calendar subscription refreshes.
- **General:** Deleting terms, programs, folders and Sem conversations is faster, and uploading a backup no longer holds up other changes.
- **General:** Dialogs keep their content while closing, expanding sections animate, and loading and error states look the same across the app.
- **General:** Fewer repeated requests after saving changes and when returning to the app.
- **General:** Faster first load: less code is downloaded before the first page appears.
- **Sem:** An approved change that is still being applied no longer briefly shows as failed in another tab.
- **Sem:** Sem keeps conversation summaries after a failed request, handles long reading sessions better, and no longer loses a streaming answer when a conversation is renamed or pinned.
- **Sem:** Older conversations started on a course page now work in that course's term.
- **Sem:** When your session expires during a conversation, Sem asks you to sign in again and then continues.
- **Tasks:** The tasks page opens the last viewed list without loading other lists first.
- **Notifications:** Turning notifications on or off for this device no longer shifts the settings layout.
- **Notifications:** Reminders now follow changes to term dates, breaks and the program time zone right away, and keep arriving after the browser renews its subscription.
- **Files:** Files that finish processing while you switch search models are indexed again with the new model.
- **Files:** Files whose processing was stopped or interrupted no longer stay in processing; they show why and can be processed again.
- **Files:** Fixed scanned files failing to process with on-server OCR.
- **Files:** Uploading or processing files in one course no longer reloads the file lists of other courses.
- **Files:** Searching selected files now stays within the current term or course.
- **Files:** Storage quota is enforced the same way for course files, import uploads and Sem attachments, including uploads made at the same time.
- **Import:** Fixed a calendar file import dropping a class whose time changed partway through the term.
- **Import:** Importing the same syllabus again no longer duplicates its deadline tasks and calendar events.
- **Import:** An interrupted import resumes without reading files it already read, avoiding repeat AI charges.
- **Import:** Sources quoted from scanned pages of an imported document now point to the right page.
- **Import:** Syllabus dates such as "Week 5, Friday" or "Oct 3" now resolve when importing into a course, and dates far outside the term are flagged for review.
- **Import:** Imports show when they are waiting for course files, and an import that found the course already up to date is no longer listed as failed.
- **Canvas:** Fixed missed announcement notifications, all-day events landing on the previous day, and repeated assignment changes not being notified again.
- **AI:** AI providers are no longer marked unreachable by errors unrelated to the provider, and model lists load faster.
- **Settings:** Reduce motion now applies to all animations, including progress bars and card effects.
- **Data:** Stopping a backup export or restore no longer reports an error; a stopped restore can be started again.
- **API & MCP:** Import sessions report the waiting_files and up_to_date states, and Sem's approval cards report executing.
- **API & MCP:** Added an endpoint that lists all course links of a program, and an option to include active jobs when listing jobs.
- **API & MCP:** API tokens follow the same limits on REST endpoints as over MCP: deleting needs the "Delete data" permission, and settings only you may change stay protected.
- **Self-hosting:** Lower memory use with local embedding, and faster repeated searches and attachment cleanup.
- **Self-hosting:** A local embedding model that fails no longer interrupts search and indexing for other users of the server.
- **Self-hosting:** Link-local and cloud metadata addresses are now always blocked for outbound requests, even when private network access is allowed.

## 2.0.0-beta.0 (2026-11-08)

### New

- **Sem:** Sem can ask you a question with a few options when it needs your choice, and its questions and change approvals now appear in place of the input box.
- **Sem:** Sem's page lists your conversations in a column beside the open one, like the Tasks page; the sidebar no longer shows recent chats.
- **Grades:** The gradebook has a To-do column for checking off assessments, and an assessment's to-do shows its weight and score with a link back to the gradebook.
- **Grades:** Redesigned the grades page: filter and search assessments, see a forecast chart for the remaining work, and pick a target GPA from your scale. Forecasts now appear as soon as anything is graded.
- **Calendar:** To-dos appear in the calendar: check them off in place, drag them to another day, and create a to-do or an event from New.
- **Notifications:** Notifications for new Canvas grades, assignment changes and announcements, and a daily reminder for habits.
- **Notifications:** System notifications: reminders before classes, events and due to-dos, a daily summary, and alerts for imports, Sem approvals and new sign-ins, with quiet hours.
- **Files:** Select several files and folders to move or delete them together, pick a destination from the folder tree, or drag them onto a folder.
- **Canvas:** The Canvas tab combines assignments, quizzes and grades into one list; grades already on Canvas come along when importing to the gradebook.
- **Canvas:** A notification points out new Canvas assignments, with one click to import or ignore them.
- **Canvas:** Importing Canvas assignments puts those worth points in the gradebook and the rest in to-dos, and saves right away unless something needs checking; a to-do can be added to the gradebook later.
- **Canvas:** To-dos of imported assignments are checked off once Canvas shows them submitted; this can be turned off in the integration settings.
- **Data:** Self-hosted servers: see, download and delete local OCR and search models under Settings → Data.
- **API & MCP:** Schedule endpoints and MCP tools are organized by section: weekly times are listed and added through schedule.section.*, and integrations that used schedule.meeting.list or schedule.meeting.create_many need updating.

### Improved

- **General:** Tables now add entries from a button beside their heading instead of a row at the bottom.
- **Sem:** Suggested questions in new conversations now come from your deadlines, classes and grades, and can be personalized by the light-task model (can be turned off in settings).
- **Grades:** Every assessment with a due date has a to-do that follows it and is finished when the assessment is graded; the calendar shows each deadline once.
- **Calendar:** Canvas events in the calendar carry a Canvas mark and open in Canvas from their details.
- **Calendar:** A course's schedule lists one row per section, expandable to its times; the section dialog edits times in a table and shows set weeks only when needed.
- **Calendar:** Weeks are now set per section, so all times of a section always run in the same weeks.
- **Tasks:** New tasks are created in the list with due date, priority, course and flag set as you add them, from the New task button on the Tasks page, on Today and list cards, and on phones.
- **Tasks:** Tasks now expand into place when added and collapse smoothly when completed, deleted or moved, on computers and phones.
- **Import:** The import review is one table by course, with problems marked where they occur and weight totals that include the gradebook. Closing the dialog keeps the import, and opening the same import again picks it up.
- **Settings:** Settings are easier to find: the top level is now called Global, and groups use the same names for programs, terms and courses.
- **Data:** Backups made with 1.x can be restored.

### Fixed

- **General:** Addresses that don't exist now show a friendly not-found page with a way back home.
- **General:** Unified the look of file drop areas across imports, backup restore, files and Sem; backup restore now says why a file was refused.
- **Grades:** Past-due assessments without a grade are no longer marked overdue; the upcoming card lists only deadlines still ahead.
- **Tasks:** The new task row is spaced from the task above it.
- **Notifications:** Classes, events and to-dos moved to a new time are reminded again at the new time.
- **Files:** Course files and Canvas files open in the same preview, with actions at the bottom; a failed import shows a short message instead of a full-size error.
- **Canvas:** Links and images in Canvas pages and announcements now open on Canvas instead of a "Page not found" screen.
- **Canvas:** The Canvas assignments table now says in words whether each assignment is in the gradebook, in to-dos or not added, with a link to it.

## 1.15.0 (2026-11-06)

### New

- **Terms & courses:** Switching to another course now keeps the open tab; turn this off in Settings → Preferences → Navigation.
- **Canvas:** The Canvas tab can show pages, announcements, assignment descriptions and the syllabus in Canvas style, with a default display setting and a switch on the page.

### Improved

- **Files:** PDF previews scroll continuously through the whole document.
- **Files:** A term's files page shows each course as a folder, with one upload button for the open course.

### Fixed

- **General:** The status bar no longer reports background tasks that finished together as failed.
- **General:** The Semestra icon now appears on browser tabs.
- **Grades:** Grade breakdown details now appear below the chart instead of covering it, and the weight total warning is gone.

## 1.14.1 (2026-11-06)

### Fixed

- **Self-hosting:** Fixed self-hosted Docker instances failing to save Canvas connections and AI provider keys.

## 1.14.0 (2026-11-05)

### New

- **AI:** Background tasks wait out provider rate limits and show when they are waiting. Each provider can limit how many requests run at once.
- **AI:** Each AI task can set its own output limit under Advanced, also when its model is on Auto.
- **AI:** Changing the search model asks for confirmation when files already have search vectors that would be rebuilt.
- **AI:** The model picker shows each on-server model's size, speed and accuracy, and on-server OCR models download only when first needed.

### Fixed

- **General:** Command palette submenu arrows now align to the right edge, and the ask row reads "Sem:".
- **Files:** Improved search accuracy for common embedding models, smaller Gemini vectors, and support for services that accept only small batches.
- **Files:** Search falls back to keywords within seconds when the embedding model is slow.
- **Import:** Long syllabi and scanned documents import reliably, and reading them is faster and cheaper.
- **Self-hosting:** Rebuilding search indexes and downloading models no longer hold up imports and new files.
- **Self-hosting:** Faster local OCR and local search when users choose different models.

## 1.13.0 (2026-11-04)

### New

- **Self-hosting:** Self-hosted servers can run search embedding models locally, so file search works without an AI provider. Choose a built-in model or any Hugging Face model with an ONNX version. The default image is now tagged -local; the -ocr tag still works.

### Fixed

- **General:** Finished background tasks now stay in the status bar for about 15 seconds, and while the task list is open.
- **Calendar:** Polished the calendar: rounded month and agenda views, cleaner all-day events and week numbers, and clearer date ranges.
- **Settings:** Closing settings after following a link to another settings page now closes the dialog in one step.

## 1.12.0 (2026-11-04)

### New

- **Settings:** Search settings, with matching options shown and highlighted in place.
- **Settings:** Switch between light, dark and system themes from the account menu or the command palette.

### Fixed

- **Plugins:** Pressing Esc on the uninstall confirmation closes only the confirmation, never the plugin details behind it.

## 1.11.3 (2026-11-03)

### Fixed

- **Calendar:** The calendar now runs on FullCalendar 7, and the agenda view no longer shows each course dot twice.

## 1.11.2 (2026-11-03)

### Fixed

- **AI:** Corrected the descriptions of the Sem and light-task purposes in model settings.

## 1.11.1 (2026-11-03)

### Fixed

- **Canvas:** Self-hosted instances can connect Canvas with a school account instead of a personal access token.

## 1.11.0 (2026-11-01)

### Improved

- **General:** Card settings now look like the rest of Settings, and every form dialog has a Cancel button next to its main action.
- **Calendar:** Calendar export is now a menu with image or PDF (with a live preview), calendar file and subscription link.
- **Calendar:** Each program now has one calendar subscription link that you can copy any time, change what it includes, or reset.
- **Calendar:** The calendar week view now matches the timetable's look.

### Fixed

- **General:** Clearer, more consistent wording across the interface.
- **Sem:** Fixed an error when opening a confirmed step. Steps now open only to show what changed or why they failed.
- **Calendar:** Fixed the week number in the calendar, the day order in exported images for Sunday-start weeks, and the time format in month view.
- **Account:** Limited how many times a sign-in code can be checked for one email address per day, to better protect accounts.

## 1.10.0 (2026-10-31)

### New

- **Settings:** Choose which page Semestra opens on, including where you left off.

### Improved

- **General:** The sidebar now holds the current term's pages and courses, with a term switcher above them; term pages no longer have a tab bar.
- **Overview & Today:** Cards make better use of their space: small cards drop the title row, long lists fade at the edge to show they scroll, and schedule entries open with a click.
- **Terms & courses:** Read a course's details from a file such as its syllabus in the course settings: pick a file, check the changes, apply.
- **Grades:** Clearer GPA cards: the overview adds a GPA bar for each term, and the charts line up across terms.
- **Calendar:** The week card now shows the coming days starting from yesterday, sized to fit your classes.
- **Calendar:** The course schedule is reorganized into weekly meetings, one-off events and cancellations, sections can be switched on or off as a whole, and you can now cancel or move a single class from it.
- **Tasks:** Task lists are shown in a column on the Tasks page instead of the sidebar.
- **Files:** Upload files from a term's Files page by choosing a course or dropping them on its section, and drop files on a folder to upload into it.
- **Plugins:** The habit calendar is now part of the habit card: check in on the ring and review past weeks beside it. Existing calendar cards are converted automatically.

### Fixed

- **Sem:** Fixed the last characters of an edited message sometimes being dropped when it was sent with Enter.
- **Files:** Fixed a stray horizontal scrollbar under the file list.
- **Import:** Reading a syllabus with Claude models works again, and is faster: course info, grading and schedule are read side by side.

## 1.9.0 (2026-10-30)

### New

- **API & MCP:** MCP tools are streamlined: adding items always takes a list, and failed calls include a hint on what to do next.

### Fixed

- **Sem:** Sem's tool definitions are leaner, so each request uses less context.
- **Sem:** Token counts now show in k and M, and the context usage bar no longer shows stray lines.
- **Sem:** Sem picks the right tools more reliably and recovers from failed actions with clearer guidance.
- **API & MCP:** API reference pages in the docs load faster.

## 1.8.0 (2026-10-30)

### Improved

- **Overview & Today:** Cards show a skeleton while they load.
- **Terms & courses:** Every "Add course" button now offers the same choices as the new-term wizard: enter courses manually, continue a full-year course from last term, or import them from a calendar file, syllabus, screenshot, pasted text or your LMS.

### Fixed

- **General:** Performance improvements.
- **Sem:** When no AI provider is set up, Sem shows the setup prompt directly instead of briefly showing the chat first.
- **AI:** The provider list in the Add provider dialog now fills the full width.
- **AI:** When adding a known compatible service, its address, model and capabilities now sit under a lighter "Endpoint settings" section.

## 1.7.0 (2026-10-29)

### New

- **General:** On a phone, Semestra opens a simpler app with Today, Tasks and Sem, and it can be added to your home screen.

## 1.6.0 (2026-10-28)

### New

- **AI:** OCR of scanned pages has its own model setting, so you can use a cheaper model than the one for images.
- **Self-hosting:** Self-hosted servers read scanned PDFs and photos on their own with PaddleOCR (also in Docker on a Mac), without calling any AI model, and each user can pick the OCR model in settings. A model downloads the first time it is needed, and you can watch its progress.

## 1.5.0 (2026-10-28)

### New

- **Files:** You can turn off automatic indexing of new files for a Program or a course, and index a file only when you need it.

### Improved

- **Sem:** Hover the context ring to see what fills the conversation, and compact it from the bottom of that card; while it compacts, the messages being summarized fade in place.
- **Terms & courses:** When you sign up you can choose "Add later" instead of creating your first term, and add it from Terms & courses once the term starts.
- **Tasks:** A task you check off now stays in place for 5 seconds with a short animation before it moves to Completed, so you can uncheck it if you tapped by mistake.

### Fixed

- **Terms & courses:** The number of weeks shown next to a term's dates now counts calendar weeks, so a term that starts mid-week is no longer a week short.
- **Files:** When a file can't be processed, the file list says why next to the retry button.
- **Files:** While a file is being processed, the file list shows which step it is on (such as reading pages 12/48) next to its progress bar.
- **Account:** The "Continue with Google" button on the sign-in page no longer overlaps the "or" divider or shows a white box in dark mode, and it now matches the width of the form.

## 1.4.0 (2026-10-27)

### Improved

- **Terms & courses:** Creating a term now takes two steps: pick the term's dates in one range calendar that shows the number of weeks, edit breaks in a table, and create the term right from the course list, where continuing year-long courses and each imported course's source are shown. Date pickers now follow your language and first day of the week.
- **Import:** Add from a syllabus, screenshot or calendar file right in each page's Add menu, read a file already in the course with "Read with AI…", and watch each file's upload progress.
- **Canvas:** Link a course to Canvas from its settings by searching one list, with the matching course suggested first, and see its status and actions in a single row.
- **Settings:** The "What's new" dialog and the release notes in Settings → About mark New, Improved and Fixed with their own icon and color, and within each, notes are listed under the part of the app they are about.

### Fixed

- **General:** While the app loads, an outline of the sidebar (or the Semestra logo) shows right away instead of a blank page.
- **General:** The app downloads less code when it starts and asks for your data sooner, so it opens faster on slow connections.
- **General:** Pages opened from a link or after a refresh show their data sooner, and the term calendar shows a week's classes as soon as you move to it.
- **General:** Pages stay responsive in the seconds after they load, and changing a preference no longer reloads your preferences twice.
- **Sem:** The Sem side panel opens faster, and the full Sem page shows your conversation list sooner.
- **Overview & Today:** Cards on Today and on a term's overview show their content sooner.
- **Tasks:** Selecting and checking off tasks in a long list responds faster, and task due dates show weekdays in the app's language.
- **Canvas:** In the Canvas tab's assignments, the columns no longer shift when you open an assignment or fold a group.
- **Canvas:** In the Canvas tab, assignments you already imported now show a dimmed checkbox, so it is clear they can't be ticked again.

## 1.3.0 (2026-10-27)

### New

- **Sem:** See how full a conversation is and compact it yourself, from the ring by the input or with /compact, keeping what you name. Compacted turns are marked and their summary can be opened.
- **Sem:** Skills picked with / and courses or terms picked with @ now show as chips right in the text you type, and in your sent messages.
- **AI:** The AI usage page can now show just today's requests, tokens and estimated cost.
- **Settings:** The theme previews in Settings → Preferences now show a more detailed mini app and follow your accent color in all three modes, and picking an accent color plays a short focus animation.
- **Data:** Settings → Data now shows how much of your storage you use, what takes the space (by course or file type), and how much data your account holds.

### Improved

- **Overview & Today:** Drag a card's corner to resize it, click a card to change its size, settings or remove it, see card contents while editing, and get more columns on large screens instead of stretched cards.
- **Grades:** The term grades page now matches the course gradebook, with a breakdown ring of each course's credits, the term GPA beside it, and a Plan mode where you type the final percentages you expect and set a term GPA to aim for.
- **Canvas:** Files show their size and last update in columns and can be sorted by name, size or date.
- **Canvas:** A cleaner course menu with icons and an "Open in Canvas" group, scores and status badges for assignments, quizzes and grades, overdue module items marked, and announcement previews.
- **AI:** AI providers and LMS connections show brand logos and short statuses, adding DeepSeek, Kimi, Qwen or OpenRouter only asks for a key, and each AI task picks its model from one searchable list.
- **AI:** The Permissions page now covers both Sem and MCP clients. Choose whether Sem asks before every change, by module, or never, and turn on deleting for MCP clients in the same place.

### Fixed

- **General:** Course, habit and sticky-note color pickers now use the same animated swatches as the accent color, and the selection ring settles a little faster.
- **General:** Closing a dialog no longer makes the blurred background flash back for a moment.
- **General:** The "Add term" picker in the sidebar and the level path in settings keep a small gap between highlighted rows again.
- **Sem:** An approved change and the answer after it can be followed after a reload or in another tab, and a slow title no longer holds up the answer.
- **Sem:** Long conversations keep more of what was said, since what earlier lookups returned is cleared before anything is summarized, and pressing Stop while compacting ends the turn and keeps the history as it was.
- **Sem:** A change you approve after the conversation has moved on is no longer lost when you regenerate or edit a message.
- **Sem:** Sem keeps trying to learn from a conversation while your AI provider is unreachable, instead of giving up after a few tries.
- **Sem:** With providers that reuse tool call ids, approvals and steps now match the right answer.
- **Sem:** A scanned PDF page that cannot be rendered is noted in the conversation instead of breaking the answer.
- **Sem:** The slash commands in the skills menu now line up at the right edge.
- **Overview & Today:** Cards no longer wiggle, resizing from the corner is smoother, every card resizes from its bottom-right corner, and removing a card asks first.
- **Overview & Today:** A dragged card now follows the pointer smoothly instead of jumping from cell to cell.
- **Grades:** "Group by category" and "Count unfinished" in the gradebook are now switches, so it is clear whether they are on.
- **Grades:** The preset picker in GPA settings now shows the conversion table in use, and picking another preset switches the table after a confirmation.
- **Import:** Long syllabi are no longer cut off and reported as having no useful information, and an AI provider account out of credit now says so.
- **Canvas:** Previewing, downloading and saving Canvas files works again, and images inside Canvas pages load.
- **AI:** The add-provider dialog now scrolls on small windows instead of running off the screen.
- **Settings:** Changing the language, clock format or first day of the week in Settings no longer makes the settings window close and pop open again.
- **Account:** In the "Create API token" dialog, the permission and expiry options no longer sit in a track stretched across the whole dialog.

## 1.2.0 (2026-10-23)

### New

- **Sem:** Sem keeps working when you close or reload the page, and the conversation picks up where it is when you come back.

### Improved

- **Grades:** A course percentage is now rounded to a whole number before its letter grade and GPA are looked up (84.5% counts as 85%). You can turn this off in the Program's GPA settings.
- **Account:** Creating an API token or changing your email asks for your password if you signed in more than 10 minutes ago, changing or resetting your password also revokes your API tokens, and your old address is told when your email changes.

### Fixed

- **General:** Live updates send fewer requests: changes arriving together refresh once, and reconnecting no longer reloads every page's data.
- **Sem:** Changes you approved on a card no longer show as failed steps, update cards show what each field was before, and tidying Sem's memory no longer slows the app down.
- **Terms & courses:** Deleting a term now keeps the events of courses that continue in other terms.
- **Grades:** With "Hide GPA" on, letter grades are hidden too.
- **Grades:** Plan mode no longer shows the average so far as the planned grade; it says how many items still need an assumed score.
- **Calendar:** Opening an assessment deadline goes to the course's grades and highlights that assessment.
- **Calendar:** Exporting many calendar weeks as PNG or PDF no longer fails.
- **Calendar:** Importing an ICS file now keeps moved and cancelled classes and every repeat rule. Importing the same file again keeps the sections you hid and your notes, removes cancellations the file no longer has, and no longer duplicates exams.
- **Calendar:** "Keep only this section" in a course's schedule now keeps every weekly class of that section.
- **Calendar:** Moved classes in a course's schedule show their new end time, and subscribed calendars in Outlook pick up changes to classes.
- **Tasks:** Tasks made from assessments now follow course deletes and setting changes, the Completed section loads faster, and term lists show tasks from every term.
- **Files:** Import uploads count toward your storage, unsubmitted imports are cleaned up after 30 days, and two commits of the same import can no longer both write. File processing is faster and more robust (first-page thumbnails only, scanned pages read in parallel and one bad page no longer fails the file, missing embeddings are retried). Search is quicker, long file lists scroll smoothly, and uploads show real progress. Syllabus imports wait for course files that are still processing, read GBK text and phone photos correctly, cancel classes on "no class" dates, and share category weights across their assessments.
- **Canvas:** Pages load faster, Refresh fetches the course once instead of skipping the cache from then on, and the app no longer stalls while a Canvas file preview loads.
- **AI:** The small model's purpose in AI settings is now called "Light tasks", since it also summarizes long conversations and tidies Sem's memory.
- **Account:** The "manage devices" link in sign-in emails, signing up again right after deleting an account, and Sem turning Canvas writes or memory back on by itself. API: settings values moved to /me/settings.
- **Data:** Restoring a large backup no longer makes other saves fail while its files are copied; the last 3 backups are kept, and a new upload replaces one you did not restore.

## 1.1.1 (2026-10-22)

### Fixed

- **Calendar:** Exporting the weekly timetable right after opening Export no longer comes out empty, and editing a class from its details says so when it no longer exists.

## 1.1.0 (2026-10-22)

### New

- **Canvas:** An opened assignment shows when it opens and closes, how to submit, how many attempts you have, why it is locked, and your grade with your teacher's comments and rubric. Modules show your progress, prerequisites and what each item needs, and quizzes show the time limit, attempts and your score.
- **Canvas:** The Files tab is back, with folders and search by file name. Word, PowerPoint and Excel files can be previewed as text.
- **Canvas:** Grades posted on Canvas for imported assignments now show up in "Review changes", so you can bring them into your gradebook.
- **Canvas:** New setting under Integrations: allow changes on the platform. When it's on, opening an announcement here also marks it read on Canvas. It's off by default, and Semestra then only reads.

### Fixed

- **General:** Pages open faster: hovering a link gets the page ready, and the app loads less code and data up front.

## 1.0.0 (2026-10-21)

### New

- **General:** Semestra 1.0: terms and courses, schedule and calendar, tasks, grades and GPA planning, course files, imports from syllabi, calendars and Canvas, and Sem, an assistant that works across all of them and asks before it changes anything.
