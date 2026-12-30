-- Amberflo. Uruchom po schema.sql i shipping-orders-upgrade.sql.
-- W Vault dodaj klucz Resend (Sending access) pod nazwą amberflo_resend.
begin;
create extension if not exists pg_net with schema extensions;
create schema if not exists amberflo_private;
revoke all on schema amberflo_private from public, anon, authenticated;

-- Dostęp do przypisania telefonu ma tylko właściciel projektu (SQL Editor).
create table if not exists amberflo_private.phones (
  user_id uuid primary key references public.admin_users(id) on delete cascade,
  factor_id uuid unique not null,
  approved_at timestamptz not null default now()
);
create table if not exists amberflo_private.sessions (
  id uuid primary key,
  user_id uuid not null,
  factor_id uuid not null,
  started_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  closed boolean not null default false
);
create table if not exists amberflo_private.events (
  id uuid primary key default gen_random_uuid(),
  happened_at timestamptz not null default now(),
  kind text not null check (kind in ('login','product','shipping')),
  actor uuid,
  item text,
  old_price numeric,
  new_price numeric,
  request_id bigint
);
-- Dostęp tylko przez funkcje właściciela. Bez reguł dla klientów RLS odmawia dostępu.
alter table amberflo_private.phones enable row level security;
alter table amberflo_private.sessions enable row level security;
alter table amberflo_private.events enable row level security;
revoke all on all tables in schema amberflo_private from public, anon, authenticated;
revoke insert, update, delete, truncate on public.admin_users from public, anon, authenticated;
grant select on public.admin_users to authenticated;
alter table public.admin_users enable row level security;
drop policy if exists "Admin can see own role" on public.admin_users;
create policy "Admin can see own role" on public.admin_users
  for select to authenticated using (id = auth.uid());

-- Sprawdź sesję u źródła, także po wylogowaniu lub wycofaniu telefonu.
create or replace function amberflo_private.current_phone() returns uuid
language sql stable security definer set search_path = '' as $$
  select p.factor_id
  from amberflo_private.phones p
  join public.admin_users a on a.id = p.user_id
  join auth.sessions s on s.user_id = p.user_id and s.factor_id = p.factor_id
  join auth.mfa_factors f on f.id = p.factor_id and f.user_id = p.user_id
  where p.user_id = auth.uid() and s.id = (auth.jwt()->>'session_id')::uuid
    and s.aal = 'aal2' and auth.jwt()->>'aal' = 'aal2'
    and (auth.jwt()->'amr') @> '[{"method":"password"}]'::jsonb
    and f.factor_type = 'totp' and f.status = 'verified'
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from amberflo_private.sessions
    where id = (auth.jwt()->>'session_id')::uuid and user_id = auth.uid()
      and factor_id = amberflo_private.current_phone()
      and not closed and last_seen > now() - interval '15 minutes'
  )
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated, anon;

