import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { AuthSessionDto } from '@viewmark/contracts';
import { loginSchema, registerSchema, type LoginInput, type RegisterInput } from '@viewmark/shared';
import type { Request, Response } from 'express';

import { ZodValidationPipe } from '../../common/zod.pipe';
import { AuthGuard } from './auth.guard';
import { AuthService, SESSION_COOKIE_NAME, type AuthenticatedRequestContext } from './auth.service';

/**
 * Cookies are HTTP-only + SameSite=Lax + Secure in production. With the
 * Next.js `/api/*` rewrites the browser sees web and API as same-origin
 * (`localhost:3000`), so Lax works in dev without `Secure`. In prod we
 * assume the deployment terminates TLS in front of both apps under one
 * hostname, so the cookie is set with `secure: true`.
 */
function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  });
}

type ReqWithUser = Request & { user?: AuthenticatedRequestContext };

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly guard: AuthGuard,
  ) {}

  @Post('register')
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionDto> {
    const { session, payload } = await this.auth.register(body);
    setSessionCookie(res, session.token, session.expiresAt);
    return payload;
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSessionDto> {
    const { session, payload } = await this.auth.login(body);
    setSessionCookie(res, session.token, session.expiresAt);
    return payload;
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: ReqWithUser, @Res({ passthrough: true }) res: Response): Promise<void> {
    // Don't require a valid session for logout — clearing the cookie should
    // always succeed so the user can recover from a server-side revocation.
    const session = await this.guard.tryResolve(req);
    const sessionId = session?.sessionId ?? null;
    await this.auth.logout(sessionId);
    clearSessionCookie(res);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async me(@Req() req: ReqWithUser): Promise<AuthSessionDto> {
    if (!req.user) throw new UnauthorizedException();
    return this.auth.me(req.user.userId);
  }
}
