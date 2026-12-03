"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  Download,
  Eye,
  Globe,
  type LucideIcon,
  LogIn,
  Monitor,
  Pencil,
  Puzzle,
  Share2,
  Smartphone,
  Upload,
  X,
} from "lucide-react"
import { trpc } from "@/trpc/client"
import { toast } from "sonner"
import { showErrorFromException } from "@/lib/error-toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"

type Range = "7d" | "30d" | "90d" | "12m"
type Source = "web" | "extension" | "mobile"
type Category = "copied" | "viewed" | "changed" | "shared" | "exported" | "signin" | "blocked"

const CATEGORY: Record<Category, { color: string; icon: LucideIcon }> = {
  copied: { color: "#3b82f6", icon: Copy },
  viewed: { color: "#8b5cf6", icon: Eye },
  changed: { color: "#d97706", icon: Pencil },
  shared: { color: "#0891b2", icon: Share2 },
  exported: { color: "#db2777", icon: Upload },
  signin: { color: "#64748b", icon: LogIn },
  blocked: { color: "#dc2626", icon: Ban },
}
const CATEGORY_KEYS = Object.keys(CATEGORY) as Category[]
const SOURCE_ICON: Record<Source, LucideIcon> = { web: Monitor, extension: Puzzle, mobile: Smartphone }

function useFormat() {
  const { i18n } = useTranslation()
  const locale = i18n.language?.startsWith("bn") ? "bn-BD" : "en-GB"
  return React.useMemo(() => {
    const regions = new Intl.DisplayNames([locale], { type: "region" })
    const time = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    return {
      number: (n: number) => n.toLocaleString(locale),
      time: (d: Date | string) => time.format(new Date(d)),
      country: (code: string | null) => {
        if (!code) return null
        try {
          return regions.of(code) ?? code
        } catch {
          return code
        }
      },
      bucket: (value: string, unit: string) =>
        new Intl.DateTimeFormat(locale, unit === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short" }).format(
          new Date(`${value}T00:00:00`)
        ),
    }
  }, [locale])
}

function useMutationFeedback() {
  const utils = trpc.useUtils()
  return {
    onSuccess: () => void utils.securityAnalytics.invalidate(),
    onError: (error: unknown) => showErrorFromException(error),
  }
}

function Empty({ loading }: { loading: boolean }) {
  const { t } = useTranslation()
  if (loading) return <Skeleton className="h-40 w-full" />
  return <p className="py-12 text-center text-sm text-muted-foreground">{t("securityAnalytics.empty")}</p>
}

function TableCard({ children }: { children: React.ReactNode }) {
  return (
    <Card className="py-0">
      <CardContent className="overflow-x-auto px-0">
        <Table className="[&_td]:px-3 [&_th]:px-3 md:[&_td]:px-4 md:[&_th]:px-4">{children}</Table>
      </CardContent>
    </Card>
  )
}

function TypeBadge({ category }: { category: Category }) {
  const { t } = useTranslation()
  const { color, icon: Icon } = CATEGORY[category]
  return (
    <Badge variant="outline" className="gap-1.5 whitespace-nowrap" style={{ borderColor: `${color}66` }}>
      <Icon className="h-3 w-3" style={{ color }} />
      {t(`securityAnalytics.type.${category}`)}
    </Badge>
  )
}

function Person({ name, email, onClick }: { name: string | null; email?: string | null; onClick?: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="min-w-0">
      {onClick ? (
        <button type="button" onClick={onClick} className="font-medium hover:underline">
          {name ?? t("securityAnalytics.visitor")}
        </button>
      ) : (
        <div className="font-medium">{name ?? t("securityAnalytics.visitor")}</div>
      )}
      {email && <div className="text-xs text-muted-foreground">{email}</div>}
    </div>
  )
}

