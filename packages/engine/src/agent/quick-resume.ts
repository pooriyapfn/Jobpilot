// Quick Resume: a tailored resume from a pasted job description and/or screenshots of it.
// Standalone: no listing, no application, no eligibility or fit check. Files land in <home>/data/quick-resumes/.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { QuickResumeRequest, QuickResumeStatus } from "@jobpilot/contracts";
import { config } from "../config.ts";
import { callLLMJson, callLLMVision } from "../tools/tailor/LLM.ts";
import { tailorResume } from "../tools/tailor/tailor.ts";

export const quickResumesDir = join(config.home, "data/quick-resumes");

const READ_PROMPT = `These images are screenshots of a job posting. Transcribe the job description as clean markdown.
Include the job title, company, location, responsibilities, requirements and any other posting text, in reading order.
Skip browser chrome, navigation, ads and buttons. Output only the transcription.`;

/** Job description text from screenshots, via a vision model. */
export const readJobImages = async (images: { mediaType: string; data: string }[]): Promise<string> =>
  (await callLLMVision(READ_PROMPT, images)).trim();

const TitleCompany = z.object({ title: z.string(), company: z.string() });

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "company";
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15); // YYYYMMDD-HHMMSS

export const validId = (id: string) => /^[\w-]+$/.test(id);
export const quickPaths = (id: string) => ({
  md: join(quickResumesDir, `${id}.md`),
  docx: join(quickResumesDir, `${id}.docx`),
  pdf: join(quickResumesDir, `${id}.pdf`),
  meta: join(quickResumesDir, `${id}.json`),
});

type Meta = { id: string; title: string; company: string; createdAt: string };

const statusFromMeta = (m: Meta): QuickResumeStatus => {
  const p = quickPaths(m.id);
  return {
    id: m.id, state: "done", title: m.title, company: m.company, createdAt: m.createdAt,
    docxPath: p.docx, mdPath: p.md, ...(existsSync(p.pdf) ? { pdfPath: p.pdf } : {}),
  };
};

export const quickResume = async (input: QuickResumeRequest, step: (text: string) => void = () => {}): Promise<QuickResumeStatus> => {
  const createdAt = new Date();
  let jd = (input.text ?? "").trim();
  if (input.images?.length) {
    step("Reading the screenshots");
    const read = await readJobImages(input.images);
    jd = [jd, read].filter(Boolean).join("\n\n");
  }
  if (!jd) throw new Error("Nothing to work from: paste the job description or add screenshots.");

  let title = input.title?.trim() ?? "";
  let company = input.company?.trim() ?? "";
  if (!title || !company) {
    step("Finding the role and company");
    const found = await callLLMJson(
      `From this job description, give the job title and the hiring company's name. Use "" if unknown.\n\n${jd.slice(0, 6000)}`,
      TitleCompany,
      { name: "title_company" },
    ).catch(() => ({ title: "", company: "" }));
    title ||= found.title.trim() || "Role";
    company ||= found.company.trim() || "Company";
  }

  const id = `${stamp(createdAt)}-${slug(company)}`;
  const p = quickPaths(id);
  await mkdir(quickResumesDir, { recursive: true });
  step("Tailoring your resume");
  const tailored = await tailorResume(id, title, company, jd, true, quickResumesDir);
  if (tailored.skip) throw new Error("Internal error: the resume was skipped although it was forced.");
  await writeFile(join(quickResumesDir, `${id}.jd.md`), jd);
  const meta: Meta = { id, title, company, createdAt: createdAt.toISOString() };
  await writeFile(p.meta, JSON.stringify(meta, null, 2));
  return statusFromMeta(meta);
};

// In-memory task table, keyed by the task id `startQuickResume` returns. A done task's status carries the resume's real id
// (named after the company); running/failed tasks only live until the engine restarts, finished resumes are on disk.
const tasks = new Map<string, QuickResumeStatus>();

export const startQuickResume = (input: QuickResumeRequest): string => {
  const createdAt = new Date();
  const id = `${stamp(createdAt)}-${randomBytes(2).toString("hex")}`;
  tasks.set(id, { id, state: "running", step: "Starting", createdAt: createdAt.toISOString() });
  const update = (patch: Partial<QuickResumeStatus>) => tasks.set(id, { ...tasks.get(id)!, ...patch });
  quickResume(input, (step) => update({ step })).then(
    (done) => tasks.set(id, done),
    (e) => update({ state: "failed", step: undefined, error: e instanceof Error ? e.message : String(e) }),
  );
  return id;
};

export const getQuickResume = async (id: string): Promise<QuickResumeStatus | undefined> => {
  const task = tasks.get(id);
  if (task) return task;
  if (!validId(id)) return undefined;
  const meta = await readFile(quickPaths(id).meta, "utf8").then((t) => JSON.parse(t) as Meta, () => undefined);
  return meta && statusFromMeta(meta);
};

/** Finished quick resumes, newest first (max 50). */
export const listQuickResumes = async (): Promise<QuickResumeStatus[]> => {
  const names = await readdir(quickResumesDir).catch(() => [] as string[]);
  const ids = names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5)).sort().reverse().slice(0, 50);
  const metas = await Promise.all(ids.map((id) => readFile(quickPaths(id).meta, "utf8").then((t) => JSON.parse(t) as Meta, () => undefined)));
  return metas.filter((m): m is Meta => !!m).map(statusFromMeta);
};
