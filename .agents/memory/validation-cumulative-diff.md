---
name: mark_task_complete code review reviews a cumulative diff
description: Why mark_task_complete's code_review can reject with findings about code you never touched
---

The `mark_task_complete` validation runs a `code_review` over a git diff range that can
include **prior committed tasks**, not just the current task's commit. So it may reject
with critical findings about files/features completely outside the current task's scope.

**Why:** the validation diff base is not always the immediately-preceding commit; after
several tasks land on `main`, the review can sweep in earlier work (e.g. a previous
"category merge tool" or "weekly forecast" task) and judge the current change against
those older requirements.

**How to apply:** when a mark_task_complete rejection cites files/requirements your task
never touched, verify with `git show --name-only HEAD` that your commit only contains your
files. If the findings are about a different surface, do NOT implement them (out of scope).
Pass `skip_validation_reason` explaining the findings are not applicable to the changed
surface, and rely on a targeted `architect` review of your actual changed files instead.
