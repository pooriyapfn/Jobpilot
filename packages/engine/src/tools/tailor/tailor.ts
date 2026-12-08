// Tool: the resume-tailor workflow (this folder), used as a library by the apply agent.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../../config.ts";
import { assessFit, fitLines } from "./fitAssessment.ts";
import { analyzeJD } from "./JDAnalysis.ts";
import { callLLMJson } from "./LLM.ts";
import { runResumeTailor, SkipError } from "./runner.ts";
import { markdownToDocx, stripCodeFence } from "./docxExport.ts";
import { markdownToPdf } from "./pdfExport.ts";

export { callLLMJson, MODELS } from "./LLM.ts";

export type Tailored =
  | { skip: true; reasons: string[] }
  | { skip: false; resume: string; docxPath: string; pdfPath?: string; fit: string; atsScore: number };

const read = (name: string) => readFile(join(config.resumeDir, name), "utf8");

// `force`: write the resume even when the fit gate says SKIP (you chose to apply anyway).
// `outDir`: where to write <id>.{md,docx,pdf} (default: the job resumes folder).
export const tailorResume = async (id: string, title: string, company: string, jd: string, force = false, outDir: string = config.resumesDir): Promise<Tailored> => {
  const [mainResume, baseResume, rules] = await Promise.all([
    read("main_resume.md"),
    read("base_resume.md"),
    read("rules.md"),
  ]);
  try {
    const r = await runResumeTailor({
      jobDescription: `# ${title} at ${company}\n\n${jd}`,
      baseResume: mainResume,
      rawExperiences: baseResume,
      rules,
      force,
    });
    const resume = stripCodeFence(r.resume);
    const dir = outDir;
    await mkdir(dir, { recursive: true });
    const docxPath = join(dir, `${id}.docx`);
    // Build the document first: if that fails, the previous resume files are still intact.
    const docx = await markdownToDocx(resume);
    await writeFile(join(dir, `${id}.md`), resume);
    await writeFile(docxPath, docx);
    // The PDF is a bonus (needs Chrome): never fail the resume over it.
    const pdfPath = join(dir, `${id}.pdf`);
    const pdf = await markdownToPdf(resume).then((b) => writeFile(pdfPath, b).then(() => pdfPath), (e) => {
      console.error(`PDF export failed: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    });
    return { skip: false, resume, docxPath, pdfPath: pdf, fit: r.fit.classification, atsScore: r.ats.score };
  } catch (e) {
    if (e instanceof SkipError) return { skip: true, reasons: fitLines(e.fit) };
    throw e;
  }
};

/** Fit only: no resume is written. Cheap enough to run on every eligible job so the list can show how well it matches. */
export const scoreJobFit = async (title: string, company: string, jd: string): Promise<{ fit: string; lines: string[] }> => {
  const [mainResume, rules] = await Promise.all([read("main_resume.md"), read("rules.md")]);
  const analysis = await analyzeJD(`# ${title} at ${company}\n\n${jd}`, callLLMJson);
  const fit = await assessFit(analysis, mainResume, rules);
  return { fit: fit.classification, lines: fitLines(fit) };
};
