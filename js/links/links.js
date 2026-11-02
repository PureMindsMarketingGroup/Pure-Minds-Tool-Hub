/* =============================================================================
   links.js — de korte links van het team in Supabase (de URL Verkorter)
   -----------------------------------------------------------------------------
   Een korte link is <server van de hub>/s/<slug> (js/shared/service.js); die
   server stuurt de bezoeker door (uploads/api/go.js). Wie wat mag en tot
   wanneer een link werkt, regelt de database (supabase/korte-links.sql): hij
   kiest een code als je geen eigen naam opgeeft, zet de vervaldatum en telt de
   kliks. Een link werkt tot en met de laatste dag, Nederlandse tijd.

     tabel short_links      slug, url, days (14, 30, 45 of 60), expires_at, wie en
                            wanneer, stopped_at (eerder gestopt), clicks

     PM.links.DAYS                   de looptijden: 14, 30, 45 en 60 dagen
     PM.links.cleanUrl(tekst, eigen) { ok, url } of { ok: false, error }; eigen = het begin
                                     van onze korte links (een korte link inkorten kan niet)
     PM.links.typing(tekst)          wat je als naam typt, in kleine letters, cijfers en streepjes
     PM.links.checkSlug(naam)        '' als hij kan, anders waarom niet
     PM.links.dayOf(ms)              de datum in Nederland als dag (ms, middernacht UTC)
     PM.links.lastDay(dagen, nu)     de laatste dag van een nieuwe link (zoals dayOf)
     PM.links.dayText(dag, opties)   "2 december", met { full } "dinsdag 2 december 2026"
     PM.links.state(link, nu)        { status: actief, verlopen of gestopt, left, label, until }
     PM.links.short(naam), display(naam)  de korte link, en zonder https://
     PM.links.list()                 belofte: de links van het team, nieuwste eerst
     PM.links.find(naam)             belofte: de link met die naam, of null
     PM.links.create({ url, slug, days })  belofte: de nieuwe link
     PM.links.stop(naam), restart(naam)    belofte: de link, gestopt of weer aan
     PM.links.reason(fout)           een fout in gewone taal
   ============================================================================= */
