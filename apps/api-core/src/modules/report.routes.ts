import type { FastifyInstance } from 'fastify'
import { isPgPersistenceActive, memoryStore } from '@pondok/db'
import { getGoldenRuleSummary } from '@pondok/domain'
import { LEDGER_ACCOUNT_TYPES } from '@pondok/shared'
import { isTotpRequiredInRuntime, requireRoles } from '../plugins/auth'

export async function registerReportRoutes(api: FastifyInstance) {
  api.get('/reports/financial', async (req, reply) => {
    const ctx = await requireRoles(req, reply, [
      'ADMIN_KEUANGAN',
      'STAF_KEUANGAN',
      'PIMPINAN',
    ])
    if (!ctx) return

    const goldenRule = getGoldenRuleSummary(memoryStore)

    const trialBalance = LEDGER_ACCOUNT_TYPES.map((accountType) => {
      const matching = Array.from(memoryStore.ledgerAccounts.values()).filter(
        (a) => a.type === accountType,
      )
      const totalRupiah = matching.reduce((sum, a) => sum + Number(a.balanceRupiah), 0)
      return {
        accountType,
        accountCount: matching.length,
        totalBalanceRupiah: totalRupiah,
      }
    })

    const topups = Array.from(memoryStore.topups.values()).filter((t) => t.status === 'TERVERIFIKASI')
    const cashTopupTotal = topups
      .filter((t) => t.type === 'TUNAI')
      .reduce((sum, t) => sum + Number(t.amountRupiah), 0)
    const bankTopupTotal = topups
      .filter((t) => t.type !== 'TUNAI')
      .reduce((sum, t) => sum + Number(t.amountRupiah), 0)

    const settlements = Array.from(memoryStore.umkmSettlements.values()).filter(
      (s) => s.status === 'DISETUJUI',
    )
    const cashSettlementTotal = settlements
      .filter((s) => s.channel === 'KAS_PONDOK')
      .reduce((sum, s) => sum + Number(s.amountRupiah), 0)
    const bankSettlementTotal = settlements
      .filter((s) => s.channel === 'REKENING_BANK')
      .reduce((sum, s) => sum + Number(s.amountRupiah), 0)

    const collectiveWithdrawals = Array.from(memoryStore.collectiveWithdrawals.values()).filter(
      (w) => w.status === 'DICAIRKAN' || w.status === 'SELESAI',
    )
    const cashCollectiveTotal = collectiveWithdrawals
      .filter((w) => w.channel === 'KAS_PONDOK')
      .reduce((sum, w) => sum + Number(w.amountRupiah), 0)
    const bankCollectiveTotal = collectiveWithdrawals
      .filter((w) => w.channel === 'REKENING_BANK')
      .reduce((sum, w) => sum + Number(w.amountRupiah), 0)

    const umkmRecap = Array.from(memoryStore.umkmMerchants.values()).map((u) => {
      const acc = memoryStore.ledgerAccounts.get(u.ledgerAccountId)
      const studentSales = Array.from(memoryStore.umkmTransactions.values()).filter(
        (t) => t.umkmId === u.id && t.status === 'SELESAI',
      )
      const voidCount = Array.from(memoryStore.umkmTransactions.values()).filter(
        (t) => t.umkmId === u.id && t.status === 'DIBATALKAN',
      ).length
      const cashSales = Array.from(memoryStore.umkmCashSales.values()).filter(
        (c) => c.umkmId === u.id,
      )
      const settledTotal = settlements
        .filter((s) => s.umkmId === u.id)
        .reduce((sum, s) => sum + Number(s.amountRupiah), 0)

      return {
        umkmId: u.id,
        name: u.name,
        category: u.category,
        studentSalesCount: studentSales.length,
        studentSalesRupiah: studentSales.reduce((sum, t) => sum + Number(t.amountRupiah), 0),
        voidCount,
        cashNonStudentRupiah: cashSales.reduce((sum, c) => sum + Number(c.amountRupiah), 0),
        settledTotalRupiah: settledTotal,
        outstandingBalanceRupiah: Number(acc?.balanceRupiah ?? 0n),
      }
    })

    const collectiveRecap = Array.from(memoryStore.collectiveFunds.values()).map((f) => {
      const colAcc = memoryStore.ledgerAccounts.get(f.collectiveAccountId)
      const collectedTotal = memoryStore.collectiveContributions
        .filter((c) => c.fundId === f.id)
        .reduce((sum, c) => sum + Number(c.amountRupiah), 0)
      const withdrawnTotal = collectiveWithdrawals
        .filter((w) => w.fundId === f.id)
        .reduce((sum, w) => sum + Number(w.amountRupiah), 0)
      return {
        id: f.id,
        name: f.name,
        collectedTotalRupiah: collectedTotal,
        withdrawnTotalRupiah: withdrawnTotal,
        currentBalanceRupiah: Number(colAcc?.balanceRupiah ?? 0n),
      }
    })

    const simFlag = process.env.PAYMENT_SIMULATOR_ENABLED?.trim().toLowerCase()
    const paymentSimulatorEnabled =
      simFlag === 'false' || simFlag === '0'
        ? false
        : simFlag === 'true' || simFlag === '1'
          ? true
          : process.env.NODE_ENV !== 'production'

    const photoStorageMode =
      process.env.PHOTO_STORAGE_MODE?.trim().toLowerCase() === 'disk' ? 'disk' : 'inline'

    return {
      generatedAt: new Date().toISOString(),
      goldenRule: {
        totalLiabilitiesRupiah: Number(goldenRule.totalLiabilities),
        totalAssetsRupiah: Number(goldenRule.totalAssets),
        discrepancyRupiah: Number(goldenRule.discrepancy),
        isBalanced: goldenRule.isBalanced,
      },
      trialBalance,
      cashVsBankFlow: {
        cashTopupRupiah: cashTopupTotal,
        bankTopupRupiah: bankTopupTotal,
        cashSettlementOutRupiah: cashSettlementTotal,
        bankSettlementOutRupiah: bankSettlementTotal,
        cashCollectiveOutRupiah: cashCollectiveTotal,
        bankCollectiveOutRupiah: bankCollectiveTotal,
      },
      umkmRecap,
      collectiveRecap,
      readiness: {
        persistenceMode: isPgPersistenceActive() ? 'postgresql' : 'memory',
        databaseUrlConfigured: Boolean(process.env.DATABASE_URL?.trim()),
        totp2faEnabled: isTotpRequiredInRuntime(),
        paymentSimulatorEnabled,
        bankWebhookSecretConfigured: Boolean(process.env.BANK_WEBHOOK_SECRET?.trim()),
        waGatewayConfigured: Boolean(process.env.WA_GATEWAY_WEBHOOK_URL?.trim()),
        photoStorageMode,
      },
    }
  })
}
