/**
 * Reusable, accessible form controls. Each control is linked to its label,
 * hint and error message (`aria-describedby`) and marks itself `aria-invalid`
 * when it has an error, so screen readers announce what is wrong.
 */
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

const controlClass =
  "w-full rounded-ws border bg-surface px-3 py-2 text-strong placeholder:text-muted aria-[invalid=true]:border-danger border-line";

type FieldProps = {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: (ids: { id: string; describedBy?: string; invalid: boolean }) => ReactNode;
};

export function Field({ label, error, hint, required, children }: FieldProps) {
  const id = useId();
  // The hint is replaced by the error, so only reference what is actually rendered.
  const hintId = hint && !error ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-strong">
        {label}
        {required ? <span aria-hidden="true" className="text-danger"> *</span> : null}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {hintId ? (
        <p id={hintId} className="text-xs text-muted">{hint}</p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-danger">{error}</p>
      ) : null}
    </div>
  );
}

type Shared = { label: string; error?: string; hint?: string };

export const TextField = forwardRef<HTMLInputElement, Shared & InputHTMLAttributes<HTMLInputElement>>(
  function TextField({ label, error, hint, required, className = "", ...rest }, ref) {
    return (
      <Field label={label} error={error} hint={hint} required={required}>
        {({ id, describedBy, invalid }) => (
          <input
            ref={ref}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            aria-required={required || undefined}
            className={`${controlClass} ${className}`}
            {...rest}
          />
        )}
      </Field>
    );
  },
);

export const TextAreaField = forwardRef<HTMLTextAreaElement, Shared & TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function TextAreaField({ label, error, hint, required, className = "", ...rest }, ref) {
    return (
      <Field label={label} error={error} hint={hint} required={required}>
        {({ id, describedBy, invalid }) => (
          <textarea
            ref={ref}
            id={id}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            aria-required={required || undefined}
            className={`${controlClass} min-h-20 ${className}`}
            {...rest}
          />
        )}
      </Field>
    );
  },
);

export const SelectField = forwardRef<
  HTMLSelectElement,
  Shared & SelectHTMLAttributes<HTMLSelectElement> & { options: readonly { value: string; label: string }[] }
>(function SelectField({ label, error, hint, required, options, className = "", ...rest }, ref) {
  return (
    <Field label={label} error={error} hint={hint} required={required}>
      {({ id, describedBy, invalid }) => (
        <select
          ref={ref}
          id={id}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          aria-required={required || undefined}
          className={`${controlClass} ${className}`}
          {...rest}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
});

/** Form-level message (server errors, success confirmations). */
export function FormAlert({ tone, children }: { tone: "error" | "success"; children: ReactNode }) {
  const styles = tone === "error" ? "border-danger bg-danger-soft text-danger" : "border-ok bg-ok-soft text-ok";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-ws border px-3 py-2 text-[13px] ${styles}`}>
      {children}
    </div>
  );
}