(function (global) {
  'use strict';

  const DAY = 864e5;
  const DAYS = [14, 30, 45, 60];
  const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  const RESERVED = ['api', 'www'];
  const MAX_URL = 2000;
  const COLS = 'slug, url, days, created_at, created_by, created_by_name, expires_at, stopped_at, stopped_by_name, clicks, last_click_at';

  /* ---------------------------------------------------------------------------
     Rekenwerk, zonder browser (getest in tests/links.test.js)
     ------------------------------------------------------------------------- */

  // Een lange link zoals de database hem wil: http(s), een echt domein, geen spaties.
  // Zonder https:// ervoor (pureminds.nl/actie) zet hij het er zelf voor.
  function cleanUrl(text, own = '') {
    let s = String(text || '').trim();
    if (!s) return { ok: false, error: 'Plak eerst de lange link.' };
    if (/\s/.test(s)) return { ok: false, error: 'Er staat een spatie in de link. Kopieer hem nog eens uit de adresbalk van je browser.' };
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^(mailto|tel|sms|javascript|data|file|ftp):/i.test(s)) s = `https://${s.replace(/^\/+/, '')}`;
    let u;
    try {
      u = new URL(s);
    } catch (err) {
      return { ok: false, error: 'Dit is geen geldige link. Kopieer hem uit de adresbalk van je browser.' };
    }
    if (!/^https?:$/.test(u.protocol)) return { ok: false, error: 'Alleen links naar een website kunnen (http of https).' };
    if (u.username || u.password) return { ok: false, error: 'Een link met een gebruikersnaam of wachtwoord erin kan niet.' };
    if (!/^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(u.hostname)) return { ok: false, error: 'Hier mist een domein, zoals pureminds.nl.' };
    if (own && u.href.startsWith(own)) return { ok: false, error: 'Dit is al een korte link.' };
    if (u.href.length > MAX_URL) return { ok: false, error: 'Deze link is te lang: hoogstens 2.000 tekens.' };
    return { ok: true, url: u.href };
  }

  // Terwijl je typt: "Actie Klant!" -> "actie-klant". Een streepje aan het eind mag nog (je typt verder).
  const typing = (text) => String(text || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[\s_/.]+/g, '-').replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-').replace(/^-+/, '')
    .slice(0, 40);

  // De naam zoals hij de database in gaat ('' = de database kiest een code)
  const finalSlug = (text) => typing(text).replace(/-+$/, '');

  function checkSlug(slug) {
    if (!slug) return '';
    if (slug.length < 3) return 'Minstens 3 tekens.';
    if (slug.length > 40) return 'Hoogstens 40 tekens.';
    if (!SLUG.test(slug)) return 'Alleen kleine letters, cijfers en losse streepjes.';
    if (RESERVED.includes(slug)) return 'Deze naam is gereserveerd. Kies een andere.';
    return '';
  }

  // De datum in Nederland, als middernacht UTC van die datum (rekenen in hele dagen)
  const dutch = typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' })
    : null;
  function dayOf(ms) {
    const p = Object.fromEntries(dutch.formatToParts(ms).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
  }

  // Een nieuwe link van 30 dagen werkt vandaag en nog 30 hele dagen (zoals de database rekent)
  const lastDay = (days, now) => dayOf(now) + days * DAY;

  const fmtShort = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const fmtYear = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const fmtFull = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  // "2 december"; een ander jaar dan nu erbij; full: "dinsdag 2 december 2026"
  function dayText(day, { full = false, now = Date.now() } = {}) {
    if (full) return fmtFull.format(day);
    return new Date(day).getUTCFullYear() === new Date(dayOf(now)).getUTCFullYear() ? fmtShort.format(day) : fmtYear.format(day);
  }

  // Een regel uit Supabase als link in de lijst
  function fromRow(row) {
    return {
      slug: row.slug,
      url: row.url,
      days: Number(row.days) || 0,
      createdAt: Date.parse(row.created_at) || 0,
      createdBy: row.created_by_name || '',
      createdById: row.created_by || null,
      expiresAt: Date.parse(row.expires_at) || 0,
      stoppedAt: row.stopped_at ? Date.parse(row.stopped_at) : 0,
      stoppedBy: row.stopped_by_name || '',
      clicks: Number(row.clicks) || 0,
    };
  }

  // Werkt hij nog, en tot wanneer? left = hele dagen na vandaag (0 = de laatste dag)
  function state(link, now) {
    const last = dayOf(link.expiresAt - 1);
    if (link.stoppedAt) {
      return { status: 'gestopt', left: 0, label: 'gestopt', until: link.stoppedBy ? `gestopt door ${link.stoppedBy}` : 'eerder gestopt' };
    }
    if (link.expiresAt <= now) {
      return { status: 'verlopen', left: 0, label: 'verlopen', until: `werkte tot en met ${dayText(last, { now })}` };
    }
    const left = Math.round((last - dayOf(now)) / DAY);
    const label = left <= 0 ? 'laatste dag' : left === 1 ? 'nog 1 dag' : `nog ${left} dagen`;
    return { status: 'actief', left: Math.max(0, left), label, until: `werkt tot en met ${dayText(last, { now })}` };
  }

  const clicksText = (n) => (n === 1 ? '1 klik' : n ? `${n} kliks` : 'nog geen kliks');

  // Een lange link leesbaar: zonder https:// en www.
  const bare = (url) => String(url || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');

  // Een fout in gewone taal (codes van Postgres, via Supabase)
  function reason(err) {
    const code = String((err && err.code) || '');
    const msg = String((err && err.message) || '');
    const status = Number(err && err.status) || 0;
    if (code === '23505') return 'Die naam is al in gebruik. Kies een andere.';
    if (code === '23514') return 'Deze link of naam kan niet. Een link begint met https://, een naam heeft alleen kleine letters, cijfers en streepjes.';
    if (code === '42501') return 'Je staat niet op de teamlijst, of je inlog is verlopen. Log opnieuw in.';
    if (/fetch|network|Load failed/i.test(msg) || (err && err.name === 'TypeError')) return 'Geen verbinding met de server. Probeer het zo nog eens.';
    if (status === 401 || /JWT|jwt/.test(msg)) return 'Je bent niet (meer) ingelogd. Log opnieuw in.';
    return msg ? `Er ging iets mis (${msg}).` : 'Er ging iets mis. Probeer het zo nog eens.';
  }

  const api = { DAYS, RESERVED, cleanUrl, typing, finalSlug, checkSlug, dayOf, lastDay, dayText, fromRow, state, clicksText, bare, reason };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  const PM = global.PM;
  if (!PM || !global.document) return;

  /* ---------------------------------------------------------------------------
     Supabase
     ------------------------------------------------------------------------- */

  const cloud = () => (PM.account ? PM.account.client() : Promise.reject(new Error('Log in om korte links te maken.')));
  const fail = (error) => {
    if (error) throw Object.assign(new Error(error.message || 'Supabase gaf een fout.'), { status: error.status, code: error.code });
  };

  const short = (slug) => PM.service.url(`/s/${slug}`);
  const display = (slug) => bare(short(slug));

  async function list() {
    const c = await cloud();
    const { data, error } = await c.from('short_links').select(COLS).order('created_at', { ascending: false }).limit(500);
    fail(error);
    return (data || []).map(fromRow);
  }

  async function find(slug) {
    const c = await cloud();
    const { data, error } = await c.from('short_links').select(COLS).eq('slug', slug).maybeSingle();
    fail(error);
    return data ? fromRow(data) : null;
  }

  async function create({ url, slug, days }) {
    const c = await cloud();
    const row = { url, days };
    if (slug) row.slug = slug;
    const { data, error } = await c.from('short_links').insert(row).select(COLS).single();
    fail(error);
    return fromRow(data);
  }

  // Alleen stopped_at mag het team aanpassen; wie en wanneer zet de database
  async function setStopped(slug, stopped) {
    const c = await cloud();
    const { data, error } = await c.from('short_links').update({ stopped_at: stopped ? new Date().toISOString() : null })
      .eq('slug', slug).select(COLS).maybeSingle();
    fail(error);
    return data ? fromRow(data) : null;
  }

  PM.links = {
    ...api, short, display, list, find, create,
    stop: (slug) => setStopped(slug, true),
    restart: (slug) => setStopped(slug, false),
  };
})(typeof window !== 'undefined' ? window : globalThis);
