import { protectedProcedure } from "@/trpc/init"
import { assertPasswordAccess } from "@/lib/access-guard"

/** A protected procedure that also passes the device / network / person access gate. */
export const passwordProcedure = (permission: string, operation: string) =>
  protectedProcedure(permission).use(async ({ ctx, next }) => {
    await assertPasswordAccess(ctx, operation)
    return next()
  })
