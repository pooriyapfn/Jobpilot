// treg jobs API (treg.companies.jobs.search): dated, remote-filtered job rows, used for COMPANY DISCOVERY.
// Rows often point at LinkedIn (blacklisted), so we never use their link. Instead each company that has at
// least one open role NOT restricted to a country / work authorization goes to the ATS board resolver,
// which polls the employer's own Greenhouse / Lever / Ashby / ... board. verify.ts then judges each posting.
// US companies are welcome; only US-restricted roles are skipped. Needs TREG_API_KEY.

import { hasRestrictionPhrase } from "../classifier.ts";
import { EXCLUDED_ATS_COMPANIES } from "../config.ts";
import { isExcluded } from "../filters.ts";
import type { CompanyRef } from "./company-boards.ts";

/** Role titles searched; one call each. */
export const TREG_JOB_TITLES = [
  "AI Engineer",
  "Applied AI Engineer",
  "Software Engineer",
  "Full Stack Engineer",
  "Product Engineer",
  "Founding Engineer",
  "Forward Deployed Engineer",
  "Member of Technical Staff",
];

const ENDPOINT = "https://treg.to/call/treg.companies.jobs.search";
const ROWS_PER_TITLE = 20;
const DEFAULT_BUDGET_USD = 0.2;

export interface DiscoveredCompany {
  name: string;
  website?: string;
  restricted: boolean;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&amp;|&#\d+;/g, " ").replace(/\s+/g, " ");
}

/** "https://www.acme.com/x" | "acme.com" → "acme.com" */
function domainOf(link: string): string | undefined {
  const m = link.trim().match(/^(?:https?:\/\/)?(?:www\.)?([^/\s?#]+)/i);
  return m?.[1]?.toLowerCase() || undefined;
}

/**
 * Provider-native rows → distinct companies. A company is kept when at least one of its rows is open to
 * non-residents; rows whose text carries a residency / work-authorization restriction don't count.
 * Rows that are not remote are ignored.
 */
export function companiesFromRows(rows: unknown[]): DiscoveredCompany[] {
  const byName = new Map<string, DiscoveredCompany>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const name = str(r.company_name) || str(r.company) || str(r.name);
    if (!name) continue;
    const locType = str(r.location_type).toLowerCase();
    if (locType && locType !== "remote") continue;
    const text = [str(r.job_title) || str(r.title), str(r.location_raw), stripHtml(str(r.description))].join(" ");
    const restricted = hasRestrictionPhrase(text);
    const key = name.toLowerCase();
    const prev = byName.get(key);
    const domain = domainOf(str(r.company_link) || str(r.domain) || str(r.website));
    if (!prev) {
      byName.set(key, { name, website: domain, restricted });
    } else {
      prev.restricted = prev.restricted && restricted; // any open role keeps the company
      prev.website ??= domain;
    }
  }
  return [...byName.values()];
}

async function search(
  title: string,
  days: number,
  token: string
): Promise<{ rows: unknown[]; costUsd: number }> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Treg-Token": token,
      "X-Treg-Route-Max-Cost": "0.05",
    },
    body: JSON.stringify({ title, remote: true, posted_within_days: days, limit: ROWS_PER_TITLE }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`treg ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const micro = Number(res.headers.get("x-treg-cost-micro"));
  const data = (await res.json()) as { output?: { jobs?: unknown } };
  const jobs = data.output?.jobs;
  return { rows: Array.isArray(jobs) ? jobs : [], costUsd: Number.isFinite(micro) ? micro / 1_000_000 : 0 };
}

/** Companies hiring remotely in the last `days` days (1–7), minus blacklisted ones. */
export async function discoverTregCompanies(
  days = 7
): Promise<{ companies: CompanyRef[]; note: string }> {
  const token = process.env.TREG_API_KEY;
  if (!token) return { companies: [], note: "skipped (no TREG_API_KEY)" };
  const budget = Number(process.env.TREG_JOBS_BUDGET_USD) || DEFAULT_BUDGET_USD;
  const window = Math.min(7, Math.max(1, days));

  const all: DiscoveredCompany[] = [];
  let spent = 0;
  let rowsSeen = 0;
  let requests = 0;
  const errors: string[] = [];
  for (const title of TREG_JOB_TITLES) {
    if (spent >= budget) {
      errors.push(`budget $${budget} reached`);
      break;
    }
    try {
      requests++;
      const { rows, costUsd } = await search(title, window, token);
      spent += costUsd;
      rowsSeen += rows.length;
      all.push(...companiesFromRows(rows));
    } catch (err) {
      errors.push(`"${title}": ${(err as Error).message}`);
    }
  }

  const merged = new Map<string, DiscoveredCompany>();
  for (const c of all) {
    const k = c.name.toLowerCase();
    const prev = merged.get(k);
    if (!prev) merged.set(k, { ...c });
    else {
      prev.restricted = prev.restricted && c.restricted;
      prev.website ??= c.website;
    }
  }
  const open = [...merged.values()].filter((c) => !c.restricted);
  const companies: CompanyRef[] = open
    .filter((c) => !(c.website && isExcluded(`https://${c.website}`)))
    .filter((c) => !EXCLUDED_ATS_COMPANIES.includes(c.name.toLowerCase()))
    .map((c) => ({ name: c.name, website: c.website, source: "treg-jobs" }));

  const note =
    `${requests} requests, ${rowsSeen} rows, $${spent.toFixed(4)}; ${merged.size} companies, ` +
    `${merged.size - open.length} only had restricted roles` +
    (errors.length ? `; ${errors.slice(0, 3).join("; ")}` : "");
  return { companies, note };
}
