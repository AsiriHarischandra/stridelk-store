export const formatLKR = (amount: number) => `Rs. ${amount.toLocaleString("en-LK")}`;

/**
 * Exact display of a decimal LKR amount ("652.37" → "Rs. 652.37"). Takes the decimal STRING (or a
 * Decimal, via toFixed) and never goes through JavaScript floating point. No rounding of SwiftDrop amounts.
 */
export function formatLKRAmount(amount: string | { toFixed(dp: number): string }): string {
  const s = typeof amount === "string" ? amount.trim() : amount.toFixed(2);
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return `Rs. ${s}`;
  const [, sign, int, frac = ""] = m;
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}Rs. ${grouped}.${frac.padEnd(2, "0")}`;
}
