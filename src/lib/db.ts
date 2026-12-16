import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

// Single Prisma instance per process; hot-reload in dev reuses the global.
// Runtime uses the POOLED Supabase URL; migrations use DIRECT_URL (prisma.config.ts).
const globalForPrisma = globalThis as unknown as {
  prismaByClass?: Map<typeof PrismaClient, PrismaClient>;
};

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    // An empty string is falsy to `pg`, which then silently connects to
    // 127.0.0.1:5432 instead of erroring — surface the real problem instead.
    throw new Error(
      "DATABASE_URL is not set — cannot create a Prisma client. Check the environment variables for this deploy context.",
    );
  }
  // Optional pool cap (the test suite sets it so parallel test files stay
  // within the database's connection limit); unset means pg's default.
  const max = Number(process.env.DATABASE_POOL_MAX) || undefined;
  const adapter = new PrismaPg({ connectionString, ...(max ? { max } : {}) });
  return new PrismaClient({ adapter });
}

// Dev: one client per PrismaClient class. `prisma generate` (e.g. after a new
// migration) gives a new class on the next hot reload, and a client from the
// old class does not know the new models (`db.newModel` is undefined), so the
// new class gets its own client. Next also loads this module in several
// bundles (server components, actions, …), each with its own class; they
// share nothing, so an old client is never disconnected here: another bundle
// may still be using it. An unused one's idle connections time out by
// themselves.
const clients = (globalForPrisma.prismaByClass ??= new Map());

export const db: PrismaClient = clients.get(PrismaClient) ?? createClient();

if (process.env.NODE_ENV !== "production") clients.set(PrismaClient, db);
