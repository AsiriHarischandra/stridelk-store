export const DISTRICTS = [
  { name: "Colombo", province: "Western" },
  { name: "Gampaha", province: "Western" },
  { name: "Kalutara", province: "Western" },
  { name: "Kandy", province: "Central" },
  { name: "Matale", province: "Central" },
  { name: "Nuwara Eliya", province: "Central" },
  { name: "Galle", province: "Southern" },
  { name: "Matara", province: "Southern" },
  { name: "Hambantota", province: "Southern" },
  { name: "Jaffna", province: "Northern" },
  { name: "Kilinochchi", province: "Northern" },
  { name: "Mannar", province: "Northern" },
  { name: "Vavuniya", province: "Northern" },
  { name: "Mullaitivu", province: "Northern" },
  { name: "Batticaloa", province: "Eastern" },
  { name: "Ampara", province: "Eastern" },
  { name: "Trincomalee", province: "Eastern" },
  { name: "Kurunegala", province: "North Western" },
  { name: "Puttalam", province: "North Western" },
  { name: "Anuradhapura", province: "North Central" },
  { name: "Polonnaruwa", province: "North Central" },
  { name: "Badulla", province: "Uva" },
  { name: "Monaragala", province: "Uva" },
  { name: "Ratnapura", province: "Sabaragamuwa" },
  { name: "Kegalle", province: "Sabaragamuwa" },
] as const;

export type District = (typeof DISTRICTS)[number]["name"];

export const PROVINCES = Array.from(new Set(DISTRICTS.map((d) => d.province)));

export function isDistrict(value: unknown): value is District {
  return DISTRICTS.some((d) => d.name === value);
}

export function provinceOf(district: string) {
  return DISTRICTS.find((d) => d.name === district)?.province;
}