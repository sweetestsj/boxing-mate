import type { AddressInfo } from 'node:net';
import { createBoxingMateServer } from './app.js';
import {
  loadServerConfig,
  resolveLlmStatus,
  resolveTtsStatus,
} from './config.js';

const config = loadServerConfig();
const server = createBoxingMateServer({ config });
const llmStatus = resolveLlmStatus(config);
const ttsStatus = resolveTtsStatus(config);

server.listen(config.port, config.host, () => {
  const address = server.address();
  const activePort =
    address && typeof address === 'object'
      ? (address as AddressInfo).port
      : config.port;

  console.log(
    `[boxing-mate] listening on http://${config.host}:${activePort}${config.basePath}/ (llm=${llmStatus.provider}:${llmStatus.configured}, tts=${ttsStatus.provider}:${ttsStatus.configured})`,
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
