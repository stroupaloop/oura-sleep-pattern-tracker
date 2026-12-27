import NextAuth from "next-auth";
import Resend from "next-auth/providers/resend";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { and, eq, gt, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { sendEmail } from "@/lib/notifications/email";
import { buildSignInEmail } from "@/lib/notifications/signin-email";
import {
  buildSignInAlert,
  shouldAlertSignIn,
  signInAlertsEnabled,
} from "@/lib/notifications/signin-alert";
import { db } from "@/lib/db";
import {
  users,
  accounts,
  sessions,
  verificationTokens,
} from "@/lib/db/schema";
import {
  getAuthorEmail,
  isAllowedEmail,
  isAuthorEmail,
  isSensitiveEmail,
  isPrimarySensitiveEmail,
} from "@/lib/access";
import { logAuthError, logServerError } from "@/lib/server-error";

function getAdapter() {
  if (!db) throw new Error("Database not initialized – check TURSO_DATABASE_URL");
  return DrizzleAdapter(db, {
    usersTable: users,
    accountsTable: accounts,
    sessionsTable: sessions,
    verificationTokensTable: verificationTokens,
  });
}

export function isSensitiveUser(email: string | null | undefined): boolean {
  return isSensitiveEmail(email);
}

export function isPrimarySensitiveUser(
  email: string | null | undefined
): boolean {
  return isPrimarySensitiveEmail(email);
}

async function requestHeadersOrNull() {
  try {
    return await headers();
  } catch {
    return null;
  }
}

function headerValue(
  source: { get(name: string): string | null } | null,
  name: string
): string | null {
  const value = source?.get(name)?.trim();
  return value ? value : null;
}

/**
 * Emails the author when anyone else signs in. Visit alerts cannot stand in
 * for this: their per-visitor throttle swallows a signed-in visit that follows
 * an anonymous one inside the window.
 */
async function sendSignInAlert(
  email: string | null | undefined,
  isNewUser: boolean
) {
  const enabled = signInAlertsEnabled({
    flag: process.env.SIGNIN_ALERTS_ENABLED,
    vercelEnv: process.env.VERCEL_ENV,
    nodeEnv: process.env.NODE_ENV,
  });
  if (!shouldAlertSignIn({ enabled, email, isAuthor: isAuthorEmail(email) })) {
    return;
  }
  const recipient = process.env.VISIT_ALERT_TO ?? getAuthorEmail();
  if (!email || !recipient) return;

  // The event fires inside the magic-link callback request, so these are the
  // headers of the browser that opened the link.
  const requestHeaders = await requestHeadersOrNull();
  const alert = buildSignInAlert({
    email,
    isNewUser,
    city: headerValue(requestHeaders, "x-vercel-ip-city"),
    region: headerValue(requestHeaders, "x-vercel-ip-country-region"),
    country: headerValue(requestHeaders, "x-vercel-ip-country"),
    userAgent: headerValue(requestHeaders, "user-agent"),
    createdAt: Math.floor(Date.now() / 1000),
    siteUrl: process.env.NEXTAUTH_URL ?? null,
  });
  await sendEmail(recipient, alert.subject, alert.html, { text: alert.text });
}

const LINK_REQUESTED_PATH =
  "/api/auth/verify-request?provider=resend&type=email";
const LINK_LIMIT = 5;
const LINK_WINDOW_MS = 15 * 60 * 1000;

/** Every link lives equally long, so its expiry also says when it was made. */
async function tooManyRecentLinks(
  identifier: string,
  expires: Date
): Promise<boolean> {
  const rows = await db
    .select({ links: sql<number>`count(*)` })
    .from(verificationTokens)
    .where(
      and(
        eq(verificationTokens.identifier, identifier),
        gt(
          verificationTokens.expires,
          new Date(expires.getTime() - LINK_WINDOW_MS)
        )
      )
    );
  // The link being requested may already be stored, hence > rather than >=.
  return Number(rows[0]?.links ?? 0) > LINK_LIMIT;
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  trustHost: true,
  logger: { error: logAuthError },
  secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
  adapter: process.env.TURSO_DATABASE_URL ? getAdapter() : undefined,
  providers: [
    Resend({
      apiKey: process.env.AUTH_RESEND_KEY ?? process.env.RESEND_API_KEY,
      from: process.env.EMAIL_FROM ?? "noreply@resend.dev",
      // Replaces Auth.js's default link-only template, which scores badly
      // as spam coming from a low-volume sender.
      async sendVerificationRequest({ identifier, url, expires }) {
        if (await tooManyRecentLinks(identifier, expires)) return;
        const { host } = new URL(url);
        const { subject, html, text } = buildSignInEmail({ url, host });
        await sendEmail(identifier, subject, html, {
          text,
          headers: { "X-Entity-Ref-ID": crypto.randomUUID() },
        });
      },
    }),
  ],
  callbacks: {
    signIn({ user, email }) {
      if (isAllowedEmail(user.email)) return true;
      // Asking for a link gets the same answer either way, so the form does
      // not reveal who has access. No link is created or sent.
      return email?.verificationRequest ? LINK_REQUESTED_PATH : false;
    },
    // Runs on every session read, so removing an address from the allowlist
    // ends its access at once instead of when the session expires.
    session({ session, user }) {
      return {
        expires: session.expires,
        user: isAllowedEmail(user.email)
          ? {
              id: user.id,
              name: user.name,
              email: user.email,
              image: user.image,
            }
          : undefined,
      } as typeof session;
    },
  },
  events: {
    async signIn({ user, isNewUser }) {
      // A failed alert must not fail the sign-in.
      await sendSignInAlert(user.email, Boolean(isNewUser)).catch((error) => {
        logServerError("Failed to send sign-in alert", error);
      });
    },
  },
  cookies: {
    sessionToken: {
      name: "authjs.session-token",
      options: {
        httpOnly: true,
        sameSite: "lax" as const,
        path: "/",
        secure: process.env.NODE_ENV === "production",
      },
    },
  },
  pages: {
    signIn: "/login",
    verifyRequest: "/login?verify=1",
    error: "/login",
  },
  debug: process.env.NODE_ENV !== "production",
});
