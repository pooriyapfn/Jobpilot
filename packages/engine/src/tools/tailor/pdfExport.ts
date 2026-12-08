import { readFile, stat, writeFile } from "node:fs/promises";
import { launchHeadless } from "../../browser/session.ts";
import { stripCodeFence } from "./docxExport.ts";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Inline markdown on already-escaped text: links, **bold**, *italic*.
const inline = (text: string): string =>
  escapeHtml(text)
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?![*\w])/g, "$1<em>$2</em>");

const CSS = `
body { font: 10.5pt/1.35 Calibri, "Helvetica Neue", Arial, sans-serif; color: #000; margin: 0 }
h1 { font-size: 16pt; margin: 0 0 3pt }
h2 { font-size: 12pt; text-transform: uppercase; border-bottom: 1px solid #999; margin: 14pt 0 6pt; padding-bottom: 1pt }
h3 { font-size: 11pt; margin: 8pt 0 3pt }
p { margin: 0 0 5pt }
p.sub { font-size: 12pt; font-weight: bold }
ul { margin: 0 0 5pt; padding-left: 16pt }
li { margin: 0 0 4pt }
a { color: inherit; text-decoration: none }
`;

// Same markdown subset as docxExport.ts: #, ##, ###, bullets, whole-line bold, paragraphs.
export const markdownToHtml = (markdown: string): string => {
  const out: string[] = [];
  let inList = false;
  const closeList = () => inList && (out.push("</ul>"), (inList = false));
  for (const rawLine of stripCodeFence(markdown).split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("* ") || line.startsWith("- ")) {
      if (!inList) (out.push("<ul>"), (inList = true));
      out.push(`<li>${inline(line.slice(2).trim())}</li>`);
      continue;
    }
    closeList();
    if (line.startsWith("### ")) out.push(`<h3>${inline(line.slice(4).trim())}</h3>`);
    else if (line.startsWith("## ")) out.push(`<h2>${inline(line.slice(3).trim())}</h2>`);
    else if (line.startsWith("# ")) out.push(`<h1>${inline(line.slice(2).trim())}</h1>`);
    else if (/^\*\*.+\*\*$/.test(line) && !line.slice(2, -2).includes("**")) out.push(`<p class="sub">${escapeHtml(line.slice(2, -2))}</p>`);
    else out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${out.join("\n")}</body></html>`;
};

/** Renders resume markdown to a PDF with the background Chrome. */
export const markdownToPdf = async (markdown: string): Promise<Buffer> => {
  const browser = await launchHeadless();
  try {
    const page = await browser.newPage();
    await page.setContent(markdownToHtml(markdown), { waitUntil: "load" });
    return await page.pdf({ format: process.env.RESUME_PAPER ?? "A4", margin: { top: "14mm", bottom: "14mm", left: "14mm", right: "14mm" }, printBackground: true });
  } finally {
    await browser.close();
  }
};

/** The PDF for a resume markdown file: reuses `pdfPath` if it's newer than the markdown, else renders it again. Null if there is no markdown. */
export const ensurePdf = async (mdPath: string, pdfPath: string): Promise<string | null> => {
  const md = await stat(mdPath).catch(() => null);
  if (!md) return null;
  const pdf = await stat(pdfPath).catch(() => null);
  if (!pdf || pdf.mtimeMs < md.mtimeMs) await writeFile(pdfPath, await markdownToPdf(await readFile(mdPath, "utf8")));
  return pdfPath;
};
