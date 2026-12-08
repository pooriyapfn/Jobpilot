import type { Frame, Locator, Page } from "playwright-core";
import type { Answers, FormField } from "../types.ts";

// Runs in the page: describes every visible, fillable control.
const scanFields = (): (FormField & { popup?: boolean })[] => {
  // Visible text only: inline SVG <title>s ("SVGs not supported by this browser") are not part of a label.
  const textOf = (el: Element | null | undefined) => {
    if (!el) return "";
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll("svg, script, style").forEach((n) => n.remove());
    return (copy.textContent ?? "").replace(/\s+/g, " ").replace(/^\*\s*/, "").trim();
  };
  // aria-labelledby ("<id>_label other-id…"): the first id names the control or its group.
  const labelledBy = (el: Element | null) =>
    textOf(document.getElementById((el?.getAttribute("aria-labelledby") ?? "").split(/\s+/)[0] ?? ""));
  const optionLabel = (el: HTMLInputElement) =>
    textOf(el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null) || textOf(el.closest("label"));
  // Radio/checkbox group: the question is the first label/legend around the group that isn't an option's own label.
  const groupLabel = (el: HTMLInputElement): string => {
    const aria = labelledBy(el.closest("[role=radiogroup], [role=group], fieldset"));
    if (aria) return aria;
    const group = document.querySelectorAll<HTMLInputElement>(`[name="${CSS.escape(el.name)}"]`);
    if (group.length < 2) return "";
    const options = new Set([...group].map(optionLabel));
    let box = el.parentElement;
    while (box && ![...group].every((g) => box!.contains(g))) box = box.parentElement;
    for (let p = box, i = 0; p && i < 3; p = p.parentElement, i++) {
      const q = [...p.querySelectorAll("legend, label, [class*=label], [class*=title]")]
        .find((n) => !n.querySelector("input") && !options.has(textOf(n)) && textOf(n));
      if (q) return textOf(q);
    }
    return "";
  };
  const labelFor = (el: HTMLInputElement): string => {
    const choice = el.type === "radio" || el.type === "checkbox";
    const question = choice ? groupLabel(el) : "";
    const named = document.querySelectorAll(`[name="${CSS.escape(el.name)}"]`).length;
    // One checkbox per name inside a question (Workable's "which of these…"): "question — option".
    const alone = el.type === "checkbox" && question && named < 2 ? `${question} — ${optionLabel(el)}` : "";
    return (
      el.getAttribute("aria-label") ||
      alone ||
      question ||
      labelledBy(el) ||
      optionLabel(el) ||
      textOf(el.closest("div,li")?.querySelector("label,legend,[class*=label]")) ||
      el.getAttribute("placeholder") ||
      el.getAttribute("name") ||
      ""
    );
  };
  const out = new Map<string, FormField>();
  const els = document.querySelectorAll<HTMLInputElement>("input, textarea, select");
  for (const el of els) {
    const t = el.type;
    if (["hidden", "submit", "button", "reset", "image", "search"].includes(t)) continue;
    if (t !== "file" && !el.offsetParent) continue; // invisible (file inputs are often hidden on purpose)
    const key = el.name || el.id;
    if (!key) continue;
    const type =
      el.tagName === "TEXTAREA" ? "textarea"
      : el.tagName === "SELECT" ? "select"
      : t === "radio" || t === "checkbox" || t === "file" ? t
      : "text";
    const selector = el.name ? `[name="${CSS.escape(el.name)}"]` : `#${CSS.escape(el.id)}`;
    const popup = el.getAttribute("role") === "combobox" || el.hasAttribute("aria-haspopup");
    const field = out.get(key) ?? { id: key, selector, label: labelFor(el), type, required: false, ...(popup && type === "text" ? { popup } : {}) };
    field.required ||= el.required || el.getAttribute("aria-required") === "true";
    if (type === "select") field.options = [...(el as unknown as HTMLSelectElement).options].map((o) => o.text.trim()).filter(Boolean);
    if (type === "radio" || type === "checkbox") (field.options ??= []).push(optionLabel(el) || el.value);
    out.set(key, field);
  }
  // A custom dropdown is a visible "input_<name>_input" plus the hidden <name> that holds its value: keep the visible one.
  return [...out.values()].filter((f) => !out.has(`input_${f.id}_input`));
};

const MAX_POPUP_OPTIONS = 80;

// Custom dropdowns only show their choices when opened: open each once so the answer can be one of them.
const readPopupOptions = async (frame: Frame, selector: string): Promise<string[]> => {
  try {
    await frame.locator(selector).first().click({ timeout: 2_000 });
    await frame.waitForTimeout(300);
    const options = await frame.getByRole("option").allInnerTexts();
    await frame.page().keyboard.press("Escape");
    return options.map((o) => o.replace(/\s+/g, " ").trim()).filter(Boolean);
  } catch {
    return [];
  }
};

// Forms are sometimes in an iframe (embedded Greenhouse); use the frame with the most fields.
export const extractForm = async (page: Page): Promise<{ frame: Frame; fields: FormField[] }> => {
  let best = { frame: page.mainFrame(), fields: [] as (FormField & { popup?: boolean })[] };
  for (const frame of page.frames()) {
    const fields = await frame.evaluate(scanFields).catch(() => []);
    if (fields.length > best.fields.length) best = { frame, fields };
  }
  for (const f of best.fields.filter((f) => f.popup).slice(0, 4)) {
    const options = await readPopupOptions(best.frame, f.selector);
    if (options.length && options.length <= MAX_POPUP_OPTIONS) f.options = options; // longer lists are type-ahead: filled by typing
  }
  return { frame: best.frame, fields: best.fields.map(({ popup: _popup, ...field }) => field) };
};

