/**
 * Store portal mutations — real backend calls with idempotency keys,
 * toasts that reflect actual outcomes, and targeted query invalidation.
 * No client-side state changes: the server response is the truth.
 */
import { useCallback } from 'react'
import { toast } from '@dairydirect/shared/lib/toast'
import { useQueryClient } from '@tanstack/react-query'
import { useStoreAuth, useActiveStore } from '@/login/authStore'
import { apiPost, apiPatch, newIdempotencyKey, ApiError, getCsrfToken } from './http'
import { stableMutationKey, settleMutationKey } from './mutation-key'
import * as storeApi from './storeApi'
import type { QualityDecision, StoreNotificationPrefs } from '@dairydirect/shared/types'

const HEADERS = () => {
  // apiPost handles the csrf header; kept explicit here for documentation.
  if (!getCsrfToken()) throw new ApiError(0, 'SESSION_BOOTSTRAP', 'Session not ready')
  return undefined
}
void HEADERS

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'NETWORK_ERROR') return 'Network problem — retry in a moment'
    if (error.status >= 500) return 'Something went wrong on our side. Please try again.'
    return error.detail || fallback
  }
  return fallback
}

/** Run a mutation against the backend, toast the outcome and refresh queries. */
export function useStoreApply() {
  const qc = useQueryClient()
  return useCallback(
    async <T,>(action: () => Promise<T>, message?: string, invalidate: string[] = ['store'], intent?: string): Promise<T | null> => {
      try {
        const result = await action()
        if (intent) settleMutationKey(intent)
        for (const key of invalidate) await qc.invalidateQueries({ queryKey: [key] })
        if (message) toast.success(message)
        return result
      } catch (error) {
        if (intent) settleMutationKey(intent, error)
        toast.error(errorMessage(error, 'That did not go through — please retry'))
        return null
      }
    },
    [qc],
  )
}

function useManager() {
  const user = useStoreAuth((s) => s.user)
  const activeId = useActiveStore((s) => s.activeStoreId)
  const storeId = user ? (activeId && user.assignedStoreIds.includes(activeId) ? activeId : user.assignedStoreIds[0] ?? null) : null
  const storeName = user?.stores.find((s) => s.storeId === storeId)?.name ?? 'Store'
  return { name: user?.name ?? 'Store Manager', id: user?.id ?? '', storeId, storeName }
}

