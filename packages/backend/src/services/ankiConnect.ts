import { AnkiConnectClient } from '@ankiniki/shared';
import { config } from '../config';
import { logger } from '../utils/logger';

export class AnkiConnectService extends AnkiConnectClient {
  constructor() {
    super({
      baseURL: config.ankiConnect.url,
      timeout: config.ankiConnect.timeout,
      logger: {
        debug: (msg, meta) => logger.debug(msg, meta),
        info: (msg, meta) => logger.info(msg, meta),
        warn: (msg, meta) => logger.warn(msg, meta),
        error: (msg, meta) => logger.error(msg, meta),
      },
    });
  }
}

export const ankiConnect = new AnkiConnectService();
