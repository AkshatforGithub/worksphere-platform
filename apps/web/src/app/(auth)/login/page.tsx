import type { Metadata } from "next";
import { Suspense } from "react";
import { Logo } from "@/components/brand/logo";
import { Badge, Card, Skeleton } from "@/components/ui/feedback";
import { LoginForm } from "@/features/auth/login-form";
import { safeNextPath } from "@/lib/auth/access";
import { ROLE_LABELS } from "@/lib/auth/roles";
import type { Role } from "@/lib/auth/roles";
import { api } from "@/server/api/client";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main id="main" className="grid min-h-screen place-items-center p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-between">
          <Logo size={32} />
          <Badge tone="warn">demo data</Badge>
        </div>
        <Card className="p-6">
          <h1 className="mb-1 text-lg font-semibold">sign in</h1>
          <p className="mb-5 text-muted">
            Sign in with your work email and password.
          </p>
          <Suspense fallback={<Skeleton className="h-64" />}>
            <LoginFormWithParams searchParams={searchParams} />
          </Suspense>
        </Card>
      </div>
    </main>
  );
}

async function LoginFormWithParams({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const { next } = await searchParams;
  // MOCK: listing accounts is only acceptable because these are synthetic demo users.
  // If the API is unreachable the form still renders; sign-in then shows a clear error.
  const accounts = await api<{ data: { email: string; name: string; role: Role }[]; meta?: { password: string } }>("/auth/demo-accounts").catch(() => ({ data: [], meta: undefined }));
  const demoAccounts = accounts.data.map((u) => ({ email: u.email, name: u.name, roleLabel: ROLE_LABELS[u.role] }));
  return <LoginForm next={safeNextPath(typeof next === "string" ? next : null)} demoAccounts={demoAccounts} demoPassword={accounts.meta?.password ?? null} />;
}
