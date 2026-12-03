import type { SmsKind, SmsTemplate } from "./types";

// Direct numbers have no candidate, intake, form or workshop context.
export function templateSupportsKind(template: Pick<SmsTemplate, "kind" | "body" | "active">, kind: SmsKind) {
  return template.active && (kind === "direct" ? !/\{\{\s*\w+\s*\}\}/.test(template.body) : template.kind === kind);
}
