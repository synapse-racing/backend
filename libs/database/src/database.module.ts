import { Global, Module } from '@nestjs/common';
import { AuthStorage } from './auth-storage';
import { PrismaService } from './prisma.service';

@Global()
@Module({
  providers: [PrismaService, AuthStorage],
  exports: [PrismaService, AuthStorage],
})
export class DatabaseModule {}
