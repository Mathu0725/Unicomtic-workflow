// GSM extension characters consume two septets; Unicode uses UTF-16 code units.
const gsm = new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
const gsmExt = new Set(Array.from("^{}\\[~]|€\f"));

export function smsSegments(value: string) {
  const chars = Array.from(value), unicode = chars.some(ch => !gsm.has(ch) && !gsmExt.has(ch));
  const length = unicode ? value.length : chars.reduce((n, ch) => n + (gsmExt.has(ch) ? 2 : 1), 0);
  const singleLimit = unicode ? 70 : 160, multipartLimit = unicode ? 67 : 153;
  let segments = length === 0 ? 0 : 1, used = length;
  if (length > singleLimit) {
    segments = 1; used = 0;
    for (const ch of chars) {
      const size = unicode ? ch.length : gsmExt.has(ch) ? 2 : 1;
      if (used + size > multipartLimit) { segments++; used = 0; }
      used += size;
    }
  }
  const remaining = (length <= singleLimit ? singleLimit : multipartLimit) - used;
  return { encoding: unicode ? "Unicode" : "GSM-7", length, segments, remaining, singleLimit, multipartLimit };
}
