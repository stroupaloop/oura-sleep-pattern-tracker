const BOT_PATTERNS = [
  "bot",
  "crawler",
  "spider",
  "slurp",
  "curl",
  "wget",
  "headlesschrome",
  "python-requests",
  "postman",
  "lighthouse",
  "preview",
  "monitor",
  "pingdom",
  "uptime",
];

export function isLikelyBot(userAgent: string | null): boolean {
  if (!userAgent) return true;
  const ua = userAgent.toLowerCase();
  return BOT_PATTERNS.some((pattern) => ua.includes(pattern));
}

/** Visits kept per hour from people who are not signed in: in all, and per IP. */
export const ANONYMOUS_VISITS_PER_HOUR = 500;
export const ANONYMOUS_VISITS_PER_IP_PER_HOUR = 60;
/** Alerts per hour for people who are not signed in: in all, and per IP. */
export const ANONYMOUS_ALERTS_PER_HOUR = 10;
export const ANONYMOUS_ALERTS_PER_IP_PER_HOUR = 3;

export interface AnonymousTraffic {
  visits: number;
  visitsFromIp: number;
  alerts: number;
  alertsFromIp: number;
}

/**
 * The per-visitor throttle trusts a cookie the client can drop, so these limits
 * are what stop a script from filling the table or the author's inbox.
 */
export function limitAnonymousTraffic(traffic: AnonymousTraffic): {
  record: boolean;
  alert: boolean;
} {
  return {
    record:
      traffic.visits < ANONYMOUS_VISITS_PER_HOUR &&
      traffic.visitsFromIp < ANONYMOUS_VISITS_PER_IP_PER_HOUR,
    alert:
      traffic.alerts < ANONYMOUS_ALERTS_PER_HOUR &&
      traffic.alertsFromIp < ANONYMOUS_ALERTS_PER_IP_PER_HOUR,
  };
}

export type AlertSkipReason =
  | "disabled"
  | "author"
  | "bot"
  | "throttled"
  | null;

export interface AlertDecisionInput {
  enabled: boolean;
  isAuthor: boolean;
  userAgent: string | null;
  /** Unix seconds of the last visit from this visitor that triggered an alert. */
  lastAlertedAt: number | null;
  now: number;
  windowMinutes: number;
}

export interface AlertDecision {
  alert: boolean;
  reason: AlertSkipReason;
}

export function decideAlert(input: AlertDecisionInput): AlertDecision {
  if (!input.enabled) return { alert: false, reason: "disabled" };
  if (input.isAuthor) return { alert: false, reason: "author" };
  if (isLikelyBot(input.userAgent)) return { alert: false, reason: "bot" };
  if (
    input.lastAlertedAt !== null &&
    input.now - input.lastAlertedAt < input.windowMinutes * 60
  ) {
    return { alert: false, reason: "throttled" };
  }
  return { alert: true, reason: null };
}

/**
 * True only for the production deployment. Vercel sets NODE_ENV=production on
 * preview builds as well, so NODE_ENV alone would make every preview deploy
 * write visits into the live table and send an alert.
 */
export function isProductionDeployment(env: {
  vercelEnv?: string;
  nodeEnv?: string;
}): boolean {
  if (env.vercelEnv) return env.vercelEnv === "production";
  return env.nodeEnv === "production";
}
