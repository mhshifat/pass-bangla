"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { LogIn, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { FormErrorDisplay } from "@/components/shared/form-error-display"
import { SIGN_IN_PROVIDERS, SIGN_IN_PROVIDER_IDS, type SignInProvider } from "@/lib/sign-in-providers"
import { trpc } from "@/trpc/client"

interface BulkSignInDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  passwordIds: string[]
  onSuccess?: () => void
}

/** Turns saved logins into "Sign in with …" ones. */
export function BulkSignInDialog({ open, onOpenChange, passwordIds, onSuccess }: BulkSignInDialogProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const utils = trpc.useUtils()
  const [provider, setProvider] = useState<SignInProvider>("google")
  const convert = trpc.passwords.bulkSetSignInWith.useMutation({
    onSuccess: async ({ updated }) => {
      toast.success(t("passwords.bulk.signInSuccess", { count: updated }))
      await utils.passwords.invalidate()
      router.refresh()
      onSuccess?.()
      onOpenChange(false)
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        convert.reset()
        onOpenChange(next)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LogIn className="h-5 w-5" />
            {t("passwords.signInMethod")}
          </DialogTitle>
          <DialogDescription>{t("passwords.bulk.signInDescription", { count: passwordIds.length })}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <Select value={provider} onValueChange={(value) => setProvider(value as SignInProvider)}>
            <SelectTrigger className="w-full" aria-label={t("passwords.signInMethod")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SIGN_IN_PROVIDER_IDS.map((id) => (
                <SelectItem key={id} value={id}>
                  {t("passwords.signInWithProvider", { provider: SIGN_IN_PROVIDERS[id] })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FormErrorDisplay error={convert.error?.message ?? null} />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={convert.isPending}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => convert.mutate({ passwordIds, signInWith: provider })} disabled={convert.isPending}>
            {convert.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t("passwords.bulk.convert")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
