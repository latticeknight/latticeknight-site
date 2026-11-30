import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";

import { hrefFor, locales, pageSlugs } from "../src/lib/site.ts";

const run = promisify(execFile);
const origin = "https://www.eduardoneto.com";
const sitemapNamespace = "http://www.sitemaps.org/schemas/sitemap/0.9";
const urls = locales.flatMap((locale) => pageSlugs.map((slug) => origin + hrefFor(locale, slug)));
const sitemap = `<s:urlset xmlns:s="${sitemapNamespace}" xmlns:xhtml="http://www.w3.org/1999/xhtml">${[...urls, origin + "/en/news/issue"].map(
  (url) => `<s:url><s:loc>${url}</s:loc><xhtml:link rel="alternate" href="${url}" /></s:url>`,
).join("")}</s:urlset>`;
const robots = `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml`;
const csp = "default-src 'self'; object-src 'none'; frame-ancestors 'none'";
const pages = new Map([
  ["/en", ["en-GB", "Software engineering is changing. The difficult part is no longer generating code. It is designing the system around the agents."]],
  ["/pt", ["pt-PT", "A engenharia de software está a mudar. A parte difícil já não é gerar código. É desenhar o sistema à volta dos agentes."]],
  ["/en/about", ["en-GB", "Eduardo Neto - From Hospitality to Software Systems"]],
  ["/pt/about", ["pt-PT", "Eduardo Neto - Da Hotelaria aos Sistemas de Software"]],
]);

function check({ policy = csp, hsts = "max-age=63072000", robotsBody = robots, sitemapBody = sitemap, wrongLanguage = false } = {}) {
  const fixtures = Object.fromEntries([...pages].map(([path, [lang, title]]) => [origin + path, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": policy,
      "strict-transport-security": hsts,
      "cross-origin-opener-policy": "same-origin",
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
    body: `<!DOCTYPE html><html data-example='lang="${lang}"' lang='${wrongLanguage && lang === "pt-PT" ? "en-GB" : lang}'><head><link rel="canonical" href="${origin + path}"></head><body><main lang="${lang}"><h1>${title}</h1></main></body></html>`,
  }]));
  fixtures[origin + "/robots.txt"] = { headers: { "content-type": "text/plain" }, body: robotsBody };
  fixtures[origin + "/sitemap.xml"] = { headers: { "content-type": "application/xml" }, body: sitemapBody };

  const preload = `const fixtures = ${JSON.stringify(fixtures)};
    globalThis.fetch = async (url) => {
      if (!Object.hasOwn(fixtures, url)) throw new Error("Unexpected fetch");
      const { body, headers } = fixtures[url];
      return new Response(body, { headers });
    };`;
  return run(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, "scripts/check-production.mjs"], {
    cwd: new URL("../", import.meta.url),
    timeout: 10_000,
  });
}

test("production smoke checks", { concurrency: true }, async (t) => {
  const cases = [
    ["first CSP directive", { policy: csp.replace("object-src 'none'", "object-src *; object-src 'none'") }, /CSP object-src/],
    ["additional CSP source", { policy: csp.replace("object-src 'none'", "object-src 'none' https:") }, /CSP object-src/],
    ["HSTS disabled", { hsts: "max-age=0" }, /HSTS/],
    ["HSTS duplicated", { hsts: "max-age=63072000; max-age=0" }, /HSTS/],
    ["invalid HSTS directive", { hsts: "max-age=63072000; includeSubDomains=true" }, /HSTS/],
    ["incorrect document language", { wrongLanguage: true }, /language pt-PT/],
    ["partial crawler restriction", { robotsBody: robots + "\nDisallow: /pt" }, /crawler restriction/],
    ["later wildcard group", { robotsBody: robots + "\nUser-agent: *\nDisallow: /pt" }, /crawler restriction/],
    ["commented sitemap directive", { robotsBody: robots.replace("Sitemap:", "# Sitemap:") }, /Missing sitemap URL/],
    ["incorrect robots sitemap URL", { robotsBody: robots + ".old" }, /Missing sitemap URL/],
    ["wrong sitemap namespace", { sitemapBody: sitemap.replace(sitemapNamespace, "urn:wrong") }, /Sitemap/],
    ["wrong URL namespace", { sitemapBody: sitemap.replace("<s:url>", '<s:url xmlns:s="urn:wrong">') }, /Sitemap/],
    ["wrong location namespace", { sitemapBody: sitemap.replace("<s:loc>", '<s:loc xmlns:s="urn:wrong">') }, /Sitemap/],
  ];

  await Promise.all([
    t.test("accepts valid responses, prefixed sitemaps, and extra same-domain URLs", async () => {
      const { stdout } = await check();
      assert.equal(stdout.split("\n").filter((line) => line.startsWith("OK ")).length, 6);
    }),
    t.test("accepts combined CSP policies and an empty robots disallow", async () => {
      await check({
        policy: "default-src *, " + csp,
        robotsBody: robots.replace("Sitemap:", "sitemap:") + "\rDisallow:",
        hsts: 'MAX-AGE = "63072000"; includeSubDomains; extension="a;b,c"',
      });
    }),
    ...cases.map(([name, options, diagnostic]) =>
      t.test(`rejects ${name}`, async () => {
        await assert.rejects(check(options), (error) => {
          assert.equal(error.code, 1);
          assert.match(error.stderr, diagnostic);
          return true;
        });
      }),
    ),
  ]);
});