export function SecurityAnalyticsContent() {
  const { t } = useTranslation()
  const format = useFormat()
  const [range, setRange] = React.useState<Range>("30d")
  const [group, setGroup] = React.useState<"day" | "month">("day")
  const [userId, setUserId] = React.useState<string>()
  const [userName, setUserName] = React.useState<string>()
  const [source, setSource] = React.useState<Source>()
  const [tab, setTab] = React.useState("activity")
  const [category, setCategory] = React.useState<Category>()
  const [item, setItem] = React.useState<{ id: string; name: string }>()
  const [place, setPlace] = React.useState<{ ip: string }>()
  const [page, setPage] = React.useState(1)
  const timeZone = React.useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, [])

  const filters = { range, group, timeZone, userId, source }
  const activityFilters = { ...filters, category, resourceId: item?.id, ip: place?.ip }
  React.useEffect(() => setPage(1), [range, userId, source, category, item, place])

  const overview = trpc.securityAnalytics.overview.useQuery(filters)
  const access = trpc.securityAnalytics.access.useQuery()
  const mutation = useMutationFeedback()
  const setApprovedOnly = trpc.securityAnalytics.setApprovedOnly.useMutation(mutation)
  const exportActivity = trpc.securityAnalytics.exportActivity.useMutation({
    onSuccess: (data) => {
      const url = URL.createObjectURL(new Blob(["﻿" + data.content], { type: "text/csv;charset=utf-8" }))
      const link = document.createElement("a")
      link.href = url
      link.download = `security-activity-${new Date().toISOString().slice(0, 10)}.csv`
      link.click()
      URL.revokeObjectURL(url)
    },
    onError: (error) => showErrorFromException(error),
  })

  const showPerson = (id: string, name: string | null) => {
    setUserId(id)
    setUserName(name ?? undefined)
    setTab("activity")
  }
  const data = overview.data
  const canEdit = access.data?.canEdit ?? false
  const chartConfig = Object.fromEntries(
    CATEGORY_KEYS.map((key) => [key, { label: t(`securityAnalytics.type.${key}`), color: CATEGORY[key].color }])
  )
  const chips = [
    userId && { label: userName ?? userId, clear: () => setUserId(undefined) },
    item && { label: item.name, clear: () => setItem(undefined) },
    place && { label: place.ip, clear: () => setPlace(undefined) },
    category && { label: t(`securityAnalytics.type.${category}`), clear: () => setCategory(undefined) },
  ].filter(Boolean) as { label: string; clear: () => void }[]

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <h1 className="text-3xl font-bold tracking-tight">{t("securityAnalytics.title")}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={source ?? "all"} onValueChange={(v) => setSource(v === "all" ? undefined : (v as Source))}>
            <SelectTrigger className="w-40" aria-label={t("securityAnalytics.client")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("securityAnalytics.allClients")}</SelectItem>
              {(["web", "extension", "mobile"] as const).map((s) => (
                <SelectItem key={s} value={s}>
                  {t(`securityAnalytics.source.${s}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={range} onValueChange={(v) => { setRange(v as Range); setGroup(v === "12m" ? "month" : "day") }}>
            <SelectTrigger className="w-36" aria-label={t("securityAnalytics.period")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["7d", "30d", "90d", "12m"] as const).map((r) => (
                <SelectItem key={r} value={r}>
                  {t(`securityAnalytics.range.${r}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="flex rounded-md border p-0.5">
            {(["day", "month"] as const).map((g) => (
              <Button
                key={g}
                size="sm"
                variant={(range === "12m" ? "month" : group) === g ? "secondary" : "ghost"}
                className="h-7"
                disabled={range === "12m" && g === "day"}
                aria-pressed={group === g}
                onClick={() => setGroup(g)}
              >
                {t(`securityAnalytics.group.${g}`)}
              </Button>
            ))}
          </div>
          <Button variant="outline" onClick={() => exportActivity.mutate(activityFilters)} disabled={exportActivity.isPending}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
        </div>
      </div>

      {access.data && (
        <Card className="py-3">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 px-4">
            <div className="flex items-center gap-3">
              <Switch
                id="approved-only"
                checked={access.data.approvedOnly}
                disabled={!canEdit || setApprovedOnly.isPending}
                onCheckedChange={(enabled) => setApprovedOnly.mutate({ enabled })}
              />
              <div>
                <Label htmlFor="approved-only">{t("securityAnalytics.approvedOnly")}</Label>
                <p className="text-xs text-muted-foreground">
                  {t(canEdit ? "securityAnalytics.approvedOnlyHint" : "securityAnalytics.readOnly")}
                </p>
              </div>
            </div>
            {access.data.approvedOnly && access.data.waiting > 0 && (
              <Button size="sm" onClick={() => setTab("devices")}>
                {t("securityAnalytics.waiting", { count: access.data.waiting })}
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        {CATEGORY_KEYS.map((key) => {
          const { icon: Icon, color } = CATEGORY[key]
          return (
            <button
              key={key}
              type="button"
              aria-pressed={category === key}
              onClick={() => { setCategory(category === key ? undefined : key); setTab("activity") }}
              className={cn(
                "rounded-xl border bg-card p-4 text-left max-sm:last:col-span-2 transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring",
                category === key && "border-primary ring-1 ring-primary"
              )}
            >
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Icon className="h-4 w-4 shrink-0" style={{ color }} />
                <span className="truncate">{t(`securityAnalytics.type.${key}`)}</span>
              </span>
              <span className="mt-2 block text-2xl font-bold tabular-nums">{data ? format.number(data.totals[key]) : "–"}</span>
            </button>
          )
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardContent className="relative min-h-80 flex-1">
            {data ? (
              <ChartContainer config={chartConfig} className="absolute inset-x-6 inset-y-0 aspect-auto">
                <BarChart data={data.series} margin={{ left: -16, right: 4 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="bucket" tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(v) => format.bucket(v, data.unit)} />
                  <YAxis tickLine={false} axisLine={false} allowDecimals={false} width={48} />
                  <ChartTooltip content={<ChartTooltipContent labelFormatter={(v) => format.bucket(String(v), data.unit)} />} />
                  <ChartLegend content={<ChartLegendContent className="flex-wrap" />} />
                  {CATEGORY_KEYS.map((key) => (
                    <Bar key={key} dataKey={key} stackId="a" fill={`var(--color-${key})`} maxBarSize={36} isAnimationActive={false} />
                  ))}
                </BarChart>
              </ChartContainer>
            ) : (
              <Skeleton className="h-80 w-full" />
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card className="py-4">
            <CardContent className="space-y-3 px-4">
              {(data?.clients ?? []).map((client) => {
                const Icon = SOURCE_ICON[client.source]
                const max = Math.max(1, ...(data?.clients ?? []).map((c) => c.total))
                return (
                  <button
                    key={client.source}
                    type="button"
                    aria-pressed={source === client.source}
                    onClick={() => setSource(source === client.source ? undefined : client.source)}
                    className="block w-full rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="flex items-center justify-between text-sm">
                      <span className={cn("flex items-center gap-2", source === client.source && "font-semibold")}>
                        <Icon className="h-4 w-4 text-muted-foreground" />
                        {t(`securityAnalytics.source.${client.source}`)}
                      </span>
                      <span className="tabular-nums">{format.number(client.total)}</span>
                    </span>
                    <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-muted">
                      <span className="block h-full rounded-full bg-primary" style={{ width: `${(client.total / max) * 100}%` }} />
                    </span>
                  </button>
                )
              })}
              {data && (
                <p className="border-t pt-3 text-xs text-muted-foreground">
                  {t("securityAnalytics.reach", { people: format.number(data.people), countries: format.number(data.countries) })}
                </p>
              )}
            </CardContent>
          </Card>

          {data && data.alerts.length > 0 && (
            <Card className="py-4">
              <CardContent className="max-h-44 space-y-3 overflow-y-auto px-4">
                {data.alerts.map((alert, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => alert.userId && showPerson(alert.userId, alert.userName)}
                    className="flex w-full items-start gap-2 rounded-md text-left text-sm hover:bg-muted/50"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span className="min-w-0 flex-1">
                      {t(`securityAnalytics.alert.${alert.kind}`, {
                        name: alert.userName ?? t("securityAnalytics.visitor"),
                        value: alert.kind === "country" ? format.country(alert.value) : alert.value,
                      })}
                      <span className="block text-xs text-muted-foreground">
                        {alert.kind === "volume" || alert.kind === "failed" ? format.bucket(alert.at, "day") : format.time(alert.at)}
                      </span>
                    </span>
                  </button>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="flex h-auto flex-wrap justify-start">
          {["activity", "people", "items", "locations", "devices", "blocks"].map((key) => (
            <TabsTrigger key={key} value={key}>
              {t(`securityAnalytics.tab.${key}`)}
            </TabsTrigger>
          ))}
        </TabsList>

        {chips.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {chips.map((chip) => (
              <Button key={chip.label} size="sm" variant="secondary" className="h-7 gap-1.5" onClick={chip.clear}>
                {chip.label}
                <X className="h-3 w-3" />
              </Button>
            ))}
          </div>
        )}

        <TabsContent value="activity">
          <Activity input={{ ...activityFilters, page }} onPage={setPage} onPerson={showPerson} />
        </TabsContent>
        <TabsContent value="people">
          <People filters={filters} canEdit={canEdit} myUserId={access.data?.myUserId} onPerson={showPerson} />
        </TabsContent>
        <TabsContent value="items">
          <Items filters={filters} onItem={(next) => { setItem(next); setCategory(undefined); setTab("activity") }} />
        </TabsContent>
        <TabsContent value="locations">
          <Locations filters={filters} canEdit={canEdit} onPlace={(ip) => { setPlace({ ip }); setTab("activity") }} />
        </TabsContent>
        <TabsContent value="devices">
          <Devices userId={userId} canEdit={canEdit} />
        </TabsContent>
        <TabsContent value="blocks">
          <Blocks blocks={access.data?.blocks} canEdit={canEdit} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

type Filters = { range: Range; group: "day" | "month"; timeZone: string; userId?: string; source?: Source }

function Place({ country, city, ip }: { country: string | null; city: string | null; ip: string | null }) {
  const { t } = useTranslation()
  const format = useFormat()
  const where = [city, format.country(country)].filter(Boolean).join(", ")
  return (
    <div className="whitespace-nowrap">
      <div>{where || t("securityAnalytics.unknownPlace")}</div>
      {ip && <div className="font-mono text-xs text-muted-foreground">{ip}</div>}
    </div>
  )
}

function Activity({
  input,
  onPage,
  onPerson,
}: {
  input: Filters & { category?: Category; resourceId?: string; ip?: string; page: number }
  onPage: (page: number) => void
  onPerson: (id: string, name: string | null) => void
}) {
  const { t } = useTranslation()
  const format = useFormat()
  const { data, isLoading } = trpc.securityAnalytics.activity.useQuery(input, { placeholderData: (previous) => previous })
  if (!data?.rows.length) return <Empty loading={isLoading} />

  return (
    <div className="space-y-3">
      <TableCard>
        <TableHeader>
          <TableRow>
            {["when", "who", "what", "item", "where", "device"].map((h) => (
              <TableHead key={h} className={cn(h !== "who" && h !== "what" && "hidden md:table-cell")}>
                {t(`securityAnalytics.col.${h}`)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.rows.map((row) => {
            const SourceIcon = SOURCE_ICON[row.source as Source] ?? Globe
            const action = t(`securityAnalytics.action.${row.action}`, {
              defaultValue: row.action.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()),
            })
            const extra = [
              row.field && t(`securityAnalytics.field.${row.field}`, { defaultValue: row.field }),
              row.count != null && t("securityAnalytics.itemCount", { count: row.count }),
              row.format?.toUpperCase(),
              row.reason,
            ]
              .filter(Boolean)
              .join(" · ")
            const item =
              row.action.startsWith("ACCESS_BLOCK_") && /^[A-Z]{2}$/.test(row.item ?? "") ? format.country(row.item) : row.item
            const device = row.device ?? (row.source ? t(`securityAnalytics.source.${row.source}`) : "—")
            return (
              <TableRow key={row.id}>
                <TableCell className="hidden whitespace-nowrap text-muted-foreground md:table-cell">{format.time(row.at)}</TableCell>
                <TableCell className="max-md:align-top max-md:whitespace-normal">
                  <Person name={row.userName} email={row.userEmail} onClick={row.userId ? () => onPerson(row.userId!, row.userName) : undefined} />
                  <div className="mt-1 text-xs text-muted-foreground md:hidden">
                    <div>{format.time(row.at)}</div>
                    <div>{[row.city, format.country(row.country)].filter(Boolean).join(", ") || row.ip}</div>
                    <div className="flex items-center gap-1">
                      <SourceIcon className="h-3 w-3 shrink-0" />
                      {device}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="max-md:align-top max-md:whitespace-normal">
                  <TypeBadge category={row.category} />
                  <div className="mt-1 text-xs text-muted-foreground">{action}</div>
                  <div className="md:hidden">
                    {item && <div className="mt-1 font-medium">{item}</div>}
                    {extra && <div className="text-xs text-muted-foreground">{extra}</div>}
                  </div>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <div className="font-medium">{item ?? "—"}</div>
                  {extra && <div className="text-xs text-muted-foreground">{extra}</div>}
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <Place country={row.country} city={row.city} ip={row.ip} />
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <SourceIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    {device}
                  </span>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </TableCard>
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>{t("securityAnalytics.events", { count: data.total })}</span>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>
            {t("securityAnalytics.previous")}
          </Button>
          <span className="tabular-nums">
            {data.page} / {data.pages}
          </span>
          <Button size="sm" variant="outline" disabled={data.page >= data.pages} onClick={() => onPage(data.page + 1)}>
            {t("securityAnalytics.next")}
          </Button>
        </div>
      </div>
    </div>
  )
}

function People({
  filters,
  canEdit,
  myUserId,
  onPerson,
}: {
  filters: Filters
  canEdit: boolean
  myUserId?: string
  onPerson: (id: string, name: string | null) => void
}) {
  const { t } = useTranslation()
  const format = useFormat()
  const { data, isLoading } = trpc.securityAnalytics.people.useQuery(filters)
  const mutation = useMutationFeedback()
  const block = trpc.securityAnalytics.addBlock.useMutation(mutation)
  const unblock = trpc.securityAnalytics.removeBlock.useMutation(mutation)
  if (!data?.length) return <Empty loading={isLoading} />
  const columns: Category[] = ["copied", "viewed", "changed", "shared", "exported", "blocked"]

  return (
    <TableCard>
      <TableHeader>
        <TableRow>
          <TableHead>{t("securityAnalytics.col.who")}</TableHead>
          {columns.map((c) => (
            <TableHead key={c} className="text-right">
              {t(`securityAnalytics.type.${c}`)}
            </TableHead>
          ))}
          <TableHead>{t("securityAnalytics.col.countries")}</TableHead>
          <TableHead className="text-right">{t("securityAnalytics.tab.devices")}</TableHead>
          <TableHead>{t("securityAnalytics.col.last")}</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.map((person) => (
          <TableRow key={person.userId}>
            <TableCell>
              <Person name={person.name} email={person.email} onClick={() => onPerson(person.userId, person.name)} />
            </TableCell>
            {columns.map((c) => (
              <TableCell key={c} className={cn("text-right tabular-nums", !person[c] && "text-muted-foreground")}>
                {format.number(person[c])}
              </TableCell>
            ))}
            <TableCell className="max-w-56">{person.countries.map((c) => format.country(c)).join(", ") || "—"}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(person.devices)}</TableCell>
            <TableCell className="whitespace-nowrap text-muted-foreground">{format.time(person.last)}</TableCell>
            <TableCell className="text-right">
              {canEdit && person.userId !== myUserId && (
                <Button
                  size="sm"
                  variant={person.blockId ? "secondary" : "outline"}
                  disabled={block.isPending || unblock.isPending}
                  onClick={() =>
                    person.blockId ? unblock.mutate({ id: person.blockId }) : block.mutate({ type: "USER", value: person.userId })
                  }
                >
                  {t(person.blockId ? "securityAnalytics.unblock" : "securityAnalytics.block")}
                </Button>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </TableCard>
  )
}

function Items({ filters, onItem }: { filters: Filters; onItem: (item: { id: string; name: string }) => void }) {
  const { t } = useTranslation()
  const format = useFormat()
  const { data, isLoading } = trpc.securityAnalytics.items.useQuery(filters)
  if (!data?.length) return <Empty loading={isLoading} />
  const columns = ["copied", "viewed", "changed", "shared"] as const

  return (
    <TableCard>
      <TableHeader>
        <TableRow>
          <TableHead>{t("securityAnalytics.col.item")}</TableHead>
          {columns.map((c) => (
            <TableHead key={c} className="text-right">
              {t(`securityAnalytics.type.${c}`)}
            </TableHead>
          ))}
          <TableHead className="text-right">{t("securityAnalytics.tab.people")}</TableHead>
          <TableHead>{t("securityAnalytics.col.last")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.map((row) => (
          <TableRow key={row.id}>
            <TableCell>
              <button type="button" className="font-medium hover:underline" onClick={() => onItem({ id: row.id, name: row.name })}>
                {row.name}
              </button>
            </TableCell>
            {columns.map((c) => (
              <TableCell key={c} className={cn("text-right tabular-nums", !row[c] && "text-muted-foreground")}>
                {format.number(row[c])}
              </TableCell>
            ))}
            <TableCell className="text-right tabular-nums">{format.number(row.people)}</TableCell>
            <TableCell className="whitespace-nowrap text-muted-foreground">{format.time(row.last)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </TableCard>
  )
}

function Locations({ filters, canEdit, onPlace }: { filters: Filters; canEdit: boolean; onPlace: (ip: string) => void }) {
  const { t } = useTranslation()
  const format = useFormat()
  const { data, isLoading } = trpc.securityAnalytics.locations.useQuery(filters)
  const block = trpc.securityAnalytics.addBlock.useMutation(useMutationFeedback())
  if (!data?.length) return <Empty loading={isLoading} />

  return (
    <TableCard>
      <TableHeader>
        <TableRow>
          <TableHead>{t("securityAnalytics.col.where")}</TableHead>
          <TableHead className="text-right">{t("securityAnalytics.col.events")}</TableHead>
          <TableHead className="text-right">{t("securityAnalytics.tab.people")}</TableHead>
          <TableHead className="text-right">{t("securityAnalytics.type.blocked")}</TableHead>
          <TableHead>{t("securityAnalytics.col.last")}</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.map((row) => (
          <TableRow key={`${row.ip}-${row.country}-${row.city}`}>
            <TableCell>
              <button type="button" className="text-left hover:underline" onClick={() => onPlace(row.ip)}>
                <Place country={row.country} city={row.city} ip={row.ip} />
              </button>
            </TableCell>
            <TableCell className="text-right tabular-nums">{format.number(row.events)}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(row.people)}</TableCell>
            <TableCell className="text-right tabular-nums">{format.number(row.blocked)}</TableCell>
            <TableCell className="whitespace-nowrap text-muted-foreground">{format.time(row.last)}</TableCell>
            <TableCell className="whitespace-nowrap text-right">
              {canEdit && (
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="outline" disabled={block.isPending} onClick={() => block.mutate({ type: "IP", value: row.ip })}>
                    {t("securityAnalytics.blockIp")}
                  </Button>
                  {row.country && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={block.isPending}
                      onClick={() => block.mutate({ type: "COUNTRY", value: row.country! })}
                    >
                      {t("securityAnalytics.blockCountry")}
                    </Button>
                  )}
                </div>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </TableCard>
  )
}

const STATUS_STYLE: Record<string, string> = {
  APPROVED: "border-emerald-600/40 text-emerald-700 dark:text-emerald-400",
  PENDING: "border-amber-600/40 text-amber-700 dark:text-amber-400",
  BLOCKED: "border-red-600/40 text-red-700 dark:text-red-400",
}

function Devices({ userId, canEdit }: { userId?: string; canEdit: boolean }) {
  const { t } = useTranslation()
  const format = useFormat()
  const { data, isLoading } = trpc.securityAnalytics.devices.useQuery({ userId })
  const setStatus = trpc.securityAnalytics.setDeviceStatus.useMutation(useMutationFeedback())
  if (!data?.length) return <Empty loading={isLoading} />

  return (
    <TableCard>
      <TableHeader>
        <TableRow>
          <TableHead>{t("securityAnalytics.col.device")}</TableHead>
          <TableHead className="hidden md:table-cell">{t("securityAnalytics.col.who")}</TableHead>
          <TableHead className="hidden md:table-cell">{t("securityAnalytics.col.status")}</TableHead>
          <TableHead className="hidden md:table-cell">{t("securityAnalytics.col.where")}</TableHead>
          <TableHead className="hidden md:table-cell">{t("securityAnalytics.col.last")}</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.map((device) => {
          const Icon = SOURCE_ICON[device.source as Source] ?? Monitor
          return (
            <TableRow key={device.id}>
              <TableCell className="max-md:whitespace-normal">
                <div className="flex items-center gap-2 max-md:flex-wrap md:whitespace-nowrap">
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="font-medium">{device.name}</span>
                  {device.current && <Badge variant="secondary">{t("securityAnalytics.thisDevice")}</Badge>}
                </div>
                {device.outdated && <div className="text-xs text-muted-foreground">{t("securityAnalytics.outdated")}</div>}
                <div className="mt-1 space-y-1 md:hidden">
                  <Person name={device.userName} email={device.userEmail} />
                  <Badge variant="outline" className={STATUS_STYLE[device.status]}>
                    {t(`securityAnalytics.status.${device.status}`)}
                  </Badge>
                  <div className="text-xs text-muted-foreground">{format.time(device.lastSeenAt)}</div>
                </div>
              </TableCell>
              <TableCell className="hidden md:table-cell">
                <Person name={device.userName} email={device.userEmail} />
              </TableCell>
              <TableCell className="hidden md:table-cell">
                <Badge variant="outline" className={STATUS_STYLE[device.status]}>
                  {t(`securityAnalytics.status.${device.status}`)}
                </Badge>
              </TableCell>
              <TableCell className="hidden md:table-cell">
                <Place country={device.lastCountry} city={device.lastCity} ip={device.lastIp} />
              </TableCell>
              <TableCell className="hidden whitespace-nowrap text-muted-foreground md:table-cell">{format.time(device.lastSeenAt)}</TableCell>
              <TableCell>
                {canEdit && (
                  <div className="flex justify-end gap-2 max-md:flex-col max-md:items-end">
                    {device.status === "PENDING" && !device.outdated && (
                      <Button size="sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ id: device.id, status: "APPROVED" })}>
                        <Check className="mr-1 h-3.5 w-3.5" />
                        {t("securityAnalytics.approve")}
                      </Button>
                    )}
                    {!device.current && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={setStatus.isPending}
                        onClick={() => setStatus.mutate({ id: device.id, status: device.status === "BLOCKED" ? "PENDING" : "BLOCKED" })}
                      >
                        {t(device.status === "BLOCKED" ? "securityAnalytics.unblock" : "securityAnalytics.block")}
                      </Button>
                    )}
                  </div>
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </TableCard>
  )
}

type BlockRow = { id: string; type: string; value: string; label: string; by: string | null; createdAt: Date }

function Blocks({ blocks, canEdit }: { blocks?: BlockRow[]; canEdit: boolean }) {
  const { t } = useTranslation()
  const format = useFormat()
  const mutation = useMutationFeedback()
  const remove = trpc.securityAnalytics.removeBlock.useMutation(mutation)
  const [type, setType] = React.useState<"IP" | "COUNTRY">("IP")
  const [value, setValue] = React.useState("")
  const add = trpc.securityAnalytics.addBlock.useMutation({
    ...mutation,
    onSuccess: () => {
      setValue("")
      mutation.onSuccess()
      toast.success(t("securityAnalytics.blockedDone"))
    },
  })

  return (
    <div className="space-y-3">
      {canEdit && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (value.trim()) add.mutate({ type, value: value.trim() })
          }}
        >
          <Select value={type} onValueChange={(v) => setType(v as "IP" | "COUNTRY")}>
            <SelectTrigger className="w-32" aria-label={t("securityAnalytics.col.type")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="IP">{t("securityAnalytics.blockType.IP")}</SelectItem>
              <SelectItem value="COUNTRY">{t("securityAnalytics.blockType.COUNTRY")}</SelectItem>
            </SelectContent>
          </Select>
          <Input
            className="w-56"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={type === "IP" ? "203.0.113.0/24" : "RU"}
            aria-label={t(`securityAnalytics.blockType.${type}`)}
          />
          <Button type="submit" disabled={add.isPending || !value.trim()}>
            {t("securityAnalytics.block")}
          </Button>
        </form>
      )}
      {!blocks?.length ? (
        <Empty loading={!blocks} />
      ) : (
        <TableCard>
          <TableHeader>
            <TableRow>
              <TableHead>{t("securityAnalytics.col.type")}</TableHead>
              <TableHead>{t("securityAnalytics.type.blocked")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("securityAnalytics.col.by")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("securityAnalytics.col.when")}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {blocks.map((row) => (
              <TableRow key={row.id}>
                <TableCell>{t(`securityAnalytics.blockType.${row.type}`)}</TableCell>
                <TableCell className="font-medium max-md:whitespace-normal max-md:break-all">{row.type === "COUNTRY" ? format.country(row.value) : row.label}</TableCell>
                <TableCell className="hidden md:table-cell">{row.by ?? "—"}</TableCell>
                <TableCell className="hidden whitespace-nowrap text-muted-foreground md:table-cell">{format.time(row.createdAt)}</TableCell>
                <TableCell className="text-right">
                  {canEdit && (
                    <Button size="sm" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate({ id: row.id })}>
                      {t("securityAnalytics.unblock")}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableCard>
      )}
    </div>
  )
}
