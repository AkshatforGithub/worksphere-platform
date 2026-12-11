"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { FormAlert, SelectField, TextField } from "@/components/ui/form-field";
import { useActionMutation } from "@/features/forms/use-action-mutation";
import { ROLE_LABELS } from "@/lib/auth/roles";
import type { ActionResult } from "@/lib/action-result";
import { inviteMemberSchema, type InviteMemberInput, type InviteMemberValues } from "@/lib/schemas";

const ROLE_OPTIONS = [
  { value: "member", label: ROLE_LABELS.member },
  { value: "project_manager", label: ROLE_LABELS.project_manager },
  { value: "auditor", label: ROLE_LABELS.auditor },
] as const;

/** The action is a prop so the form can be tested without a server. */
export function InviteMemberForm({
  action,
}: {
  action: (input: InviteMemberValues) => Promise<ActionResult<{ email: string }>>;
}) {
  const router = useRouter();
  const [invited, setInvited] = useState<string | null>(null);
  const { register, handleSubmit, setError, reset, formState } = useForm<InviteMemberInput, unknown, InviteMemberValues>({
    resolver: zodResolver(inviteMemberSchema),
    defaultValues: { email: "", role: "member" },
  });
  const { mutation, formError } = useActionMutation<InviteMemberInput, { email: string }, InviteMemberValues>(action, setError, ({ email }) => {
    setInvited(email);
    reset();
    router.refresh();
  });

  return (
    <form
      noValidate
      aria-label="Invite member"
      onSubmit={handleSubmit((v) => {
        setInvited(null);
        mutation.mutate(v);
      })}
      className="flex flex-col gap-3"
    >
      {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}
      {invited ? <FormAlert tone="success">Invitation recorded for {invited}.</FormAlert> : null}
      <TextField label="Email" type="email" required autoComplete="off" error={formState.errors.email?.message} {...register("email")} />
      <SelectField label="Role" required options={ROLE_OPTIONS} error={formState.errors.role?.message} {...register("role")} />
      <Button type="submit" variant="primary" loading={mutation.isPending} loadingText="inviting…">
        send invite
      </Button>
    </form>
  );
}
