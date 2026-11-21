import { PrismaClient } from "@prisma/client";

/**
 * The Prisma client used by tests in place of src/lib/db.ts. It connects ONLY to TEST_DATABASE_URL, a
 * disposable database; tests never touch DATABASE_URL.
 */
const url = process.env.TEST_DATABASE_URL;

export const db: PrismaClient = url
  ? new PrismaClient({ datasources: { db: { url } } })
  : (new Proxy({}, { get: () => { throw new Error("TEST_DATABASE_URL is not set"); } }) as PrismaClient);

export const hasTestDb = !!url;
