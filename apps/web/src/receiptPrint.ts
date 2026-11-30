import { formatRupiah, formatWib } from '@pondok/shared'

export type ThermalPaperWidth = '58mm' | '80mm'

export interface PrintableReceipt {
  kind: 'UMKM_SANTRI' | 'TUNAI_NON_SANTRI' | 'SETTLEMENT_UMKM' | 'TUTUP_SHIFT'
  receiptNo: string
  umkmName: string
  timestampIso: string
  title: string
  subtitle?: string
  lines: Array<{ label: string; value: string; bold?: boolean }>
  totalLabel: string
  totalAmountRupiah: number
  statusBadge: string
  footnote?: string
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function buildStudentReceiptPayload(input: {
  receiptNo: string
  umkmName: string
  studentName: string
  studentNis?: string
  className?: string
  amountRupiah: number
  status: string
  remainingBalanceRupiah?: number
  remainingDailyLimitRupiah?: number
  showBalance?: boolean
  createdAt?: string
}): PrintableReceipt {
  const lines: Array<{ label: string; value: string; bold?: boolean }> = [
    { label: 'No. Struk', value: input.receiptNo, bold: true },
    { label: 'Waktu', value: formatWib(input.createdAt ?? new Date().toISOString()) },
    { label: 'Santri', value: input.studentName, bold: true },
  ]
  if (input.className || input.studentNis) {
    lines.push({
      label: 'Kelas / NIS',
      value: `${input.className ?? '-'} / ${input.studentNis ?? '-'}`,
    })
  }
  if (input.showBalance !== false && typeof input.remainingBalanceRupiah === 'number') {
    lines.push({ label: 'Sisa Saldo', value: formatRupiah(input.remainingBalanceRupiah) })
  }
  if (typeof input.remainingDailyLimitRupiah === 'number') {
    lines.push({
      label: 'Sisa Batas/Hari',
      value: formatRupiah(input.remainingDailyLimitRupiah),
    })
  }

  return {
    kind: 'UMKM_SANTRI',
    receiptNo: input.receiptNo,
    umkmName: input.umkmName,
    timestampIso: input.createdAt ?? new Date().toISOString(),
    title: 'PONDOK TRX — STRUK BELANJA',
    subtitle: input.umkmName,
    lines,
    totalLabel: 'TOTAL BAYAR',
    totalAmountRupiah: input.amountRupiah,
    statusBadge: input.status === 'DIBATALKAN' ? 'VOID / DIBATALKAN' : 'LUNAS (NON-TUNAI)',
    footnote: 'Pembatalan salah ketik maksimal 5 menit di kasir.',
  }
}

export function printThermalViaIframe(receipt: PrintableReceipt, paperWidth: ThermalPaperWidth) {
  const widthCss = paperWidth === '58mm' ? '54mm' : '74mm'
  const pageSizeCss = paperWidth === '58mm' ? '58mm auto' : '80mm auto'

  const rowsHtml = receipt.lines
    .map(
      (l) => `
      <div class="row ${l.bold ? 'bold' : ''}">
        <span>${escapeHtml(l.label)}</span>
        <span class="val">${escapeHtml(l.value)}</span>
      </div>`,
    )
    .join('')

  const htmlDoc = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(receipt.receiptNo)}</title>
<style>
  @page { size: ${pageSizeCss}; margin: 2mm; }
  * { box-sizing: border-box; }
  body {
    width: ${widthCss};
    margin: 0 auto;
    padding: 2mm 1mm;
    font-family: "Courier New", Courier, monospace;
    font-size: ${paperWidth === '58mm' ? '11px' : '12px'};
    color: #000;
    background: #fff;
  }
  .center { text-align: center; }
  .bold { font-weight: bold; }
  .title { font-size: ${paperWidth === '58mm' ? '12px' : '13px'}; font-weight: bold; }
  .sep { border-top: 1px dashed #000; margin: 5px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; margin: 2px 0; }
  .val { text-align: right; word-break: break-word; }
  .total { font-size: ${paperWidth === '58mm' ? '14px' : '15px'}; font-weight: bold; margin: 4px 0; }
  .badge { border: 1px solid #000; padding: 2px 4px; display: inline-block; font-weight: bold; margin: 4px 0; }
  .foot { font-size: 10px; margin-top: 6px; text-align: center; }
</style>
</head>
<body>
  <div class="center title">${escapeHtml(receipt.title)}</div>
  ${receipt.subtitle ? `<div class="center">${escapeHtml(receipt.subtitle)}</div>` : ''}
  <div class="sep"></div>
  ${rowsHtml}
  <div class="sep"></div>
  <div class="row total">
    <span>${escapeHtml(receipt.totalLabel)}</span>
    <span>${escapeHtml(formatRupiah(receipt.totalAmountRupiah))}</span>
  </div>
  <div class="center"><span class="badge">${escapeHtml(receipt.statusBadge)}</span></div>
  ${receipt.footnote ? `<div class="foot">${escapeHtml(receipt.footnote)}</div>` : ''}
  <div class="foot">Terima kasih</div>
</body>
</html>`

  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  document.body.appendChild(iframe)

  const doc = iframe.contentDocument || iframe.contentWindow?.document
  if (!doc || !iframe.contentWindow) {
    iframe.remove()
    return
  }

  doc.open()
  doc.write(htmlDoc)
  doc.close()

  setTimeout(() => {
    iframe.contentWindow?.focus()
    iframe.contentWindow?.print()
    setTimeout(() => {
      iframe.remove()
    }, 1500)
  }, 100)
}

interface SerialPortLike {
  open: (opts: { baudRate: number }) => Promise<void>
  close: () => Promise<void>
  writable: WritableStream<Uint8Array> | null
}

interface NavigatorWithSerial {
  serial?: {
    requestPort: () => Promise<SerialPortLike>
  }
}

export function isWebSerialSupported(): boolean {
  return Boolean((navigator as NavigatorWithSerial).serial)
}

export async function printEscPosWebSerial(
  receipt: PrintableReceipt,
  paperWidth: ThermalPaperWidth,
): Promise<void> {
  const nav = navigator as NavigatorWithSerial
  if (!nav.serial) {
    throw new Error(
      'Browser ini belum mendukung WebSerial ESC/POS langsung. Gunakan Chrome/Edge desktop atau tombol Cetak Struk standar.',
    )
  }

  const port = await nav.serial.requestPort()
  await port.open({ baudRate: 9600 })
  if (!port.writable) {
    await port.close()
    throw new Error('Port printer tidak siap menerima data')
  }

  const cols = paperWidth === '58mm' ? 32 : 42
  const encoder = new TextEncoder()
  const chunks: number[] = []
  const pushBytes = (...b: number[]) => chunks.push(...b)
  const pushText = (txt: string) => {
    for (const byte of encoder.encode(`${txt}\n`)) {
      chunks.push(byte)
    }
  }
  const padLine = (left: string, right: string) => {
    const cleanL = left.slice(0, cols - 2)
    const cleanR = right.slice(0, cols - 2)
    const space = Math.max(1, cols - cleanL.length - cleanR.length)
    return `${cleanL}${' '.repeat(space)}${cleanR}`
  }

  // ESC @ (Initialize), Align Center
  pushBytes(0x1b, 0x40, 0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01)
  pushText(receipt.title)
  pushBytes(0x1b, 0x45, 0x00)
  if (receipt.subtitle) pushText(receipt.subtitle)
  pushBytes(0x1b, 0x61, 0x00)
  pushText('-'.repeat(cols))

  for (const l of receipt.lines) {
    pushText(padLine(l.label, l.value))
  }
  pushText('-'.repeat(cols))
  pushBytes(0x1b, 0x45, 0x01)
  pushText(padLine(receipt.totalLabel, formatRupiah(receipt.totalAmountRupiah)))
  pushBytes(0x1b, 0x45, 0x00, 0x1b, 0x61, 0x01)
  pushText(`[${receipt.statusBadge}]`)
  if (receipt.footnote) pushText(receipt.footnote)
  pushText('\n\n\n')
  // GS V 0 (Full Cut)
  pushBytes(0x1d, 0x56, 0x00)

  const writer = port.writable.getWriter()
  try {
    await writer.write(new Uint8Array(chunks))
  } finally {
    writer.releaseLock()
    await port.close()
  }
}
