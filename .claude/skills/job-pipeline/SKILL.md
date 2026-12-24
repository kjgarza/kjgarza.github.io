---
name: job-pipeline
description: Autonomous end-to-end job pipeline for Kristian — search, score, decide, prepare full application packages (CV, cover letter, application-form answers; LinkedIn contacts on request), track state, and notify. Use for "run the job pipeline", "what's in my pipeline", "how is my job search going", "what should I do next", "what needs a follow-up", "any new jobs", scheduled/unattended job search runs, or when Kristian wants the whole search→apply flow without prompting each step. Composes find-kristian-jobs, generate-application, and find-linkedin-contacts.
argument-hint: "[run | status | owner | evaluate <url> | approve <url-or-slug> | submit <url-or-slug>]"
---

# job-pipeline

End-to-end orchestrator. One invocation takes a job from *unknown* to *ready-to-submit package + outreach plan* with no human prompting in between. The human is only needed at two points: setting policy (once, in `references/decision-policy.md`) and approving submission.

## State: the ledger

`leads/pipeline.json` at the repo root is the single source of truth. **Read it before doing anything; write it after every state change.**

- If `leads/` or `leads/pipeline.json` doesn't exist yet, create the directory and initialise the ledger to `{}` (then proceed).
- Keyed by job URL. Statuses: `discovered → scored → preparing → prepared → notified → approved → submitted → interviewing → offer`, terminal: `rejected | passed | expired`.
- Never re-fetch, re-score, or re-prepare a URL that's already in the ledger unless its status is `discovered` or the user explicitly asks. This is what stops every run from redoing old work.
- When a posting turns out closed/older than 5 months, set status `expired` with a note — keep the entry so it stays deduplicated.
- Update the `updated` field on every write.
- Outreach fields, all optional, dates as `YYYY-MM-DD`: `applied_on`, `last_contact_on` and `last_contact` (who Kristian last wrote to), `last_reply_on` and `last_reply` (last answer from a person; automatic receipts don't count), `follow_up_on` (a date Kristian chose). Set them only from explicit evidence, never by guessing from `updated`.

## Decision policy

Read `references/decision-policy.md` before scoring or deciding anything. It is personal, so it is a local file that git ignores: if it is missing, stop and say so, never guess its values or work in a checkout without it. It encodes Kristian's goals (innovation, compensation, speed) as score modifiers and action thresholds. The policy decides what happens to each job — not the user, not ad-hoc judgment.

## Command routing

| Input | Mode |
|-------|------|
| `/job-pipeline` or `/job-pipeline run` | **Full run** (the default, also used by cron). Add `--contacts` to also run contact discovery |
| `/job-pipeline contacts <url-or-slug>` | **Contact discovery** for one prepared job (see Contacts are opt-in) |
| `/job-pipeline status` | **Status report** from the ledger |
| `/job-pipeline owner [answer]`, "how is my job search going", "what should I do next", "what needs a follow-up" | **Owner**: one small step and at most one question. Read `references/owner-mode.md` and follow it |
| `/job-pipeline approve <url-or-slug>` | Mark approved, proceed to submission prep |
| `/job-pipeline submit <url-or-slug>` | **Assisted submission** via browser |
| `/job-pipeline evaluate <url>` | **Evaluate one posting** Kristian handed over (also used by the kakapo bot's `/job`) |
| `/job-pipeline cordis [countries]` | **EU-funding outreach scan** (cold-outreach targets, not postings) |

---

## Mode: Full run

Designed to work unattended (cron, remote trigger, `--print`). Never ask interactive questions in this mode; make the policy decision and record it.

### 1 — Sweep the existing pipeline first (don't miss what you already have)

Before searching for anything new:

1. Read `leads/pipeline.json`.
2. Re-check every active posting: `python3 scripts/check-postings.py --apply --report leads/YYYY-MM-DD-posting-check.md`. It covers `prepared`/`notified`/`approved` **and** `submitted`/`interviewing`, using the Greenhouse/Ashby/Lever APIs and scrape-core (plain → Jina → raw HTML) for everything else. With `--apply` it expires closed pre-submit jobs and notes closed post-submit ones (status unchanged — a closed posting is not a rejection). Flag every expiry prominently in the final report ("missed: X closed before submission"). `LIKELY_CLOSED` rows (title gone from a non-ATS page) are never applied — eyeball them. Exit 1 means some checks were `UNKNOWN`: report the run degraded, don't read silence as "open". Also runs weekly on its own (launchd `com.kristiangarza.job-posting-check`).
3. For every `prepared` job missing `answers: true`: generate `application-questions.md` now using generate-application Step 9, set `answers: true`.
4. Only with `--contacts`: for every GO job missing `contacts: true`, invoke `find-linkedin-contacts`, save output to the package folder, set `contacts: true`. Without the flag, leave `contacts: false` and skip this step.
5. Flag any job sitting in `prepared`/`notified` for more than 7 days — these are the leaks; speed is a stated goal.

### 2 — Search

Invoke the `find-kristian-jobs` skill, Full Search mode (its budgets and freshness rules apply). Before scoring, drop every URL already present in the ledger. Add each genuinely new posting to the ledger as `discovered`.

### 3 — Score and decide

Score each new posting with the find-kristian-jobs matrix, then apply the modifiers and thresholds from `references/decision-policy.md`. Record `score`, `recommendation`, and the decided action in the ledger (`scored`). Apply the policy actions:

- **AUTO-PREPARE**: run the full generate-application skill (analysis, cv-data.json, cover letter, **application-questions.md**) end-to-end, without asking. Ledger → `prepared`, with `package` and `answers` set and `contacts: false` (contacts run only with `--contacts`).
- **NOTIFY-ONLY**: ledger → `scored`, include in report for human decision.
- **PASS**: ledger → `passed` with one-line reason. Never silently drop a job — every discovered URL gets a ledger entry.

### 4 — Report and notify

Write the run summary to `leads/YYYY-MM-DD-pipeline-run.md`:

- New jobs found / prepared / passed (with reasons)
- Pipeline health: stale items, expired items ("missed opportunities"), items awaiting approval
- For each prepared package: path, score, deadline if known, and the exact next action ("review answers, then `/job-pipeline submit <url>`")
- Any `⚠️ NEEDS INPUT` fields from application-questions.md files

Then push the summary to Kristian (he is not at the terminal during scheduled runs):
1. **Telegram** if the channel is available: send a short digest (counts + top items + needed decisions) via the telegram reply tool.
2. Otherwise `PushNotification` with a one-line summary.
3. The `openclaw system event` command if running inside the OpenClaw container (detect via `$OPENCLAW_*` env or `/home/node/.openclaw` existing).

### Run budget

One full run = find-kristian-jobs budgets + max 3 AUTO-PREPARE packages. If more than 3 jobs qualify, prepare the 3 highest-scored and leave the rest as `scored` with action `AUTO-PREPARE (deferred)` — the next run picks them up.

**Start a full run in a fresh session.** A resumed session drags its old context into every orchestrator turn: the 2026-12-18 run started at 228k tokens and that alone was about a quarter of its cost. If the session already holds unrelated work, say so in the report.

**Every subagent pays ~62k tokens of harness overhead before its prompt**, so spawn few and give each one a clear stop. Pass `model` explicitly on every Agent call:

| Subagent | Model | Why |
|----------|-------|-----|
| find-kristian-jobs search agents 1–3 | `haiku` | Mechanical: board API sweeps, `jq` filters, WebSearch, page-text extraction |
| Posting verification in Chrome | `haiku` | Read a page, report open/closed and posted date |
| generate-application packages | `sonnet` | Writing quality matters; one agent per package |
| find-linkedin-contacts (only with `--contacts`) | `sonnet` | Judgement on who to contact and drafting |

### Verifying postings in Chrome

Most postings never need a browser. Verify in this order and stop at the first source that answers:

1. `fetch-job.sh` with all URLs in one batched call (Greenhouse, Ashby, Lever and plain pages, with a real `posted_date` and `status`).
2. The board API (`fetch-board.sh`) for the company, if `fetch-job.sh` came back `unknown`.
3. Chrome, only for what is left: LinkedIn job pages, the Getro (Merantix) board, and JS-only career pages.

For step 3, spawn **one** `haiku` agent for all remaining URLs, capped at **10 URLs and 25 turns**. Its prompt must say:

- Use `mcp__claude-in-chrome__browser_batch` to navigate and read several pages per turn. Never one `navigate` plus one `get_page_text` per turn: the 2026-12-18 run spent 75 turns (17% of the run) that way.
- Prefer `javascript_tool` returning only title, company, location, posted date and an open/closed flag over `get_page_text`, which returns the whole page.
- Return one line per URL: `url | open/closed/unknown | posted_date | title`. No page text.

URLs over the cap stay `unknown` in the report; the next run picks them up.

### Contacts are opt-in

`find-linkedin-contacts` is the most expensive step per job (a Chrome-driven LinkedIn session) and outreach is never sent without approval anyway, so no mode runs it by default. It runs when:

- the full run gets `--contacts`, or
- Kristian runs `/job-pipeline contacts <url-or-slug>` for a job he is about to apply to: run `find-linkedin-contacts` for that one job, save the output to its package folder, set `contacts: true`.

The run report lists prepared jobs with `contacts: false`, so he can pick which ones are worth it.

---

## Mode: Status report

Read the ledger, print a table grouped by status (active first), flag: stale `prepared` items, unknown deadlines on GO jobs, `⚠️ NEEDS INPUT` markers, anything `expired` in the last 14 days. End with the single most valuable next action.

## Mode: Evaluate one posting (`evaluate <url>`)

Kristian found this posting himself and wants to know whether it fits and, if it does, to have the application ready. Works unattended: the kakapo Telegram bot runs it through `claude --print`, capped at $5 and 20 minutes by default. Never ask interactive questions.

1. **Ledger.** Read `leads/pipeline.json` (the caller has already stripped tracking parameters such as `gh_src` and `utm_*`; key the row by the URL exactly as given). Then by status:
   - absent or `discovered` → continue at step 2.
   - `scored` → this is the deferred or NOTIFY-ONLY job Kristian has now chosen. Re-check it is still open (step 2's fetch), keep the recorded score, and go to step 4.
   - `preparing` → a run stopped part-way. Re-check it is open, then go to step 4 and generate only what the package folder is missing.
   - anything else (`prepared`, `submitted`, `passed`, `expired`, …) → do not redo it: report its current row and stop.
2. **Fetch.** `bash .claude/skills/find-kristian-jobs/scripts/fetch-job.sh "<url>"`. Closed, or older than 5 months → ledger `expired` with a note, report, stop. Otherwise add the URL as `discovered` if it is new.
3. **Score** with the find-kristian-jobs matrix, then the modifiers in `references/decision-policy.md`. Ledger → `scored` with `score`, `recommendation`, and the action.
4. **Decide.** Kristian choosing the posting is the human decision NOTIFY-ONLY waits for, so the bar is the PASS line, not the AUTO-PREPARE one:
   - modified score ≥ 60 → ledger `preparing`, then run generate-application end-to-end (analysis, cv-data.json, rendered CV, application-questions.md, cover letter). Ledger → `prepared` with `package` and `answers` set and `contacts: false`. No contact discovery (see Contacts are opt-in).
   - < 60 → ledger `passed` with the one-line reason in `notes`. No package.
5. **Report** in the final message only — no run-summary file, no Telegram, no PushNotification; the caller relays it. At most eight plain-text lines: company and role, score and recommendation, the ledger status, the package path, every `⚠️ NEEDS INPUT` field, and the single next action (usually "review answers, then `/job-pipeline submit <url>`").

Budget: one package, no optional research. When the caller states a time or money limit, write the ledger after each sub-step (`package` as soon as the folder exists, `answers` when it lands) so a run that is stopped still shows how far it got; a later `/job-pipeline approve` fills in what is missing. Hard rules apply unchanged: ledger first and last, never submit, never send outreach.

## Mode: EU-funding outreach scan (`cordis`)

A second lead source for the AI × research-ecosystem niche (research infrastructure, scholarly publishing, research integrity/assessment, research data, PIDs, scholarly knowledge graphs), where much of the money is EU grants and roles are rarely posted on job boards.

1. Run `python3 scripts/cordis-leads.py` (add `--country DE,NL,…` if asked). It downloads the CORDIS Horizon Europe dump (cached a week in `~/.cache/cordis-leads/`) and scans every open/upcoming call on the Funding & Tenders Portal, writing to `leads/cordis/YYYY-MM-DD-*`: a markdown report plus `organisations.csv`, `projects.csv` and `calls.csv`.
2. Read the report and summarise the top targets. Hiring happens mostly in a project's first ~9 months, so lead with the **companies and non-profits** table (they hire/contract without formal postings) and the **hiring-window** projects, with named work packages Kristian could own (AI, knowledge graphs, PIDs, metadata).
3. For the organisations Kristian picks, run `find-linkedin-contacts` against the organisation, targeting project coordinators and work-package leads (CORDIS has no person names — get them from the project website).
4. Open calls are for *consortium-formation* outreach: offer to be named as expert/subcontractor to organisations likely to bid (repeat winners of the same topic family).

These are organisations, not job URLs: **do not add them to `leads/pipeline.json`**. If an outreach turns into a real role, add that role's URL to the ledger as usual. Outreach is never sent without explicit approval.

## Mode: Approve

Set the job's status to `approved`. Verify the package is complete (analysis, cv-data.json, cover letter, application-questions.md); generate anything missing. Contacts stay opt-in: if `contacts` is false, mention `/job-pipeline contacts <url>` as an option, don't run it. Re-check the posting is still open. Then offer `/job-pipeline submit`.

## Mode: Assisted submission (human stays in the loop)

Submission is the one irreversible, outward-facing step — it is **never** done unattended.

1. Job must be `approved` (or the user is asking interactively right now — that counts as approval).
2. Open the apply page: `mcp__claude-in-chrome__tabs_create_mcp` → `mcp__claude-in-chrome__navigate` → `mcp__claude-in-chrome__read_page`.
3. Fill every field from `application-questions.md` using `mcp__claude-in-chrome__form_input`; upload the CV PDF with `mcp__claude-in-chrome__file_upload` (ask for the path if no PDF exists in the package — or build it from cv-data.json first).
4. Refuse to proceed if any `⚠️ NEEDS INPUT` field is unresolved.
5. **Stop before clicking the final submit button.** Screenshot the filled form (`mcp__claude-in-chrome__computer`, screenshot action), show it, and get an explicit yes. Only then click submit.
6. Ledger → `submitted` with `applied_on` set to today; if a contacts file exists, suggest sending its P1 outreach messages.

---

## Hard rules

- Ledger first, ledger last — a run that doesn't update `leads/pipeline.json` is a failed run.
- Never submit, send, or publish anything external without explicit human approval in the same conversation.
- Honest packages: same authenticity rules as generate-application — no invented experience, gaps stated.
- All money/relocation/start-date answers come from the decision policy, never improvised.
