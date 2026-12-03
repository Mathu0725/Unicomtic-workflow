import { createHash } from "node:crypto";
import type { CustomForm } from "../data/store";

// Stable across renames and secret rotations. Ambiguous codes never redirect.
export function shortFormCode(id: string) {
  return createHash("sha256").update(id).digest("base64url").slice(0, 10);
}
export function formForShortCode(forms: CustomForm[], code: string) {
  if (!/^[A-Za-z0-9_-]{10}$/.test(code)) return undefined;
  const matches = forms.filter(form => shortFormCode(form.id) === code);
  return matches.length === 1 ? matches[0] : undefined;
}
