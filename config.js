/* GYMK Coach — public frontend config.
   Supabase project: gymk-coach (ref ogshjpunpjktmphoogya, eu-central-1).
   This publishable/anon key is public frontend config, safe to publish only
   because Row Level Security (RLS) is enabled on every table.
   NEVER put the service_role/secret key, database password, or any SMS
   secret in this file. */
window.GYMK_CONFIG = {
  SUPABASE_URL: "https://ogshjpunpjktmphoogya.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_wo4O1iIm5D-Pbbdkuh73DQ_nZvxuN2b",
  APP_BASE_URL: "" // leave empty = current origin + pathname (works for pilot, staging, localhost)
};
