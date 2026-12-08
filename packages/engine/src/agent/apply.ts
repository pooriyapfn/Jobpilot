// On click: open the job in your Chrome, fill it, wait for YOU to submit, then learn from what you sent.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { getApp, saveApp, setStatus } from "../db.ts";
import { locationRestriction } from "../browser/locations.ts";
import { isEligibleByYou, markNotEligible } from "../listings.ts";
import { openApplyPage } from "../browser/apply-page.ts";
import { fillForm, readValues } from "../browser/form.ts";
import { userChrome } from "../browser/session.ts";
import { hasChallenge, waitChallengeSolved, waitForSubmit } from "../browser/submit.ts";
import type { Answers, Application, FormField } from "../types.ts";
import { answerFields, needsAnswer } from "./answer.ts";
import { remember } from "./memory.ts";

// New fields (form changed / logged-in view / blocked at prepare) and required blanks get answered now.
const completeAnswers = async (app: Application, fields: FormField[]): Promise<Answers> => {
  const todo = needsAnswer(fields, app.answers, app.fields);
  if (!todo.length) return app.answers;
  const resume = app.resumePath ? await readFile(app.resumePath.replace(/\.docx$/, ".md"), "utf8").catch(() => "") : "";
  const fresh = await answerFields(todo, { title: app.title, company: app.company, jd: app.jd, resume, sourceUrl: app.url });
  return { ...app.answers, ...fresh };
};

// Anything you typed or changed in the browser becomes memory for next time.
const learn = (fields: FormField[], answers: Answers, sent: Record<string, string>) => {
  for (const f of fields) {
    const value = sent[f.id]?.trim();
    if (f.type !== "file" && value && value !== answers[f.id]?.value) remember(f.label, value);
  }
};

export const applyJob = async (id: string, step: (text: string) => void = () => {}): Promise<void> => {
  const app = getApp(id);
  if (!app) throw new Error(`Unknown job ${id}`);
  setStatus(id, "filling");

  step("Connecting to Chrome");
  const page = await (await userChrome()).newPage();
  await page.bringToFront();
  step("Opening the application form");
  const { frame, fields, access } = await openApplyPage(page, app.applyUrl);
  if (access === "closed") return setStatus(id, "closed", "Posting is gone");
  // A full-page bot check: it never clears while our automation is attached, so hand the page to your normal Chrome.
  if (access === "blocked" && !fields.length) {
    await page.close().catch(() => {});
    spawn("open", ["-a", "Google Chrome", app.applyUrl], { stdio: "ignore", detached: true }).unref();
    return setStatus(id, "blocked", "Bot check blocks automation: opened in your regular Chrome, apply by hand");
  }
  const restriction = isEligibleByYou(id) ? undefined : locationRestriction(await page.locator("body").innerText().catch(() => ""));
  if (restriction) {
    markNotEligible(id, restriction);
    await page.close();
    return setStatus(id, "skipped", restriction);
  }
  const challenge = await hasChallenge(page);
  if (challenge) {
    step("Cloudflare check: solve it in Chrome (click the box / Troubleshoot), then I'll fill");
    await page.bringToFront();
    await waitChallengeSolved(page);
  }
  step("Checking answers");
  const answers = await completeAnswers(app, fields);
  step(app.resumePath ? "Filling fields and uploading your resume" : "Filling fields");
  const pending = await fillForm(frame, fields, answers, app.resumePath).catch(() => fields.map((f) => f.id));
  saveApp({ ...app, fields, answers, status: "filling", note: pending.length ? `${pending.length} field(s) need you` : undefined });

  step("Waiting for you to review and submit in Chrome");
  const { submitted, sent } = await waitForSubmit(page, frame, () => readValues(frame, fields), challenge);
  if (submitted && sent) learn(fields, answers, sent);
  // Closed without submitting: it goes back to the ready list (not "skipped"), so it doesn't vanish.
  setStatus(id, submitted ? "submitted" : app.status === "blocked" ? "blocked" : "prepared", "");
};
