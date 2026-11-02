/* Tests voor de URL Verkorter: js/links/links.js (de tool), uploads/lib/links.js en
   uploads/api/go.js (doorsturen) en supabase/korte-links.sql (de database) */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const L = require('../js/links/links.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const server = (f) => import(pathToFileURL(path.join(root, 'uploads', f)).href);
const DAY = 864e5;
const OWN = 'https://pure-minds-tool-hub.vercel.app/s/';

test('de lange link: http(s), een echt domein, en https:// erbij als het ontbreekt', () => {
  assert.deepEqual(L.cleanUrl('https://www.pureminds.nl/diensten?utm_source=x#top'), { ok: true, url: 'https://www.pureminds.nl/diensten?utm_source=x#top' });
  assert.deepEqual(L.cleanUrl('  pureminds.nl/actie  '), { ok: true, url: 'https://pureminds.nl/actie' });
  assert.deepEqual(L.cleanUrl('www.pureminds.nl:8080/x'), { ok: true, url: 'https://www.pureminds.nl:8080/x' });
  assert.equal(L.cleanUrl('https://café.nl/menu').url, 'https://xn--caf-dma.nl/menu', 'een domein met accent als punycode');
  assert.equal(L.cleanUrl('https://pureminds.nl/één').url, 'https://pureminds.nl/%C3%A9%C3%A9n');
  assert.match(L.cleanUrl('').error, /Plak eerst/);
  assert.match(L.cleanUrl('https://pure minds.nl').error, /spatie/);
  assert.match(L.cleanUrl('javascript:alert(1)').error, /http of https/);
  assert.match(L.cleanUrl('mailto:info@pureminds.nl').error, /http of https/);
  assert.match(L.cleanUrl('ftp://pureminds.nl/x').error, /http of https/);
  assert.match(L.cleanUrl('https://localhost:3000/').error, /domein/);
  assert.match(L.cleanUrl('pureminds').error, /domein/);
  assert.match(L.cleanUrl('https://jan:geheim@pureminds.nl/').error, /wachtwoord/);
  assert.match(L.cleanUrl(`${OWN}actie`, OWN).error, /al een korte link/);
  assert.match(L.cleanUrl(`https://pureminds.nl/${'x'.repeat(2000)}`).error, /te lang/);
});

test('dezelfde regel voor de link in de tool en in de database', () => {
  const sql = read('supabase/korte-links.sql');
  // De regel uit de SQL, met \S in plaats van de POSIX-klasse die JavaScript niet kent
  const rule = new RegExp(/url ~\* '([^']+)'/.exec(sql)[1].replace('[^[:space:]]', '\\S'), 'i');
  for (const ok of ['https://www.pureminds.nl/', 'pureminds.nl/a?b=c#d', 'https://café.nl/xy', 'http://a.b.example:8080/x']) {
    const v = L.cleanUrl(ok);
    assert.ok(v.ok, ok);
    assert.match(v.url, rule, `${v.url} past ook in de database`);
  }
  assert.doesNotMatch('javascript:alert(1)', rule);
  assert.doesNotMatch('https://pureminds.nl/a b', rule);
});

test('de eigen naam: kleine letters, cijfers en streepjes, 3 tot 40 tekens', () => {
  assert.equal(L.typing('Actie Klant!'), 'actie-klant');
  assert.equal(L.typing('Zomer_Actie 2026'), 'zomer-actie-2026');
  assert.equal(L.typing('Één  -- café'), 'een-cafe');
  assert.equal(L.typing('-actie-'), 'actie-', 'een streepje aan het eind mag nog tijdens het typen');
  assert.equal(L.typing('x'.repeat(50)).length, 40);
  assert.equal(L.finalSlug('actie-'), 'actie');
  assert.equal(L.finalSlug(''), '');
  assert.equal(L.checkSlug(''), '', 'leeg = de database kiest een code');
  assert.equal(L.checkSlug('actie-klant'), '');
  assert.match(L.checkSlug('ab'), /Minstens 3/);
  assert.match(L.checkSlug('api'), /gereserveerd/);
  assert.match(L.checkSlug('a--b'), /losse streepjes/);
  // Dezelfde regels als de database en de server
  const sql = read('supabase/korte-links.sql');
  assert.ok(sql.includes("slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 40"));
  assert.ok(sql.includes(`slug not in (${L.RESERVED.map((r) => `'${r}'`).join(', ')})`));
});

