import type { InMemoryPondokStore, WhatsappOutboxRecord } from '@pondok/db'
import { processWhatsappOutboxBatch } from '@pondok/domain'
import type { WaGatewayProvider } from '@pondok/shared'

export function validateExternalWebhookUrl(rawUrl: string): URL {
  const safeUrl = new URL(rawUrl)
  if (safeUrl.protocol !== 'https:' && safeUrl.protocol !== 'http:') {
    throw new Error('WA_GATEWAY_WEBHOOK_URL harus memakai skema http/https')
  }
  const host = safeUrl.hostname.toLowerCase()
  const isBlockedPrivateHost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  if (isBlockedPrivateHost) {
    throw new Error('WA_GATEWAY_WEBHOOK_URL tidak boleh mengarah ke jaringan privat/lokal')
  }
  return safeUrl
}

function getConfiguredProvider(): WaGatewayProvider {
  const raw = process.env.WA_GATEWAY_PROVIDER?.trim().toLowerCase()
  if (raw === 'fonnte' || raw === 'wablas' || raw === 'meta') return raw
  return 'generic'
}

function normalizePhone62(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.startsWith('0')) return `62${digits.slice(1)}`
  return digits
}

function buildVendorRequest(
  provider: WaGatewayProvider,
  item: WhatsappOutboxRecord,
  apiKey: string,
): { headers: Record<string, string>; body: Record<string, unknown> } {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (apiKey) {
    headers.Authorization = provider === 'fonnte' || provider === 'wablas' ? apiKey : `Bearer ${apiKey}`
  }

  const targetPhone = normalizePhone62(item.whatsappNumber)

  if (provider === 'fonnte') {
    return {
      headers,
      body: {
        target: targetPhone,
        message: item.messageText,
        countryCode: '62',
      },
    }
  }

  if (provider === 'wablas') {
    return {
      headers,
      body: {
        phone: targetPhone,
        message: item.messageText,
      },
    }
  }

  if (provider === 'meta') {
    return {
      headers,
      body: {
        messaging_product: 'whatsapp',
        to: targetPhone,
        type: 'text',
        text: { body: item.messageText },
      },
    }
  }

  return {
    headers,
    body: {
      id: item.id,
      to: targetPhone,
      guardianName: item.guardianName,
      eventType: item.eventType,
      message: item.messageText,
    },
  }
}

export async function dispatchWhatsappQueue(
  store: InMemoryPondokStore,
  options?: {
    ids?: string[]
    includeFailedRetry?: boolean
    maxAttempts?: number
  },
): Promise<{
  processedCount: number
  sentCount: number
  failedCount: number
  retriedCount: number
  mode: 'simulation' | 'gateway'
  provider: WaGatewayProvider
}> {
  const gatewayRaw = process.env.WA_GATEWAY_WEBHOOK_URL?.trim() || ''
  const provider = getConfiguredProvider()

  if (!gatewayRaw) {
    const res = processWhatsappOutboxBatch(store, options?.ids)
    return {
      processedCount: res.processedCount,
      sentCount: res.sentCount,
      failedCount: 0,
      retriedCount: 0,
      mode: 'simulation',
      provider,
    }
  }

  const safeGatewayUrl = validateExternalWebhookUrl(gatewayRaw)
  const apiKey = process.env.WA_GATEWAY_API_KEY?.trim() || ''
  const idSet = options?.ids && options.ids.length > 0 ? new Set(options.ids) : null
  const maxAttempts = options?.maxAttempts ?? 3

  let processedCount = 0
  let sentCount = 0
  let failedCount = 0
  let retriedCount = 0
  const nowIso = new Date().toISOString()

  for (const item of store.whatsappOutbox) {
    const isQueued = item.status === 'TERJADWAL'
    const isRetryable =
      Boolean(options?.includeFailedRetry) &&
      item.status === 'GAGAL' &&
      item.attempts < maxAttempts

    if (!isQueued && !isRetryable) continue
    if (idSet && !idSet.has(item.id)) continue

    if (isRetryable) retriedCount += 1
    processedCount += 1
    item.attempts += 1

    const reqSpec = buildVendorRequest(provider, item, apiKey)
    try {
      const resp = await fetch(safeGatewayUrl.toString(), {
        method: 'POST',
        headers: reqSpec.headers,
        body: JSON.stringify(reqSpec.body),
        signal: AbortSignal.timeout(5000),
      })
      if (!resp.ok) {
        item.status = 'GAGAL'
        item.lastError = `HTTP ${resp.status}`
        failedCount += 1
      } else {
        item.status = 'TERKIRIM_SIMULASI'
        item.sentAt = nowIso
        item.lastError = null
        sentCount += 1
      }
    } catch (err) {
      item.status = 'GAGAL'
      item.lastError = err instanceof Error ? err.message : 'Timeout/Gagal koneksi gateway WA'
      failedCount += 1
    }
  }

  store.workerState.totalRetriedWa += retriedCount
  return {
    processedCount,
    sentCount,
    failedCount,
    retriedCount,
    mode: 'gateway',
    provider,
  }
}
