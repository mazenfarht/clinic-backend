import appPrisma from "../src/config/database";
import ownerPrisma from "./helpers/prisma";

afterAll(async () => {
  await appPrisma.$disconnect();
  await ownerPrisma.$disconnect();
});