test('tot wanneer: vandaag plus de gekozen dagen, tot en met de laatste dag (Nederlandse tijd)', () => {
  const now = Date.UTC(2026, 10, 2, 10, 44);                  // maandag 2 november, 11:44 in Nederland
  assert.equal(L.dayOf(now), Date.UTC(2026, 10, 2));
  assert.equal(L.dayOf(Date.UTC(2026, 10, 2, 23, 30)), Date.UTC(2026, 10, 3), 'na 0:00 in Nederland is het de volgende dag');
  assert.equal(L.lastDay(30, now), Date.UTC(2026, 11, 2));
  assert.equal(L.dayText(L.lastDay(30, now), { full: true }), 'woensdag 2 december 2026');
  assert.equal(L.dayText(L.lastDay(14, now), { now }), '16 november');
  assert.equal(L.dayText(L.lastDay(60, now), { now }), '1 januari 2027', 'een ander jaar staat erbij');

  // Zoals de database het zet: middernacht na de laatste dag, in Nederland (23:00 UTC in de winter)
  const link = { slug: 'k7m3xq', expiresAt: Date.UTC(2026, 11, 2, 23), stoppedAt: 0, stoppedBy: '' };
  assert.deepEqual(L.state(link, now), { status: 'actief', left: 30, label: 'nog 30 dagen', until: 'werkt tot en met 2 december' });
  assert.equal(L.state(link, Date.UTC(2026, 11, 1, 12)).label, 'nog 1 dag');
  assert.equal(L.state(link, Date.UTC(2026, 11, 2, 22, 59)).label, 'laatste dag');
  assert.deepEqual(L.state(link, Date.UTC(2026, 11, 2, 23)), { status: 'verlopen', left: 0, label: 'verlopen', until: 'werkte tot en met 2 december' });
  assert.equal(L.state({ ...link, stoppedAt: now, stoppedBy: 'Jim' }, now).until, 'gestopt door Jim');

  // Over de wintertijd heen (25 oktober): nog steeds precies 30 dagen
  const october = Date.UTC(2026, 9, 19, 22, 30);              // 20 oktober, 0:30 in Nederland
  assert.equal(L.state({ expiresAt: Date.UTC(2026, 10, 19, 23), stoppedAt: 0 }, october).label, 'nog 30 dagen');
});

test('een regel uit Supabase, de kliks en een leesbare lange link', () => {
  const e = L.fromRow({
    slug: 'actie', url: 'https://www.pureminds.nl/', days: 30, created_at: '2026-11-02T10:00:00Z', created_by: 'u1',
    created_by_name: 'Jim', expires_at: '2026-12-02T23:00:00Z', stopped_at: null, stopped_by_name: null, clicks: 3,
  });
  assert.equal(e.createdBy, 'Jim');
  assert.equal(e.expiresAt, Date.UTC(2026, 11, 2, 23));
  assert.equal(e.stoppedAt, 0);
  assert.equal(L.clicksText(0), 'nog geen kliks');
  assert.equal(L.clicksText(1), '1 klik');
  assert.equal(L.clicksText(12), '12 kliks');
  assert.equal(L.bare('https://www.pureminds.nl/'), 'pureminds.nl');
  assert.equal(L.bare('https://pure-minds-tool-hub.vercel.app/s/actie'), 'pure-minds-tool-hub.vercel.app/s/actie');
});

test('fouten in gewone taal', () => {
  assert.match(L.reason({ code: '23505' }), /al in gebruik/);
  assert.match(L.reason({ code: '23514' }), /kan niet/);
  assert.match(L.reason({ code: '42501' }), /teamlijst/);
  assert.match(L.reason({ name: 'TypeError', message: 'Failed to fetch' }), /Geen verbinding/);
  assert.match(L.reason({ message: 'iets' }), /iets/);
});

