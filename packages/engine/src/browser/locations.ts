// Reads the location list in a job page's header ("South Africa / Pakistan / Philippines…") and says whether it
// leaves you out. Aggregators call these jobs "Worldwide"; the company's own page is the one that's right.
import { candidate } from "../tools/job-search/candidate.ts";
import { COUNTRIES, findRegion } from "../tools/job-search/regions.ts";

const norm = (s: string) => s.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
const COUNTRY = new Set(COUNTRIES.map(norm));
const OPEN = /worldwide|anywhere|global|international|any country/i;
const END_OF_HEADER = /^(overview|application|description|about( the (job|role|company))?|requirements|responsibilities)$/i;
const HEAD_LINES = 30;

// "Bolivia, Plurinational State of" → "Bolivia"
const countryName = (line: string) => line.replace(/,\s*(plurinational|bolivarian|islamic|democratic|united republic)\b.*$/i, "");

/** Lines at the top of the page, up to the Overview/Application tabs. */
const header = (pageText: string) => {
  const lines = pageText.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, HEAD_LINES);
  const end = lines.findIndex((l) => END_OF_HEADER.test(l));
  return end < 0 ? lines : lines.slice(0, end);
};

/** A phone-code / country <select> dumped as text: country lines in alphabetical order. Not a hiring-location list. */
const looksLikeDropdown = (listed: string[]) => {
  if (listed.length < 3) return false;
  const n = listed.map((l) => norm(countryName(l)));
  return n.every((c, i) => i === 0 || c >= n[i - 1]);
};

/** Why the page's location list excludes your country, or undefined (fine, or no list to judge). */
export const locationRestriction = (pageText: string): string | undefined => {
  const { names, regions, country } = candidate();
  if (!country) return undefined;
  const lines = header(pageText);
  const listed = lines.filter((l) => COUNTRY.has(norm(countryName(l))));
  if (!listed.length) return undefined;
  if (looksLikeDropdown(listed)) return undefined;
  if (lines.some((l) => OPEN.test(l))) return undefined;
  const own = new Set(names.map(norm));
  if (listed.some((l) => own.has(norm(countryName(l))))) return undefined;
  if (lines.some((l) => regions.some((r) => findRegion(r)?.pattern.test(l)))) return undefined;
  return `The posting lists ${listed.join(", ")} — not ${country}`;
};
