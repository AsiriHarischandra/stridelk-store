import { z } from "zod";
import { isDistrict } from "./districts";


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

/** Same as phoneLK, but stored as +94XXXXXXXXX (the format SwiftDrop expects) */
export const phoneLKIntl = phoneLK.transform((p) => (p.startsWith("0") ? `+94${p.slice(1)}` : p));

const optionalText = (max: number) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

/**
 * Checkout form (plan 4.3, 9.5.3). The district comes from the selected SwiftDrop hub (one hub per district).
 * displayedDeliveryFee is the exact amount string the page showed; it is only COMPARED with the locked quote,
 * never used to price. deliveryType is always STANDARD (Express removed; any posted value is normalised).
 */
export const checkoutSchema = z.object({
  customerName: z.string().trim().min(2, { message: "Enter your full name" }).max(80),
  email,
  phone: phoneLKIntl,
  line1: z.string().trim().min(3, { message: "Enter your street address" }).max(120),
  line2: optionalText(120),
  city: z.string().trim().min(2, { message: "Enter your city or town" }).max(60),
  district: z.string().refine(isDistrict, { message: "Select your district" }),
  notes: optionalText(300),
  hubId: z.string().min(1, { message: "Select your district" }).max(60),
  zoneId: z.string().min(1, { message: "Select your delivery zone" }).max(60),
  quoteId: z.string().min(1, { message: "Please wait for the delivery fee" }).max(60),
  displayedDeliveryFee: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, { message: "Please confirm the delivery fee" }),
});
export type CheckoutInput = z.infer<typeof checkoutSchema>;
