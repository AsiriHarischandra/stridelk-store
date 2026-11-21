import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, SESSION_MAX_AGE, signSession, verifySession, type SessionPayload } from "./jwt";
import { secureCookies } from "./cookie-options";

export async function createSession(payload: SessionPayload) {
  const token = await signSession(payload);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,                                  // JavaScript in the browser can't read it
   secure: secureCookies,  // HTTPS only in production
    sameSite: "lax",                                 // basic CSRF protection
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function getSession() {
  return verifySession((await cookies()).get(SESSION_COOKIE)?.value);
}

export async function deleteSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** Use at the top of pages or actions that need a logged-in user. */
export async function requireUser(next = "/") {
  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(next)}`);
  return session;
}

/**
 * Second check for admin pages and actions, on top of the middleware. With { fresh: true } (every
 * state-changing admin action) the role is re-read from the database, so a demoted admin is refused at once
 * instead of keeping the role in their 7-day token.
 */
export async function requireAdmin(opts: { fresh?: boolean } = {}) {
  const session = await getSession();
  if (!session) redirect("/login?next=/admin");
  if (session.role !== "ADMIN") redirect("/");
  if (opts.fresh) {
    const { db } = await import("@/lib/db");
    const user = await db.user.findUnique({ where: { id: session.userId }, select: { role: true } });
    if (user?.role !== "ADMIN") redirect("/");
  }
  return session;
}
