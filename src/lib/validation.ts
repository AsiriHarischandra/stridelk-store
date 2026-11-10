import { z } from "zod";

/** Sri Lankan mobile: 0771234567 or +94771234567 (spaces and dashes allowed) */
export const phoneLK = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^(?:\+94|0)7\d{8}$/, { message: "Enter a valid mobile number, e.g. 0771234567" }));

const email = z.string().trim().toLowerCase().email({ message: "Enter a valid email" });

export const registerSchema = z
  .object({
    name: z.string().trim().min(2, { message: "Enter your name" }).max(60),
    email,
    phone: phoneLK,
    password: z.string().min(8, { message: "At least 8 characters" }).max(72),
    confirm: z.string(),
  })
  .refine((d) => d.password === d.confirm, { message: "Passwords do not match", path: ["confirm"] });

export const loginSchema = z.object({
  email,
  password: z.string().min(1, { message: "Enter your password" }),
});

/** Turns Zod issues into { field: firstMessage } for the forms. */
export function fieldErrors(error: z.ZodError) {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    out[key] ??= issue.message;
  }
  return out;
}

/** Only allow redirects inside our own site (blocks "//evil.com"). */
export function safeNext(value: unknown) {
  const s = typeof value === "string" ? value : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : "/";
}