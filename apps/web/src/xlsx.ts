// Pembaca file Excel (.xlsx) ringan tanpa dependensi eksternal (ZIP + XML standar)

interface ZipEntryMeta {
  fileName: string
  method: number
  compressedSize: number
  localHeaderOffset: number
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8)
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  )
}

function parseZipDirectory(bytes: Uint8Array): Map<string, ZipEntryMeta> {
  // Cari End of Central Directory (0x06054b50) dari akhir file
  const minOffset = Math.max(0, bytes.length - 65_557)
  let eocdOffset = -1
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new Error('File bukan arsip Excel (.xlsx) yang valid')
  }

  const totalEntries = readUint16LE(bytes, eocdOffset + 10)
  const cdOffset = readUint32LE(bytes, eocdOffset + 16)
  const decoder = new TextDecoder('utf-8')
  const entries = new Map<string, ZipEntryMeta>()

  let ptr = cdOffset
  for (let i = 0; i < totalEntries && ptr + 46 <= bytes.length; i++) {
    const sig = readUint32LE(bytes, ptr)
    if (sig !== 0x02014b50) break

    const method = readUint16LE(bytes, ptr + 10)
    const compressedSize = readUint32LE(bytes, ptr + 20)
    const nameLen = readUint16LE(bytes, ptr + 28)
    const extraLen = readUint16LE(bytes, ptr + 30)
    const commentLen = readUint16LE(bytes, ptr + 32)
    const localHeaderOffset = readUint32LE(bytes, ptr + 42)

    const nameBytes = bytes.subarray(ptr + 46, ptr + 46 + nameLen)
    const fileName = decoder.decode(nameBytes)

    entries.set(fileName, {
      fileName,
      method,
      compressedSize,
      localHeaderOffset,
    })

    ptr += 46 + nameLen + extraLen + commentLen
  }

  return entries
}

async function readZipEntryText(bytes: Uint8Array, entry: ZipEntryMeta): Promise<string> {
  const lh = entry.localHeaderOffset
  if (lh + 30 > bytes.length || readUint32LE(bytes, lh) !== 0x04034b50) {
    throw new Error(`Header file rusak di dalam .xlsx (${entry.fileName})`)
  }
  const nameLen = readUint16LE(bytes, lh + 26)
  const extraLen = readUint16LE(bytes, lh + 28)
  const dataStart = lh + 30 + nameLen + extraLen
  const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize)

  if (entry.method === 0) {
    return new TextDecoder('utf-8').decode(compressed)
  }
  if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Browser tidak mendukung pembacaan file .xlsx (DecompressionStream)')
    }
    const copy = new Uint8Array(compressed.length)
    copy.set(compressed)
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return await new Response(stream).text()
  }
  throw new Error(`Metode kompresi ZIP tidak didukung (${entry.method})`)
}

function colLettersToIndex(cellRef: string): number {
  const match = /^([A-Za-z]+)/.exec(cellRef)
  if (!match) return -1
  const letters = match[1]!.toUpperCase()
  let index = 0
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64)
  }
  return index - 1
}

function parseSharedStrings(xmlText: string): string[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml')
  const siNodes = Array.from(doc.getElementsByTagName('si'))
  return siNodes.map((si) => {
    const tNodes = Array.from(si.getElementsByTagName('t'))
    return tNodes.map((t) => t.textContent ?? '').join('')
  })
}

function findFirstWorksheetPath(entries: Map<string, ZipEntryMeta>): string | null {
  if (entries.has('xl/worksheets/sheet1.xml')) {
    return 'xl/worksheets/sheet1.xml'
  }
  const sheetPaths = Array.from(entries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort()
  return sheetPaths[0] ?? null
}

export async function readXlsxFirstSheet(file: File): Promise<string[][]> {
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Ukuran file Excel maksimal 10 MB')
  }
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  const entries = parseZipDirectory(bytes)

  const sheetPath = findFirstWorksheetPath(entries)
  if (!sheetPath) {
    throw new Error('Tidak ditemukan worksheet di dalam file Excel (.xlsx)')
  }

  let sharedStrings: string[] = []
  const sharedEntry = entries.get('xl/sharedStrings.xml')
  if (sharedEntry) {
    const ssXml = await readZipEntryText(bytes, sharedEntry)
    sharedStrings = parseSharedStrings(ssXml)
  }

  const sheetXml = await readZipEntryText(bytes, entries.get(sheetPath)!)
  const doc = new DOMParser().parseFromString(sheetXml, 'application/xml')
  const rowNodes = Array.from(doc.getElementsByTagName('row'))

  const rows: string[][] = []
  for (const rowNode of rowNodes) {
    const cellNodes = Array.from(rowNode.getElementsByTagName('c'))
    const rowValues: string[] = []
    let fallbackCol = 0

    for (const cell of cellNodes) {
      const refAttr = cell.getAttribute('r') ?? ''
      const colIdx = refAttr ? colLettersToIndex(refAttr) : fallbackCol
      const targetIdx = colIdx >= 0 ? colIdx : fallbackCol
      fallbackCol = targetIdx + 1

      while (rowValues.length <= targetIdx) {
        rowValues.push('')
      }

      const cellType = cell.getAttribute('t') ?? ''
      let value = ''
      if (cellType === 's') {
        const vText = cell.getElementsByTagName('v')[0]?.textContent ?? ''
        const ssIdx = Number(vText)
        value = Number.isInteger(ssIdx) && ssIdx >= 0 ? (sharedStrings[ssIdx] ?? '') : ''
      } else if (cellType === 'inlineStr') {
        const tNodes = Array.from(cell.getElementsByTagName('t'))
        value = tNodes.map((t) => t.textContent ?? '').join('')
      } else {
        value = cell.getElementsByTagName('v')[0]?.textContent ?? ''
      }

      rowValues[targetIdx] = value.trim()
    }

    if (rowValues.some((v) => v.length > 0)) {
      rows.push(rowValues)
    }
  }

  return rows
}
