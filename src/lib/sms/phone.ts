export function normalizeSmsPhone(value: string) {
  const n = value.replace(/[\s()\-]/g, "").replace(/^(?:\+94|0094|94)/, "0");
  return /^07\d{8}$/.test(n) ? `94${n.slice(1)}` : "";
}
