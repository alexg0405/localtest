// Runs Roomside's server from your Roomside folder, as `npm run dev` does, for the desktop app (electron/main.mjs). The
// app starts this with Electron's own Node, and it stops when the app does.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const folder = process.argv[2];
const port = Number(process.argv[3]);   // the app's ROOMSIDE_PORT; vite.config.ts's 5173 otherwise
try {
  const { createServer } = await import(pathToFileURL(join(folder, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
  const server = await createServer({ root: folder, configFile: join(folder, 'vite.config.ts'), ...(port && port !== 5173 ? { server: { port } } : {}) });
  await server.listen();
  server.printUrls();
  process.send?.({ ready: true });
  process.on('disconnect', () => { void server.close().finally(() => process.exit(0)); });   // the app quit
} catch (error) {
  console.error(error);
  const exit = () => process.exit(1);
  if (process.send) process.send({ error: error instanceof Error ? error.message : String(error) }, exit);   // exit once the app has it
  else exit();
}
