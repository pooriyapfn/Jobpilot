import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseTregRows } from "../treg.ts";
import { filterBlocked, withExclusions } from "../treg-search.ts";
import { EXCLUDED_DOMAINS } from "../config.ts";

describe("parseTregRows", () => {
  it("accepts link/url/href and snippet/description shapes", () => {
    const rows = parseTregRows({
      results: [
        { title: "A", link: "https://a.com/job", snippet: "s1" },
        { name: "B", url: "https://b.com/job", description: "s2" },
        { title: "C", href: "https://c.com/job" },
      ],
    });
    assert.deepEqual(rows.map((r) => r.url), ["https://a.com/job", "https://b.com/job", "https://c.com/job"]);
    assert.equal(rows[0]!.description, "s1");
    assert.equal(rows[1]!.title, "B");
  });

  it("drops rows without an http(s) url and tolerates junk", () => {
    assert.deepEqual(parseTregRows({ results: [{ title: "x" }, null, { link: "ftp://x" }] }), []);
    assert.deepEqual(parseTregRows(undefined), []);
    assert.deepEqual(parseTregRows({ results: "nope" }), []);
  });
});

describe("treg blacklist", () => {
  it("drops excluded domains and keeps others", () => {
    const blockedDomain = EXCLUDED_DOMAINS[0]!;
    const { kept, blocked } = filterBlocked([
      { url: `https://${blockedDomain}/jobs/1` },
      { url: `https://www.${blockedDomain}/jobs/2` },
      { url: "https://example-company.com/careers/engineer" },
    ]);
    assert.equal(blocked, 2);
    assert.deepEqual(kept.map((r) => r.url), ["https://example-company.com/careers/engineer"]);
  });

  it("adds capped -site: operators to the query", () => {
    const q = withExclusions("remote engineer", ["a.com", "b.com"]);
    assert.equal(q, "remote engineer -site:a.com -site:b.com");
    assert.ok(withExclusions("x").split("-site:").length - 1 <= 8);
  });
});
