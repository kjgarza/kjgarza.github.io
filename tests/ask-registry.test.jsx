// /ask/ registry: hand-written specs render to the site's own markup. No model call.
import { describe, test, expect, beforeAll } from "bun:test";
import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { renderToString } from "react-dom/server";
import { buildAskData } from "../lib/ask/site-data.js";
import { AskAnswer } from "../lib/ask/registry.jsx";

const root = path.resolve(import.meta.dir, "..");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(import.meta.dir, "fixtures/ask", name), "utf8"));
const data = buildAskData();
const site = require(path.join(root, "src/_data/site.js"));
const render = (spec, pageStyle) => renderToString(<AskAnswer spec={spec} data={data} pageStyle={pageStyle} />);
const MAILTO = `mailto:${site.author.email}?subject=Hello%20from%20your%20website`;
const decode = (s) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("registry", () => {
  const html = decode(render(fixture("answer-with-work.json")));
  const work = data.work.find((w) => w.id === "datacite-usage-reports-api");
  const pub = data.publications.find((p) => p.id === "https://doi.org/10.5438/vwp0-vz05");

  test("Answer renders the model's text", () => {
    expect(html).toContain("He has built LLM services and data infrastructure for research organisations.");
  });
  test("WorkCard renders the work.js title, company and case-study link", () => {
    expect(html).toContain(work.title);
    expect(html).toContain(work.company);
    expect(html).toContain(`href="${work.link}"`);
    expect(html).toContain("Read case study");
  });
  test("Publication renders the citation and links the DOI", () => {
    expect(html).toContain(pub.title);
    expect(html).toContain(`href="${pub.id}"`);
    expect(html).toContain(String(pub.publicationYear));
  });
  test("CaseStudyExcerpt renders the passage and links the case study", () => {
    expect(html).toContain("The Sashimi project");
    expect(html).toContain('href="/work/datacite-usage-reports-api/"');
  });
  test("Timeline renders the chosen roles only", () => {
    expect(html).toContain("AI Senior Software Engineer");
    expect(html).toContain("Product Designer");
    expect(html).not.toContain("PHP Developer");
  });
  test("ToolCard renders the tools.js entry", () => {
    expect(html).toContain("Technology Radar");
    expect(html).toContain('href="https://kjgarza.github.io/radar"');
  });
  test("ContactCTA is the site's mailto link, with the homepage's subject", () => {
    expect(html).toContain(`href="${MAILTO}"`);
    expect(html).toContain("Get in touch");
    expect(html).not.toMatch(/tally/i);
  });
  test("the refusal fixture renders only the answer and the contact button", () => {
    const refusal = decode(render(fixture("not-in-portfolio.json")));
    expect(refusal).toContain("That's not in my portfolio.");
    expect(refusal).toContain(`href="${MAILTO}"`);
    expect(refusal).not.toContain("Read case study");
  });
  test("an unknown id renders nothing instead of an invented card", () => {
    const spec = fixture("answer-with-work.json");
    spec.elements["work-1"].props.id = "made-up-project";
    const out = render(spec);
    expect(out).not.toContain("made-up-project");
    expect(out).not.toContain("Read case study");
  });
  test("model text is escaped, not injected as HTML", () => {
    const spec = fixture("not-in-portfolio.json");
    spec.elements.answer.props.text = '<img src=x onerror="alert(1)">';
    expect(render(spec)).not.toContain("<img");
  });
  // Tailwind compiles site.css from the classes it finds in src/ and lib/ask/;
  // the editorial rows are plain CSS in editorial.css
  let css = "";
  beforeAll(() => {
    execSync("bun run build", { cwd: root, stdio: "pipe" });
    css = ["_site/assets/css/site.css", "src/assets/css/editorial.css"].map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
  }, 120000);
  test.each(["cards", "editorial"])("every class the %s registry renders gets CSS", (pageStyle) => {
    const out = render(fixture("answer-with-work.json"), pageStyle);
    // Tailwind escapes : [ ] % / . in selectors
    const escape = (c) => c.replace(/([:\[\]%\/.!])/g, "\\$1");
    const classes = new Set([...out.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean)));
    const missing = [...classes].filter((c) => !css.includes(`.${escape(c)}`));
    expect(missing).toEqual([]);
  });
});

describe("registry, editorial page style", () => {
  const html = decode(render(fixture("answer-with-work.json"), "editorial"));
  const items = (out) => [...out.matchAll(/<h3 class="ed-row-title[^"]*">([\s\S]*?)<\/h3>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s*↗$/, "").trim());

  test("renders the same items as the cards style, as ed-* rows", () => {
    const work = data.work.find((w) => w.id === "datacite-usage-reports-api");
    const pub = data.publications.find((p) => p.id === "https://doi.org/10.5438/vwp0-vz05");
    const cs = data.caseStudies.find((c) => c.slug === "datacite-usage-reports-api");
    expect(items(html)).toEqual([work.title, pub.title, cs.title, "AI Senior Software Engineer, Digital Science", "Product Designer, DataCite", "Technology Radar"]);
    expect(html).not.toContain("bg-card");
    expect(html).toContain('class="ed-intro"');
  });
  test("keeps the links: case study, DOI, tool and contact", () => {
    for (const href of ["/work/datacite-usage-reports-api", "https://doi.org/10.5438/vwp0-vz05", "/work/datacite-usage-reports-api/", "https://kjgarza.github.io/radar", MAILTO]) {
      expect(html, href).toContain(`href="${href}"`);
    }
    expect(html).toMatch(/<a class="ed-link-strong w-fit" href="mailto:/);
  });
  test("is one hairline list, not one list per item", () => {
    expect((html.match(/<ul class="ed-list">/g) || []).length).toBe(1);
  });
});
