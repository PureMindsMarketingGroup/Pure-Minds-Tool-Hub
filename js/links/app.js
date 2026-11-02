/* =============================================================================
   app.js — URL Verkorter (tools/links.html)
   -----------------------------------------------------------------------------
   Links het formulier: een lange link, een eigen naam (of niet: dan kiest de
   database een code van 6 tekens) en hoe lang hij werkt. De korte link staat
   daarna meteen op het klembord. Rechts alle links van het team: hoe lang ze
   nog werken, wie ze maakte en de kliks. Een link eerder stoppen kan, met
   ongedaan maken. Rekenwerk en Supabase: js/links/links.js.

   ?url=<lange link> vult het eerste veld alvast in.
   ============================================================================= */
(function () {
  'use strict';

  const PM = window.PM;
  const L = PM.links;
  const { esc } = PM;
  const $ = (id) => document.getElementById(id);
  const el = {
    form: $('form'), url: $('lUrl'), urlMsg: $('lUrlMsg'), slug: $('lSlug'), slugMsg: $('lSlugMsg'), prefix: $('lPrefix'),
    days: $('lDays'), until: $('lUntil'), go: $('lGo'),
    result: $('result'), rLink: $('rLink'), rCopy: $('rCopy'), rAgain: $('rAgain'), rUntil: $('rUntil'), rTarget: $('rTarget'),
    mine: $('mine'), count: $('count'), list: $('list'), empty: $('empty'),
  };
  const DAYS_KEY = 'pm-links-days-v1';
  const SLUG_HINT = 'Leeg laten mag: dan krijgt hij een code van 6 tekens, zoals k7m3xq.';

  let links = [];        // van het team, nieuwste eerst
  let loaded = false;
  let loadError = '';
  let lastLoad = 0;
  let mine = false;
  let slugTimer = 0;
  let slugCheck = 0;     // volgnummer: alleen het antwoord op de laatste vraag telt
  let slugTaken = '';    // deze naam is al in gebruik (volgens de laatste controle)

  const me = () => {
    const a = PM.account && PM.account.current();
    return a ? a.id : null;
  };
  const days = () => Number((el.days.querySelector('input:checked') || {}).value) || 30;

  function message(node, text, kind = '') {
    node.textContent = text;
    node.classList.toggle('is-error', kind === 'error');
    node.classList.toggle('is-ok', kind === 'ok');
  }

  /* ---------------------------------------------------------------------------
     Het formulier
     ------------------------------------------------------------------------- */

  function showUntil() {
    message(el.until, `Werkt tot en met ${L.dayText(L.lastDay(days(), Date.now()), { full: true })}.`);
  }

  // show: de fout tonen (bij verlaten en maken); anders alleen weghalen als hij weer klopt
  function checkUrl(show) {
    const v = L.cleanUrl(el.url.value, L.short(''));
    if (show || v.ok) {
      el.url.setAttribute('aria-invalid', String(!v.ok));
      message(el.urlMsg, v.ok ? '' : v.error, v.ok ? '' : 'error');
    }
    return v;
  }

  el.url.addEventListener('input', () => {
    if (el.url.getAttribute('aria-invalid') === 'true') checkUrl(false);
  });
  el.url.addEventListener('blur', () => {
    if (!el.url.value.trim()) return;
    const v = checkUrl(true);
    if (v.ok) el.url.value = v.url;   // met https:// ervoor, zoals hij erin gaat
  });

  // De naam: wat je typt wordt meteen een nette naam, en daarna kijken we of hij vrij is
  el.slug.addEventListener('input', () => {
    const raw = el.slug.value;
    const typed = L.typing(raw);
    if (typed !== raw) {
      const caret = L.typing(raw.slice(0, el.slug.selectionStart || 0)).length;
      el.slug.value = typed;
      el.slug.setSelectionRange(caret, caret);
    }
    slugTaken = '';
    clearTimeout(slugTimer);
    slugCheck++;
    const slug = L.finalSlug(typed);
    const problem = L.checkSlug(slug);
    if (!slug) return message(el.slugMsg, SLUG_HINT);
    if (problem) return message(el.slugMsg, problem, slug.length < 3 ? '' : 'error');
    message(el.slugMsg, 'Even kijken of hij vrij is…');
    slugTimer = setTimeout(() => lookupSlug(slug), 350);
  });

  async function lookupSlug(slug) {
    const n = ++slugCheck;
    try {
      const hit = await L.find(slug);
      if (n !== slugCheck) return;
      const s = hit ? L.state(hit, Date.now()) : null;
      if (s && s.status === 'actief') {
        slugTaken = slug;
        message(el.slugMsg, `Al in gebruik${hit.createdBy ? ` door ${hit.createdBy}` : ''}: hij ${s.until.replace(/^werkt/, 'werkt nog')}. Kies een andere naam.`, 'error');
      } else {
        message(el.slugMsg, hit ? 'Vrij: de vorige link met deze naam werkt niet meer.' : 'Vrij.', 'ok');
      }
    } catch (err) {
      // Kijken lukte niet; bij het maken zegt de database het wel
      if (n === slugCheck) message(el.slugMsg, SLUG_HINT);
    }
  }

  el.days.addEventListener('change', showUntil);

  function busy(on) {
    const label = el.go.querySelector('[data-label]');
    el.go.disabled = on;
    el.go.classList.toggle('is-busy', on);
    if (on) el.go.setAttribute('aria-busy', 'true');
    else el.go.removeAttribute('aria-busy');
    label.textContent = on ? 'bezig…' : 'maak de korte link';
  }

  el.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (el.go.disabled) return;
    const v = checkUrl(true);
    if (!v.ok) {
      el.url.focus();
      return;
    }
    el.url.value = v.url;
    const slug = L.finalSlug(el.slug.value);
    const problem = L.checkSlug(slug);
    if (problem || (slug && slug === slugTaken)) {
      if (problem) message(el.slugMsg, problem, 'error');
      el.slug.focus();
      return;
    }
    el.slug.value = slug;
    clearTimeout(slugTimer);
    slugCheck++;
    busy(true);
    try {
      const link = await L.create({ url: v.url, slug, days: days() });
      PM.store.set(DAYS_KEY, link.days);
      links = [link, ...links.filter((x) => x.slug !== link.slug)];
      render();
      showResult(link);
      autoCopy(link.slug);
    } catch (err) {
      if (err && err.code === '23505') {
        slugTaken = slug;
        message(el.slugMsg, L.reason(err), 'error');
        el.slug.focus();
      } else {
        PM.toast(`De korte link kon niet worden gemaakt. ${L.reason(err)}`, true);
      }
    } finally {
      busy(false);
    }
  });

  /* ---------------------------------------------------------------------------
     De nieuwe link
     ------------------------------------------------------------------------- */

  // De korte link met het domein klein ervoor: de naam is wat je onthoudt
  const shortHtml = (slug, cls) => `<span class="${cls}__host">${esc(L.display(''))}/</span><span class="${cls}__name">${esc(slug)}</span>`;

  function showResult(link) {
    const s = L.state(link, Date.now());
    el.rLink.href = L.short(link.slug);
    el.rLink.innerHTML = shortHtml(link.slug, 'links__shorturl');
    el.rUntil.textContent = `Werkt tot en met ${L.dayText(L.dayOf(link.expiresAt - 1), { full: true })} (${s.label}).`;
    el.rTarget.href = link.url;
    el.rTarget.textContent = L.bare(link.url);
    el.rTarget.title = link.url;
    el.rCopy.dataset.slug = link.slug;
    el.form.hidden = true;
    el.result.hidden = false;
    el.result.focus();
  }

  el.rAgain.addEventListener('click', () => {
    el.form.reset();
    const saved = Number(PM.store.get(DAYS_KEY, 30));
    const radio = el.days.querySelector(`input[value="${L.DAYS.includes(saved) ? saved : 30}"]`);
    if (radio) radio.checked = true;
    el.url.removeAttribute('aria-invalid');
    message(el.urlMsg, '');
    message(el.slugMsg, SLUG_HINT);
    slugTaken = '';
    showUntil();
    el.result.hidden = true;
    el.form.hidden = false;
    el.url.focus();
  });

  /* ---------------------------------------------------------------------------
     Kopiëren
     ------------------------------------------------------------------------- */

  async function writeText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (err) {
      /* geen toegang tot het klembord: dan de oude manier */
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('Kopiëren lukte niet in deze browser. Selecteer de link en kopieer hem zelf.');
  }

  const copy = (slug, button) => PM.run(button, 'kopiëren…', async () => {
    await writeText(L.short(slug));
    return 'gekopieerd';
  });

  // Meteen na het maken; lukt het niet (de browser wil eerst een klik), dan staat de knop er
  async function autoCopy(slug) {
    try {
      await writeText(L.short(slug));
    } catch (err) {
      return;
    }
    PM.toast('De korte link staat op je klembord.');
    PM.run(el.rCopy, 'gekopieerd', async () => 'gekopieerd');
  }

  el.rCopy.addEventListener('click', () => copy(el.rCopy.dataset.slug, el.rCopy));

  /* ---------------------------------------------------------------------------
     De links van het team
     ------------------------------------------------------------------------- */

  function item(link, now, meId) {
    const s = L.state(link, now);
    const on = s.status === 'actief';
    const who = meId && link.createdById === meId ? 'Jij' : link.createdBy || 'Een collega';
    const meta = [who, L.dayText(L.dayOf(link.createdAt), { now }), L.clicksText(link.clicks)].join(' · ');
    let acts = '';
    if (on) {
      acts = `<button type="button" class="btn btn-quiet btn-xs" data-copy="${esc(link.slug)}"><span data-label>kopieer</span></button>
        <button type="button" class="btn btn-quiet btn-xs btn-danger" data-stop="${esc(link.slug)}">stop</button>`;
    } else if (s.status === 'gestopt' && link.expiresAt > now) {
      acts = `<button type="button" class="btn btn-quiet btn-xs" data-restart="${esc(link.slug)}">zet weer aan</button>`;
    }
    return `
      <li class="link${on ? '' : ' is-off'}">
        <div class="link__main">
          <a class="link__short" href="${esc(L.short(link.slug))}" target="_blank" rel="noopener">${shortHtml(link.slug, 'link__short')}</a>
          <a class="link__target" href="${esc(link.url)}" target="_blank" rel="noopener" title="${esc(link.url)}">${esc(L.bare(link.url))}</a>
          <p class="link__meta">${esc(meta)}</p>
        </div>
        <div class="link__side">
          <span class="link__left${on && s.left <= 2 ? ' is-last' : ''}">${esc(s.label)}</span>
          <span class="link__until">${esc(s.until)}</span>
        </div>
        ${acts ? `<div class="link__acts">${acts}</div>` : ''}
      </li>`;
  }

  function render() {
    const now = Date.now();
    const meId = me();
    const shown = mine ? links.filter((l) => meId && l.createdById === meId) : links;
    const working = shown.filter((l) => L.state(l, now).status === 'actief').length;
    const off = shown.length - working;
    if (!loaded) el.count.textContent = 'Laden…';
    else if (loadError || !shown.length) el.count.textContent = '';
    else el.count.textContent = `${working === 1 ? '1 link werkt' : `${working} links werken`} nu${off ? `, ${off} niet meer (die verdwijnen 30 dagen na de laatste dag)` : ''}.`;
    el.list.innerHTML = shown.map((l) => item(l, now, meId)).join('');
    el.empty.hidden = !loaded || (!loadError && shown.length > 0);
    el.empty.textContent = loadError || (mine ? 'Je hebt nog geen korte links gemaakt.' : 'Nog geen korte links. Maak de eerste met het formulier.');
  }

  async function load() {
    try {
      links = await L.list();
      loadError = '';
      lastLoad = Date.now();
    } catch (err) {
      loadError = `De links zijn nu niet te laden. ${L.reason(err)}`;
    }
    loaded = true;
    render();
  }

  async function toggle(slug, stop, button) {
    if (button) button.disabled = true;
    try {
      const link = stop ? await L.stop(slug) : await L.restart(slug);
      if (!link) throw new Error('Deze link bestaat niet meer.');
      links = links.map((x) => (x.slug === slug ? link : x));
      render();
      if (stop) PM.toast(`Gestopt: /s/${slug} werkt niet meer.`, false, { label: 'ongedaan maken', run: () => toggle(slug, false) });
      else PM.toast(`/s/${slug} werkt weer.`);
    } catch (err) {
      PM.toast(`Dat lukte niet. ${L.reason(err)}`, true);
      if (button) button.disabled = false;
    }
  }

  el.list.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.dataset.copy) copy(button.dataset.copy, button);
    else if (button.dataset.stop) toggle(button.dataset.stop, true, button);
    else if (button.dataset.restart) toggle(button.dataset.restart, false, button);
  });

  el.mine.addEventListener('click', () => {
    mine = !mine;
    el.mine.setAttribute('aria-pressed', String(mine));
    render();
  });

  // Terug in dit tabblad: misschien heeft een collega intussen een link gemaakt
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastLoad > 30e3) load();
  });

  /* ---------------------------------------------------------------------------
     Start
     ------------------------------------------------------------------------- */

  el.prefix.textContent = `${L.display('')}/`;
  const saved = Number(PM.store.get(DAYS_KEY, 30));
  if (L.DAYS.includes(saved)) el.days.querySelector(`input[value="${saved}"]`).checked = true;
  const start = PM.startParams();
  if (start.url) el.url.value = start.url;
  message(el.slugMsg, SLUG_HINT);
  showUntil();
  render();
  load();
})();
