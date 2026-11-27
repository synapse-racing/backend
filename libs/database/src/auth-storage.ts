import {
  ConflictException,
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PrismaService } from './prisma.service';

export interface AuthAccount {
  id: string;
  email: string;
  username: string;
  passwordHash: string;
  createdAt: Date;
  updatedAt: Date;
}

interface AuthSession {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

type DateRow<T> = { [Key in keyof T]: T[Key] extends Date ? number : T[Key] };

const schemaV1 = `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY NOT NULL,
    email TEXT UNIQUE NOT NULL,
    username TEXT UNIQUE NOT NULL,
    passwordHash TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    userId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    tokenHash TEXT NOT NULL,
    expiresAt INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(userId);
  CREATE INDEX sessions_expiration ON sessions(expiresAt);
  CREATE TABLE auth_migrations (name TEXT PRIMARY KEY NOT NULL) STRICT;
  PRAGMA user_version = 1;
`;

@Injectable()
export class AuthStorage implements OnModuleInit, OnModuleDestroy {
  private connection?: DatabaseSync;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    if (process.env.AUTH_CORE_URL) return;
    const configured = process.env.AUTH_SQLITE_PATH?.trim();
    if (
      process.env.NODE_ENV === 'production' &&
      (!configured || configured === ':memory:')
    ) {
      throw new Error(
        'AUTH_SQLITE_PATH must point to persistent storage in production',
      );
    }
    const path =
      configured === ':memory:'
        ? configured
        : resolve(configured || 'data/auth.sqlite');
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      closeSync(openSync(path, 'a', 0o600));
    }
    this.connection = new DatabaseSync(path, {
      timeout: 5000,
      enableForeignKeyConstraints: true,
    });
    try {
      this.database.exec(
        'PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON',
      );
      this.transaction(() => {
        const version = this.database
          .prepare('PRAGMA user_version')
          .get()?.user_version;
        if (version === 0) this.database.exec(schemaV1);
        else if (version !== 1)
          throw new Error('Unsupported SQLite authentication schema');
      });
      await this.importLegacyMongoAuth();
    } catch (error) {
      this.onModuleDestroy();
      throw error;
    }
  }

  onModuleDestroy(): void {
    this.connection?.close();
    this.connection = undefined;
  }

  private get database(): DatabaseSync {
    if (!this.connection)
      throw new ServiceUnavailableException(
        'Authentication storage is unavailable',
      );
    return this.connection;
  }

  createAccount(
    input: Pick<AuthAccount, 'email' | 'username' | 'passwordHash'>,
  ): AuthAccount {
    const now = new Date();
    const account = {
      ...input,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    const result = this.insertAccount(account, true);
    if (result.changes !== 1)
      throw new ConflictException('Email or username is already in use');
    return account;
  }

  findAccountByEmail(email: string): AuthAccount | null {
    const row = this.database
      .prepare('SELECT * FROM accounts WHERE email = ?')
      .get(email) as DateRow<AuthAccount> | undefined;
    return row ? this.readAccount(row) : null;
  }

  findSession(id: string): (AuthSession & { user: AuthAccount }) | null {
    const row = this.database
      .prepare('SELECT * FROM sessions WHERE id = ? AND expiresAt > ?')
      .get(id, Date.now()) as DateRow<AuthSession> | undefined;
    if (!row) return null;
    const account = this.database
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(row.userId) as DateRow<AuthAccount> | undefined;
    return account
      ? {
          ...row,
          createdAt: new Date(row.createdAt),
          expiresAt: new Date(row.expiresAt),
          user: this.readAccount(account),
        }
      : null;
  }

  createSession(input: Omit<AuthSession, 'createdAt'>): void {
    this.insertSession({ ...input, createdAt: new Date() });
  }

  rotateSession(
    id: string,
    userId: string,
    oldHash: string,
    tokenHash: string,
    expiresAt: Date,
  ): boolean {
    return (
      this.database
        .prepare(
          'UPDATE sessions SET tokenHash = ?, expiresAt = ? WHERE id = ? AND userId = ? AND tokenHash = ? AND expiresAt > ?',
        )
        .run(tokenHash, expiresAt.getTime(), id, userId, oldHash, Date.now())
        .changes === 1
    );
  }

  deleteSession(id: string, userId: string): boolean {
    return (
      this.database
        .prepare('DELETE FROM sessions WHERE id = ? AND userId = ?')
        .run(id, userId).changes === 1
    );
  }

  private readAccount(row: DateRow<AuthAccount>): AuthAccount {
    return {
      ...row,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private insertAccount(user: AuthAccount, ignoreConflict = false) {
    const onConflict = ignoreConflict ? ' ON CONFLICT DO NOTHING' : '';
    return this.database
      .prepare(
        'INSERT INTO accounts (id, email, username, passwordHash, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)' +
          onConflict,
      )
      .run(
        user.id,
        user.email,
        user.username,
        user.passwordHash,
        user.createdAt.getTime(),
        user.updatedAt.getTime(),
      );
  }

  private insertSession(session: AuthSession): void {
    this.database
      .prepare(
        'INSERT INTO sessions (id, userId, tokenHash, expiresAt, createdAt) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        session.id,
        session.userId,
        session.tokenHash,
        session.expiresAt.getTime(),
        session.createdAt.getTime(),
      );
  }

  private transaction(work: () => void): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      work();
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  private async importLegacyMongoAuth(): Promise<void> {
    const migration = 'mongo-auth-v1';
    const completed = () =>
      this.database
        .prepare('SELECT 1 FROM auth_migrations WHERE name = ?')
        .get(migration);
    if (completed()) return;
    const [accounts, sessions] = await this.prisma.transaction(async (tx) => {
      const accounts = await tx.user.findMany();
      const sessions = await tx.refreshSession.findMany({
        where: {
          OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
          expiresAt: { gt: new Date() },
        },
      });
      for (const { id, appearance } of accounts) {
        if (appearance === null) continue;
        await tx.vehicleProfile.upsert({
          where: { id },
          create: { id, appearance },
          update: {},
        });
      }
      return [accounts, sessions] as const;
    });
    this.transaction(() => {
      if (completed()) return;
      for (const account of accounts) this.insertAccount(account);
      for (const session of sessions) this.insertSession(session);
      this.database
        .prepare('INSERT INTO auth_migrations (name) VALUES (?)')
        .run(migration);
    });
  }
}
