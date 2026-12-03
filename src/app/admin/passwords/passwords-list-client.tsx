"use client"

import { useState, useEffect, useOptimistic, startTransition } from "react"
import { useActionState } from "react"
import dynamic from "next/dynamic"
import { PasswordsTable } from "@/modules/passwords/client/passwords-table"
import { PasswordsPagination } from "@/modules/passwords/client/passwords-pagination"
import { BulkOperationsToolbar } from "@/modules/passwords/client/bulk-operations-toolbar"
import { useEverOpened } from "@/modules/passwords/client/use-ever-opened"
import { Button } from "@/components/ui/button"
import { Zap } from "lucide-react"
import { updatePasswordAction, deletePasswordAction } from "@/app/admin/passwords/actions"
import { trpc } from "@/trpc/client"
import { useAccessRefused } from "@/hooks/use-access-refused"
import { toast } from "sonner"
import { usePermissions } from "@/hooks/use-permissions"
import { showErrorFromException } from "@/lib/error-toast"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

const PasswordDetailsDialog = dynamic(
  () => import("@/modules/passwords/client/password-details-dialog").then((m) => m.PasswordDetailsDialog),
  { ssr: false }
)
const PasswordFormDialog = dynamic(
  () => import("@/modules/passwords/client/password-form-dialog").then((m) => m.PasswordFormDialog),
  { ssr: false }
)
const SharePasswordDialog = dynamic(
  () => import("@/modules/passwords/client/share-password-dialog").then((m) => m.SharePasswordDialog),
  { ssr: false }
)
const BulkMoveDialog = dynamic(
  () => import("@/modules/passwords/client/bulk-move-dialog").then((m) => m.BulkMoveDialog),
  { ssr: false }
)
const BulkTagDialog = dynamic(
  () => import("@/modules/passwords/client/bulk-tag-dialog").then((m) => m.BulkTagDialog),
  { ssr: false }
)
const BulkShareDialog = dynamic(
  () => import("@/modules/passwords/client/bulk-share-dialog").then((m) => m.BulkShareDialog),
  { ssr: false }
)
const BulkSignInDialog = dynamic(
  () => import("@/modules/passwords/client/bulk-sign-in-dialog").then((m) => m.BulkSignInDialog),
  { ssr: false }
)
const BulkStrengthDialog = dynamic(
  () => import("@/modules/passwords/client/bulk-strength-dialog").then((m) => m.BulkStrengthDialog),
  { ssr: false }
)
const BulkDeleteDialog = dynamic(
  () => import("@/modules/passwords/client/bulk-delete-dialog").then((m) => m.BulkDeleteDialog),
  { ssr: false }
)
const InstantSearchDialog = dynamic(
  () => import("@/modules/passwords/client/instant-search-dialog").then((m) => m.InstantSearchDialog),
  { ssr: false }
)

// Wrapper component to reset useActionState when key changes
function EditPasswordDialogWrapper({
  open,
  onOpenChange,
  password,
  passwordId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  password?: {
    id: string
    name: string
    username: string
    password: string
    url?: string | null
    folderId?: string | null
    notes?: string | null
    hasTotp: boolean
    totpSecret?: string | null
  }
  passwordId: string
}) {
  const [updateState, updateFormAction, updatePending] = useActionState(updatePasswordAction, null)

  // Handle update success/error
  useEffect(() => {
    if (updateState?.success) {
      toast.success("Password updated successfully")
      onOpenChange(false)
    } else if (updateState?.error) {
      showErrorFromException(updateState.error, "Failed to update password")
    }
  }, [updateState, onOpenChange])

  return (
    <PasswordFormDialog
      open={open}
      onOpenChange={onOpenChange}
      password={password}
      mode="edit"
      formAction={updateFormAction}
      isPending={updatePending}
      state={updateState}
    />
  )
}

interface PasswordShare {
  shareId: string
  teamId: string | null
  teamName: string
  expiresAt: Date | null
}

