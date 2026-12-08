import { z } from "zod";
import { def } from "./registry.ts";

// Quick Resume: a tailored resume from a pasted job description and/or screenshots of it.
// Standalone: no listing, no application, no eligibility or fit check.

export const QuickResumeImage = def("QuickResumeImage", z.object({ mediaType: z.string(), data: z.string() })); // data: base64

// POST /api/quick-resumes → { id }. At least one of text / images.
export const QuickResumeRequest = def(
  "QuickResumeRequest",
  z.object({
    text: z.string().optional(),
    images: z.array(QuickResumeImage).optional(),
    title: z.string().optional(),
    company: z.string().optional(),
  }),
);
export type QuickResumeRequest = z.infer<typeof QuickResumeRequest>;

export const QuickResumeStartResponse = def("QuickResumeStartResponse", z.object({ id: z.string() }));
export type QuickResumeStartResponse = z.infer<typeof QuickResumeStartResponse>;

export const QuickResumeState = def("QuickResumeState", z.enum(["running", "done", "failed"]));
export type QuickResumeState = z.infer<typeof QuickResumeState>;

// GET /api/quick-resumes/:id, and the items of GET /api/quick-resumes (finished ones, newest first)
export const QuickResumeStatus = def(
  "QuickResumeStatus",
  z.object({
    id: z.string(),
    state: QuickResumeState,
    step: z.string().optional(),
    error: z.string().optional(),
    title: z.string().optional(),
    company: z.string().optional(),
    createdAt: z.string(),
    docxPath: z.string().optional(),
    pdfPath: z.string().optional(),
    mdPath: z.string().optional(),
  }),
);
export type QuickResumeStatus = z.infer<typeof QuickResumeStatus>;

// POST /api/listings/:id/resume-pdf and /api/quick-resumes/:id/pdf
export const ResumePdfResponse = def("ResumePdfResponse", z.object({ path: z.string() }));
export type ResumePdfResponse = z.infer<typeof ResumePdfResponse>;
