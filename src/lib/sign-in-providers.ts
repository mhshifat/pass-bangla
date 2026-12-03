/** Accounts a login can be signed in through instead of with its own password. */
export const SIGN_IN_PROVIDERS = {
  google: "Google",
  github: "GitHub",
  apple: "Apple",
  microsoft: "Microsoft",
  facebook: "Facebook",
} as const

export type SignInProvider = keyof typeof SIGN_IN_PROVIDERS

export const SIGN_IN_PROVIDER_IDS = Object.keys(SIGN_IN_PROVIDERS) as [SignInProvider, ...SignInProvider[]]

export function providerName(id: string | null | undefined): string | null {
  return id ? (SIGN_IN_PROVIDERS[id as SignInProvider] ?? null) : null
}
