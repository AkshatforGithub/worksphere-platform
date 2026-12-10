import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { navFor } from "@/lib/auth/access";
import { SidebarNav } from "./sidebar-nav";

let pathname = "/projects/p_platform";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

describe("SidebarNav", () => {
  it("renders the owner's navigation including Members", () => {
    render(<SidebarNav items={navFor("org_owner")} label="workspace" />);
    const nav = screen.getByRole("navigation", { name: "workspace" });
    expect(within(nav).getByRole("link", { name: /members/i })).toHaveAttribute("href", "/members");
  });

  it("does not offer Members or the admin console to a member", () => {
    render(<SidebarNav items={navFor("member")} label="workspace" />);
    expect(screen.queryByRole("link", { name: /members/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /organizations/i })).not.toBeInTheDocument();
  });

  it("marks the current section with aria-current, including nested pages", () => {
    pathname = "/projects/p_platform";
    render(<SidebarNav items={navFor("project_manager")} label="workspace" />);
    expect(screen.getByRole("link", { name: /projects/i })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: /overview/i })).not.toHaveAttribute("aria-current");
  });
});
