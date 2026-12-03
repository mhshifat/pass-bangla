"use client"

import * as React from "react"
import { toast } from "sonner"

/** Shows why the server refused to hand out a password (blocked, or device not approved). */
export function useAccessRefused(error: { message: string; data?: { code?: string } | null } | null) {
  React.useEffect(() => {
    if (error?.data?.code === "PRECONDITION_FAILED") toast.error(error.message, { id: "access-refused" })
  }, [error])
}
