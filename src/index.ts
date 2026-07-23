import { buildServer } from './server.js';
import { config } from './config.js';
import { logger } from './lib/logger.js';

const app = buildServer();
app.listen(config.port, () => {
  logger.info('agent-session-router listening', { port: config.port, dataDir: config.dataDir });
});
