import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { AuthStorage } from '@synapse/database';
import { PublicUser, UsersService } from '@synapse/users';
import { BUS_EVENTS, synapseBus } from '@synapse/platform';
import {
  AccessTokenPayload,
  RefreshTokenPayload,
  SessionResult,
} from '../domain/auth.types';

const missingUserHash =
  '$argon2id$v=19$m=65536,p=4,t=3$3T7Qpf19FXb9cOFGl3frwg$p2A0Y4YHmdGLUlMk9bCxbuhd+0eZm0yP3rudxGsSAWw';

@Injectable()
export class AuthService {
  constructor(
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly storage: AuthStorage,
    private readonly usersService: UsersService,
  ) {}

  async register(input: {
    email: string;
    username: string;
    password: string;
  }): Promise<SessionResult> {
    const user = this.usersService.create({
      email: input.email.trim().toLowerCase(),
      username: input.username,
      passwordHash: await argon2.hash(input.password, {
        type: argon2.argon2id,
      }),
    });

    return this.createSession(user);
  }

  async login(email: string, password: string): Promise<SessionResult> {
    const user = this.usersService.findByEmailWithPassword(
      email.trim().toLowerCase(),
    );
    const matches = await argon2.verify(
      user?.passwordHash ?? missingUserHash,
      password,
    );
    if (!user || !matches) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.createSession(user);
  }

  async refresh(refreshToken: string | undefined): Promise<SessionResult> {
    if (!refreshToken) {
      throw new UnauthorizedException('Invalid session');
    }

    const payload = await this.verifyRefreshToken(refreshToken);
    const session = this.storage.findSession(payload.sid);

    if (
      !session ||
      session.userId !== payload.sub ||
      !(await argon2.verify(session.tokenHash, refreshToken))
    ) {
      throw new UnauthorizedException('Invalid session');
    }

    return this.createSession(session.user, session);
  }

  async authenticateAccessToken(
    token: string,
  ): Promise<{ user: PublicUser; sessionId: string }> {
    const coreUrl = this.configService.get<string>('AUTH_CORE_URL');
    if (!coreUrl) return this.authenticateLocalAccessToken(token);
    const expected = await this.verifyAccessToken(token);
    const secret = this.configService.getOrThrow<string>(
      'AUTH_INTERNAL_SECRET',
    );
    const response = await fetch(
      new URL('/api/auth/internal/session', coreUrl),
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer ' + token,
          'X-Synapse-Auth-Key': secret,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      },
    ).catch(() => null);
    if (response?.status === 401)
      throw new UnauthorizedException('Authentication required');
    if (!response?.ok)
      throw new ServiceUnavailableException(
        'Authentication service is unavailable',
      );
    const result = (await response.json().catch(() => null)) as {
      user?: PublicUser;
      sessionId?: string;
    } | null;
    if (
      result?.user?.id !== expected.sub ||
      result.sessionId !== expected.sid ||
      typeof result.user.email !== 'string' ||
      typeof result.user.username !== 'string' ||
      !Number.isFinite(Date.parse(String(result.user.createdAt))) ||
      !Number.isFinite(Date.parse(String(result.user.updatedAt)))
    ) {
      throw new ServiceUnavailableException(
        'Authentication service is unavailable',
      );
    }
    return {
      user: {
        id: result.user.id,
        email: result.user.email,
        username: result.user.username,
        createdAt: new Date(result.user.createdAt),
        updatedAt: new Date(result.user.updatedAt),
      },
      sessionId: result.sessionId,
    };
  }

  async authenticateLocalAccessToken(
    token: string,
  ): Promise<{ user: PublicUser; sessionId: string }> {
    const payload = await this.verifyAccessToken(token);
    const session = this.storage.findSession(payload.sid);
    if (!session || session.userId !== payload.sub) {
      throw new UnauthorizedException('Authentication required');
    }
    const { id, email, username, createdAt, updatedAt } = session.user;
    return {
      user: { id, email, username, createdAt, updatedAt },
      sessionId: payload.sid,
    };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const payload = await this.verifyRefreshToken(refreshToken).catch(
      () => null,
    );
    if (!payload) return;
    if (this.storage.deleteSession(payload.sid, payload.sub)) {
      synapseBus.publish(BUS_EVENTS.sessionLogout, {
        userId: payload.sub,
        sessionId: payload.sid,
      });
    }
  }

  private async createSession(
    user: PublicUser,
    previousSession?: { id: string; tokenHash: string },
  ): Promise<SessionResult> {
    const publicUser: PublicUser = {
      id: user.id,
      email: user.email,
      username: user.username,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
    const sessionId = previousSession?.id ?? randomUUID();
    const refreshDays = this.configService.getOrThrow<number>(
      'JWT_REFRESH_TTL_DAYS',
    );
    const expiresAt = new Date(Date.now() + refreshDays * 86_400_000);

    const accessPayload: AccessTokenPayload = {
      sub: publicUser.id,
      sid: sessionId,
      type: 'access',
    };
    const refreshPayload: RefreshTokenPayload = {
      sub: publicUser.id,
      sid: sessionId,
      type: 'refresh',
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: this.configService.getOrThrow<number>(
          'JWT_ACCESS_TTL_SECONDS',
        ),
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
        expiresIn: refreshDays * 86_400,
        jwtid: randomUUID(),
      }),
    ]);

    const tokenHash = await argon2.hash(refreshToken, {
      type: argon2.argon2id,
    });
    if (previousSession) {
      const rotated = this.storage.rotateSession(
        sessionId,
        user.id,
        previousSession.tokenHash,
        tokenHash,
        expiresAt,
      );
      if (!rotated) throw new UnauthorizedException('Invalid session');
    } else {
      this.storage.createSession({
        id: sessionId,
        userId: user.id,
        tokenHash,
        expiresAt,
      });
    }

    return { accessToken, refreshToken, user: publicUser };
  }

  private async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    const payload = await this.jwtService
      .verifyAsync<AccessTokenPayload>(token, {
        secret: this.configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        algorithms: ['HS256'],
      })
      .catch(() => null);
    if (
      payload?.type !== 'access' ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      !payload.sub ||
      !payload.sid
    ) {
      throw new UnauthorizedException('Authentication required');
    }
    return payload;
  }

  private async verifyRefreshToken(
    token: string,
  ): Promise<RefreshTokenPayload> {
    try {
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(
        token,
        {
          secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
          algorithms: ['HS256'],
        },
      );
      if (
        payload.type !== 'refresh' ||
        typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' ||
        !payload.sub ||
        !payload.sid
      ) {
        throw new Error('Invalid refresh payload');
      }

      return payload;
    } catch {
      throw new UnauthorizedException('Invalid session');
    }
  }
}
