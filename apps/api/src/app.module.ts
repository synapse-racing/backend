import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  AppController,
  AppService,
  httpLoggerOptions,
  validateLocalAuthEnvironment,
} from '@synapse/platform';
import { DatabaseModule } from '@synapse/database';
import { AuthModule } from '@synapse/auth';
import { TrainingModule } from '@synapse/training';
import { MultiplayerModule } from '@synapse/rooms';
import { GarageModule } from '@synapse/garage';

@Module({
  imports: [
    ConfigModule.forRoot({
      cache: true,
      isGlobal: true,
      validate: validateLocalAuthEnvironment,
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        pinoHttp: httpLoggerOptions(configService.get<string>('NODE_ENV')),
      }),
    }),
    ThrottlerModule.forRoot([
      { name: 'network', ttl: 60_000, limit: 100 },
      {
        ttl: 60_000,
        limit: 100,
      },
    ]),
    DatabaseModule,
    AuthModule,
    TrainingModule,
    MultiplayerModule,
    GarageModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
