import { currentMode } from "./swiftdrop/client";

export type CheckoutMode = "open" | "admin_only" | "closed";

/** The configured mode, before the role check. Production + mock mode is always closed (D5, no override). */
export function configuredCheckoutMode(env: NodeJS.ProcessEnv = process.env): CheckoutMode {
  const swiftdropMode = (env.SWIFTDROP_MODE ?? "mock").trim().toLowerCase() === "live" ? "live" : "mock";
  if (env.VERCEL_ENV === "production" && swiftdropMode === "mock") return "closed";
  const v = (env.CHECKOUT_MODE ?? "open").trim().toLowerCase();
  return v === "closed" ? "closed" : v === "admin_only" ? "admin_only" : "open";
}

/** Whether THIS visitor may check out: admin_only lets only admins through. */
export function effectiveCheckoutMode(session: { role?: string } | null, env: NodeJS.ProcessEnv = process.env): "open" | "closed" {
  const m = configuredCheckoutMode(env);
  if (m === "open") return "open";
  if (m === "admin_only" && session?.role === "ADMIN") return "open";
  return "closed";
}

export { currentMode };
