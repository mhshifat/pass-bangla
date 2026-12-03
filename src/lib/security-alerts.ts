/**
 * Emails the account owner when something happens on their account that they
 * should know about. Driven by the audit log, so every sign-in path and client
 * is covered. Each warning sent is itself recorded (SECURITY_ALERT_SENT).
 */
import prisma from "./prisma"
import { sendEmail } from "./mailer"
import { APP_NAME, emailButton, emailCallout, escapeHtml, renderEmailLayout } from "./email-template"
import { shortDeviceName } from "./device-parser"

export interface AlertEvent {
  id: string
  action: string
  userId: string
  companyId: string | null
  ipAddress: string | null
  userAgent: string | null
  country: string | null
  city: string | null
  source: string | null
  deviceId: string | null
}

type AlertKind = "new-signin" | "failed-signins" | "blocked" | "export"

const SIGN_INS = ["LOGIN_SUCCESS", "LOGIN_OAUTH", "LOGIN_PASSKEY"]
const BLOCKED = ["ACCESS_BLOCKED", "LOGIN_BLOCKED_IP", "LOGIN_BLOCKED_GEO"]
export const ALERT_ACTION = "SECURITY_ALERT_SENT"

// The CAPTCHA stops further guesses from being checked after this many
const FAILED_LIMIT = 3
const FAILED_WINDOW_MS = 15 * 60_000
const HOUR = 3_600_000
/** The same kind of warning is not repeated within this long (new sign-ins are always new). */
const QUIET: Record<AlertKind, number> = {
  "new-signin": 0,
  "failed-signins": 6 * HOUR,
  blocked: 24 * HOUR,
  export: HOUR,
}

export function isAlertCandidate(action: string): boolean {
  return SIGN_INS.includes(action) || BLOCKED.includes(action) || action === "LOGIN_FAILED" || action === "PASSWORD_EXPORTED"
}

/** A sign-in from a device or country this person has not signed in from before. */
async function unfamiliar(event: AlertEvent): Promise<string | null> {
  const earlier = {
    userId: event.userId,
    action: { in: SIGN_INS },
    id: { not: event.id },
    createdAt: { gte: new Date(Date.now() - 365 * 24 * HOUR) },
  }
  // The very first sign-in of an account has nothing to compare with
  if (!(await prisma.auditLog.findFirst({ where: earlier, select: { id: true } }))) return null

  const same = [
    ...(event.deviceId ? [{ deviceId: event.deviceId }] : []),
    // Rows written before device ids were recorded can only be matched by browser
    ...(event.userAgent ? [{ userAgent: event.userAgent, ...(event.deviceId ? { deviceId: null } : {}) }] : []),
  ]
  const [seenDevice, anyCountry, seenCountry] = await Promise.all([
    same.length ? prisma.auditLog.findFirst({ where: { ...earlier, OR: same }, select: { id: true } }) : true,
    event.country ? prisma.auditLog.findFirst({ where: { ...earlier, country: { not: null } }, select: { id: true } }) : null,
    event.country ? prisma.auditLog.findFirst({ where: { ...earlier, country: event.country }, select: { id: true } }) : null,
  ])
  if (anyCountry && !seenCountry) return "from a new country"
  if (!seenDevice) return "on a new device"
  return null
}

async function classify(event: AlertEvent): Promise<{ kind: AlertKind; subject: string; summary: string } | null> {
  if (SIGN_INS.includes(event.action)) {
    const how = await unfamiliar(event)
    return how ? { kind: "new-signin", subject: "New sign-in to your account", summary: `Someone signed in to your account ${how}.` } : null
  }
  if (event.action === "LOGIN_FAILED") {
    const failed = await prisma.auditLog.count({
      where: { userId: event.userId, action: "LOGIN_FAILED", createdAt: { gte: new Date(Date.now() - FAILED_WINDOW_MS) } },
    })
    if (failed < FAILED_LIMIT) return null
    return {
      kind: "failed-signins",
      subject: "Failed sign-ins on your account",
      summary: `${failed} wrong password attempts were made on your account in 15 minutes.`,
    }
  }
  if (BLOCKED.includes(event.action)) {
    return {
      kind: "blocked",
      subject: "Blocked attempt on your account",
      summary: "An attempt to use your account was blocked by your workspace's security rules.",
    }
  }
  if (event.action === "PASSWORD_EXPORTED") {
    return { kind: "export", subject: "Your passwords were exported", summary: "A file of your passwords was exported." }
  }
  return null
}

const sending = new Set<string>()

/** Never throws: a warning that cannot be sent must not affect the action it is about. */
export async function notifyAccountOwner(event: AlertEvent): Promise<void> {
  let lock: string | null = null
  try {
    const alert = await classify(event)
    if (!alert) return

    // Parallel attempts must produce one email, not one each
    const key = `${event.userId}:${alert.kind}`
    if (sending.has(key)) return
    sending.add(key)
    lock = key

    if (QUIET[alert.kind]) {
      const recent = await prisma.auditLog.findFirst({
        where: {
          userId: event.userId,
          action: ALERT_ACTION,
          resource: alert.kind,
          createdAt: { gte: new Date(Date.now() - QUIET[alert.kind]) },
        },
        select: { id: true },
      })
      if (recent) return
    }

    const user = await prisma.user.findUnique({ where: { id: event.userId }, select: { email: true, name: true } })
    if (!user?.email) return

    const facts = [
      ["When", `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`],
      ["Where", [event.city, countryName(event.country)].filter(Boolean).join(", ") || "Unknown"],
      ["IP address", event.ipAddress ?? "Unknown"],
      ["Device", shortDeviceName(event.userAgent, (event.source ?? "web") as "web" | "extension" | "mobile") ?? "Unknown"],
    ] as const
    const advice = "If this wasn't you, change your PassBangla password now and tell your administrator."
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"

    const result = await sendEmail({
      to: user.email,
      companyId: event.companyId,
      subject: `${APP_NAME}: ${alert.subject}`,
      text: [alert.summary, "", ...facts.map(([k, v]) => `${k}: ${v}`), "", advice, `${appUrl}/admin/account/profile`].join("\n"),
      html: renderEmailLayout({
        title: alert.subject,
        preview: alert.summary,
        bodyHtml: `
          <p style="margin: 0 0 16px;">${escapeHtml(alert.summary)}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" style="font-size: 14px; line-height: 1.8;">
            ${facts.map(([k, v]) => `<tr><td style="padding-right: 16px; color: #737373;">${k}</td><td>${escapeHtml(v)}</td></tr>`).join("")}
          </table>
          ${emailCallout(escapeHtml(advice), "warning")}
          ${emailButton(`${appUrl}/admin/account/profile`, "Review your account")}`,
      }),
    })

    await prisma.auditLog.create({
      data: {
        userId: event.userId,
        companyId: event.companyId,
        action: ALERT_ACTION,
        resource: alert.kind,
        status: result.success ? "SUCCESS" : "FAILED",
        details: { name: alert.subject, ...(result.success ? {} : { reason: result.error ?? "Email not sent" }) },
        ipAddress: event.ipAddress,
        userAgent: event.userAgent,
        country: event.country,
        city: event.city,
        source: event.source,
        deviceId: event.deviceId,
      },
    })
  } catch (error) {
    console.error("[security-alerts] could not warn the account owner", error)
  } finally {
    if (lock) sending.delete(lock)
  }
}

function countryName(code: string | null): string | null {
  if (!code) return null
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code
  } catch {
    return code
  }
}
