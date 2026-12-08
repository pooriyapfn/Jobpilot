// treg (https://treg.to) routed Google SERP over plain HTTP. Needs TREG_API_KEY (team token).
// The answer is { output: { results: [...] }, raw, _treg }; row shape differs per provider, so parsing is defensive.

export interface TregResult {
  title: string;
  url: string;
  description: string;
}

export interface TregResponse {
  results: TregResult[];
  /** USD billed for this call (X-Treg-Cost-Micro is millionths of a dollar); 0 when the header is missing */
  costUsd: number;
}

const ENDPOINT = "https://treg.to/call/treg.google.serp.organic";

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Provider-native rows → { title, url, description }. Rows without a usable http(s) URL are dropped. */
export function parseTregRows(output: unknown): TregResult[] {
  const rows = (output as { results?: unknown })?.results;
  if (!Array.isArray(rows)) return [];
  const out: TregResult[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const url = str(r.link) || str(r.url) || str(r.href);
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({
      title: str(r.title) || str(r.name),
      url,
      description: str(r.snippet) || str(r.description) || str(r.text),
    });
  }
  return out;
}

export async function tregSearch({
  query,
  limit = 20,
  maxCostUsd = 0.05,
}: {
  query: string;
  limit?: number;
  /** Ceiling for this single call (X-Treg-Route-Max-Cost) */
  maxCostUsd?: number;
}): Promise<TregResponse> {
  const token = process.env.TREG_API_KEY;
  if (!token) throw new Error("TREG_API_KEY is not set");

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Treg-Token": token,
      "X-Treg-Route-Max-Cost": String(maxCostUsd),
    },
    body: JSON.stringify({ q: query, limit, language: "en" }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    throw new Error(`treg ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }

  const micro = Number(res.headers.get("x-treg-cost-micro"));
  const data = (await res.json()) as { output?: unknown };
  return {
    results: parseTregRows(data.output),
    costUsd: Number.isFinite(micro) ? micro / 1_000_000 : 0,
  };
}
