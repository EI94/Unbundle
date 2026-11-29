export const SLACK_CONTRIBUTION_ACTION_CONFIRM = "unbundle_contribution_confirm";
export const SLACK_CONTRIBUTION_ACTION_EDIT = "unbundle_contribution_edit";

export type ContributionReviewPayload = {
  d: string;
  w: string;
};

export function decodeContributionReviewValue(value: string): ContributionReviewPayload | null {
  try {
    const raw = Buffer.from(value, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const o = parsed as Record<string, unknown>;
    if (typeof o.d !== "string" || typeof o.w !== "string") return null;
    return { d: o.d, w: o.w };
  } catch {
    return null;
  }
}
