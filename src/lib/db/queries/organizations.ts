import { eq, and } from "drizzle-orm";
import { db } from "..";
import {
  organizations,
  memberships,
  type NewOrganization,
} from "../schema";

export async function createOrganization(
  data: NewOrganization,
  userId: string
) {
  const [org] = await db.insert(organizations).values(data).returning();
  await db.insert(memberships).values({
    userId,
    organizationId: org.id,
    role: "exec_sponsor",
  });
  return org;
}

export async function getOrganizationsByUser(userId: string) {
  return db
    .select({
      organization: organizations,
      membership: memberships,
    })
    .from(memberships)
    .innerJoin(organizations, eq(memberships.organizationId, organizations.id))
    .where(eq(memberships.userId, userId));
}

export async function getUserMembership(userId: string, orgId: string) {
  const [membership] = await db
    .select()
    .from(memberships)
    .where(
      and(eq(memberships.userId, userId), eq(memberships.organizationId, orgId))
    )
    .limit(1);
  return membership ?? null;
}
