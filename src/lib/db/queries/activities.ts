import { eq, inArray, or, sql } from "drizzle-orm";
import { db } from "..";
import {
  activities,
  activityDependencies,
} from "../schema";

export async function getActivitiesByDepartment(departmentId: string) {
  return db
    .select()
    .from(activities)
    .where(eq(activities.departmentId, departmentId))
    .orderBy(activities.createdAt);
}

export async function getActivitiesByWorkspace(workspaceId: string) {
  return db
    .select()
    .from(activities)
    .where(eq(activities.workspaceId, workspaceId))
    .orderBy(activities.createdAt);
}

/**
 * Le dipendenze che toccano le attività di un'unità, in un verso o nell'altro. Gli id vanno con `inArray`: un array JS
 * dentro `ANY(${…})` diventa `ANY(($1, $2))`, che PostgreSQL rifiuta («malformed array literal» con un'attività,
 * «op ANY/ALL (array) requires array on right side» con due o più).
 */
export async function getDependenciesByDepartment(departmentId: string) {
  const deptActivities = await getActivitiesByDepartment(departmentId);
  const activityIds = deptActivities.map((a) => a.id);
  if (activityIds.length === 0) return [];

  return db
    .select()
    .from(activityDependencies)
    .where(
      or(
        inArray(activityDependencies.sourceActivityId, activityIds),
        inArray(activityDependencies.targetActivityId, activityIds)
      )
    );
}

export async function getActivityOverviewStats(workspaceId: string) {
  const [row] = await db
    .select({
      total: sql<number>`cast(count(*) as integer)`,
      classified: sql<number>`cast(count(*) filter (where ${activities.classification} is not null) as integer)`,
      automate: sql<number>`cast(count(*) filter (where ${activities.classification} in ('automate', 'automatable')) as integer)`,
      differentiate: sql<number>`cast(count(*) filter (where ${activities.classification} in ('differentiate', 'differentiating', 'augmentable')) as integer)`,
      innovate: sql<number>`cast(count(*) filter (where ${activities.classification} in ('innovate', 'emerging_opportunity')) as integer)`,
    })
    .from(activities)
    .where(eq(activities.workspaceId, workspaceId));

  return {
    total: Number(row?.total ?? 0),
    classified: Number(row?.classified ?? 0),
    automate: Number(row?.automate ?? 0),
    differentiate: Number(row?.differentiate ?? 0),
    innovate: Number(row?.innovate ?? 0),
  };
}
