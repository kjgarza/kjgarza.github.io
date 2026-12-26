---
name: verify
description: Proves changes to this Eleventy portfolio site by building both themes (accent, editorial), serving them and driving every page template in a real browser at 390px and 1280px, then writing a Verified / Not verified report. Use before every commit (--quick) and before claiming work is done (full), or when asked to "verify the site", "screenshot every page" or "prove this works".
---

# Verify the site

A static site with two build-time themes (`SITE_THEME`). `states.md` lists what a proof must cover; `verify.mjs` drives it; `contract.mjs` (copied from the generator, never edited here) picks rows, writes the report and sets the exit code.

The driver copies the tracked and untracked-but-not-ignored files to a temporary folder, builds both themes there with Eleventy, renders the CV PDF with `scripts/cv-to-pdf.js` as the deploy step does, and serves the result on `127.0.0.1:5299`. It never touches your `_site/`.

It covers the site only. The job-pipeline scripts are tested by `uvx pytest`.

## Setup (once per checkout)

```bash
bun install --frozen-lockfile
bun install --cwd .claude/skills/verify --frozen-lockfile
.claude/skills/verify/node_modules/.bin/playwright install chromium-headless-shell
```

## Doctor

```bash
node .claude/skills/verify/verify.mjs --doctor
```

Builds both themes, starts the server and the browser, stops them. Writes nothing.

## Quick and full

```bash
node .claude/skills/verify/verify.mjs --quick                  # before a commit
node .claude/skills/verify/verify.mjs --slug <what-changed>    # before saying done, and before a PR
node .claude/skills/verify/verify.mjs --only case              # rows whose id contains "case"
```

Quick runs the rows whose `Touches` match the uncommitted changes, plus `home.accent`. It cannot see committed changes, so run it before committing. A change to a shared file (layout, nav, styles, theme) runs nearly every row. Full runs every driven row in about a minute. No row costs money.

Start from the diff: say which rows it touches before running. Try at least one thing off the happy path by hand, and report what happened.

Exit codes: 0 all driven rows passed, 1 a row failed, 2 could not run (for example, port 5299 already answers: find out whose server it is).

## Evidence and report

Saved to `.verify/<date>-<slug>/` (gitignored):

- `<row-id>.<width>.png`: where the row ended, plus `.end.png` when the page scrolls.
- `<row-id>.<width>.<name>.png`: a page the row passed through, such as each case study.
- `cv.pdf.download.pdf`, `sitemap.xml`, `llms.txt`, `api.data.json`, `build.unknown-theme.txt`.
- `report.md`: paste it into the reply. Never report a row under "Not verified" as done.

Look at the screenshots of every page the change touched. A passing row means the content is there, images load, internal links resolve and no local request failed; not that the page looks right.

## Adding a row

A new page, route or page state adds, in the same change:

1. a row in `states.md`, per theme if it uses `layouts/base.njk`, with `Touches` set to the source paths behind it;
2. a `row(...)` or `drivers[...]` entry in `verify.mjs`, or a reason under "Not driven because".

A new case study needs no row: the case rows read `src/work/`.

## Limits

- Proves behaviour and coverage, not visual quality.
- The server is a stand-in for GitHub Pages. The deployed site is not checked.
- Requests to other hosts (analytics, Google Fonts on the CV page, outbound links) are blocked, so the CV screenshot shows a fallback font.
- The build uses Node, as `bun x @11ty/eleventy` does on deploy. The CV PDF uses Playwright's headless shell unless `CHROME_PATH` is set.
- Reduced motion, dark mode and the print dialog are not driven.
- The map goes stale: a new page adds its row in the same change.
