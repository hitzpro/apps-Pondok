import type { FastifyInstance } from 'fastify'
import { isPgPersistenceActive, memoryStore, persistStoreToPg, pool } from '@pondok/db'
import { queueDailyWaRecapBatch, sweepExpiredCashSettlements } from '@pondok/domain'
import { getWibDateKey, getWibHour } from '@pondok/shared'
import { dispatchWhatsappQueue } from './waGateway'

let workerTimer: ReturnType<typeof setInterval> | null = null
let workerTickBusy = false

export async function runBackgroundMaintenanceTick(options?: {
  now?: Date
  forceDailyRecap?: boolean
}): Promise<{
  ranAt: string
  sweptSettlementCount: number
  dailyRecapQueuedCount: number
  waSentCount: number
  waRetriedCount: number
}> {
  const now = options?.now ?? new Date()
  const nowIso = now.toISOString()
  let mutated = false

  // 1. Sapu settlement cash UMKM yang melewati batas waktu voucher
  const expired = sweepExpiredCashSettlements(memoryStore, now)
  if (expired.length > 0) {
    mutated = true
    memoryStore.workerState.totalSweptSettlements += expired.length
    for (const exp of expired) {
      memoryStore.appendAudit({
        actorUserId: null,
        actorUsername: 'worker.system',
        actorRole: null,
        action: 'WORKER_SETTLEMENT_CASH_EXPIRED',
        targetType: 'UMKM_SETTLEMENT',
        targetId: exp.id,
        terminal: 'background-worker',
        reason: exp.rejectionReason,
        metadataJson: {
          umkmId: exp.umkmId,
          amountRupiah: Number(exp.amountRupiah),
          digitalVoucherCode: exp.digitalVoucherCode,
        },
      })
    }
  }

  // 2. Jadwal otomatis rekap harian WA pada jam WIB yang dikonfigurasi
  let dailyRecapQueuedCount = 0
  const todayWib = getWibDateKey(now)
  const currentHourWib = getWibHour(now)
  const shouldRunDailyRecap =
    options?.forceDailyRecap ||
    (memoryStore.policy.autoDailyWaRecapEnabled &&
      currentHourWib >= memoryStore.policy.dailyWaRecapHourWib &&
      memoryStore.workerState.lastDailyRecapWibDate !== todayWib)

  if (shouldRunDailyRecap) {
    const recapRes = queueDailyWaRecapBatch(memoryStore, now)
    dailyRecapQueuedCount = recapRes.queuedCount
    if (recapRes.queuedCount > 0) {
      mutated = true
      memoryStore.appendAudit({
        actorUserId: null,
        actorUsername: 'worker.system',
        actorRole: null,
        action: 'WORKER_DAILY_WA_RECAP_QUEUED',
        targetType: 'WHATSAPP_OUTBOX',
        targetId: `recap_${recapRes.todayWib}`,
        terminal: 'background-worker',
        reason: `Rekap harian otomatis WA (${recapRes.todayWib}): ${recapRes.queuedCount} santri`,
        metadataJson: recapRes,
      })
    }
  }

  // 3. Auto-kirim & retry antrean WA bila WA_GATEWAY_WEBHOOK_URL eksternal aktif
  let waSentCount = 0
  let waRetriedCount = 0
  if (process.env.WA_GATEWAY_WEBHOOK_URL?.trim()) {
    try {
      const waRes = await dispatchWhatsappQueue(memoryStore, {
        includeFailedRetry: true,
        maxAttempts: 3,
      })
      waSentCount = waRes.sentCount
      waRetriedCount = waRes.retriedCount
      if (waRes.processedCount > 0) {
        mutated = true
      }
    } catch {
      // Abaikan error konfigurasi URL saat tick background; error tetap dilaporkan saat trigger manual
    }
  }

  memoryStore.workerState.lastRunAt = nowIso
  if (mutated && isPgPersistenceActive()) {
    await persistStoreToPg(pool, memoryStore)
  }

  return {
    ranAt: nowIso,
    sweptSettlementCount: expired.length,
    dailyRecapQueuedCount,
    waSentCount,
    waRetriedCount,
  }
}

export function startBackgroundWorker(app: FastifyInstance): void {
  if (
    process.env.NODE_ENV === 'test' ||
    process.env.VITEST === 'true' ||
    process.env.DISABLE_BACKGROUND_WORKER === 'true'
  ) {
    return
  }

  if (workerTimer) return

  workerTimer = setInterval(() => {
    if (workerTickBusy) return
    workerTickBusy = true
    void runBackgroundMaintenanceTick()
      .catch((err) => {
        app.log.error(err, 'Background worker Pondok TRX mengalami kendala')
      })
      .finally(() => {
        workerTickBusy = false
      })
  }, 60_000)

  workerTimer.unref()
}

export function stopBackgroundWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer)
    workerTimer = null
  }
}
