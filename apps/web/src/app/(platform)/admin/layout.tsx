import { AppShell } from "@/components/layout/app-shell";

/** Platform-admin console: cross-tenant, no organization context. */
export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return <AppShell area="platform">{children}</AppShell>;
}
