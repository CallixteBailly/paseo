import { describe, expect, test } from "vitest";
import { sanitizeReportHtml } from "./report-html.js";

describe("sanitizeReportHtml", () => {
  test("keeps the tags and classes of the allowlist", () => {
    const report = [
      "<h1>Up to date</h1>",
      '<p class="r-lead">The folder is unchanged since the last run.</p>',
      '<dl class="r-kpis"><div><dt>Files</dt><dd>42</dd></div></dl>',
      '<ul class="r-todo"><li class="is-done">collect</li><li class="is-todo">publish</li></ul>',
      "<table><thead><tr><th>Name</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>",
      "<p>The <strong>result</strong> is <em>stable</em> and <code>green</code>.</p>",
    ].join("");

    const clean = sanitizeReportHtml(report);

    expect(clean).toBe(report);
  });

  test("drops a script, a style, a frame and an image, with their content", () => {
    const report = [
      "<h1>Up to date</h1>",
      "<script>alert(1)</script>",
      "<style>p{color:red}</style>",
      '<iframe src="https://example.test"></iframe>',
      '<img src="https://example.test/a.png">',
      '<form action="https://example.test"><input></form>',
      "<p>End of the report.</p>",
    ].join("");

    const clean = sanitizeReportHtml(report);

    expect(clean).toContain("<h1>Up to date</h1>");
    expect(clean).toContain("<p>End of the report.</p>");
    expect(clean).not.toContain("alert(1)");
    expect(clean).not.toContain("color:red");
    expect(clean).not.toContain("iframe");
    expect(clean).not.toContain("img");
    expect(clean).not.toContain("form");
    expect(clean).not.toContain("input");
  });

  test("drops the attributes of an event and the style of an element", () => {
    const clean = sanitizeReportHtml(
      '<p onclick="alert(1)" onmouseover="alert(2)" style="color:red" id="x">Words</p>',
    );

    expect(clean).toBe("<p>Words</p>");
    expect(clean).not.toContain("alert");
    expect(clean).not.toContain("style");
    expect(clean).not.toContain("id=");
  });

  test("keeps a web link alone, without credentials, and opens it safely", () => {
    const clean = sanitizeReportHtml(
      '<p><a href="https://user:pass@example.test/a" onclick="x()">the dashboard</a>' +
        '<a href="/relative">relative</a><a href="javascript:alert(1)">script</a></p>',
    );

    expect(clean).toContain('href="https://example.test/a"');
    expect(clean).toContain('rel="noopener noreferrer" target="_blank"');
    expect(clean).not.toContain("user:pass");
    expect(clean).not.toContain("/relative");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain("relative");
    expect(clean).toContain("script");
  });

  test("a report that does not parse gives an empty page", () => {
    expect(sanitizeReportHtml("")).toBe("");
    expect(sanitizeReportHtml("   ")).toBe("");
  });
});
