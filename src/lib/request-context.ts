import { cookies, headers } from "next/headers"
import { shortDeviceName } from "./device-parser"
import { DEVICE_COOKIE, DEVICE_HEADER, CLIENT_HEADER } from "./device-id"

export type ClientSource = "web" | "extension" | "mobile"

export interface RequestContext {
  ipAddress: string | null
  userAgent: string | null
  source: ClientSource | null
  /** Stable id of the browser, extension install or phone; null for clients that send none. */
  deviceId: string | null
  deviceName: string | null
  /** Set by the hosting edge; elsewhere they are resolved from the IP. */
  country: string | null
  city: string | null
}

const EMPTY: RequestContext = {
  ipAddress: null,
  userAgent: null,
  source: null,
  deviceId: null,
  deviceName: null,
  country: null,
  city: null,
}

const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

/** Who is calling and from where. Returns empty values outside a request (scripts, jobs). */
export async function getRequestContext(): Promise<RequestContext> {
  try {
    const [h, c] = await Promise.all([headers(), cookies()])
    const userAgent = h.get("user-agent")
    const ipAddress = (h.get("x-forwarded-for") || h.get("x-real-ip"))?.split(",")[0].trim() || null

    const declared = h.get(CLIENT_HEADER)
    const source: ClientSource =
      declared === "mobile" || declared === "extension"
        ? declared
        : /^Dart\//.test(userAgent ?? "")
          ? "mobile"
          : h.get("x-session-token")
            ? "extension"
            : "web"

    // The extension and app send their id in a header, the web app in an httpOnly cookie
    const rawId = h.get(DEVICE_HEADER) || (source === "web" ? c.get(DEVICE_COOKIE)?.value : null)
    const deviceId = rawId && DEVICE_ID_PATTERN.test(rawId) ? rawId : null

    // Only trusted on Vercel, which overwrites any value the client sends
    const edge = process.env.VERCEL ? h.get("x-vercel-ip-country")?.toUpperCase() : null
    const country = edge && /^[A-Z]{2}$/.test(edge) && edge !== "XX" ? edge : null
    const city = country ? safeDecode(h.get("x-vercel-ip-city")) : null

    const deviceName = shortDeviceName(userAgent, source)

    return { ipAddress, userAgent, source, deviceId, deviceName, country, city }
  } catch {
    return EMPTY
  }
}

function safeDecode(value: string | null): string | null {
  if (!value) return null
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
