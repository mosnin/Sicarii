import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, existsSync } from "node:fs";
import routes from "../routes.json" with { type: "json" };
for (const route of routes) {
  test("Public page " + route, () => {
    const path = route === "/" ? "/index.html" : route + ".html";
    const html = readFileSync("dist" + path, "utf8");
    assert.ok(html.includes('href="https://www.tryscalar.xyz' + route + '"'));
    assert.match(html, /href="\/sign-up"/);
    assert.match(html, /href="\/sign-in"/);
    assert.match(html, /logo-icon-light\.png/);
    assert.match(html, /logo-icon-dark\.png/);
    assert.doesNotMatch(html, /genai|lorem ipsum|href="#"|example\.com/i);
    for (const [, file] of html.matchAll(
      /(?:href|src)="(\/scalar-site\/[^"]+)"/g,
    )) {
      assert.ok(existsSync("dist" + file), file);
    }
  });
}
test("Rewrites stay within the public section", () => {
  for (const path of routes)
    assert.match(path, /^\/(about|faq|integrations|product\/[a-z-]+)?$/);
});
