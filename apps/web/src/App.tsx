import { useEffect, useState } from 'react'

type Health = { status: string; db?: string }

export default function App() {
  const [api, setApi] = useState<Health | null>(null)
  const [db, setDb] = useState<Health | null>(null)

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then(setApi)
      .catch(() => setApi({ status: 'error' }))
    fetch('/api/health/db')
      .then((r) => r.json())
      .then(setDb)
      .catch(() => setDb({ status: 'error' }))
  }, [])

  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-2xl font-bold">Pondok TRX</h1>
      <p className="mt-4">API: {api?.status ?? '...'}</p>
      <p>Database: {db?.status ?? '...'}</p>
    </main>
  )
}