-- ============================================================
-- Control de Cuentas — Esquema SQL para Supabase (Gratis)
-- Pega todo este archivo en: Supabase Dashboard > SQL Editor > Run
-- ============================================================

-- 1. Tabla principal de cuentas vendidas
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_name text not null,
  client_name text not null,
  phone text not null,
  raw_phone text not null default '',
  country_code text not null default '58',
  purchase_date date not null,
  expiry_date date not null,
  duration_days integer not null default 30,
  remind_days integer not null default 2,
  price text not null default '',
  notes text not null default '',
  notified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint expiry_after_purchase check (expiry_date >= purchase_date),
  constraint remind_days_range check (remind_days between 0 and 30)
);

-- Índices para búsquedas rápidas por usuario y fecha de vencimiento
create index if not exists idx_accounts_user_expiry
  on public.accounts (user_id, expiry_date asc);

-- 2. Tabla de preferencias por usuario (plantilla de WhatsApp sincronizada)
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  wa_template text not null default 'Hola {cliente}, te escribo para recordarte que tu cuenta de *{cuenta}* vence el *{vence}*. ¿Deseas renovarla para mantener el servicio activo?',
  updated_at timestamptz not null default now()
);

-- 3. Trigger automático para mantener updated_at al día
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_accounts_updated_at on public.accounts;
create trigger set_accounts_updated_at
  before update on public.accounts
  for each row execute function public.handle_updated_at();

drop trigger if exists set_user_settings_updated_at on public.user_settings;
create trigger set_user_settings_updated_at
  before update on public.user_settings
  for each row execute function public.handle_updated_at();

-- 4. Seguridad por fila (RLS): cada usuario SOLO ve y modifica sus propios clientes
alter table public.accounts enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "Usuarios ven sus propias cuentas" on public.accounts;
create policy "Usuarios ven sus propias cuentas"
  on public.accounts for select
  using (auth.uid() = user_id);

drop policy if exists "Usuarios crean sus propias cuentas" on public.accounts;
create policy "Usuarios crean sus propias cuentas"
  on public.accounts for insert
  with check (auth.uid() = user_id);

drop policy if exists "Usuarios editan sus propias cuentas" on public.accounts;
create policy "Usuarios editan sus propias cuentas"
  on public.accounts for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Usuarios eliminan sus propias cuentas" on public.accounts;
create policy "Usuarios eliminan sus propias cuentas"
  on public.accounts for delete
  using (auth.uid() = user_id);

drop policy if exists "Usuarios ven sus preferencias" on public.user_settings;
create policy "Usuarios ven sus preferencias"
  on public.user_settings for select
  using (auth.uid() = user_id);

drop policy if exists "Usuarios guardan sus preferencias" on public.user_settings;
create policy "Usuarios guardan sus preferencias"
  on public.user_settings for insert
  with check (auth.uid() = user_id);

drop policy if exists "Usuarios actualizan sus preferencias" on public.user_settings;
create policy "Usuarios actualizan sus preferencias"
  on public.user_settings for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 5. Permisos explícitos para usuarios autenticados (necesario junto con RLS)
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.accounts to authenticated;
grant select, insert, update, delete on public.user_settings to authenticated;

-- 6. Habilitar sincronización en tiempo real (Celular <-> PC)
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'accounts'
  ) then
    alter publication supabase_realtime add table public.accounts;
  end if;
end $$;
