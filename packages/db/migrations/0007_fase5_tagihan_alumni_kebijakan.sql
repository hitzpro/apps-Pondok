-- Fase 5: Tagihan Rutin Pondok (SPP/Makan/Asrama), Kenaikan Kelas & Kebijakan Dinamis

CREATE TABLE IF NOT EXISTS tagihan_santri (
  id text PRIMARY KEY,
  bill_no text NOT NULL UNIQUE,
  student_id text NOT NULL REFERENCES santri(id),
  category text NOT NULL,
  title text NOT NULL,
  period_label text NOT NULL,
  amount_rupiah bigint NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'BELUM_BAYAR',
  payment_channel text,
  journal_id text,
  created_by_user_id text NOT NULL,
  paid_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);

CREATE TABLE IF NOT EXISTS riwayat_kenaikan_kelas (
  id text PRIMARY KEY,
  from_class_id text NOT NULL REFERENCES kelas(id),
  to_class_id text NOT NULL REFERENCES kelas(id),
  moved_count integer NOT NULL,
  note text,
  executed_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
