import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { companiesFromRows } from "../sources/treg-jobs.ts";

const row = (o: Record<string, unknown>) => ({
  company_name: "Acme",
  company_link: "https://www.acme.com/about",
  location_type: "Remote",
  job_title: "AI Engineer",
  description: "<p>Build things.</p>",
  ...o,
});

describe("companiesFromRows", () => {
  it("keeps US companies whose role has no residency restriction, domain normalised", () => {
    const [c] = companiesFromRows([row({ location_raw: "United States" })]);
    assert.equal(c!.name, "Acme");
    assert.equal(c!.website, "acme.com");
    assert.equal(c!.restricted, false);
  });

  it("marks a company restricted only when every role is restricted", () => {
    const restricted = row({ description: "<p>Must be authorized to work in the US. US citizens only.</p>" });
    assert.equal(companiesFromRows([restricted])[0]!.restricted, true);
    assert.equal(companiesFromRows([restricted, row({})])[0]!.restricted, false);
  });

  it("ignores non-remote rows and rows without a company", () => {
    assert.deepEqual(companiesFromRows([row({ location_type: "Onsite" }), row({ company_name: "" }), null]), []);
  });
});
