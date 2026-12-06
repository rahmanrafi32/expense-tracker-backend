import type { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import {
  ALLOWED_ORIGINS,
  csrfProtection,
} from './common/middleware/csrf.middleware';

/**
 * Express's `trust proxy`, from TRUST_PROXY (default `loopback`): the API runs
 * behind a reverse proxy on the same VM, so the client's IP (which rate limits
 * key on) comes from its X-Forwarded-For. Only a local proxy is trusted, so a
 * client reaching the port directly can't choose its own IP.
 */
export function trustProxySetting(value?: string): boolean | number | string {
  const setting = value?.trim() || 'loopback';
  if (setting === 'true') return true;
  if (setting === 'false') return false;
  return /^\d+$/.test(setting) ? Number(setting) : setting;
}

/** HTTP-level setup shared by the server and the tests that boot the app. */
export function configureApp(
  app: NestExpressApplication,
  config: ConfigService,
): void {
  app.set('trust proxy', trustProxySetting(config.get<string>('TRUST_PROXY')));
  app.enableCors({ origin: [...ALLOWED_ORIGINS], credentials: true });
  app.use(cookieParser());
  app.use(csrfProtection);
}
