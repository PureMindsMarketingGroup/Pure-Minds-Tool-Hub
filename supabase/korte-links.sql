-- =============================================================================
-- korte-links.sql — de URL Verkorter van de Tool Hub (Supabase)
-- -----------------------------------------------------------------------------
-- Opnieuw draaien kan: alles is idempotent. Draait na teambieb.sql (de teamlijst
-- en is_team_member() staan daar): npm run supabase doet ze allebei.
--
--   public.short_links       een korte link: slug -> lange URL, met een looptijd van
--                            14, 30, 45 of 60 dagen (tot en met de laatste dag,
--                            Nederlandse tijd), wie hem maakte en hoe vaak erop geklikt is
--   public.open_short_link() waar gaat een korte link heen? De server van de hub
--                            (uploads/api/go.js) vraagt het zonder inloggen
--
-- Alleen een ingelogde collega van de teamlijst maakt, ziet en stopt links (Row
-- Level Security). Wie geen account heeft, krijgt alleen het doel van die ene slug,
-- en alleen zolang de link werkt. Een link die meer dan 30 dagen verlopen of
-- gestopt is, ruimt de database 's nachts op; een verlopen slug kun je meteen
-- opnieuw kiezen.
-- =============================================================================

create table if not exists public.short_links (
  slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 40 and slug not in ('api', 'www')),
  url text not null check (length(url) <= 2000 and url ~* '^https?://([a-z0-9-]+\.)+[a-z0-9-]{2,}(:[0-9]{1,5})?([/?#][^[:space:]]*)?$'),
  days int not null check (days in (14, 30, 45, 60)),
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text,
  expires_at timestamptz not null,
  stopped_at timestamptz,
  stopped_by_name text,
  clicks int not null default 0,
  last_click_at timestamptz
);
create index if not exists short_links_created on public.short_links (created_at desc);
alter table public.short_links enable row level security;

-- Wie, wanneer en tot wanneer zet de database zelf (niet te vervalsen vanuit de browser). Zonder
-- slug kiest hij een code van 6 tekens zonder letters die op elkaar lijken (geen 0/o, 1/l/i).
-- Een eigen slug van een link die verlopen of gestopt is, maakt plaats voor de nieuwe.
create or replace function public.short_links_stamp()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  alphabet constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
  bytes bytea;
begin
  if tg_op = 'UPDATE' then
    -- Stoppen en weer aanzetten (de rest kan het team niet aanpassen, zie de grants hieronder).
    -- Ook een klik komt hier langs: die verandert stopped_at niet.
    if new.stopped_at is null then
      new.stopped_by_name := null;
    elsif old.stopped_at is null then
      new.stopped_at := now();
      new.stopped_by_name := (select t.name from public.team t where t.email = lower(coalesce(auth.jwt() ->> 'email', '')));
    else
      new.stopped_at := old.stopped_at;
      new.stopped_by_name := old.stopped_by_name;
    end if;
    return new;
  end if;

  new.created_at := now();
  new.created_by := auth.uid();
  new.created_by_name := (select t.name from public.team t where t.email = lower(coalesce(auth.jwt() ->> 'email', '')));
  new.clicks := 0;
  new.last_click_at := null;
  new.stopped_at := null;
  new.stopped_by_name := null;
  -- 30 dagen = vandaag plus 30 hele dagen: hij werkt tot middernacht na de laatste dag
  new.expires_at := (date_trunc('day', now() at time zone 'Europe/Amsterdam') + (new.days + 1) * interval '1 day') at time zone 'Europe/Amsterdam';

  if coalesce(new.slug, '') = '' then
    loop
      bytes := extensions.gen_random_bytes(6);
      new.slug := '';
      for i in 0..5 loop
        new.slug := new.slug || substr(alphabet, get_byte(bytes, i) % 31 + 1, 1);
      end loop;
      exit when not exists (select 1 from public.short_links s where s.slug = new.slug);
    end loop;
  else
    new.slug := lower(new.slug);
    delete from public.short_links s where s.slug = new.slug and (s.expires_at <= now() or s.stopped_at is not null);
  end if;
  return new;
end;
$$;
revoke execute on function public.short_links_stamp() from public, anon, authenticated;
drop trigger if exists short_links_stamp on public.short_links;
create trigger short_links_stamp before insert or update on public.short_links
  for each row execute function public.short_links_stamp();

drop policy if exists "team ziet korte links" on public.short_links;
drop policy if exists "team maakt korte links" on public.short_links;
drop policy if exists "team stopt korte links" on public.short_links;
create policy "team ziet korte links" on public.short_links
  for select to authenticated using ((select public.is_team_member()));
create policy "team maakt korte links" on public.short_links
  for insert to authenticated with check ((select public.is_team_member()));
create policy "team stopt korte links" on public.short_links
  for update to authenticated using ((select public.is_team_member())) with check ((select public.is_team_member()));

-- De tweede deur: zonder inloggen niets; ingelogd alleen een slug, URL en looptijd opgeven,
-- en alleen stopped_at aanpassen (stoppen en weer aanzetten). Weggooien doet alleen de nacht.
revoke all on public.short_links from anon, authenticated;
grant select on public.short_links to authenticated;
grant insert (slug, url, days) on public.short_links to authenticated;
grant update (stopped_at) on public.short_links to authenticated;

-- Waar gaat een korte link heen? { url } als hij werkt (en dan telt de klik), { expired } of
-- { stopped } met het tijdstip, of null als hij niet bestaat. Zonder inloggen: zo werkt een
-- korte link voor iedereen. Hij verklapt alleen het doel van de slug die je al kent, dus de
-- melding van de Security Advisor hierover is bewust.
create or replace function public.open_short_link(wanted text, count_click boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  hit public.short_links;
begin
  select * into hit from public.short_links s where s.slug = lower(wanted);
  if not found then
    return null;
  end if;
  if hit.stopped_at is not null then
    return jsonb_build_object('stopped', hit.stopped_at);
  end if;
  if hit.expires_at <= now() then
    return jsonb_build_object('expired', hit.expires_at);
  end if;
  if count_click then
    update public.short_links s set clicks = s.clicks + 1, last_click_at = now() where s.slug = hit.slug;
  end if;
  return jsonb_build_object('url', hit.url);
end;
$$;
revoke execute on function public.open_short_link(text, boolean) from public;
grant execute on function public.open_short_link(text, boolean) to anon, authenticated;

-- Opruimen: elke nacht om 3:00 gaat weg wat meer dan 30 dagen verlopen of gestopt is
-- (least() slaat een lege stopped_at over)
create or replace function public.purge_short_links()
returns void
language sql security definer set search_path = ''
as $$
  delete from public.short_links where least(stopped_at, expires_at) < now() - interval '30 days';
$$;
revoke execute on function public.purge_short_links() from public, anon, authenticated;

create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'korte-links-opruimen';
select cron.schedule('korte-links-opruimen', '0 3 * * *', 'select public.purge_short_links()');
