"use client";

import { useMutation } from "@tanstack/react-query";
import type { FieldValues, Path, UseFormSetError } from "react-hook-form";
import type { ActionResult } from "@/lib/action-result";

const NETWORK_MESSAGE = "We couldn't reach the server. Check your connection and try again.";

/**
 * Wraps a server action in a TanStack Query mutation and turns its result into
 * form state: field errors go onto the fields, anything else becomes one
 * form-level message. Thrown errors (network, crash) never show raw details.
 */
export function useActionMutation<TFields extends FieldValues, TData, TSubmit = TFields>(
  action: (input: TSubmit) => Promise<ActionResult<TData>>,
  setError: UseFormSetError<TFields>,
  onSuccess: (data: TData, input: TSubmit) => void,
) {
  const mutation = useMutation({
    mutationFn: action,
    onSuccess: (result, input) => {
      if (result.ok) {
        onSuccess(result.data, input);
        return;
      }
      for (const [field, message] of Object.entries(result.fieldErrors ?? {})) {
        setError(field as Path<TFields>, { type: "server", message });
      }
    },
  });

  const result = mutation.data;
  const formError = mutation.isError
    ? NETWORK_MESSAGE
    : result && !result.ok && !result.fieldErrors
      ? result.message
      : null;

  return { mutation, formError };
}
