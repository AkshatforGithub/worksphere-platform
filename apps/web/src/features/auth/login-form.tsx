"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { FormAlert, TextField } from "@/components/ui/form-field";
import { useActionMutation } from "@/features/forms/use-action-mutation";
import { loginSchema, type LoginInput } from "@/lib/schemas";
import { signInAction } from "@/server/actions";

export type DemoAccount = { email: string; name: string; roleLabel: string };

export function LoginForm({ next, demoAccounts, demoPassword }: { next: string | null; demoAccounts: DemoAccount[]; demoPassword: string | null }) {
  const router = useRouter();
  const { register, handleSubmit, setError, setValue, formState } = useForm<LoginInput, unknown, LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });
  const { mutation, formError } = useActionMutation<LoginInput, { redirectTo: string }>(
    (input) => signInAction(input, next),
    setError,
    ({ redirectTo }) => {
      router.replace(redirectTo);
      router.refresh();
    },
  );

  return (
    <div className="flex flex-col gap-5">
      <form noValidate onSubmit={handleSubmit((v) => mutation.mutate(v))} className="flex flex-col gap-4">
        {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}
        <TextField
          label="Email"
          type="email"
          autoComplete="email"
          required
          error={formState.errors.email?.message}
          {...register("email")}
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          error={formState.errors.password?.message}
          {...register("password")}
        />
        <Button type="submit" variant="primary" loading={mutation.isPending} loadingText="signing in…">
          sign in
        </Button>
      </form>

      <fieldset className="rounded-ws border border-dashed border-line p-3">
        <legend className="px-1 font-mono text-xs text-muted">demo accounts</legend>
        {demoPassword ? (
          <p className="mb-2 px-2 text-xs text-muted">
            Synthetic accounts for the demo. Pick one to fill the form; they all use the password{" "}
            <code className="font-mono text-strong">{demoPassword}</code>.
          </p>
        ) : null}
        <ul className="flex flex-col gap-1">
          {demoAccounts.map((a) => (
            <li key={a.email}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-ws px-2 py-1.5 text-left hover:bg-surface-2"
                onClick={() => {
                  setValue("email", a.email, { shouldValidate: true });
                  if (demoPassword) setValue("password", demoPassword, { shouldValidate: true });
                }}
              >
                <span>
                  <span className="text-strong">{a.name}</span>
                  <span className="block font-mono text-[11px] text-muted">{a.email}</span>
                </span>
                <span className="text-[11px] text-accent">{a.roleLabel}</span>
              </button>
            </li>
          ))}
        </ul>
      </fieldset>
    </div>
  );
}