test('de server: de slug uit het adres, ook met hoofdletters of een leesteken erachter', async () => {
  const S = await server('lib/links.js');
  assert.equal(S.slugFrom('https://x.vercel.app/api/go?slug=actie-klant'), 'actie-klant');
  assert.equal(S.slugFrom('https://x.vercel.app/s/actie-klant'), 'actie-klant');
  assert.equal(S.slugFrom('https://x.vercel.app/s/Actie-Klant/'), 'actie-klant');
  assert.equal(S.slugFrom('https://x.vercel.app/s/actie-klant).'), 'actie-klant', 'uit een zin gekopieerd');
  assert.equal(S.slugFrom('https://x.vercel.app/s/actie%2Dklant'), 'actie-klant');
  assert.equal(S.slugFrom('https://x.vercel.app/s/ab'), '');
  assert.equal(S.slugFrom('https://x.vercel.app/s/a b'), '');
  assert.equal(S.slugFrom('https://x.vercel.app/s/%E0%A4%A'), '');
  assert.equal(S.slugFrom('https://x.vercel.app/api/go'), '');
  assert.equal(S.slugFrom('https://x.vercel.app/s/../../etc'), '');
  assert.equal(S.SLUG.source, '^[a-z0-9]+(-[a-z0-9]+)*$');

  const { url, init } = S.lookup('actie', { count: false, env: {} });
  assert.equal(url, 'https://ilijpnuajxzbzkffaipm.supabase.co/rest/v1/rpc/open_short_link');
  assert.equal(init.method, 'POST');
  assert.match(init.headers.apikey, /^sb_publishable_/);
  assert.deepEqual(JSON.parse(init.body), { wanted: 'actie', count_click: false });
});

test('de server: doorsturen, verlopen, gestopt of onbekend', async () => {
  const S = await server('lib/links.js');
  assert.deepEqual(S.decide({ url: 'https://www.pureminds.nl/a?b=1' }), { location: 'https://www.pureminds.nl/a?b=1' });
  assert.deepEqual(S.decide({ url: 'https://pureminds.nl/één' }), { location: 'https://pureminds.nl/%C3%A9%C3%A9n' }, 'een geldige Location-kop');
  assert.equal(S.decide({ url: 'javascript:alert(1)' }).status, 404);
  assert.deepEqual(S.decide({ expired: '2026-12-02T23:00:00+00:00' }), { status: 410, kind: 'verlopen', at: '2026-12-02T23:00:00+00:00' });
  assert.equal(S.decide({ stopped: '2026-11-10T09:00:00+00:00' }).kind, 'gestopt');
  assert.deepEqual(S.decide(null), { status: 404, kind: 'onbekend' });
  assert.equal(S.lastDay('2026-12-02T23:00:00+00:00'), '2 december 2026', 'met harde spaties');

  const verlopen = S.page('verlopen', '2026-12-02T23:00:00+00:00');
  assert.match(verlopen, /<title>Deze link is verlopen &middot; Pure Minds<\/title>/);
  assert.match(verlopen, /werkte tot en met 2 december 2026/);
  assert.match(verlopen, /<meta name="robots" content="noindex">/);
  assert.match(verlopen, /PureMinds-zeshoek-logo-zwart\.svg/, 'het doorzichtige logo, nooit gevuld');
  assert.match(verlopen, /href="https:\/\/www\.pureminds\.nl\/">naar pureminds\.nl/);
  assert.doesNotMatch(verlopen, /font-weight: (300|500|600)/, 'alleen 400, 700 en 800');
  assert.match(S.page('gestopt'), /Deze link werkt niet meer/);
  assert.match(S.page('onbekend'), /Deze link bestaat niet/);
  assert.match(S.page('storing'), /probeer opnieuw/);
  assert.match(S.page('iets anders'), /Deze link bestaat niet/);
});

test('api/go.js: 302 zonder cache, en een pagina als het niet lukt', async (t) => {
  const { GET, HEAD } = await server('api/go.js');
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const calls = [];
  const answer = (body, status = 200) => {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    };
  };
  const req = (slug, method = 'GET') => new Request(`https://pure-minds-tool-hub.vercel.app/api/go?slug=${slug}`, { method });

  answer({ url: 'https://www.pureminds.nl/actie' });
  let res = await GET(req('Actie'));
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://www.pureminds.nl/actie');
  assert.equal(res.headers.get('cache-control'), 'no-store', 'geen cache: hij stopt echt op de vervaldatum');
  assert.deepEqual(calls.pop().body, { wanted: 'actie', count_click: true });

  res = await HEAD(req('actie', 'HEAD'));
  assert.equal(res.status, 302);
  assert.deepEqual(calls.pop().body, { wanted: 'actie', count_click: false }, 'een linkcheck telt niet als klik');

  answer({ expired: '2026-12-02T23:00:00+00:00' });
  res = await GET(req('actie'));
  assert.equal(res.status, 410);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /Deze link is verlopen/);

  answer(null);
  res = await GET(req('bestaat-niet'));
  assert.equal(res.status, 404);
  res = await HEAD(req('bestaat-niet', 'HEAD'));
  assert.equal(await res.text(), '', 'HEAD zonder pagina');

  answer({ message: 'kapot' }, 500);
  res = await GET(req('actie'));
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('retry-after'), '30');

  calls.length = 0;
  res = await GET(req('x'));
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0, 'een onmogelijke slug vraagt niets aan Supabase');
});

