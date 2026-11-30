import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react' // biarkan sesuai bawaan template
import tailwindcss from '@tailwindcss/vite'
import type { IncomingMessage, ServerResponse } from 'node:http'

const apiPort = process.env.API_PORT?.trim() || '3100'

function apiCoreDevPlugin(): Plugin {
  return {
    name: 'pondok-api-core-dev',
    configureServer(server) {
      let disabled = process.env.USE_API_PROXY === '1'
      let appPromise: Promise<{
        server: { emit: (event: string, req: IncomingMessage, res: ServerResponse) => boolean }
      }> | null = null

      const getApp = () => {
        if (!appPromise) {
          appPromise = server.ssrLoadModule('../api-core/src/app.ts').then(async (mod) => {
            const app = await mod.buildApp({ logger: false })
            await app.ready()
            return app
          })
        }
        return appPromise
      }

      server.middlewares.use((req, res, next) => {
        if (disabled || !req.url?.startsWith('/api')) {
          return next()
        }
        getApp()
          .then((app) => {
            app.server.emit('request', req, res)
          })
          .catch(() => {
            // Pada pnpm lokal, fastify terisolasi di apps/api-core -> fallback ke proxy port 3100
            disabled = true
            next()
          })
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), apiCoreDevPlugin()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    allowedHosts: true,
  },
})