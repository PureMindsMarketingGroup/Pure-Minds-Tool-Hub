/* =============================================================================
   links.js — de korte links van de URL Verkorter: opzoeken en doorsturen
   (getest in tests/links.test.js, zonder netwerk)
   -----------------------------------------------------------------------------
   Een korte link is https://pure-minds-tool-hub.vercel.app/s/<slug>. vercel.json
   stuurt /s/<slug> naar api/go.js. Die vraagt Supabase waar hij heen gaat (rpc
   open_short_link in supabase/korte-links.sql: zonder inloggen, en de klik telt)
   en stuurt de bezoeker door met een 302. Geen 301: die onthoudt een browser
   voor altijd, en dan werkt een verlopen link daar gewoon door.

     slugFrom(adres)            de slug uit /s/<slug> of ?slug=, of '' als hij niet kan
     lookup(slug, { count })    { url, init } voor de vraag aan Supabase
     decide(antwoord)           { location } of { status, kind, at }
     lastDay(at)                "2 december 2026": de laatste dag dat hij werkte
     page(kind, at)             de pagina als een link niet (meer) werkt:
                                verlopen, gestopt, onbekend of storing
   ============================================================================= */
import { SUPABASE_URL, SUPABASE_KEY } from './team.js';

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HUB = 'https://puremindsmarketinggroup.github.io/Pure-Minds-Tool-Hub/';
const SITE = 'https://www.pureminds.nl/';

// Leestekens die aan een link blijven plakken als je hem uit een zin kopieert
const TRAILING = /[.,;:!?)\]'"»”’>]+$/;

export function slugFrom(href) {
  let u;
  try {
    u = new URL(href, 'https://localhost');
  } catch (err) {
    return '';
  }
  let raw = u.searchParams.get('slug');
  if (raw == null) {
    const m = /^\/s\/([^/]+)\/?$/.exec(u.pathname);
    try {
      raw = m ? decodeURIComponent(m[1]) : '';
    } catch (err) {
      return '';
    }
  }
  const slug = raw.trim().toLowerCase().replace(TRAILING, '');
  return slug.length >= 3 && slug.length <= 40 && SLUG.test(slug) ? slug : '';
}

export function lookup(slug, { count = true, env = process.env } = {}) {
  const base = String(env.SUPABASE_URL || SUPABASE_URL).replace(/\/+$/, '');
  return {
    url: `${base}/rest/v1/rpc/open_short_link`,
    init: {
      method: 'POST',
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY || SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ wanted: slug, count_click: count }),
    },
  };
}

export function decide(answer) {
  if (answer && typeof answer.url === 'string') {
    try {
      // new URL zet tekens buiten ASCII om, zodat de Location-kop altijd geldig is
      const location = new URL(answer.url).href;
      if (/^https?:$/.test(new URL(location).protocol)) return { location };
    } catch (err) {
      /* een kapotte URL: dan bestaat de link voor de bezoeker niet */
    }
  }
  if (answer && answer.stopped) return { status: 410, kind: 'gestopt', at: answer.stopped };
  if (answer && answer.expired) return { status: 410, kind: 'verlopen', at: answer.expired };
  return { status: 404, kind: 'onbekend' };
}

// expires_at is middernacht ná de laatste dag (Nederlandse tijd): een milliseconde eerder.
// Met harde spaties, zodat "2 december 2026" niet over twee regels breekt.
export function lastDay(at) {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  return new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' }).format(t - 1).replace(/ /g, ' ');
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ASK = 'Kreeg je hem van iemand van Pure Minds? Vraag dan om een nieuwe link.';

export const PAGES = {
  verlopen: (at) => ({
    title: 'Deze link is verlopen',
    lead: lastDay(at) ? `Deze korte link van Pure Minds werkte tot en met ${lastDay(at)}.` : 'Deze korte link van Pure Minds werkt niet meer.',
    more: ASK,
  }),
  gestopt: () => ({
    title: 'Deze link werkt niet meer',
    lead: 'Deze korte link van Pure Minds is gestopt.',
    more: ASK,
  }),
  onbekend: () => ({
    title: 'Deze link bestaat niet',
    lead: 'Kijk of je hem helemaal goed hebt overgenomen. Een korte link van Pure Minds heeft alleen kleine letters, cijfers en streepjes.',
    more: 'Klopt hij wel? Dan is hij misschien al een tijd verlopen. Vraag dan om een nieuwe link.',
  }),
  storing: () => ({
    title: 'Even geduld',
    lead: 'Deze link kon nu niet worden opgezocht. Probeer het over een minuut opnieuw.',
    more: '',
    button: ['probeer opnieuw', ''],
  }),
};

export function page(kind, at) {
  const p = (PAGES[kind] || PAGES.onbekend)(at);
  const [label, href] = p.button || ['naar pureminds.nl', SITE];
  const font = (file, weight) => `@font-face { font-family: "Pure Minds Sans"; src: url("${HUB}assets/fonts/PureMindsSans-${file}.ttf") format("truetype"); font-weight: ${weight}; font-display: swap; }`;
  return `<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(p.title)} &middot; Pure Minds</title>
<link rel="icon" type="image/png" href="${HUB}assets/brand/favicon.png">
<style>
  ${font('Regular', 400)}
  ${font('Bold', 700)}
  ${font('ExtraBold', 800)}
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; background: #edf3f7; color: #303030; font: 16px/1.6 "Pure Minds Sans", "Open Sans", system-ui, "Segoe UI", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
  .strip { padding: 6px 16px; background: #1ab9e2; text-align: center; font-size: 12px; font-weight: 700; }
  .strip a { color: inherit; }
  main { width: calc(100% - 32px); max-width: 520px; margin: 12vh auto 48px; padding: 32px; background: #fff; border-top: 4px solid #1ab9e2; box-shadow: 0 24px 48px -32px rgba(16, 40, 60, .35); }
  .logo { display: block; width: auto; height: 48px; margin-bottom: 28px; }
  h1 { margin: 0 0 12px; font-size: clamp(26px, 6vw, 32px); font-weight: 800; line-height: 1.15; letter-spacing: -.02em; }
  h1 span { color: #1ab9e2; }
  p { margin: 0 0 12px; }
  .more { color: #5c6670; font-size: 15px; }
  .btn { display: inline-block; margin-top: 16px; padding: 12px 20px; background: #b61b50; color: #fff; font-size: 15px; font-weight: 700; text-decoration: none; }
  .btn:hover { background: #9c1644; }
  .btn:focus-visible { outline: 3px solid rgba(26, 185, 226, .5); outline-offset: 2px; }
</style>
</head>
<body>
<div class="strip"><a href="${SITE}">pure minds</a></div>
<main>
  <img class="logo" src="${HUB}assets/brand/logo/PureMinds-zeshoek-logo-zwart.svg" alt="Pure Minds marketing group" width="42" height="48">
  <h1>${esc(p.title)}<span>.</span></h1>
  <p>${esc(p.lead)}</p>
  ${p.more ? `<p class="more">${esc(p.more)}</p>` : ''}
  <a class="btn" href="${esc(href)}">${esc(label)}</a>
</main>
</body>
</html>
`;
}
