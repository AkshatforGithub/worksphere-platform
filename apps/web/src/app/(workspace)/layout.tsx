import { AppShell } from "@/components/layout/app-shell";

/**
 * Organization workspace for owners, project managers and members.
 * The navigation inside the shell is built per role on the server.
 */
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return <AppShell area="workspace">{children}</AppShell>;
}
