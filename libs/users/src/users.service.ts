import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  defaultAppearance,
  parseAppearance,
  type AppearanceProfile,
  type VehicleAppearance,
} from '@synapse/domain';
import {
  AuthStorage,
  type AuthAccount,
  PrismaService,
} from '@synapse/database';

export type PublicUser = Omit<AuthAccount, 'passwordHash'>;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthStorage,
  ) {}

  create(
    input: Pick<AuthAccount, 'email' | 'username' | 'passwordHash'>,
  ): PublicUser {
    const { id, email, username, createdAt, updatedAt } =
      this.auth.createAccount(input);
    return { id, email, username, createdAt, updatedAt };
  }

  async getAppearance(id: string): Promise<AppearanceProfile> {
    const user = await this.prisma.vehicleProfile.findUnique({
      where: { id },
      select: { appearance: true },
    });
    const appearance = parseAppearance(user?.appearance);
    return {
      appearance: appearance ?? { ...defaultAppearance },
      customized: appearance !== null,
    };
  }

  async saveAppearance(
    id: string,
    input: VehicleAppearance,
  ): Promise<AppearanceProfile> {
    const appearance = parseAppearance(input);
    if (!appearance)
      throw new BadRequestException('Invalid vehicle appearance');
    try {
      await this.prisma.vehicleProfile.upsert({
        where: { id },
        create: { id, appearance: { ...appearance } },
        update: { appearance: { ...appearance } },
        select: { id: true },
      });
    } catch (error) {
      // A concurrent first save can insert the profile before this upsert.
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      )
        throw error;
      await this.prisma.vehicleProfile.update({
        where: { id },
        data: { appearance: { ...appearance } },
        select: { id: true },
      });
    }
    return { appearance, customized: true };
  }

  async getAppearances(
    ids: string[],
  ): Promise<ReadonlyMap<string, VehicleAppearance>> {
    const profiles = await this.prisma.vehicleProfile.findMany({
      where: { id: { in: ids } },
      select: { id: true, appearance: true },
    });
    const byId = new Map(
      profiles.map((profile) => [profile.id, profile.appearance]),
    );
    return new Map(
      ids.map((id) => [
        id,
        parseAppearance(byId.get(id)) ?? { ...defaultAppearance },
      ]),
    );
  }

  findByEmailWithPassword(email: string): AuthAccount | null {
    return this.auth.findAccountByEmail(email);
  }
}
