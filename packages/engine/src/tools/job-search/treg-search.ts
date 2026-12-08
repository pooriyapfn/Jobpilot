// treg as a second web-search source, run in parallel with Brave. Same blacklist: excluded domains
// and ATS companies are dropped here (and again by isBlocked in index.ts / verify.ts).

import { EXCLUDED_DOMAINS } from "./config.ts";
import { isBlocked } from "./filters.ts";
import { tregSearch } from "./treg.ts";
import type { SearchJob } from "./types.ts";

type Row = Omit<SearchJob, "foundByQueries">;

const CONCURRENCY = 4;
/** Per-run spend ceiling; the source stops issuing queries once it is reached. */
const DEFAULT_BUDGET_USD = 0.25;
/** -site: operators in the query save credits; capped so the query stays short. The post-filter is the guarantee. */
const MAX_SITE_OPERATORS = 8;

export function withExclusions(query: string, domains: string[] = EXCLUDED_DOMAINS): string {
  const ops = domains.slice(0, MAX_SITE_OPERATORS).map((d) => `-site:${d}`);
  return [query, ...ops].join(" ");
}

export function filterBlocked<T extends { url: string }>(rows: T[]): { kept: T[]; blocked: number } {
  const kept = rows.filter((r) => !isBlocked(r));
  return { kept, blocked: rows.length - kept.length };
}

export interface TregSearchRun {
  queries: Array<{ query: string; results: Row[] }>;
  requests: number;
  costUsd: number;
  blocked: number;
  errors: string[];
}

export async function runTregSearches(
  queries: string[],
  opts: { budgetUsd?: number } = {}
): Promise<TregSearchRun> {
  const run: TregSearchRun = { queries: [], requests: 0, costUsd: 0, blocked: 0, errors: [] };
  if (!process.env.TREG_API_KEY) {
    run.errors.push("skipped (no TREG_API_KEY)");
    return run;
  }
  const budget = opts.budgetUsd ?? (Number(process.env.TREG_BUDGET_USD) || DEFAULT_BUDGET_USD);
  const pending = [...queries];

  async function worker() {
    for (let q = pending.shift(); q !== undefined; q = pending.shift()) {
      if (run.costUsd >= budget) {
        run.errors.push(`budget $${budget} reached; remaining queries skipped`);
        pending.length = 0;
        return;
      }
      try {
        run.requests++;
        const { results, costUsd } = await tregSearch({ query: withExclusions(q) });
        run.costUsd += costUsd;
        const now = new Date().toISOString();
        const rows: Row[] = results.map((r) => ({
          title: r.title,
          url: r.url,
          description: r.description,
          extraSnippets: [],
          sourceDomain: (() => {
            try { return new URL(r.url).hostname; } catch { return ""; }
          })(),
          discoveredAt: now,
        }));
        const { kept, blocked } = filterBlocked(rows);
        run.blocked += blocked;
        run.queries.push({ query: `treg:${q}`, results: kept });
      } catch (err) {
        run.errors.push(`"${q}": ${(err as Error).message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return run;
}