const RESUME = /resume|\bcv\b|curriculum/i;
const NOT_RESUME = /cover|photo|avatar|picture|image|portfolio|transcript/i;

// Which upload is the resume? Its label, else the input's own hints (Workable: data-ui="resume", accept=".pdf,.docx"),
// else the only required document upload.
const isResumeInput = async (loc: Locator, f: FormField): Promise<boolean> => {
  const hint = await loc.evaluate((el) => `${el.getAttribute("data-ui") ?? ""} ${el.getAttribute("accept") ?? ""}`).catch(() => "");
  const text = `${f.label} ${f.id} ${hint}`;
  if (RESUME.test(text)) return true;
  if (NOT_RESUME.test(text)) return false;
  return f.required && /pdf|doc/i.test(hint);
};

// Picks `value` in a custom dropdown (click, then the option); false when it never opened.
const pickOption = async (frame: Frame, loc: Locator, value: string): Promise<boolean> => {
  await loc.click({ timeout: 2_000 });
  const option = frame.getByRole("option", { name: value, exact: true }).first();
  if (!(await option.isVisible({ timeout: 1_500 }).catch(() => false))) return false;
  await option.click();
  return true;
};

// Styled radios/checkboxes hide the real input: find the option (value undefined = the only one), then check it
// directly, or click its own label if the site ignores that.
const clickChoice = async (frame: Frame, selector: string, value?: string): Promise<boolean> => {
  const index = await frame.evaluate(([sel, want]) => {
    const text = (e: Element | null) => {
      const copy = e?.cloneNode(true) as Element | undefined;
      copy?.querySelectorAll("svg").forEach((n) => n.remove());
      return copy?.textContent?.replace(/\s+/g, " ").trim().toLowerCase() ?? "";
    };
    const inputs = [...document.querySelectorAll<HTMLInputElement>(sel!)];
    return want === null ? 0 : inputs.findIndex((i) => text(i.closest("label")) === want.toLowerCase());
  }, [selector, value ?? null] as const).catch(() => -1);
  if (index < 0) return false;
  const input = frame.locator(selector).nth(index);
  await input.check({ force: true, timeout: 2_000 }).catch(() => {});
  await frame.waitForTimeout(300); // frameworks update on the next tick
  if (await input.isChecked().catch(() => false)) return true;
  await input.evaluate((el) => (el.closest("label") ?? el.parentElement)?.click());
  await frame.waitForTimeout(500);
  return input.isChecked().catch(() => false);
};

// Fills what it can; returns ids of fields left for you (unanswered, unsure or failed).
export const fillForm = async (
  frame: Frame, fields: FormField[], answers: Answers, resumePath?: string,
): Promise<string[]> => {
  const pending: string[] = [];
  let resumeDone = false;
  // The resume goes first: sites that parse it (Workable) fill their own fields from it, and we then overwrite those.
  const ordered = [...fields].sort((a, b) => Number(b.type === "file") - Number(a.type === "file"));
  for (const f of ordered) {
    const a = answers[f.id];
    const loc = frame.locator(f.selector);
    try {
      if (f.type === "file") {
        if (resumePath && !resumeDone && (await isResumeInput(loc.first(), f))) {
          await loc.first().setInputFiles(resumePath);
          resumeDone = true;
          await frame.waitForTimeout(1_500);
        } else if (f.required) pending.push(f.id);
        continue;
      }
      if (!a?.value) { if (f.required) pending.push(f.id); continue; }
      if (f.type === "select") await loc.first().selectOption({ label: a.value });
      else if (f.type === "radio") {
        if (!(await clickChoice(frame, f.selector, a.value))) throw new Error("option not found");
      } else if (f.type === "checkbox") {
        if (/^(yes|true)$/i.test(a.value) && !(await clickChoice(frame, f.selector))) throw new Error("checkbox not toggled");
      }
      else if (f.options?.length) {
        if (!(await pickOption(frame, loc.first(), a.value))) throw new Error("dropdown did not open");
      } else {
        await loc.first().fill(a.value);
        // Type-ahead dropdowns (Greenhouse/Ashby country, location…): pick the first match.
        if ((await loc.first().getAttribute("role")) === "combobox") {
          await frame.waitForTimeout(600);
          await loc.first().press("Enter");
        }
      }
      if (!a.confident) pending.push(f.id);
    } catch {
      pending.push(f.id);
    }
  }
  await highlight(frame, fields.filter((f) => pending.includes(f.id)).map((f) => f.selector));
  return pending;
};

const highlight = (frame: Frame, selectors: string[]) =>
  frame.evaluate((sels) => {
    for (const s of sels) document.querySelectorAll<HTMLElement>(s).forEach((el) => {
      el.style.outline = "3px solid #f59e0b";
      el.style.outlineOffset = "2px";
    });
  }, selectors);

// Current values of all fields, keyed by field id (for learning from what you actually submitted).
export const readValues = (frame: Frame, fields: FormField[]) =>
  frame.evaluate((fs) => {
    const vals: Record<string, string> = {};
    for (const f of fs) {
      const els = [...document.querySelectorAll<HTMLInputElement>(f.selector)];
      const picked = els.filter((e) => (e.type === "radio" || e.type === "checkbox" ? e.checked : true));
      vals[f.id] = picked
        .map((e) => (e.type === "radio" || e.type === "checkbox"
          ? (() => {
              const c = e.closest("label")?.cloneNode(true) as Element | undefined;
              c?.querySelectorAll("svg").forEach((n) => n.remove());
              return c?.textContent?.replace(/\s+/g, " ").trim() || e.value;
            })()
          : e.tagName === "SELECT" ? (e as unknown as HTMLSelectElement).selectedOptions[0]?.text ?? ""
          : e.value))
        .join(", ");
    }
    return vals;
  }, fields);
