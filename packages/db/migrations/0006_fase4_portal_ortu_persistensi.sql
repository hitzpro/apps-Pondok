-- Fase 4: Portal Orang Tua (WALI_SANTRI) + Persistensi Runtime PostgreSQL

ALTER TABLE pengguna_staf
  ADD COLUMN IF NOT EXISTS guardian_id text REFERENCES wali(id);

CREATE TABLE IF NOT EXISTS pondok_runtime_state (
  id text PRIMARY KEY,
  state_json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
