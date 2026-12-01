const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const EleventyImage = require("@11ty/eleventy-img");
const site = require("./src/_data/site.js");
const iconShortcode = require("./lib/phosphor-icon.js");

function escapeAttr(str) {
  return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function unescapeAttr(str) {
  return String(str).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const DEFAULT_IMAGE_WIDTHS = [320, 640, 960, 1280];

// Shared by imageShortcode and imageSync: site-relative paths read from src/
const localImageSrc = (src) => (src.startsWith("/") ? `./src${src}` : src);
const imageOptions = (widths) => ({
  widths: Array.isArray(widths) ? widths : DEFAULT_IMAGE_WIDTHS,
  formats: ["webp", "jpeg"],
  outputDir: "./_site/img/",
  urlPath: "/img/",
  cacheOptions: { duration: "1d", directory: ".cache" },
});

async function imageShortcode(src, alt, cls = "", loading = "lazy", fetchpriority = "", sizes = "(max-width: 640px) 100vw, 896px", widths = DEFAULT_IMAGE_WIDTHS) {
  if (/^https?:\/\//.test(src)) {
    const parts = [`src="${escapeAttr(src)}"`, `alt="${escapeAttr(alt)}"`];
    if (cls) parts.push(`class="${escapeAttr(cls)}"`);
    parts.push(`loading="${escapeAttr(loading)}"`, `decoding="async"`);
    if (fetchpriority) parts.push(`fetchpriority="${escapeAttr(fetchpriority)}"`);
    return `<img ${parts.join(" ")}>`;
  }

  try {
    let metadata = await EleventyImage(localImageSrc(src), imageOptions(widths));
    let attrs = {
      alt,
      class: cls,
      loading,
      decoding: "async",
      sizes,
    };
    if (fetchpriority) attrs.fetchpriority = fetchpriority;
    return EleventyImage.generateHTML(metadata, attrs);
  } catch(e) {
    // Fallback to plain img when optimization fails (e.g. unreachable external URLs)
    const parts = [`src="${src}"`, `alt="${alt}"`];
    if (cls) parts.push(`class="${cls}"`);
    parts.push(`loading="${loading}"`, `decoding="async"`);
    if (fetchpriority) parts.push(`fetchpriority="${fetchpriority}"`);
    return `<img ${parts.join(" ")}>`;
  }
}

// Synchronous twin of imageShortcode for Nunjucks macros, which can't await an
// async shortcode (the build fails inside {% call %}; {% set %} captures render
// empty). Reads dimensions with statsSync and lets the files generate in the
// background, the pattern eleventy-img documents for sync shortcodes.
function imageSync(src, alt = "", cls = "", loading = "lazy", sizes = "100vw", widths = DEFAULT_IMAGE_WIDTHS) {
  const options = imageOptions(widths);
  const imageSrc = localImageSrc(src);
  EleventyImage(imageSrc, options).catch((e) => console.warn(`[imageSync] ${src}: ${e.message}`));
  const metadata = EleventyImage.statsSync(imageSrc, options);
  return EleventyImage.generateHTML(metadata, { alt, class: cls, loading, decoding: "async", sizes });
}

// Tailwind v4: src/styles/tailwind.css → <output>/assets/css/site.css, rebuilt on every
// Eleventy build (~200 ms) so classes added to templates always get CSS
const CSS_IN = path.join(__dirname, "src/styles/tailwind.css");
const tailwindCli = path.join(path.dirname(require.resolve("@tailwindcss/cli/package.json")), "dist/index.mjs");
let cssHash = "";

// Writes into Eleventy's actual output dir, so `--output` keeps the stylesheet next to the pages
function buildCss({ directories }) {
  const out = path.join(directories.output, "assets/css/site.css");
  execFileSync(process.execPath, [tailwindCli, "-i", CSS_IN, "-o", out, "--minify"], { stdio: ["ignore", "ignore", "pipe"] });
  cssHash = crypto.createHash("sha256").update(fs.readFileSync(out)).digest("hex").slice(0, 10);
}

module.exports = function(eleventyConfig) {
  eleventyConfig.on("eleventy.before", buildCss);
  eleventyConfig.addWatchTarget("src/styles/");
  // Cache-busting query for the compiled stylesheet: {{ '/assets/css/site.css' | cssUrl }}
  eleventyConfig.addFilter("cssUrl", (url) => `${url}?v=${cssHash}`);

  // Image optimization shortcode
  eleventyConfig.addAsyncShortcode("image", imageShortcode);
  // {{ src | imageSync(alt, class, loading, sizes, widths) }}: usable inside macros
  eleventyConfig.addFilter("imageSync", imageSync);
  // Publication type from its URL, shown as a badge (cards) or mono text (editorial)
  eleventyConfig.addFilter("pubType", (url) =>
    url.includes("doi.org") ? "DOI" : url.includes("medium.com") ? "Blog" : url.includes("zenodo.org") ? "Zenodo" : "Article"
  );

  // Case-study markdown keeps plain ![alt](/assets/images/x.png) links so the
  // markdown mirrors stay readable; swap them for optimized <picture> markup in the HTML
  const caseStudyImg = /<img src="(\/assets\/images\/[^"]+\.(?:png|jpe?g|webp))" alt="([^"]*)">/g;
  eleventyConfig.addTransform("case-study-images", async function (content) {
    if (!(this.page.outputPath || "").endsWith(".html") || !caseStudyImg.test(content)) return content;
    caseStudyImg.lastIndex = 0;
    const matches = [...content.matchAll(caseStudyImg)];
    const pictures = await Promise.all(
      matches.map(([, src, alt]) =>
        imageShortcode(src, unescapeAttr(alt), "", "lazy", "", "(max-width: 672px) 100vw, 672px", [320, 672, 1344])
      )
    );
    let i = 0;
    return content.replace(caseStudyImg, () => pictures[i++]);
  });

  // Phosphor icon shortcode: {% icon "linkedin-logo" "w-6 h-6" %}
  eleventyConfig.addShortcode("icon", iconShortcode);

  // Copy static assets
  eleventyConfig.addPassthroughCopy("src/assets");
  eleventyConfig.addPassthroughCopy("src/drawings");
  // Basecoat runtime + drawer component, used by the mobile menu (components/nav.njk)
  eleventyConfig.addPassthroughCopy({
    "node_modules/basecoat-css/dist/js/basecoat.min.js": "assets/js/basecoat.min.js",
    "node_modules/basecoat-css/dist/js/drawer.min.js": "assets/js/drawer.min.js",
  });
  eleventyConfig.addPassthroughCopy("src/favicon.ico");
  eleventyConfig.addPassthroughCopy({ "src/static/api": "api" });

  // Watch for changes in CSS/JS files
  eleventyConfig.addWatchTarget("src/assets/");
  
  // Configure Nunjucks environment to not auto-escape
  // Configure Nunjucks environment to not auto-escape
  eleventyConfig.setNunjucksEnvironmentOptions({
    autoescape: false,
  });

  eleventyConfig.addShortcode("year", () => `${new Date().getFullYear()}`);

  // Case study markdown sources, used to build /llms.txt, /llms-full.txt
  // and the per-page markdown mirrors for AI agents
  eleventyConfig.addCollection("caseStudies", (collectionApi) =>
    collectionApi.getFilteredByGlob("src/work/*.md")
  );

  // Absolute URLs for agent-facing endpoints (llms.txt, sitemap, robots)
  eleventyConfig.addFilter("absoluteUrl", (path) => new URL(path, site.url).href);
  // URL of a page's markdown mirror (see work-md.njk)
  eleventyConfig.addFilter(
    "mdMirrorUrl",
    (pageUrl) => new URL(`${pageUrl}${pageUrl.endsWith("/") ? "" : "/"}index.md`, site.url).href
  );

  // Set directories
  return {
    dir: {
      input: "src",
      includes: "_includes",
      data: "_data",
      output: "_site"
    },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    templateFormats: ["md", "njk", "html", "liquid", "11ty.js"]
  };
};