interface Password {
  id: string
  name: string
  username: string
  url?: string | null
  signInWith?: string | null
  folder: string | null
  strength: "strong" | "medium" | "weak"
  shared: boolean
  sharedWith: PasswordShare[] | string[] // Can be array of strings (legacy) or PasswordShare objects
  lastModified: string
  expiresIn: number | null
  hasTotp: boolean
  isOwner?: boolean
  isFavorite?: boolean
}

interface PasswordsListClientProps {
  passwords: Password[]
  pagination: {
    page: number
    pageSize: number
    total: number
    totalPages: number
  }
}

export function PasswordsListClient({ passwords, pagination }: PasswordsListClientProps) {
  const { hasPermission } = usePermissions()

  // Optimistic list: removals reflect instantly. The optimistic state is scoped
  // to the surrounding transition and automatically reconciles with the real
  // `passwords` prop once the action's revalidation lands (so a failed delete
  // reappears, a successful one stays gone).
  const [optimisticPasswords, removeOptimisticPasswords] = useOptimistic(
    passwords,
    (state: Password[], idsToRemove: string[]) => {
      const set = new Set(idsToRemove)
      return state.filter((p) => !set.has(p.id))
    }
  )
  const [selectedPassword, setSelectedPassword] = useState<Password | null>(null)
  const [isViewDialogOpen, setIsViewDialogOpen] = useState(false)
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false)
  const [passwordToEdit, setPasswordToEdit] = useState<Password | null>(null)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [passwordToDelete, setPasswordToDelete] = useState<string | null>(null)
  const [isShareDialogOpen, setIsShareDialogOpen] = useState(false)
  const [passwordToShare, setPasswordToShare] = useState<Password | null>(null)
  
  // Bulk operations state
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [isBulkMoveOpen, setIsBulkMoveOpen] = useState(false)
  const [isBulkTagOpen, setIsBulkTagOpen] = useState(false)
  const [isBulkShareOpen, setIsBulkShareOpen] = useState(false)
  const [isBulkUnshareOpen, setIsBulkUnshareOpen] = useState(false)
  const [isBulkStrengthOpen, setIsBulkStrengthOpen] = useState(false)
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false)
  const detailsMounted = useEverOpened(isViewDialogOpen)
  const bulkMoveMounted = useEverOpened(isBulkMoveOpen)
  const bulkTagMounted = useEverOpened(isBulkTagOpen)
  const bulkShareMounted = useEverOpened(isBulkShareOpen)
  const bulkUnshareMounted = useEverOpened(isBulkUnshareOpen)
  const bulkStrengthMounted = useEverOpened(isBulkStrengthOpen)
  const [isBulkSignInOpen, setIsBulkSignInOpen] = useState(false)
  const bulkSignInMounted = useEverOpened(isBulkSignInOpen)
  const bulkDeleteMounted = useEverOpened(isBulkDeleteOpen)
  const [bulkTagMode, setBulkTagMode] = useState<"assign" | "remove">("assign")

  // Use a key to reset the dialog component when needed
  const [editKey, setEditKey] = useState(0)

  // Instant (client-side, worker-powered) full-vault search
  const [isInstantSearchOpen, setIsInstantSearchOpen] = useState(false)
  const instantSearchMounted = useEverOpened(isInstantSearchOpen)

  // The list is not remounted between pages/searches, so drop selections that left the page
  useEffect(() => {
    const visible = new Set(passwords.map((p) => p.id))
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visible.has(id))
      return next.length === prev.length ? prev : next
    })
  }, [passwords])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === "k" || e.key === "K")) {
        e.preventDefault()
        setIsInstantSearchOpen(true)
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])

  // Listen for command palette events to open password details
  useEffect(() => {
    const handleOpenPasswordDetails = (event: CustomEvent<{ passwordId: string }>) => {
      const password = passwords.find((p) => p.id === event.detail.passwordId)
      if (password) {
        setSelectedPassword(password)
        setIsViewDialogOpen(true)
      }
    }

    window.addEventListener("openPasswordDetails", handleOpenPasswordDetails as EventListener)
    return () => {
      window.removeEventListener("openPasswordDetails", handleOpenPasswordDetails as EventListener)
    }
  }, [passwords])

  // Fetch password details for editing
  const { data: passwordData, isLoading: isLoadingPasswordData, error: accessError } = trpc.passwords.getById.useQuery(
    { id: passwordToEdit?.id || "" },
    {
      enabled: isEditDialogOpen && !!passwordToEdit?.id,
      refetchOnMount: true,
      refetchOnWindowFocus: false,
    }
  )

  useAccessRefused(accessError)

  const handleViewDetails = (password: Password) => {
    setSelectedPassword(password)
    setIsViewDialogOpen(true)
  }

  const handleEdit = (password: Password) => {
    // Close view dialog first
    if (isViewDialogOpen) {
      setIsViewDialogOpen(false)
    }
    // Set password to edit and increment key to reset dialog component
    setPasswordToEdit(password)
    setEditKey((prev) => prev + 1)
    // Open edit dialog
    setIsEditDialogOpen(true)
  }

  const handleEditDialogClose = (open: boolean) => {
    setIsEditDialogOpen(open)
    if (!open) {
      setPasswordToEdit(null)
      // Reset key when dialog closes to clear any stale state
      setEditKey((prev) => prev + 1)
    }
  }

  const handleDelete = (password: Password) => {
    setPasswordToDelete(password.id)
    setIsDeleteDialogOpen(true)
  }

  const confirmDelete = () => {
    if (!passwordToDelete) return
    const id = passwordToDelete

    // Close the dialog immediately — the row disappears optimistically and the
    // server call runs in the background, so the UI never freezes.
    setIsDeleteDialogOpen(false)
    setPasswordToDelete(null)

    startTransition(async () => {
      removeOptimisticPasswords([id])
      try {
        const result = await deletePasswordAction(id)
        if (result.success) {
          toast.success("Password deleted successfully")
        } else if (result.error) {
          showErrorFromException(result.error, "Failed to delete password")
        }
      } catch (error) {
        showErrorFromException(error, "Failed to delete password")
      }
    })
  }

  const handleShare = (password: Password) => {
    setPasswordToShare(password)
    setIsShareDialogOpen(true)
  }

  // The server actions behind these dialogs revalidate the page, so no manual refresh
  const handleShareSuccess = () => {}

  const handleBulkSuccess = () => {
    setSelectedIds([])
  }

  // Called by the bulk-delete dialog the moment the user confirms, so the rows
  // vanish instantly while the server processes the deletion.
  const handleOptimisticRemove = (ids: string[]) => {
    startTransition(() => {
      removeOptimisticPasswords(ids)
    })
  }

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setIsInstantSearchOpen(true)}
          className="gap-2"
        >
          <Zap className="h-4 w-4 text-primary" />
          Instant search
          <kbd className="ml-1 hidden rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono sm:inline">
            ⌘⇧K
          </kbd>
        </Button>
      </div>
      <div className="pb-20">
        <PasswordsTable
          passwords={optimisticPasswords}
          onViewDetails={handleViewDetails}
          onEdit={handleEdit}
          onDelete={handleDelete}
          onShare={handleShare}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
        />
        <PasswordsPagination
          currentPage={pagination.page}
          totalPages={pagination.totalPages}
          total={pagination.total}
          pageSize={pagination.pageSize}
        />
      </div>
      <BulkOperationsToolbar
        selectedCount={selectedIds.length}
        onBulkDelete={() => setIsBulkDeleteOpen(true)}
        onBulkMove={() => setIsBulkMoveOpen(true)}
        onBulkTag={() => {
          setBulkTagMode("assign")
          setIsBulkTagOpen(true)
        }}
        onBulkRemoveTags={() => {
          setBulkTagMode("remove")
          setIsBulkTagOpen(true)
        }}
        onBulkShare={() => setIsBulkShareOpen(true)}
        onBulkUnshare={() => setIsBulkUnshareOpen(true)}
        onBulkStrength={() => setIsBulkStrengthOpen(true)}
        onBulkSignIn={() => setIsBulkSignInOpen(true)}
        onClearSelection={() => setSelectedIds([])}
        hasDeletePermission={hasPermission("password.delete")}
        hasEditPermission={hasPermission("password.edit")}
        hasSharePermission={hasPermission("password.share")}
      />
      {detailsMounted && (
        <PasswordDetailsDialog
          open={isViewDialogOpen}
          onOpenChange={setIsViewDialogOpen}
          password={selectedPassword}
          onEdit={handleEdit}
        />
      )}
      {isEditDialogOpen && passwordToEdit && (
        <EditPasswordDialogWrapper
          key={`${passwordToEdit.id}-${editKey}`}
          open={isEditDialogOpen}
          onOpenChange={handleEditDialogClose}
          password={passwordData ? ({
            ...passwordData,
            passwordEncrypted: passwordData.passwordEncrypted ?? false,
            totpEncrypted: passwordData.totpEncrypted ?? false,
          } as {
            id: string
            name: string
            username: string
            password: string
            url?: string | null
            folderId?: string | null
            notes?: string | null
            hasTotp: boolean
            totpSecret?: string | null
          }) : undefined}
          passwordId={passwordToEdit.id}
        />
      )}

      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. This will permanently delete the password
              and remove it from all shared teams.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-red-600 hover:bg-red-700">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {passwordToShare && (
        <SharePasswordDialog
          open={isShareDialogOpen}
          onOpenChange={setIsShareDialogOpen}
          passwordId={passwordToShare.id}
          passwordName={passwordToShare.name}
          onSuccess={handleShareSuccess}
        />
      )}

      {/* Bulk Operations Dialogs */}
      {bulkDeleteMounted && (
        <BulkDeleteDialog
          open={isBulkDeleteOpen}
          onOpenChange={setIsBulkDeleteOpen}
          passwordIds={selectedIds}
          onSuccess={handleBulkSuccess}
          onOptimisticRemove={handleOptimisticRemove}
        />
      )}
      {bulkMoveMounted && (
        <BulkMoveDialog
          open={isBulkMoveOpen}
          onOpenChange={setIsBulkMoveOpen}
          passwordIds={selectedIds}
          onSuccess={handleBulkSuccess}
        />
      )}
      {bulkTagMounted && (
        <BulkTagDialog
          open={isBulkTagOpen}
          onOpenChange={setIsBulkTagOpen}
          passwordIds={selectedIds}
          mode={bulkTagMode}
          onSuccess={handleBulkSuccess}
        />
      )}
      {bulkShareMounted && (
        <BulkShareDialog
          open={isBulkShareOpen}
          onOpenChange={setIsBulkShareOpen}
          passwordIds={selectedIds}
          mode="share"
          onSuccess={handleBulkSuccess}
        />
      )}
      {bulkUnshareMounted && (
        <BulkShareDialog
          open={isBulkUnshareOpen}
          onOpenChange={setIsBulkUnshareOpen}
          passwordIds={selectedIds}
          mode="unshare"
          onSuccess={handleBulkSuccess}
        />
      )}
      {bulkSignInMounted && (
        <BulkSignInDialog
          open={isBulkSignInOpen}
          onOpenChange={setIsBulkSignInOpen}
          passwordIds={selectedIds}
          onSuccess={handleBulkSuccess}
        />
      )}
      {bulkStrengthMounted && (
        <BulkStrengthDialog
          open={isBulkStrengthOpen}
          onOpenChange={setIsBulkStrengthOpen}
          passwordIds={selectedIds}
          onSuccess={handleBulkSuccess}
        />
      )}

      {instantSearchMounted && (
        <InstantSearchDialog
          open={isInstantSearchOpen}
          onOpenChange={setIsInstantSearchOpen}
        />
      )}
    </>
  )
}