// ── §2 Picking ──────────────────────────────────────────────────
export function usePickingActions() {
  const run = useStoreApply()
  const manager = useManager()
  return {
    claim: (taskId: string) => {
      const intent = `pick-claim:${taskId}`
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/claim`, undefined, stableMutationKey(intent, null)), 'Task claimed by you', undefined, intent)
    },
    start: (taskId: string) => {
      const intent = `pick-start:${taskId}`
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/start`, undefined, stableMutationKey(intent, null)), 'Picking started', undefined, intent)
    },
    release: (taskId: string) => {
      const intent = `pick-release:${taskId}`
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/release`, undefined, stableMutationKey(intent, null)), 'Task released back to the queue', undefined, intent)
    },
    // Fresh key per beat by design (WC1): heartbeats repeat legitimately
    // with identical payloads; a stable key would dedupe liveness away.
    heartbeat: (taskId: string) => apiPost(`/v1/store/pick-tasks/${taskId}/heartbeat`, undefined, newIdempotencyKey()),
    pickLine: (taskId: string, itemId: string, scannedBarcode: string, quantity: number, batchId?: string) => {
      const intent = `pick-line:${taskId}:${itemId}`
      const body = {
        scannedBarcode,
        quantity: String(Math.max(1, Math.round(quantity))),
        ...(batchId ? { batchId } : {}),
      }
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/items/${itemId}/pick`, body, stableMutationKey(intent, body)), undefined, undefined, intent)
    },
    substitute: (taskId: string, itemId: string, candidateVariantId: string, scannedBarcode: string, batchId?: string) => {
      const intent = `pick-substitute:${taskId}:${itemId}`
      const body = {
        candidateVariantId,
        scannedBarcode,
        ...(batchId ? { batchId } : {}),
      }
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/items/${itemId}/substitute`, body, stableMutationKey(intent, body)), 'Substitute recorded', undefined, intent)
    },
    markUnavailable: (taskId: string, itemId: string, reason: 'OUT_OF_STOCK' | 'DAMAGED' | 'EXPIRED' | 'NOT_FOUND') => {
      const intent = `pick-short:${taskId}:${itemId}`
      const body = { reason }
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/items/${itemId}/short`, body, stableMutationKey(intent, body)), 'Item marked unavailable', undefined, intent)
    },
    completePicking: (taskId: string) => {
      const intent = `pick-complete:${taskId}`
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/complete`, undefined, stableMutationKey(intent, null)), 'Picking complete — ready to pack', undefined, intent)
    },
    savePacking: (orderId: string, bags: number, coldChain: boolean, sealCode: string) => {
      const intent = `pack:${orderId}`
      const body = {
        bags: String(Math.max(1, Math.round(bags))),
        coldChain,
        sealCode,
      }
      return run(() => apiPost(`/v1/store/orders/${orderId}/pack`, body, stableMutationKey(intent, body)), 'Packed — ready for handover', undefined, intent)
    },
    verifyHandover: (orderId: string, handoverCode: string, override?: boolean, reason?: string) => {
      const intent = `handover:${orderId}`
      const body = {
        ...(handoverCode ? { handoverCode } : {}),
        ...(override ? { override: true, reason } : {}),
      }
      return run(() => apiPost(`/v1/store/orders/${orderId}/handover`, body, stableMutationKey(intent, body)), 'Handover verified — rider can deliver', undefined, intent)
    },
    reassign: (taskId: string, toUserId: string, assigneeName: string, reason: string) => {
      const intent = `pick-reassign:${taskId}`
      const body = { toUserId, reason }
      return run(() => apiPost(`/v1/store/pick-tasks/${taskId}/reassign`, body, stableMutationKey(intent, body)), `Task reassigned to ${assigneeName}`, undefined, intent)
    },
    managerName: manager.name,
  }
}

// ── §4 Returns ──────────────────────────────────────────────────
export interface ReturnRecordItem {
  variantId: string
  quantity: string
  expiresAt?: string | null
}
export function useReturnActions() {
  const run = useStoreApply()
  return {
    record: (orderId: string, reason: string, items: ReturnRecordItem[]) => {
      const intent = `return-record:${orderId}`
      const body = { reason, items }
      return run(() => apiPost(`/v1/store/orders/${orderId}/return`, body, stableMutationKey(intent, body)), 'Return recorded — inspection pending', undefined, intent)
    },
    saveDraft: (storeId: string, orderId: string, items: Array<{ variantId: string; quantity: string; decision: 'SALEABLE' | 'DAMAGED' | 'EXPIRED'; note: string | null }>, note: string | null) =>
      run(() => apiPost(`/v1/store/returns/orders/${orderId}/draft`, { storeId, items, note }), 'Draft saved'),
    decide: (returnId: string, decision: QualityDecision, reason: string) => {
      const intent = `return-qc:${returnId}`
      const body = {
        result: decision === 'saleable' ? 'APPROVE' : 'REJECT',
        reason,
      }
      return run(() => apiPost(`/v1/store/returns/${returnId}/qc`, body, stableMutationKey(intent, body)),
        decision === 'saleable' ? 'Return approved — stock restocked' : 'Return rejected — written off', undefined, intent)
    },
    /** QC is per return row; submit the drawer's decisions in one audited batch. */
    completeInspection: (entries: Array<{ returnId: string; decision: QualityDecision; reason: string }>) =>
      run(async () => {
        for (const entry of entries) {
          const intent = `return-qc:${entry.returnId}`
          const body = {
            result: entry.decision === 'saleable' ? 'APPROVE' : 'REJECT',
            reason: entry.reason,
          }
          try {
            await apiPost(`/v1/store/returns/${entry.returnId}/qc`, body, stableMutationKey(intent, body))
            settleMutationKey(intent)
          } catch (error) {
            settleMutationKey(intent, error)
            throw error
          }
        }
        return entries.length
      }, 'Inspection completed — stock updated'),
    managerName: useStoreAuth((s) => s.user)?.name ?? 'Store Manager',
  }
}

// ── §5 Rider documents ──────────────────────────────────────────
export function useRiderDocActions() {
  const run = useStoreApply()
  return {
    decide: (documentId: string, _docType: string, status: 'approved' | 'rejected', reason?: string) => {
      const intent = `rider-doc:${documentId}`
      const body = {
        approved: status === 'approved',
        reason: status === 'approved' ? 'Approved' : reason ?? 'Rejected',
      }
      return run(() => apiPost(`/v1/store/rider-documents/${documentId}/review`, body, stableMutationKey(intent, body)),
        status === 'approved' ? 'Document approved' : 'Document rejected — rider notified to re-upload', undefined, intent)
    },
    readUrl: (documentId: string) => apiPost<{ readUrl: string; expiresAt?: string }>(`/v1/store/rider-documents/${documentId}/read-url`, {}),
  }
}

// ── §6 COD deposits ─────────────────────────────────────────────
/** Integer paise from a rupee amount, without float drift. */
export function rupeesToPaise(rupees: number): string {
  return String(Math.round(rupees * 100))
}
export function useCodActions() {
  const run = useStoreApply()
  const manager = useManager()
  return {
    record: (riderId: string, riderName: string, rupees: number) => {
      const intent = `cod-deposit:${riderId}`
      const body = {
        storeId: manager.storeId,
        riderId,
        amountPaise: rupeesToPaise(rupees),
      }
      return run(
        () => apiPost<{ id: string; discrepancyPaise: string }>('/v1/store/cod/deposits', body, stableMutationKey(intent, body)),
        `${rupees.toFixed(2)} deposited for ${riderName}`,
        undefined,
        intent,
      )
    },
    storeId: manager.storeId,
    storeName: manager.storeName,
  }
}

// ── §3 Inventory ────────────────────────────────────────────────
export function useStoreInventoryActions() {
  const run = useStoreApply()
  const manager = useManager()
  return {
    receiveStock: (storeId: string, variantId: string, batchNo: string, qty: number, expiresAt?: string) => {
      const intent = `stock-receipt:${variantId}:${batchNo}`
      const body = {
        storeId,
        variantId,
        batchCode: batchNo,
        quantity: String(Math.max(1, Math.round(qty))),
        ...(expiresAt ? { expiresAt } : {}),
      }
      return run(() => apiPost('/v1/store/inventory/receipts', body, stableMutationKey(intent, body)), `Stock received: ${qty} units`, undefined, intent)
    },
    setBin: (storeId: string, variantId: string, location: string) => {
      const intent = `bin-location:${variantId}`
      const body = { storeId, variantId, location }
      return run(() => apiPost('/v1/store/inventory/bin-location', body, stableMutationKey(intent, body)), `Bin location set to ${location}`, undefined, intent)
    },
    createCountSession: (note?: string) =>
      run(() => storeApi.createCountSession(manager.storeId!, note), 'Stock count started'),
    updateCountSession: (sessionId: string, lines: Array<{ batchId: string; counted: string | null; reason?: string | null }>, expectedVersion?: string) =>
      run(() => storeApi.updateCountSession(sessionId, lines, expectedVersion), 'Count saved'),
    completeCountSession: (sessionId: string) => {
      const intent = `count-complete:${sessionId}`
      return run(() => apiPost(`/v1/store/inventory/count-sessions/${sessionId}/complete`, undefined, stableMutationKey(intent, null)), 'Stock count completed — adjustments applied', undefined, intent)
    },
    cancelCountSession: (sessionId: string) =>
      run(() => apiPost(`/v1/store/inventory/count-sessions/${sessionId}/cancel`, {}), 'Stock count cancelled'),
    // No success message: the caller toasts from the server result so a
    // pending approval is distinguished from an immediately applied delta.
    createAdjustment: (storeId: string, variantId: string, batchId: string, delta: number, expectedVersion: string, reason: string) => {
      const intent = `stock-adjustment:${variantId}:${batchId}`
      const body = {
        storeId,
        variantId,
        batchId,
        delta: String(Math.round(delta)),
        expectedVersion,
        reason,
      }
      return run(() => apiPost<{ approvalId?: string }>('/v1/store/inventory/adjustments', body, stableMutationKey(intent, body)), undefined, undefined, intent)
    },
  }
}

// ── §7 Store status ─────────────────────────────────────────────
export function useStoreStatusActions() {
  const run = useStoreApply()
  return {
    pause: (storeId: string, reason: string) => {
      const intent = `store-status:${storeId}`
      const body = { storeId, status: 'PAUSED', reason }
      return run(() => apiPost('/v1/store/status', body, stableMutationKey(intent, body)), 'Store paused', undefined, intent)
    },
    resume: (storeId: string) => {
      const intent = `store-status:${storeId}`
      const body = { storeId, status: 'ONLINE' }
      return run(() => apiPost('/v1/store/status', body, stableMutationKey(intent, body)), 'Store resumed — accepting orders', undefined, intent)
    },
  }
}

// ── §8 Staff reassign ───────────────────────────────────────────
export function useStaffActions() {
  const picking = usePickingActions()
  return picking
}

// ── §9 Notifications & prefs ────────────────────────────────────
export function useStoreNotificationActions() {
  const run = useStoreApply()
  const qc = useQueryClient()
  return {
    markNotificationRead: (id?: string) => {
      if (!id) return run(() => apiPost('/v1/store/notifications/read-all', {}), 'All notifications marked read')
      return run(() => apiPost(`/v1/store/notifications/${id}/read`, {}))
    },
    markNotificationUnread: (id: string) =>
      run(() => apiPost(`/v1/store/notifications/${id}/unread`, {}), 'Marked unread'),
    markAllRead: () => run(() => apiPost('/v1/store/notifications/read-all', {}), 'All notifications marked read'),
    setPrefs: (prefs: StoreNotificationPrefs) =>
      run(() => apiPatch('/v1/store/notification-preferences', {
        updates: (['pickingOrders', 'inventoryAlerts', 'riderApplications', 'codDeposits', 'storeStatus'] as const).map((key) => ({
          category: ({ pickingOrders: 'ORDER_UPDATES', inventoryAlerts: 'STORE_OPS', riderApplications: 'RIDING', codDeposits: 'PAYMENTS', storeStatus: 'ADMIN' } as const)[key],
          enabled: prefs[key],
        })),
      }), 'Notification preferences saved'),
    /** Cross-tab logout broadcast (AppShell guard listens on this channel). */
    broadcastLogout: () => {
      try { new BroadcastChannel('dd_store_session').postMessage('logout') } catch { /* unsupported */ }
      void qc.invalidateQueries()
    },
  }
}
