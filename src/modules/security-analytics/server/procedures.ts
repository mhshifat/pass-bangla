import { TRPCError } from "@trpc/server"
import { z } from "zod"
import prisma from "@/lib/prisma"
import { Prisma } from "@/app/generated"
import { createTRPCRouter, protectedProcedure } from "@/trpc/init"
import { createAuditLog } from "@/lib/audit-log"
import { shortDeviceName } from "@/lib/device-parser"
import { getSetting, writeSettings } from "@/lib/settings-cache"
import { getRequestContext } from "@/lib/request-context"
import { APPROVED_DEVICES_SETTING, assertPasswordAccess, effectiveDeviceId } from "@/lib/access-guard"
import { createGeoResolver, ipMatchesCidr, isValidIpAddress } from "@/lib/ip-whitelist"

export const CATEGORIES = ["copied", "viewed", "changed", "shared", "exported", "signin", "blocked"] as const
export type Category = (typeof CATEGORIES)[number]

/** One place that says what kind of activity an audit action is. */
const CATEGORY_SQL = Prisma.sql`CASE
  WHEN l."status" = 'BLOCKED' THEN 'blocked'
  WHEN l."action" IN ('PASSWORD_COPIED', 'PASSWORD_AUTOFILLED') OR l."action" LIKE 'copy%' THEN 'copied'
  WHEN l."action" IN ('PASSWORD_VIEWED', 'TOTP_VIEWED', 'PASSWORD_SHARE_ACCESSED') THEN 'viewed'
  WHEN l."action" LIKE 'get%' OR l."action" LIKE 'find%' OR l."action" LIKE 'preview%' THEN 'other'
  WHEN l."action" ILIKE '%export%' OR l."action" IN ('REPORT_DOWNLOADED', 'PASSWORD_SENT') THEN 'exported'
  WHEN l."action" ILIKE '%share%' THEN 'shared'
  WHEN l."action" LIKE 'LOGIN%' OR l."action" = 'SECURITY_ALERT_SENT' THEN 'signin'
  WHEN l."action" ILIKE ANY (ARRAY['%creat%','%updat%','%delet%','%import%','%restore%','%rotat%','%add%','%remov%','%chang%','%reset%','%merge%','%revok%','%trust%','%disabl%','%setup%','%set%','%resolv%','%regist%','%assign%','%approv%','%block%']) THEN 'changed'
  ELSE 'other'
END`

const RANGES = { "7d": 7, "30d": 30, "90d": 90, "12m": 12 } as const

const filterInput = z.object({
  range: z.enum(["7d", "30d", "90d", "12m"]).default("30d"),
  group: z.enum(["day", "month"]).default("day"),
  timeZone: z.string().max(64).default("UTC"),
  userId: z.string().max(64).optional(),
  source: z.enum(["web", "extension", "mobile"]).optional(),
})

function safeTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone })
    return timeZone
  } catch {
    return "UTC"
  }
}

/** First instant of the period, as the naive UTC timestamp AuditLog stores. */
function sinceSql(range: keyof typeof RANGES, timeZone: string) {
  const unit = range === "12m" ? "month" : "day"
  const back = `${RANGES[range] - 1} ${unit}s`
  return Prisma.sql`((date_trunc(${unit}, now() AT TIME ZONE ${timeZone}) - ${back}::interval) AT TIME ZONE ${timeZone}) AT TIME ZONE 'UTC'`
}

function scope(companyId: string | null, input: z.infer<typeof filterInput>) {
  const tz = safeTimeZone(input.timeZone)
  const user = input.userId ? Prisma.sql`AND l."userId" = ${input.userId}` : Prisma.empty
  const source = input.source ? Prisma.sql`AND l."source" = ${input.source}` : Prisma.empty
  return Prisma.sql`l."companyId" IS NOT DISTINCT FROM ${companyId} AND l."createdAt" >= ${sinceSql(input.range, tz)} ${user} ${source}`
}

