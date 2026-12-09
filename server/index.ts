import type { AddressInfo } from 'node:net';
import { createBoxingMateServer } from './app.js';
import { loadServerConfig, resolveLlmStatus } from './config.js';

const config = loadServerConfig();
const server = createBoxingMateServer({ config });
const llmStatus = resolveLlmStatus(config);

server.listen(config.port, config.host, () => {
  const address = server.address();
  const activePort =
    address && typeof address === 'object'
      ? (address as AddressInfo).port
      : config.port;

  console.log(
    `[boxing-mate] listening on http://${config.host}:${activePort} (llm=${llmStatus.provider}, configured=${llmStatus.configured})`,
  );
});

function shutdown(signal: string): void {
  console.log(`[boxing-mate] received ${signal}, shutting down...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
