import { useCallback, useState } from "react";

type ValidatableElement = HTMLInputElement | HTMLTextAreaElement;

/** Join non-empty ARIA IDs into a space-separated `aria-describedby` value. */
export function describeIds(
  ...ids: Array<string | false | null | undefined>
): string | undefined {
  const present = ids.filter((id): id is string => Boolean(id));
  return present.length ? present.join(" ") : undefined;
}

export interface FormFieldSpec<K extends string> {
  key: K;
  name: string;
  customMessage?: string;
}

/**
 * Post-interaction form validation state synchronized with HTML constraint
 * validation, `aria-invalid`, `aria-describedby`, and first-invalid focus routing.
 */
export function useFormValidation<K extends string>() {
  const [errors, setErrors] = useState<Partial<Record<K, string>>>({});

  const getError = useCallback(
    (key: K): string | undefined =>
      Object.hasOwn(errors, key) ? errors[key] : undefined,
    [errors],
  );

  const validateField = useCallback(
    (key: K, el: ValidatableElement, customMessage?: string): boolean => {
      if (customMessage !== undefined) {
        el.setCustomValidity(customMessage);
      }
      const valid = el.validity.valid;
      const message = valid
        ? undefined
        : el.validationMessage || "Check this field.";
      setErrors((prev) => {
        const current = Object.hasOwn(prev, key) ? prev[key] : undefined;
        if (current === message) return prev;
        const next = { ...prev };
        if (message === undefined) {
          delete next[key];
        } else {
          next[key] = message;
        }
        return next;
      });
      return valid;
    },
    [],
  );

  const validateForm = useCallback(
    (form: HTMLFormElement, fields: Array<FormFieldSpec<K>>): boolean => {
      let firstInvalid: ValidatableElement | null = null;
      const nextErrors: Partial<Record<K, string>> = {};
      for (const { key, name, customMessage } of fields) {
        const item = form.elements.namedItem(name);
        if (!(
          item instanceof HTMLInputElement ||
          item instanceof HTMLTextAreaElement
        )) {
          continue;
        }
        if (customMessage !== undefined) {
          item.setCustomValidity(customMessage);
        }
        if (!item.validity.valid) {
          nextErrors[key] = item.validationMessage || "Check this field.";
          if (!firstInvalid) {
            firstInvalid = item;
          }
        }
      }
      setErrors(nextErrors);
      if (firstInvalid) {
        firstInvalid.focus();
        return false;
      }
      return true;
    },
    [],
  );

  const clearErrors = useCallback(() => setErrors({}), []);

  return {
    getError,
    validateField,
    validateForm,
    clearErrors,
  };
}

export function confirmCustomMessage(
  nextConfirm: string,
  nextPassword: string,
): string {
  return nextConfirm && nextConfirm !== nextPassword
    ? "The passwords do not match."
    : "";
}

export function FieldError({ id, error }: { id: string; error?: string }) {
  return error ? (
    <small id={id} className="field-error">
      {error}
    </small>
  ) : null;
}
