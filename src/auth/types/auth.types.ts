import { type User } from '@prisma/client';

export type UserValidationResult = Omit<User, 'password'>;

export interface JwtPayload {
  sub: string;
}

export interface JwtValidationPayload {
  sub: string;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
}
