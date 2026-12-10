"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { NavItem } from "@/lib/auth/access";

/**
 * Client component only because it needs the current path to mark the active
 * link. The list of items is decided on the server from the user's role.
 */
export function SidebarNav({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label={label}>
      <p className="mb-1 px-2 font-mono text-[11px] lowercase tracking-widest text-muted">{label}</p>
      <ul className="flex gap-1 overflow-x-auto md:flex-col">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={[
                  "flex items-center gap-2.5 whitespace-nowrap rounded-ws px-2.5 py-1.5",
                  active ? "bg-sidebar-active font-semibold text-accent" : "text-text hover:bg-surface-2",
                ].join(" ")}
              >
                <span aria-hidden="true" className="w-4 text-center">{item.icon}</span>
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
