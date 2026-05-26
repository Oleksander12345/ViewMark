import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../prisma/prisma.service';

export type CurrentUser = {
  userId: string;
  workspaceId: string;
};

/**
 * Temporary current-user resolver: in dev we always return the seeded user
 * + workspace. Real auth will replace this by reading a session/JWT off the
 * request — the rest of the codebase only depends on this service shape.
 */
@Injectable()
export class CurrentUserService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async resolve(): Promise<CurrentUser> {
    const userId = this.config.get<string>('DEV_USER_ID') ?? 'dev-user';
    const workspaceId = this.config.get<string>('DEV_WORKSPACE_ID') ?? 'dev-workspace';

    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) {
      throw new UnauthorizedException(
        'Dev user is not a member of the dev workspace. Run `pnpm db:seed`.',
      );
    }

    return { userId, workspaceId };
  }
}