type Counts = Record<Category, number>
const emptyCounts = (): Counts =>
  Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Counts

async function userNames(ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))]
  const users = wanted.length
    ? await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, email: true } })
    : []
  return new Map(users.map((u) => [u.id, u]))
}

const activityInput = filterInput.extend({
  category: z.enum(CATEGORIES).optional(),
  resourceId: z.string().max(64).optional(),
  country: z.string().max(2).optional(),
  ip: z.string().max(64).optional(),
})

type ActivityRow = {
  id: string
  userId: string | null
  action: string
  category: string
  resource: string
  resourceId: string | null
  details: unknown
  status: string
  ipAddress: string | null
  userAgent: string | null
  country: string | null
  city: string | null
  source: string | null
  deviceId: string | null
  createdAt: Date
}

async function loadActivity(companyId: string | null, input: z.infer<typeof activityInput>, limit: number, offset: number) {
  const where = Prisma.sql`${scope(companyId, input)}
    ${input.resourceId ? Prisma.sql`AND l."resourceId" = ${input.resourceId}` : Prisma.empty}
    ${input.country ? Prisma.sql`AND l."country" = ${input.country}` : Prisma.empty}
    ${input.ip ? Prisma.sql`AND l."ipAddress" = ${input.ip}` : Prisma.empty}`
  const category = input.category ? Prisma.sql`WHERE category = ${input.category}` : Prisma.sql`WHERE category <> 'other'`
  const base = Prisma.sql`SELECT l.*, ${CATEGORY_SQL} AS category FROM "AuditLog" l WHERE ${where}`

  const [rows, [{ total }]] = await Promise.all([
    prisma.$queryRaw<ActivityRow[]>`SELECT * FROM (${base}) a ${category} ORDER BY "createdAt" DESC LIMIT ${limit} OFFSET ${offset}`,
    prisma.$queryRaw<[{ total: number }]>`SELECT count(*)::int AS total FROM (${base}) a ${category}`,
  ])

  const passwordIds = rows.filter((r) => r.resource.toLowerCase() === "password" && r.resourceId).map((r) => r.resourceId!)
  const [users, passwords, devices] = await Promise.all([
    userNames(rows.flatMap((r) => [r.userId, r.resource === "User" ? r.resourceId : null])),
    prisma.password.findMany({ where: { id: { in: passwordIds }, companyId }, select: { id: true, name: true } }),
    companyId
      ? prisma.knownDevice.findMany({
          where: { companyId, deviceId: { in: rows.map((r) => r.deviceId).filter((d): d is string => !!d) } },
          select: { deviceId: true, name: true },
        })
      : [],
  ])
  const itemNames = new Map(passwords.map((p) => [p.id, p.name]))
  const deviceNames = new Map(devices.map((d) => [d.deviceId, d.name]))

  return {
    total,
    rows: rows.map((r) => {
      const details = (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, unknown>
      const text = (key: string) => (typeof details[key] === "string" ? (details[key] as string) : null)
      const count = typeof details.count === "number" ? details.count : typeof details.total === "number" ? details.total : null
      return {
        id: r.id,
        at: r.createdAt,
        action: r.action,
        category: r.category as Category,
        userId: r.userId,
        userName: (r.userId && users.get(r.userId)?.name) || null,
        userEmail: (r.userId && users.get(r.userId)?.email) || null,
        resource: r.resource,
        resourceId: r.resourceId,
        item:
          (r.resourceId && (itemNames.get(r.resourceId) || (r.resource === "User" && r.resourceId !== r.userId && users.get(r.resourceId)?.name))) ||
          text("passwordName") ||
          text("name") ||
          (r.action.startsWith("ACCESS_BLOCK_") && text("type") !== "USER" ? text("value") : null),
        field: text("field"),
        format: text("format"),
        reason: text("reason"),
        count,
        ip: r.ipAddress,
        country: r.country,
        city: r.city,
        source: r.source,
        device: (r.deviceId && deviceNames.get(r.deviceId)) || (r.userAgent && r.source ? shortDeviceName(r.userAgent, r.source) : null),
      }
    }),
  }
}

function csvCell(value: unknown): string {
  let text = value == null ? "" : String(value)
  // Stop spreadsheet formulas coming from names or user agents
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

function requireCompany(companyId: string | null): string {
  if (!companyId) throw new TRPCError({ code: "BAD_REQUEST", message: "No company for this account" })
  return companyId
}

export const securityAnalyticsRouter = createTRPCRouter({
  overview: protectedProcedure("audit.view")
    .input(filterInput)
    .query(async ({ input, ctx }) => {
      const timeZone = safeTimeZone(input.timeZone)
      const unit = input.range === "12m" ? "month" : input.group
      const step = `1 ${unit}`
      const where = scope(ctx.companyId, input)
      const since = sinceSql(input.range, timeZone)
      const local = Prisma.sql`(l."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}`

      const [buckets, rows, [reach], exportsList, heavy, failed, newCountries, clients] = await Promise.all([
        prisma.$queryRaw<{ bucket: string }[]>`
          SELECT to_char(d, 'YYYY-MM-DD') AS bucket FROM generate_series(
            date_trunc(${unit}, (${since} AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}),
            date_trunc(${unit}, now() AT TIME ZONE ${timeZone}),
            ${step}::interval) d`,
        prisma.$queryRaw<{ bucket: string; category: string; n: number }[]>`
          SELECT to_char(date_trunc(${unit}, ${local}), 'YYYY-MM-DD') AS bucket, ${CATEGORY_SQL} AS category, count(*)::int AS n
          FROM "AuditLog" l WHERE ${where} GROUP BY 1, 2`,
        prisma.$queryRaw<{ people: number; countries: number }[]>`
          SELECT count(DISTINCT l."userId")::int AS people, count(DISTINCT l."country")::int AS countries
          FROM "AuditLog" l WHERE ${where}`,
        prisma.$queryRaw<{ userId: string | null; action: string; createdAt: Date; details: unknown }[]>`
          SELECT l."userId", l."action", l."createdAt", l."details" FROM "AuditLog" l
          WHERE ${where} AND ${CATEGORY_SQL} = 'exported' ORDER BY l."createdAt" DESC LIMIT 5`,
        // Anyone taking an unusual number of secrets in one day
        prisma.$queryRaw<{ userId: string; day: string; n: number }[]>`
          SELECT l."userId", to_char(date_trunc('day', ${local}), 'YYYY-MM-DD') AS day, count(*)::int AS n
          FROM "AuditLog" l WHERE ${where} AND l."userId" IS NOT NULL AND ${CATEGORY_SQL} IN ('copied', 'viewed')
          GROUP BY 1, 2 HAVING count(*) >= 50 ORDER BY 2 DESC LIMIT 5`,
        // Someone guessing at a password
        prisma.$queryRaw<{ userId: string; day: string; n: number }[]>`
          SELECT l."userId", to_char(date_trunc('day', ${local}), 'YYYY-MM-DD') AS day, count(*)::int AS n
          FROM "AuditLog" l WHERE ${where} AND l."userId" IS NOT NULL AND l."action" = 'LOGIN_FAILED'
          GROUP BY 1, 2 HAVING count(*) >= 3 ORDER BY 2 DESC LIMIT 5`,
        // A country this person had never been seen in before the last 7 days
        prisma.$queryRaw<{ userId: string; country: string; first: Date }[]>`
          SELECT l."userId", l."country", min(l."createdAt") AS first FROM "AuditLog" l
          WHERE l."companyId" IS NOT DISTINCT FROM ${ctx.companyId} AND l."userId" IS NOT NULL AND l."country" IS NOT NULL
            ${input.userId ? Prisma.sql`AND l."userId" = ${input.userId}` : Prisma.empty}
          GROUP BY 1, 2
          HAVING min(l."createdAt") >= (now() AT TIME ZONE 'UTC') - interval '7 days'
            AND EXISTS (SELECT 1 FROM "AuditLog" o WHERE o."userId" = l."userId" AND o."country" IS NOT NULL AND o."country" <> l."country" AND o."createdAt" < min(l."createdAt"))
          ORDER BY 3 DESC LIMIT 5`,
        prisma.$queryRaw<{ source: string; category: string; n: number }[]>`
          SELECT l."source", ${CATEGORY_SQL} AS category, count(*)::int AS n FROM "AuditLog" l
          WHERE ${scope(ctx.companyId, { ...input, source: undefined })} AND l."source" IS NOT NULL GROUP BY 1, 2`,
      ])

      const series = new Map(buckets.map((b) => [b.bucket, { bucket: b.bucket, ...emptyCounts() }]))
      const totals = emptyCounts()
      for (const row of rows) {
        if (!CATEGORIES.includes(row.category as Category)) continue
        const category = row.category as Category
        totals[category] += row.n
        const point = series.get(row.bucket)
        if (point) point[category] += row.n
      }

      const users = await userNames([...exportsList, ...heavy, ...failed, ...newCountries].map((r) => r.userId))
      const name = (id: string | null) => (id && users.get(id)?.name) || null

      return {
        unit,
        totals,
        people: reach?.people ?? 0,
        countries: reach?.countries ?? 0,
        series: [...series.values()],
        clients: (["web", "extension", "mobile"] as const).map((source) => {
          const counts = emptyCounts()
          for (const row of clients) {
            if (row.source === source && CATEGORIES.includes(row.category as Category)) counts[row.category as Category] = row.n
          }
          return { source, total: CATEGORIES.reduce((sum, c) => sum + counts[c], 0), ...counts }
        }),
        alerts: [
          ...newCountries.map((r) => ({
            kind: "country" as const,
            userId: r.userId,
            userName: name(r.userId),
            value: r.country,
            at: r.first.toISOString(),
          })),
          ...failed.map((r) => ({
            kind: "failed" as const,
            userId: r.userId,
            userName: name(r.userId),
            value: String(r.n),
            at: r.day,
          })),
          ...heavy.map((r) => ({
            kind: "volume" as const,
            userId: r.userId,
            userName: name(r.userId),
            value: String(r.n),
            at: r.day,
          })),
          ...exportsList.map((r) => ({
            kind: r.action === "PASSWORD_SENT" ? ("send" as const) : ("export" as const),
            userId: r.userId,
            userName: name(r.userId),
            value:
              r.action === "PASSWORD_SENT"
                ? ((r.details as { passwordName?: string } | null)?.passwordName ?? "")
                : String((r.details as { count?: number } | null)?.count ?? ""),
            at: r.createdAt.toISOString(),
          })),
        ],
      }
    }),

  activity: protectedProcedure("audit.view")
    .input(activityInput.extend({ page: z.number().int().min(1).default(1) }))
    .query(async ({ input, ctx }) => {
      const pageSize = 25
      const result = await loadActivity(ctx.companyId, input, pageSize, (input.page - 1) * pageSize)
      return { ...result, page: input.page, pages: Math.max(1, Math.ceil(result.total / pageSize)) }
    }),

  exportActivity: protectedProcedure("audit.view")
    .input(activityInput)
    .mutation(async ({ input, ctx }) => {
      const { rows } = await loadActivity(ctx.companyId, input, 10_000, 0)
      const header = ["Time (UTC)", "Person", "Email", "Type", "Action", "Item", "Field", "Count", "Country", "City", "IP", "Device", "Client", "Reason"]
      const lines = rows.map((r) =>
        [r.at.toISOString(), r.userName, r.userEmail, r.category, r.action, r.item, r.field, r.count, r.country, r.city, r.ip, r.device, r.source, r.reason]
          .map(csvCell)
          .join(",")
      )
      await createAuditLog({
        action: "AUDIT_LOG_EXPORTED",
        resource: "AuditLog",
        userId: ctx.userId,
        companyId: ctx.companyId,
        details: { count: rows.length, format: "csv" },
      })
      return { content: [header.map(csvCell).join(","), ...lines].join("\r\n"), count: rows.length }
    }),

  people: protectedProcedure("audit.view")
    .input(filterInput)
    .query(async ({ input, ctx }) => {
      const where = scope(ctx.companyId, input)
      const [counts, reach, blocks] = await Promise.all([
        prisma.$queryRaw<{ userId: string; category: string; n: number }[]>`
          SELECT l."userId", ${CATEGORY_SQL} AS category, count(*)::int AS n FROM "AuditLog" l
          WHERE ${where} AND l."userId" IS NOT NULL GROUP BY 1, 2`,
        prisma.$queryRaw<{ userId: string; countries: string[] | null; devices: number; last: Date }[]>`
          SELECT l."userId", array_agg(DISTINCT l."country") FILTER (WHERE l."country" IS NOT NULL) AS countries,
            count(DISTINCT l."deviceId")::int AS devices, max(l."createdAt") AS last
          FROM "AuditLog" l WHERE ${where} AND l."userId" IS NOT NULL GROUP BY 1`,
        ctx.companyId
          ? prisma.accessBlock.findMany({ where: { companyId: ctx.companyId, type: "USER" } })
          : [],
      ])
      const users = await userNames(reach.map((r) => r.userId))
      const blocked = new Map(blocks.map((b) => [b.value, b.id]))

      return reach
        .map((r) => {
          const totals = emptyCounts()
          for (const c of counts) {
            if (c.userId === r.userId && CATEGORIES.includes(c.category as Category)) totals[c.category as Category] = c.n
          }
          return {
            userId: r.userId,
            name: users.get(r.userId)?.name ?? null,
            email: users.get(r.userId)?.email ?? null,
            countries: r.countries ?? [],
            devices: r.devices,
            last: r.last,
            blockId: blocked.get(r.userId) ?? null,
            ...totals,
          }
        })
        .sort((a, b) => b.last.getTime() - a.last.getTime())
    }),

  items: protectedProcedure("audit.view")
    .input(filterInput)
    .query(async ({ input, ctx }) => {
      const rows = await prisma.$queryRaw<
        { id: string; name: string; copied: number; viewed: number; changed: number; shared: number; people: number; last: Date }[]
      >`
        SELECT p."id", p."name",
          count(*) FILTER (WHERE category = 'copied')::int AS copied,
          count(*) FILTER (WHERE category = 'viewed')::int AS viewed,
          count(*) FILTER (WHERE category = 'changed')::int AS changed,
          count(*) FILTER (WHERE category = 'shared')::int AS shared,
          count(DISTINCT a."userId")::int AS people, max(a."createdAt") AS last
        FROM (SELECT l."resourceId", l."userId", l."createdAt", ${CATEGORY_SQL} AS category FROM "AuditLog" l
              WHERE ${scope(ctx.companyId, input)} AND lower(l."resource") = 'password') a
        JOIN "Password" p ON p."id" = a."resourceId" AND p."companyId" IS NOT DISTINCT FROM ${ctx.companyId}
        GROUP BY p."id", p."name" ORDER BY count(*) FILTER (WHERE category IN ('copied', 'viewed')) DESC, last DESC LIMIT 100`
      return rows
    }),

  locations: protectedProcedure("audit.view")
    .input(filterInput)
    .query(async ({ input, ctx }) => {
      return prisma.$queryRaw<
        { country: string | null; city: string | null; ip: string; events: number; people: number; blocked: number; last: Date }[]
      >`
        SELECT l."country", l."city", l."ipAddress" AS ip, count(*)::int AS events,
          count(DISTINCT l."userId")::int AS people, count(*) FILTER (WHERE l."status" = 'BLOCKED')::int AS blocked,
          max(l."createdAt") AS last
        FROM "AuditLog" l WHERE ${scope(ctx.companyId, input)} AND l."ipAddress" IS NOT NULL
        GROUP BY 1, 2, 3 ORDER BY events DESC LIMIT 200`
    }),

  devices: protectedProcedure("audit.view")
    .input(z.object({ userId: z.string().max(64).optional() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.companyId) return []
      const devices = await prisma.knownDevice.findMany({
        where: { companyId: ctx.companyId, userId: input.userId },
        orderBy: { lastSeenAt: "desc" },
        take: 300,
      })
      const users = await userNames(devices.map((d) => d.userId))
      const mine = effectiveDeviceId(await getRequestContext(), ctx.userId)
      return devices.map((d) => ({
        ...d,
        userName: users.get(d.userId)?.name ?? null,
        userEmail: users.get(d.userId)?.email ?? null,
        current: d.userId === ctx.userId && d.deviceId === mine,
        // Without an id of its own a device can never pass "approved devices only"
        outdated: d.deviceId.startsWith("legacy-"),
      }))
    }),

  access: protectedProcedure("audit.view").query(async ({ ctx }) => {
    const companyId = ctx.companyId
    const [approvedOnly, blocks, waiting] = await Promise.all([
      companyId ? getSetting(APPROVED_DEVICES_SETTING, companyId) : false,
      companyId ? prisma.accessBlock.findMany({ where: { companyId }, orderBy: { createdAt: "desc" } }) : [],
      companyId ? prisma.knownDevice.count({ where: { companyId, status: "PENDING", NOT: { deviceId: { startsWith: "legacy-" } } } }) : 0,
    ])
    const users = await userNames(blocks.flatMap((b) => [b.createdBy, b.type === "USER" ? b.value : null]))
    return {
      approvedOnly: approvedOnly === true,
      waiting,
      canEdit: ctx.permissions.includes("settings.edit") && !!companyId,
      myUserId: ctx.userId,
      blocks: blocks.map((b) => ({
        id: b.id,
        type: b.type,
        value: b.value,
        label: b.type === "USER" ? (users.get(b.value)?.name ?? b.value) : b.value,
        by: (b.createdBy && users.get(b.createdBy)?.name) || null,
        createdAt: b.createdAt,
      })),
    }
  }),

  setApprovedOnly: protectedProcedure("settings.edit")
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const companyId = requireCompany(ctx.companyId)
      if (input.enabled) {
        const request = await getRequestContext()
        if (!request.deviceId) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Reload the page, then try again" })
        }
        // Registers this browser, and stops an admin who is already blocked from changing the rule
        await assertPasswordAccess(ctx, "turn on approved devices")
        const review = { status: "APPROVED", reviewedBy: ctx.userId, reviewedAt: new Date() }
        await prisma.knownDevice.updateMany({
          where: {
            companyId,
            status: "PENDING",
            NOT: { deviceId: { startsWith: "legacy-" } },
            OR: [
              { lastSeenAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
              { userId: ctx.userId, deviceId: request.deviceId },
            ],
          },
          data: review,
        })
      }
      await writeSettings([{ key: APPROVED_DEVICES_SETTING, value: input.enabled }], companyId)
      await createAuditLog({
        action: "ACCESS_RULE_UPDATED",
        resource: "Settings",
        userId: ctx.userId,
        companyId,
        details: { approvedDevicesOnly: input.enabled },
      })
    }),

  setDeviceStatus: protectedProcedure("settings.edit")
    .input(z.object({ id: z.string().max(64), status: z.enum(["APPROVED", "BLOCKED", "PENDING"]) }))
    .mutation(async ({ input, ctx }) => {
      const companyId = requireCompany(ctx.companyId)
      const device = await prisma.knownDevice.findFirst({ where: { id: input.id, companyId } })
      if (!device) throw new TRPCError({ code: "NOT_FOUND", message: "Device not found" })
      const mine = effectiveDeviceId(await getRequestContext(), ctx.userId)
      if (input.status !== "APPROVED" && device.userId === ctx.userId && device.deviceId === mine) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This is the device you are using" })
      }
      await prisma.knownDevice.update({
        where: { id: device.id },
        data: { status: input.status, reviewedBy: ctx.userId, reviewedAt: new Date() },
      })
      await createAuditLog({
        action: input.status === "APPROVED" ? "DEVICE_APPROVED" : input.status === "BLOCKED" ? "DEVICE_BLOCKED" : "DEVICE_UNTRUSTED",
        resource: "User",
        resourceId: device.userId,
        userId: ctx.userId,
        companyId,
        details: { name: device.name },
      })
    }),

  addBlock: protectedProcedure("settings.edit")
    .input(z.object({ type: z.enum(["USER", "IP", "COUNTRY"]), value: z.string().trim().min(1).max(64) }))
    .mutation(async ({ input, ctx }) => {
      const companyId = requireCompany(ctx.companyId)
      const request = await getRequestContext()
      const refuse = (message: string) => {
        throw new TRPCError({ code: "BAD_REQUEST", message })
      }
      let value = input.value

      if (input.type === "USER") {
        if (value === ctx.userId) refuse("You can't block yourself")
        const user = await prisma.user.findFirst({ where: { id: value, companyId }, select: { role: true } })
        if (!user) refuse("Person not found")
        if (user!.role === "SUPER_ADMIN" && ctx.userRole !== "SUPER_ADMIN") refuse("Only a super admin can block a super admin")
      } else if (input.type === "IP") {
        const ipv6 = /^[0-9a-f:]+$/i.test(value) && value.includes(":")
        if (!ipv6 && !isValidIpAddress(value)) refuse("Enter an IP address or range")
        if (value.endsWith("/0")) refuse("That range blocks everyone")
        if (request.ipAddress && ipMatchesCidr(request.ipAddress, value)) refuse("This is your own network")
      } else {
        value = value.toUpperCase()
        if (!/^[A-Z]{2}$/.test(value)) refuse("Use a two-letter country code")
        const mine =
          request.country ?? (request.ipAddress ? (await createGeoResolver(request.ipAddress)())?.countryCode : null)
        if (mine === value) refuse("This is your own country")
      }

      await prisma.accessBlock.upsert({
        where: { companyId_type_value: { companyId, type: input.type, value } },
        create: { companyId, type: input.type, value, createdBy: ctx.userId },
        update: {},
      })
      await createAuditLog({
        action: "ACCESS_BLOCK_ADDED",
        resource: input.type === "USER" ? "User" : "Settings",
        resourceId: input.type === "USER" ? value : null,
        userId: ctx.userId,
        companyId,
        details: { type: input.type, value },
      })
    }),

  removeBlock: protectedProcedure("settings.edit")
    .input(z.object({ id: z.string().max(64) }))
    .mutation(async ({ input, ctx }) => {
      const companyId = requireCompany(ctx.companyId)
      const block = await prisma.accessBlock.findFirst({ where: { id: input.id, companyId } })
      if (!block) return
      if (block.type === "USER" && block.value === ctx.userId) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Another admin has to unblock you" })
      }
      await prisma.accessBlock.delete({ where: { id: block.id } })
      await createAuditLog({
        action: "ACCESS_BLOCK_REMOVED",
        resource: "Settings",
        userId: ctx.userId,
        companyId,
        details: { type: block.type, value: block.value },
      })
    }),
})
