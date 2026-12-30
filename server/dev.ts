/** `bun run dev`: the API server and Vite in one process, so Ctrl-C stops both. */
import { createServer } from 'vite'
import { DEV_PORT, onExit, startServer } from './index.ts'

const server = startServer()
const vite = await createServer()
onExit(async () => {
  server.stop()
  await vite.close()
})
await vite.listen()
console.log(`not monumental: http://localhost:${DEV_PORT}`)
