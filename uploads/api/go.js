/* =============================================================================
   api/go.js — een korte link openen: /s/<slug> -> de lange URL
   -----------------------------------------------------------------------------
   vercel.json stuurt /s/<slug> hierheen. Werkt de link, dan een 302 naar de
   lange URL, zonder cache: zo stopt hij echt op de vervaldatum. Is hij verlopen
   of gestopt, dan een pagina in de huisstijl (410); bestaat hij niet, dan 404.
   Openbaar: een korte link moet voor iedereen werken. Wat er mag, regelt de
   database (supabase/korte-links.sql); het rekenwerk staat in lib/links.js.

     GET  /s/<slug>   302 naar de lange URL (de klik telt), of een pagina
     HEAD /s/<slug>   hetzelfde zonder pagina; de klik telt niet (linkcheckers)
   ============================================================================= */
import { slugFrom, lookup, decide, page } from '../lib/links.js';

const HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

async function open(request, count) {
  const slug = slugFrom(request.url);
  let verdict = { status: 404, kind: 'onbekend' };
  if (slug) {
    try {
      const { url, init } = lookup(slug, { count });
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      verdict = decide(await res.json());
    } catch (err) {
      console.error('korte link opzoeken mislukt', err);
      verdict = { status: 503, kind: 'storing' };
    }
  }
  if (verdict.location) {
    return new Response(null, { status: 302, headers: { ...HEADERS, Location: verdict.location } });
  }
  const headers = { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' };
  if (verdict.status === 503) headers['Retry-After'] = '30';
  return new Response(request.method === 'HEAD' ? null : page(verdict.kind, verdict.at), { status: verdict.status, headers });
}

export const GET = (request) => open(request, true);
export const HEAD = (request) => open(request, false);
