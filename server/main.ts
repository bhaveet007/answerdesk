import { join } from 'node:path';
import { openDesk } from './setup.ts';
import { createHttp } from './http.ts';

const desk = await openDesk();
const port = Number(process.env['PORT'] ?? 8787);
const host = process.env['HOST'] ?? '127.0.0.1';
const mcpToken = process.env['ANSWERDESK_MCP_TOKEN'];
const server = createHttp(desk, { staticDir: join(import.meta.dirname, '..', 'web', 'dist-server'), ...(mcpToken ? { mcpToken } : {}) });
server.listen(port, host, () => {
  console.log(`Answerdesk is at http://${host}:${port}`);
  console.log(`Writers: ${desk.writers.map((w) => w.label).join(', ')}. MCP over HTTP is ${mcpToken ? 'on at /mcp' : 'off; set ANSWERDESK_MCP_TOKEN to turn it on'}.`);
});
const stop = () => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
