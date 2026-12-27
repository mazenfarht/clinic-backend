// src/shared/utils/clinicSlug.ts
//
// The slug identifies a clinic at login. It is derived from the clinic name
// once, when the clinic is created, and does not change on rename. The same
// rule is used by the backfill in the clinic_slug migration.

export function slugifyClinicName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "");
}
