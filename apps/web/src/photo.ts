const SAFE_RASTER_DATA_URL = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/

export function isSafeStudentImageUrl(url: string | null | undefined): boolean {
  if (!url) return false
  const trimmed = url.trim()
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed.length <= 500 && !/[\s<>"'`]/.test(trimmed)
  }
  if (trimmed.startsWith('data:image/')) {
    return trimmed.length <= 450_000 && SAFE_RASTER_DATA_URL.test(trimmed)
  }
  return false
}

const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp'])

export async function readAndCompressStudentPhotoFile(file: File): Promise<string> {
  if (!ALLOWED_IMAGE_MIME.has(file.type.toLowerCase())) {
    throw new Error('Format file harus JPG, PNG, atau WebP (SVG tidak diperbolehkan).')
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Ukuran file foto maksimal 5 MB.')
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('Gagal membaca file gambar'))
      }
    }
    reader.onerror = () => reject(new Error('Gagal membaca file gambar'))
    reader.readAsDataURL(file)
  })

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('File gambar tidak dapat dibuka atau rusak'))
    el.src = rawDataUrl
  })

  const maxSide = 360
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1))
  const targetW = Math.max(1, Math.round((img.width || maxSide) * scale))
  const targetH = Math.max(1, Math.round((img.height || maxSide) * scale))

  const canvas = document.createElement('canvas')
  canvas.width = targetW
  canvas.height = targetH
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Browser tidak mendukung pemrosesan gambar')
  }
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, targetW, targetH)
  ctx.drawImage(img, 0, 0, targetW, targetH)

  const compressed = canvas.toDataURL('image/jpeg', 0.82)
  if (!isSafeStudentImageUrl(compressed)) {
    throw new Error('Ukuran foto setelah kompresi masih terlalu besar. Pilih foto lain.')
  }
  return compressed
}
