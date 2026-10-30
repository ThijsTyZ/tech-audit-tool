#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import dotenv from 'dotenv';

import { selectAiProvider, setNonInteractiveMode } from './shared';
import { createMcpServer } from '../server/mcpServer';

dotenv.config({ quiet: true });

async function main(): Promise<void> {
  // stdout carries the MCP protocol: route all logging (audit progress included) to stderr.
  // eslint-disable-next-line no-console -- redirecting, not logging
  console.log = console.error;
  // eslint-disable-next-line no-console -- redirecting, not logging
  console.info = console.error;
  // Never prompt: stdin belongs to the MCP client.
  setNonInteractiveMode(true);

  const aiService = await selectAiProvider({});
  const server = createMcpServer({
    defaultProjectPath: process.cwd(),
    ...(aiService === undefined ? {} : { aiService }),
  });
  await server.connect(new StdioServerTransport());
  console.error('tech-audit MCP server running on stdio');
}

// eslint-disable-next-line unicorn/prefer-top-level-await -- build output is CommonJS
main().catch((error: unknown) => {
  console.error('tech-audit MCP server failed:', error);
  process.exitCode = 1;
});
