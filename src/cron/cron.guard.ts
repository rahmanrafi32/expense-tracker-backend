import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';

/** Hashing first gives both sides the same length for timingSafeEqual. */
const digest = (value: string): Buffer =>
  createHash('sha256').update(value).digest();

@Injectable()
export class CronGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    const authorization = request.get('authorization') ?? '';
    const expectedToken = this.config.get<string>('CRON_SECRET');

    if (!expectedToken) {
      throw new Error('CRON_SECRET is not configured');
    }

    if (
      !timingSafeEqual(digest(authorization), digest(`Bearer ${expectedToken}`))
    ) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
