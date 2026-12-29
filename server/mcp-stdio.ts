import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openDesk } from './setup.ts';
import { mcpServer } from './mcp.ts';

// Standard output carries the protocol, so anything else goes to standard error.
console.log = console.error;
const desk = await openDesk();
await mcpServer(desk).connect(new StdioServerTransport());
