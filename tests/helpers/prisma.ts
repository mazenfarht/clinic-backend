import { PrismaClient } from "@prisma/client";

// Fixtures, assertions and clean-up span several clinics, so they use the owner
// connection, which bypasses RLS. The application under test never does.
const prisma = new PrismaClient({
  datasourceUrl: process.env.TEST_OWNER_DATABASE_URL,
});

export default prisma;
