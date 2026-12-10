"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { FormAlert, TextAreaField, TextField } from "@/components/ui/form-field";
import { useActionMutation } from "@/features/forms/use-action-mutation";
import { createProjectSchema, type CreateProjectInput, type CreateProjectValues } from "@/lib/schemas";
import { createProjectAction } from "@/server/actions";

export function CreateProjectForm() {
  const router = useRouter();
  const [created, setCreated] = useState<string | null>(null);
  const { register, handleSubmit, setError, reset, formState } = useForm<CreateProjectInput, unknown, CreateProjectValues>({
    resolver: zodResolver(createProjectSchema),
    defaultValues: { name: "", key: "", description: "", dueDate: "" },
  });
  const { mutation, formError } = useActionMutation<CreateProjectInput, { id: string }, CreateProjectValues>(
    createProjectAction,
    setError,
    (_data, input) => {
      setCreated(input.name);
      reset();
      router.refresh();
    },
  );
  const errors = formState.errors;

  return (
    <form
      noValidate
      aria-label="Create project"
      onSubmit={handleSubmit((v) => {
        setCreated(null);
        mutation.mutate(v);
      })}
      className="flex flex-col gap-3"
    >
      {formError ? <FormAlert tone="error">{formError}</FormAlert> : null}
      {created ? <FormAlert tone="success">Project “{created}” created.</FormAlert> : null}
      <TextField label="Name" required error={errors.name?.message} {...register("name")} />
      <TextField
        label="Key"
        required
        hint="2–6 letters, used in task ids (e.g. WS-142)"
        error={errors.key?.message}
        className="uppercase"
        {...register("key")}
      />
      <TextAreaField label="Description" error={errors.description?.message} {...register("description")} />
      <TextField label="Due date" type="date" error={errors.dueDate?.message} {...register("dueDate")} />
      <Button type="submit" variant="primary" loading={mutation.isPending} loadingText="creating…">
        + create project
      </Button>
    </form>
  );
}
