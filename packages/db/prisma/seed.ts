/**
 * Seed script: creates a deterministic dev user + workspace so the app can be
 * used immediately without a real auth flow.
 *
 * Re-run safe: uses upsert on stable IDs.
 */
import { PrismaClient, WorkspaceRole } from '@prisma/client';

const prisma = new PrismaClient();

const DEV_USER_ID = 'dev-user';
const DEV_WORKSPACE_ID = 'dev-workspace';

async function main() {
  const user = await prisma.user.upsert({
    where: { id: DEV_USER_ID },
    create: {
      id: DEV_USER_ID,
      email: 'dev@viewmark.local',
      name: 'Dev Designer',
    },
    update: {},
  });

  const workspace = await prisma.workspace.upsert({
    where: { id: DEV_WORKSPACE_ID },
    create: {
      id: DEV_WORKSPACE_ID,
      name: 'Dev Studio',
      slug: 'dev-studio',
    },
    update: {},
  });

  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: { workspaceId: workspace.id, userId: user.id },
    },
    create: {
      workspaceId: workspace.id,
      userId: user.id,
      role: WorkspaceRole.OWNER,
    },
    update: { role: WorkspaceRole.OWNER },
  });

  console.log('Seed completed.');
  console.log({ user: user.email, workspace: workspace.slug });
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
