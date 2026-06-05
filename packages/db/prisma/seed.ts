/**
 * Seed script: creates a deterministic dev user + workspace so the app can be
 * used immediately without going through the register flow. Re-run safe;
 * uses upsert on stable IDs and never resets non-seed data.
 *
 * Dev credentials (LOCAL ONLY — never deployed):
 *   email: dev@viewmark.local
 *   password: viewmark-dev
 *
 * The password hash below was generated once with bcryptjs at cost 12.
 * Override via DEV_USER_PASSWORD before running seed if you need a
 * different one; the script re-hashes accordingly.
 */
import bcrypt from 'bcryptjs';
import { PrismaClient, WorkspaceRole } from '@prisma/client';

const prisma = new PrismaClient();

const DEV_USER_ID = 'dev-user';
const DEV_WORKSPACE_ID = 'dev-workspace';
const DEV_PASSWORD = process.env.DEV_USER_PASSWORD ?? 'viewmark-dev';

async function main() {
  const passwordHash = await bcrypt.hash(DEV_PASSWORD, 12);

  const user = await prisma.user.upsert({
    where: { id: DEV_USER_ID },
    create: {
      id: DEV_USER_ID,
      email: 'dev@viewmark.local',
      name: 'Dev Designer',
      passwordHash,
    },
    update: { passwordHash },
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
  console.log({
    user: user.email,
    workspace: workspace.slug,
    password: '(see docs/dev-auth.md)',
  });
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