-- Ten sam warunek obowiązuje przy bezpośrednim wywołaniu API.
-- Dodatkowe reguły restrykcyjne chronią przed starszymi, zbyt szerokimi zasadami.
do $$
declare t text;
begin
  foreach t in array array['products','shipping_methods','orders','reviews'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke truncate on public.%I from public, anon, authenticated', t);
    execute format('drop policy if exists "Amberflo admin MFA" on public.%I', t);
    if t in ('orders','reviews') then
      execute format('create policy "Amberflo admin MFA" on public.%I as restrictive for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
    else
      execute format('create policy "Amberflo admin MFA" on public.%I as restrictive for all to authenticated using (active or public.is_admin()) with check (public.is_admin())', t);
      execute format('drop policy if exists "Amberflo admin delete" on public.%I', t);
      execute format('create policy "Amberflo admin delete" on public.%I as restrictive for delete to authenticated using (public.is_admin())', t);
      execute format('drop policy if exists "Amberflo admin update" on public.%I', t);
      execute format('create policy "Amberflo admin update" on public.%I as restrictive for update to authenticated using (public.is_admin()) with check (public.is_admin())', t);
    end if;
  end loop;
end $$;
revoke all on public.orders from public, anon;
revoke insert, update, delete on public.products, public.shipping_methods from public, anon;
revoke update, delete on public.reviews from public, anon;
grant select on public.products, public.shipping_methods to anon;
grant select,insert,update,delete on public.products, public.orders, public.shipping_methods, public.reviews to authenticated;

-- Każda nowa sesja wymaga świeżego logowania. Odświeżenie tokena nie
-- reaktywuje zamkniętej albo przeterminowanej sesji.
create or replace function public.admin_activity() returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  phone uuid := amberflo_private.current_phone();
  sid uuid := (auth.jwt()->>'session_id')::uuid;
begin
  if phone is null then return false; end if;
  insert into amberflo_private.sessions(id,user_id,factor_id)
    select sid,auth.uid(),phone from auth.sessions
    where id = sid and created_at > now() - interval '15 minutes'
    on conflict do nothing;
  if found then
    insert into amberflo_private.events(kind,actor) values ('login',auth.uid());
    return true;
  end if;
  update amberflo_private.sessions set last_seen = now()
    where id = sid and user_id = auth.uid() and factor_id = phone
      and not closed and last_seen > now() - interval '15 minutes';
  return found;
end $$;
create or replace function public.admin_close() returns void
language sql security definer set search_path = '' as $$
  update amberflo_private.sessions set closed = true
    where id = (auth.jwt()->>'session_id')::uuid and user_id = auth.uid()
$$;

create or replace function amberflo_private.record_price() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'products' then
    insert into amberflo_private.events(kind,actor,item,old_price,new_price)
      values ('product',auth.uid(),new.name_pl,old.price,new.price);
  else
    insert into amberflo_private.events(kind,actor,item,old_price,new_price)
      values ('shipping',auth.uid(),new.name_pl,old.price_cents/100.0,new.price_cents/100.0);
  end if;
  return new;
end $$;
drop trigger if exists amberflo_product_prices on public.products;
create trigger amberflo_product_prices after update on public.products
  for each row when (old.price is distinct from new.price)
  execute function amberflo_private.record_price();
drop trigger if exists amberflo_shipping_prices on public.shipping_methods;
create trigger amberflo_shipping_prices after update on public.shipping_methods
  for each row when (old.price_cents is distinct from new.price_cents)
  execute function amberflo_private.record_price();

-- Klucz wyłącznie w Vault. Resend dostaje tekst, nigdy HTML pochodzący z formularzy.
-- Nie blokuj obsługi zamówień przy awarii usługi pocztowej.
create or replace function amberflo_private.queue_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  api_key text;
  title text;
  message text;
begin
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'amberflo_resend';
  if nullif(trim(api_key),'') is null then return new; end if;
  title := case when new.kind='login' then 'Logowanie do panelu'
                when new.kind='product' then 'Zmiana ceny produktu' else 'Zmiana ceny dostawy' end;
  message := title || E' Amberflo\n' ||
    to_char(new.happened_at at time zone 'Europe/Warsaw','DD.MM.YYYY HH24:MI:SS') || ' (Polska)' ||
    E'\nKonto: ' || coalesce(new.actor::text,'operacja systemowa / SQL');
  if new.kind <> 'login' then
    message := message || E'\n' || left(new.item,180) || E'\n' ||
      round(new.old_price,2) || ' zł → ' || round(new.new_price,2) || ' zł';
  end if;
  new.request_id := net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Content-Type','application/json',
      'Authorization','Bearer ' || api_key,'Idempotency-Key','amberflo-' || new.id),
    body := jsonb_build_object('from','Amberflo <zamowienia@amberflo.pl>',
      'to',jsonb_build_array('biuroamberflo@gmail.com'),'subject','[Amberflo] ' || title,
      'text',message || E'\n\nJeśli nie rozpoznajesz tej czynności, zablokuj dostęp w Supabase i zmień hasło.'),
    timeout_milliseconds := 10000
  );
  return new;
exception when others then
  new.request_id := null;
  raise warning 'Amberflo: nie udało się zlecić wysyłki powiadomienia';
  return new;
end $$;
drop trigger if exists amberflo_alert on amberflo_private.events;
create trigger amberflo_alert before insert on amberflo_private.events
  for each row execute function amberflo_private.queue_alert();

create or replace function public.admin_history(page_number integer default 0)
returns table (event_time timestamptz, kind text, actor uuid, item text,
               old_price numeric, new_price numeric, mail_status text)
language sql stable security definer set search_path = '' as $$
  select e.happened_at,e.kind,e.actor,e.item,e.old_price,e.new_price,
    case when e.request_id is null then 'Brak zlecenia'
         when r.status_code between 200 and 299 then 'Przyjęto w Resend'
         when r.id is not null then 'Błąd wysyłki'
         when e.happened_at > now() - interval '1 minute' then 'Oczekuje'
         else 'Sprawdź w Resend' end
  from amberflo_private.events e
  left join net._http_response r on r.id=e.request_id
  where (select public.is_admin())
  order by e.happened_at desc,e.id desc limit 31 offset greatest(page_number,0)::bigint * 30
$$;

revoke all on all functions in schema amberflo_private from public, anon, authenticated;
revoke all on function public.admin_activity(), public.admin_close(), public.admin_history(integer) from public, anon;
grant execute on function public.admin_activity(), public.admin_close(), public.admin_history(integer) to authenticated;
notify pgrst, 'reload schema';
commit;