test('de database: alleen het team, de bezoeker alleen open_short_link, opruimen in de nacht', () => {
  const sql = read('supabase/korte-links.sql');
  assert.match(sql, /alter table public\.short_links enable row level security/);
  for (const cmd of ['select', 'insert', 'update']) {
    assert.match(sql, new RegExp(`on public\\.short_links\\s+for ${cmd} to authenticated`), cmd);
  }
  assert.doesNotMatch(sql, /for delete/, 'weggooien doet alleen het opruimen');
  assert.match(sql, /revoke all on public\.short_links from anon, authenticated;/);
  assert.match(sql, /grant insert \(slug, url, days\) on public\.short_links to authenticated;/, 'wie en tot wanneer zet de database');
  assert.match(sql, /grant update \(stopped_at\) on public\.short_links to authenticated;/, 'alleen stoppen en weer aanzetten');
  const anon = sql.match(/^grant .* to anon.*$/gm);
  assert.deepEqual(anon, ['grant execute on function public.open_short_link(text, boolean) to anon, authenticated;'], 'zonder inloggen alleen het doel van een slug');
  assert.match(sql, new RegExp(`days in \\(${L.DAYS.join(', ')}\\)`), 'dezelfde looptijden als de tool');
  assert.match(sql, /at time zone 'Europe\/Amsterdam'/);
  assert.match(sql, /extensions\.gen_random_bytes/);
  assert.match(sql, /cron\.schedule\('korte-links-opruimen', '0 3 \* \* \*'/);
  assert.match(sql, /interval '30 days'/);
  for (const fn of sql.match(/create or replace function[\s\S]*?\$\$;/g)) {
    assert.match(fn, /security definer set search_path = ''/);
  }
  // npm run supabase zet hem ook neer, na de teamlijst
  const setup = read('scripts/setup-supabase.mjs');
  assert.ok(setup.indexOf("'teambieb.sql'") < setup.indexOf("'korte-links.sql'"));
});

test('de hub: kaart, pagina en de route /s/<slug> op de server', () => {
  const sandbox = { window: {} };
  new Function('window', read('js/shared/tools.js'))(sandbox.window);
  const tool = sandbox.window.PM_TOOLS.find((t) => t.id === 'links');
  assert.equal(tool.href, 'tools/links.html');
  assert.ok(!tool.kind && !tool.group, 'een tool in de hub, bij maken');
  assert.ok(fs.existsSync(path.join(root, tool.href)));

  const html = read('tools/links.html');
  assert.match(html, /data-toolnav="links"/);
  const scripts = [...html.matchAll(/<script src="\.\.\/js\/([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ['shared/account.js', 'shared/tools.js', 'shared/core.js', 'shared/service.js', 'links/links.js', 'links/app.js']);
  for (const id of ['form', 'lUrl', 'lUrlMsg', 'lSlug', 'lSlugMsg', 'lPrefix', 'lDays', 'lUntil', 'lGo', 'result', 'rLink', 'rCopy', 'rAgain', 'rUntil', 'rTarget', 'mine', 'count', 'list', 'empty']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  for (const d of L.DAYS) assert.match(html, new RegExp(`value="${d}"`));

  const vercel = JSON.parse(read('uploads/vercel.json'));
  assert.deepEqual(vercel.rewrites, [{ source: '/s/:slug', destination: '/api/go?slug=:slug' }]);
  assert.deepEqual(vercel.regions, ['dub1'], 'naast Supabase (Ierland)');
  assert.match(read('js/shared/service.js'), /DEFAULT_SERVICE_URL = 'https:\/\/pure-minds-tool-hub\.vercel\.app'/);
});
