# Application Output Structure

Each application generates a folder at `applications/YYYY-MM-DD-[company]-[role-slug]/` in the project root.

## Files Generated

```
applications/
  YYYY-MM-DD-[company]-[role-slug]/
    README.md                 ← One-line summary: company, role, score, status, apply URL
    job-posting.md            ← Raw parsed job description (from Jina), apply URL at top
    analysis.md               ← Deep analysis: score breakdown, gap mapping, positioning
    application-questions.md  ← Every question from the actual apply form, with drafted answers
    cover-letter.md           ← Final cover letter (greeting + 2 body paragraphs + concise close)
    cv-data.json                ← CV data file ready to drop into src/_data/
    [slug].pdf                ← Two-page CV PDF rendered from cv-data.json (filename = folder name)
```

## application-questions.md

Sourced from the apply deep link (Greenhouse `#app`, Lever `/apply`, Ashby `/application`, Workable apply page), not the job ad. Three sections:

1. **Essay & Motivation Questions** — full drafted answers, tone-and-voice compliant
2. **Factual Questions** — table of question → answer; unknowns marked `[FILL ME: …]`
3. **Standard Fields** — plain list (name, email, CV upload, …), no drafts

If the form was unreadable (login/JS wall), the file still exists with the apply URL and a manual-check note.

## cv-data.json

Plain JSON, never a `.js` module: it is written after reading the posting, and a `.js` file would run on every render and build. Drop it into `src/_data/cv[Company].json` (camelCase — e.g. `cvDeepMind.json`, `cvCrossref.json`), then rebuild:

```bash
bun run build
```

The site will pick up the new CV data automatically.

## [slug].pdf

Rendered directly from `cv-data.json` — no site build needed:

```bash
node scripts/cv-to-pdf.js "applications/[slug]/cv-data.json"
```

Two A4 pages, Education starts page 2, content auto-shrinks to fit. This is the file uploaded to the apply form's resume field. If the script warns it exceeds two pages at the shrink floor, trim `cv-data.json` and re-run.

## Naming Convention

- `company`: lowercase, no spaces (e.g. `iris`, `deepmind`, `crossref`)
- `role-slug`: kebab-case title slug (e.g. `tech-lead`, `staff-engineer`, `head-of-ai`)
- Full folder example: `2026-04-03-iris-tech-lead`

## README.md Template

```markdown
# Application: [Role] at [Company]

| Field | Value |
|-------|-------|
| Company | [Company] |
| Role | [Role Title] |
| URL | [Job URL] |
| Apply URL | [apply deep link from fetch-application-form.sh] |
| Form questions | [N found / unreadable — check manually] |
| Claims to confirm | [story ids with status `notes` or `confirm`, or "none"] |
| Open placeholders | [list of `[FILL ME]` items, or "none"] |
| Date | [YYYY-MM-DD] |
| Score | [XX]% |
| Status | Applied / Draft / Rejected / Interview |
| Variant ID | [id used in cv-variants.js] |
```
