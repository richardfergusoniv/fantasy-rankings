import { type api, DashboardSnapshotConflict, type ApiResponse } from "./api";

type Bootstrap = ApiResponse<typeof api, "getDashboardSections">;
type Section = ApiResponse<typeof api, "getDashboardSection">;

export function assertSnapshotSection(section: Section, version: string | null): void {
  if (section.data != null && (!version || section.snapshotVersion !== version)) {
    throw new DashboardSnapshotConflict("Dashboard snapshot changed.");
  }
}

export function assertBootstrapSnapshot(bootstrap: Bootstrap): Bootstrap {
  const meta = bootstrap.sections.meta;
  if (meta?.section === "meta" && meta.data && meta.data.asOf !== bootstrap.snapshotVersion) {
    throw new DashboardSnapshotConflict("Dashboard snapshot changed.");
  }
  for (const section of Object.values(bootstrap.sections)) {
    assertSnapshotSection(section, bootstrap.snapshotVersion);
  }
  return bootstrap;
}

/** Retry a version conflict once, bypassing the per-view cache on the retry. */
export async function retrySnapshotConflict<T>(
  attempt: () => Promise<T>,
  recover: () => Promise<T>,
): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof DashboardSnapshotConflict)) throw error;
    return recover();
  }
}
