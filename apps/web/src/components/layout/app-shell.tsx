import { Suspense, type ReactNode } from "react";
import { navFor } from "@/lib/auth/access";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { Logo } from "@/components/brand/logo";
import { Badge, Skeleton } from "@/components/ui/feedback";
import { requireUser } from "@/server/auth/session";
import { listNotificationsAction, markNotificationsReadAction, signOutAction } from "@/server/actions";
import { getUnreadCount } from "@/server/data/notifications";
import { LiveConnection } from "@/features/live/live-connection";
import { NotificationBell } from "@/features/notifications/notification-bell";
import { SidebarNav } from "./sidebar-nav";
import { ThemeToggle } from "./theme-toggle";

/**
 * Shared frame for the platform console and the organization workspace.
 * The frame itself is static (prerendered); only the session-dependent parts
 * (navigation and user box) stream in behind a Suspense boundary.
 */
export function AppShell({ area, children }: { area: "platform" | "workspace"; children: ReactNode }) {
  return (
    <div className="min-h-screen md:grid md:grid-cols-[240px_1fr]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-ws focus:bg-accent focus:px-3 focus:py-2 focus:text-accent-contrast"
      >
        Skip to content
      </a>
      <aside className="flex flex-col gap-5 border-b border-line bg-sidebar p-3 md:sticky md:top-0 md:h-screen md:border-r md:border-b-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1.5">
          <Logo />
          {area === "platform" ? <Badge tone="accent">platform</Badge> : null}
        </div>
        <Suspense fallback={<NavSkeleton />}>
          <SessionNav area={area} />
        </Suspense>
      </aside>
      <div className="flex min-w-0 flex-col">
        <header className="flex items-center justify-end gap-3 border-b border-line bg-surface px-4 py-2.5 md:px-6">
          {area === "workspace" ? (
            <Suspense fallback={null}>
              <WorkspaceHeader />
            </Suspense>
          ) : null}
          <ThemeToggle />
        </header>
        <main id="main" tabIndex={-1} className="flex-1 p-4 outline-none md:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}

async function SessionNav({ area }: { area: "platform" | "workspace" }) {
  const user = await requireUser();
  return (
    <>
      {area === "workspace" && user.orgName ? (
        <div className="rounded-ws border border-line bg-surface-2 px-2.5 py-2">
          <p className="font-semibold text-strong">{user.orgName}</p>
          <p className="text-[11px] text-muted">{ROLE_LABELS[user.role]}</p>
        </div>
      ) : null}
      <SidebarNav items={navFor(user.role)} label={area === "platform" ? "platform" : "workspace"} />
      <div className="mt-auto flex items-center gap-2 border-t border-line px-1.5 pt-3">
        <span
          aria-hidden="true"
          className="grid size-7 place-items-center bg-sidebar-active font-mono text-[11px] font-bold text-accent"
        >
          {user.name.split(" ").map((p) => p[0]).join("").slice(0, 2)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-strong">{user.name}</p>
          <p className="truncate text-[11px] text-muted">{user.email}</p>
        </div>
        <form action={signOutAction}>
          <button type="submit" className="font-mono text-xs text-muted hover:text-danger">
            sign out
          </button>
        </form>
      </div>
    </>
  );
}

/** Live updates and the notification bell: workspace only, each switched on by the API's feature flags. */
async function WorkspaceHeader() {
  const user = await requireUser();
  if (!user.orgId) return null;
  return (
    <>
      {user.features.realtime ? <LiveConnection /> : null}
      <NotificationBell initialUnread={await getUnreadCount()} listAction={listNotificationsAction} markReadAction={markNotificationsReadAction} />
    </>
  );
}

function NavSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      <Skeleton className="h-12" />
      <Skeleton className="h-7" />
      <Skeleton className="h-7" />
      <Skeleton className="h-7" />
    </div>
  );
}
