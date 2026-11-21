export const DISTRICTS = [
  { name: "Colombo", code: "CMB", province: "Western" },
  { name: "Gampaha", code: "GAM", province: "Western" },
  { name: "Kalutara", code: "KAL", province: "Western" },
  { name: "Kandy", code: "KDY", province: "Central" },
  { name: "Matale", code: "MTL", province: "Central" },
  { name: "Nuwara Eliya", code: "NUE", province: "Central" },
  { name: "Galle", code: "GAL", province: "Southern" },
  { name: "Matara", code: "MAT", province: "Southern" },
  { name: "Hambantota", code: "HAM", province: "Southern" },
  { name: "Jaffna", code: "JAF", province: "Northern" },
  { name: "Kilinochchi", code: "KIL", province: "Northern" },
  { name: "Mannar", code: "MAN", province: "Northern" },
  { name: "Vavuniya", code: "VAV", province: "Northern" },
  { name: "Mullaitivu", code: "MUL", province: "Northern" },
  { name: "Batticaloa", code: "BAT", province: "Eastern" },
  { name: "Ampara", code: "AMP", province: "Eastern" },
  { name: "Trincomalee", code: "TRI", province: "Eastern" },
  { name: "Kurunegala", code: "KUR", province: "North Western" },
  { name: "Puttalam", code: "PUT", province: "North Western" },
  { name: "Anuradhapura", code: "ANU", province: "North Central" },
  { name: "Polonnaruwa", code: "POL", province: "North Central" },
  { name: "Badulla", code: "BAD", province: "Uva" },
  { name: "Monaragala", code: "MON", province: "Uva" },
  { name: "Ratnapura", code: "RAT", province: "Sabaragamuwa" },
  { name: "Kegalle", code: "KEG", province: "Sabaragamuwa" },
] as const;

export type District = (typeof DISTRICTS)[number]["name"];

export const PROVINCES = Array.from(new Set(DISTRICTS.map((d) => d.province)));

export function isDistrict(value: unknown): value is District {
  return DISTRICTS.some((d) => d.name === value);
}

/** SwiftDrop district codes (SwiftDrop pricing migration V202611131400): one hub per district. */
export function districtCode(district: string) {
  return DISTRICTS.find((d) => d.name === district)?.code;
}

export function districtByCode(code: string) {
  return DISTRICTS.find((d) => d.code === code.toUpperCase());
}

export function provinceOf(district: string) {
  return DISTRICTS.find((d) => d.name === district)?.province;
}
/**
 * Checkout hint: the district the CITY field names, if it is exactly one of the 25 district names and differs
 * from the chosen delivery district. Only the city field is compared, whole value only: town names repeat across
 * districts (e.g. Makandura) and street names often carry other districts' names (e.g. "Galle Road, Colombo 3").
 * Advisory only: the chosen district always decides the delivery.
 */
export function cityNamesOtherDistrict(city: string, chosenDistrict: string): District | null {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  const named = DISTRICTS.find((d) => norm(d.name) === norm(city));
  if (!named || !chosenDistrict || named.name === chosenDistrict) return null;
  return named.name;
}
