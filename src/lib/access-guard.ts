/**
 * The gate in front of every path that reveals, hands out or changes a password.
 * Blocks (person, IP, country, device), the IP / country rules that already apply at
 * sign-in, and optionally "approved devices only".
 */
import { createHash } from "crypto"
import { TRPCError } from "@trpc/server"
import prisma from "./prisma"
import { createAuditLog } from "./audit-log"
import { getSetting } from "./settings-cache"
import { getRequestContext, type RequestContext } from "./request-context"
import { checkGeographicRestriction, createGeoResolver, ipMatchesCidr, isIpWhitelisted } from "./ip-whitelist"

export const APPROVED_DEVICES_SETTING = "security.access.approved_devices_only"

export interface AccessSubject {
  userId: string
  companyId: string | null
}

/** Older clients send no device id. They get a stable stand-in that can never be trusted. */
export function effectiveDeviceId(request: RequestContext, userId: string): string {
  if (request.deviceId) return request.deviceId
  const hash = createHash("sha256").update(`${userId}|${request.source}|${request.userAgent}`).digest("hex")
  return `legacy-${hash.slice(0, 32)}`
}

const TOUCH_MS = 60_000

/** Create or refresh the row for the device making this request. */
async function touchDevice(subject: AccessSubject & { companyId: string }, request: RequestContext) {
  const deviceId = effectiveDeviceId(request, subject.userId)
  const key = { companyId: subject.companyId, userId: subject.userId, deviceId }
  const existing = await prisma.knownDevice.findUnique({ where: { companyId_userId_deviceId: key } })
  if (existing && Date.now() - existing.lastSeenAt.getTime() < TOUCH_MS && existing.lastIp === request.ipAddress) {
    return existing
  }

  const geo = request.country || !request.ipAddress ? null : await createGeoResolver(request.ipAddress)().catch(() => null)
  const seen = {
    name: request.deviceName ?? "Unknown device",
    source: request.source ?? "web",
    lastIp: request.ipAddress,
    lastCountry: request.country ?? geo?.countryCode ?? null,
    lastCity: request.city ?? geo?.city ?? null,
    lastSeenAt: new Date(),
  }
  return prisma.knownDevice.upsert({
    where: { companyId_userId_deviceId: key },
    create: { ...key, ...seen },
    update: seen,
  })
}

async function findDenial(subject: AccessSubject & { companyId: string }, request: RequestContext) {
  const { userId, companyId } = subject
  const [device, blocks, approvedOnly] = await Promise.all([
    touchDevice(subject, request),
    prisma.accessBlock.findMany({ where: { companyId }, select: { type: true, value: true } }),
    getSetting(APPROVED_DEVICES_SETTING, companyId),
  ])

  if (blocks.some((b) => b.type === "USER" && b.value === userId)) return "Your password access is blocked"
  if (device.status === "BLOCKED") return "This device is blocked"

  const ip = request.ipAddress
  if (ip) {
    if (blocks.some((b) => b.type === "IP" && ipMatchesCidr(ip, b.value))) return "This network is blocked"
    const resolveGeo = createGeoResolver(ip)
    const countries = blocks.filter((b) => b.type === "COUNTRY").map((b) => b.value)
    if (countries.length > 0) {
      const code = request.country ?? (await resolveGeo())?.countryCode
      if (code && countries.includes(code)) return "Access from this country is blocked"
    }
    const [allowed, geo] = await Promise.all([
      isIpWhitelisted(ip, userId, companyId),
      checkGeographicRestriction(ip, userId, companyId, resolveGeo),
    ])
    if (!allowed.allowed) return allowed.reason ?? "This network is not allowed"
    if (!geo.allowed) return geo.reason ?? "This location is not allowed"
  }

  if (approvedOnly === true) {
    // A client without a device id can't be told apart from a copy of it
    if (!request.deviceId) return "Update PassBangla on this device to use passwords"
    if (device.status !== "APPROVED") return "This device needs admin approval"
  }
  return null
}

/**
 * Throws when the caller may not use passwords from here. Uses PRECONDITION_FAILED
 * rather than 401/403, so no client mistakes it for an ended session.
 */
export async function assertPasswordAccess(subject: AccessSubject, operation: string): Promise<void> {
  const { companyId, userId } = subject
  if (!companyId) return
  const request = await getRequestContext()
  const reason = await findDenial({ userId, companyId }, request)
  if (!reason) return

  await createAuditLog(
    {
      action: "ACCESS_BLOCKED",
      resource: "Password",
      userId,
      companyId,
      status: "BLOCKED",
      details: { reason, operation },
    },
    { sync: true }
  )
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: reason })
}

/** Blocks that apply to someone with no account, opening a temporary share link. */
export async function assertShareLinkAccess(companyId: string | null, passwordId: string): Promise<void> {
  if (!companyId) return
  const request = await getRequestContext()
  const ip = request.ipAddress
  if (!ip) return
  const blocks = await prisma.accessBlock.findMany({ where: { companyId, type: { in: ["IP", "COUNTRY"] } } })
  let blocked = blocks.some((b) => b.type === "IP" && ipMatchesCidr(ip, b.value))
  if (!blocked && blocks.some((b) => b.type === "COUNTRY")) {
    const code = request.country ?? (await createGeoResolver(ip)())?.countryCode
    blocked = blocks.some((b) => b.type === "COUNTRY" && b.value === code)
  }
  if (!blocked) return

  await createAuditLog(
    {
      action: "ACCESS_BLOCKED",
      resource: "Password",
      resourceId: passwordId,
      companyId,
      status: "BLOCKED",
      details: { reason: "Blocked network or country", operation: "share link" },
    },
    { sync: true }
  )
  throw new TRPCError({ code: "FORBIDDEN", message: "Access from here is blocked" })
}

const recent = new Map<string, number>()

/** True the first time a key is seen within `windowMs`; keeps polling from flooding the log. */
export function firstInWindow(key: string, windowMs: number): boolean {
  const now = Date.now()
  if ((recent.get(key) ?? 0) > now) return false
  if (recent.size > 5000) recent.clear()
  recent.set(key, now + windowMs)
  return true
}
