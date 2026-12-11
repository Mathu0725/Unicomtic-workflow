import type { MetaTemplate } from "./templates";

export function validWebsiteButton(url: string) {
  try {
    if (/[{}]/.test(url.replace(/\{\{1\}\}$/, ""))) return false;
    const first = new URL(url.replace(/\{\{1\}\}$/, "a")), second = new URL(url.replace(/\{\{1\}\}$/, "b"));
    return first.protocol === "https:" && !first.username && !first.password && first.hostname === second.hostname;
  } catch { return false; }
}

export function dynamicUrlButtons(template: MetaTemplate) {
  return template.components.filter(component => component.type.toUpperCase() === "BUTTONS").flatMap(component => (component.buttons || []).map((button, index) => ({ ...button, index })).filter(button => button.type === "URL" && button.url?.endsWith("{{1}}")));
}
