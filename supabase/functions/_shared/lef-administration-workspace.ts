export const LEF_ADMIN_WORKSPACE_ID = "88915f72-302b-4383-80af-b16f41a84cb6";

export function ownedAdministrationWorkspacePath(owner: string, select: "id" | "id,name,sharepoint_drive_id") {
  return `admin_workspaces?id=eq.${LEF_ADMIN_WORKSPACE_ID}&owner_user_id=eq.${encodeURIComponent(owner)}&select=${select}`;
}
