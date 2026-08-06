/*
 * Multi-brand reskin overlay (Dedalus · Getronics · Läberit/SINASUITE).
 * ---------------------------------------------------------------------
 * Per the RESKIN-PLAYBOOK: a "brand" is ONLY a flat map of CSS custom-property overrides applied to
 * :root AFTER the base theme loads — no component logic changes, and the base apps are byte-untouched.
 * The server injects this script (and window.__BRAND_APP__) into the BASE clinic/screen index.html for
 * the /brands/clinic and /brands/screen routes; the active brand comes from ?brand=<id>.
 *
 * These are BRANDED DEMO instances: sign-in is removed and they run on synthetic seeded data (the
 * server's dev-shim / DP_DEMO_SEED mode). They must NOT be pointed at the live PHI server — the
 * confidentiality firewall forbids un-authenticated access to real patient data.
 *
 * Colours/fonts/radii are the canonical values from the playbook. Risk colours (--risk-*) are left
 * ALONE on purpose: green/amber/red carry clinical meaning and are not part of the brand.
 */
(function () {
  "use strict";

  var MONTSERRAT = '"Montserrat", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  // Getronics' real font is Helvetica-class; Helvetica isn't installed on Windows (would fall back to a
  // system sans, so the font never appeared to change). Inter is self-hosted, renders everywhere, and
  // matches the clean neo-grotesque look — kept ahead of the Helvetica fallbacks for Mac parity.
  var HELVETICA = '"Inter", "Helvetica Neue", Helvetica, Arial, sans-serif';
  var ROBOTO = '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  var BRANDS = {
    dedalus: {
      // dedalus.com: WHITE site, blue wordmark, black headings, lime-green + teal accent bar. Primary
      // stays Dedalus blue (their signature); the chrome is white with lime-green active states.
      name: "Dedalus", lang: "es",
      vars: {
        "--sans": MONTSERRAT, "--mono": MONTSERRAT,
        "--primary": "#14509e", "--primary-hover": "#0f3e7c", "--on-primary": "#ffffff", "--focus": "#14509e",
        "--bg": "#f5f6f8", "--surface": "#ffffff", "--inset": "#eef1f4", "--hover": "#f0f3f6",
        "--border": "#e3e6ea", "--border-strong": "#cfd4da", "--divider": "#ecEEF1", "--row-divider": "#f0f2f5",
        "--ink": "#1e1e1e", "--text": "#2b2f36", "--text-muted": "#5f6a75", "--text-dim": "#5f6a75", "--text-faint": "#8a929c",
        "--avatar-bg": "#e9f2d6", "--avatar-fg": "#4d6a12", "--domain-tile": "#e9f2d6", "--domain-fg": "#4d6a12",
        // WHITE sidebar (site is white): dark text, lime-green active rail, blue active label.
        "--side-bg": "#ffffff", "--side-active-bar": "#9bcb39", "--side-active-bg": "rgba(155,203,57,0.16)",
        "--side-logo-tile": "#9bcb39", "--side-name": "#1e1e1e", "--side-nav": "#586470", "--side-nav-active": "#14509e",
        "--side-avatar-bg": "#eef2f6", "--side-sub": "#7b8794", "--side-label": "#9aa2ac", "--side-divider": "#ececec",
        "--patient-body": "#3a434e", "--patient-strong": "#1e1e1e", "--word-bg": "#eef4de", "--word-border": "#dde8c2", "--progress-track": "#e6e9ec",
        "--r-card": "8px", "--r-control": "8px", "--r-chip": "8px", "--r-patient": "8px",
      },
      css: [
        // White topbar with the site's segmented accent bar (lime -> teal -> dark teal -> grey) as the underline.
        "[data-brand=dedalus] .topbar{background:linear-gradient(#fff,#fff) padding-box,linear-gradient(90deg,#9bcb39 0 42%,#3e9ab5 42% 70%,#2c7c94 70% 87%,#c7cbce 87% 100%) border-box;border-bottom:3px solid transparent}",
        // White-sidebar text fixes (base app hardcodes #fff on the logo word + white on hover states).
        "[data-brand=dedalus] .side .logo__word{color:#1e1e1e}",
        "[data-brand=dedalus] .side .logo,[data-brand=dedalus] .topbar .logo{color:#14509e}",
        "[data-brand=dedalus] .side__toggle:hover,[data-brand=dedalus] .side__signout:hover{color:var(--side-nav-active) !important;background:var(--side-active-bg)}",
        // Sub-nav items (Patient list / Add patient): base hardcodes #fff for the active one + a light hover -> invisible on white.
        "[data-brand=dedalus] .subitem--on{color:#14509e}",
        "[data-brand=dedalus] .subitem:hover{color:#14509e;background:var(--side-active-bg)}",
        // Language selector: base is near-white text on a translucent white pill -> invisible on the white sidebar.
        "[data-brand=dedalus] .langsel{color:#1e1e1e;background:var(--inset);border-color:var(--border-strong)}",
        // Primary-button hover is a hardcoded navy in the base; keep it on-brand.
        "[data-brand=dedalus] .btn--primary:hover{background:var(--primary-hover)}",
        // Questionnaire top band: white with dark text (base app hardcodes a dark navy band).
        "[data-brand=dedalus] .topbar .logo__word{color:#1e1e1e}",
        "[data-brand=dedalus] .topbar .tag{color:var(--text-muted);border-color:var(--border)}",
        "[data-brand=dedalus] .topbar .langsel{color:#1e1e1e;background:var(--surface);border-color:var(--border)}",
        "[data-brand=dedalus] .topbar .langsel option{color:#1e1e1e}",
        "[data-brand=dedalus] .topbar .listenbtn{color:#1e1e1e;background:var(--inset);border-color:var(--border)}",
        "[data-brand=dedalus] .topbar .listenbtn--on{background:#9bcb39;color:#1e1e1e;border-color:#9bcb39}",
      ].join("\n"),
    },

    getronics: {
      // getronics.com: WHITE site, black text, bright-green logo/accents, black buttons, Helvetica,
      // softly rounded. Chrome is white (incl. the sidebar) — green is the accent, black is the action.
      name: "Getronics", lang: "en",
      vars: {
        "--sans": HELVETICA, "--mono": HELVETICA,
        "--primary": "#0a0a0a", "--primary-hover": "#000000", "--on-primary": "#ffffff", "--focus": "#10c900",
        "--bg": "#f6f7f6", "--surface": "#ffffff", "--inset": "#f1f3f1", "--hover": "#eef0ee",
        "--border": "#e3e6e3", "--border-strong": "#cfd4cf", "--divider": "#eceeec", "--row-divider": "#f0f2f0",
        "--ink": "#0a0a0a", "--text": "#141414", "--text-muted": "#5f6a5f", "--text-dim": "#5f6a5f", "--text-faint": "#8a928a",
        "--avatar-bg": "#e4f7df", "--avatar-fg": "#0a7a00", "--domain-tile": "#e4f7df", "--domain-fg": "#0a7a00",
        // WHITE sidebar (site is white): dark text, bright-green active rail, black active label.
        "--side-bg": "#ffffff", "--side-active-bar": "#10c900", "--side-active-bg": "rgba(16,201,0,0.12)",
        "--side-logo-tile": "#10c900", "--side-name": "#0a0a0a", "--side-nav": "#586158", "--side-nav-active": "#0a0a0a",
        "--side-avatar-bg": "#eef2ee", "--side-sub": "#7b847b", "--side-label": "#9aa29a", "--side-divider": "#ececec",
        "--patient-body": "#333333", "--patient-strong": "#0a0a0a", "--word-bg": "#edf7ea", "--word-border": "#d5ead0", "--progress-track": "#e6e9e6",
        "--r-card": "12px", "--r-control": "10px", "--r-chip": "8px", "--r-patient": "10px",
      },
      css: [
        // White topbar with the neon-green underline rail.
        "[data-brand=getronics] .topbar{background:#ffffff;border-bottom:3px solid #10c900}",
        // White-sidebar text fixes (base app hardcodes #fff on the logo word + white on hover states).
        "[data-brand=getronics] .side .logo__word{color:#0a0a0a}",
        "[data-brand=getronics] .side .logo,[data-brand=getronics] .topbar .logo{color:#12b400}",
        "[data-brand=getronics] .side__toggle:hover,[data-brand=getronics] .side__signout:hover{color:var(--side-nav-active) !important;background:var(--side-active-bg)}",
        // Sub-nav items (Patient list / Add patient): base hardcodes #fff for the active one + a light hover -> invisible on white.
        "[data-brand=getronics] .subitem--on{color:#0a0a0a}",
        "[data-brand=getronics] .subitem:hover{color:#0a0a0a;background:var(--side-active-bg)}",
        // Language selector: base is near-white text on a translucent white pill -> invisible on the white sidebar.
        "[data-brand=getronics] .langsel{color:#0a0a0a;background:var(--inset);border-color:var(--border-strong)}",
        // Primary-button hover is a hardcoded navy in the base; keep it black for Getronics.
        "[data-brand=getronics] .btn--primary:hover{background:var(--primary-hover)}",
        // Questionnaire top band: white with dark text (base app hardcodes a dark navy band).
        "[data-brand=getronics] .topbar .logo__word{color:#0a0a0a}",
        "[data-brand=getronics] .topbar .tag{color:var(--text-muted);border-color:var(--border)}",
        "[data-brand=getronics] .topbar .langsel{color:#0a0a0a;background:var(--inset);border-color:var(--border)}",
        "[data-brand=getronics] .topbar .langsel option{color:#0a0a0a}",
        "[data-brand=getronics] .topbar .listenbtn{color:#0a0a0a;background:var(--inset);border-color:var(--border)}",
        "[data-brand=getronics] .topbar .listenbtn--on{background:#10c900;color:#0a0a0a;border-color:#10c900}",
      ].join("\n"),
    },

    laberit: {
      name: "SINASUITE", lang: "es",
      vars: {
        "--sans": ROBOTO, "--mono": ROBOTO,
        "--primary": "#101f2d", "--primary-hover": "#0a161f", "--on-primary": "#ffffff", "--focus": "#1e73be",
        "--bg": "#eef1f4", "--surface": "#ffffff", "--inset": "#f4f6f8", "--hover": "#eef1f4",
        "--border": "#d9dfe5", "--border-strong": "#c3ccd4", "--divider": "#e5eaef", "--row-divider": "#eef1f4",
        "--ink": "#101f2d", "--text": "#1c2b3a", "--text-muted": "#5a6b7b", "--text-dim": "#5a6b7b", "--text-faint": "#7e8c9a",
        "--avatar-bg": "#e6ebf0", "--avatar-fg": "#101f2d", "--domain-tile": "#e6ebf0", "--domain-fg": "#101f2d",
        "--side-bg": "#0d1a26", "--side-active-bar": "#e22658", "--side-active-bg": "rgba(226,38,88,0.14)",
        "--side-logo-tile": "#e22658", "--side-name": "#eef2f6", "--side-nav": "#a9b6c2", "--side-nav-active": "#ffffff",
        "--side-avatar-bg": "#1c3550", "--side-sub": "#8695a4", "--side-label": "#6a7986", "--side-divider": "rgba(255,255,255,0.12)",
        "--patient-body": "#33424f", "--patient-strong": "#101f2d", "--word-bg": "#e7ebef", "--word-border": "#d5dde4", "--progress-track": "#dbe1e7",
        "--r-card": "4px", "--r-control": "4px", "--r-chip": "3px", "--r-patient": "4px",
      },
      css: "[data-brand=laberit] .topbar{background:linear-gradient(180deg,#16283a,#0c1826);border-bottom-color:#0a141f}",
    },
  };

  var params = new URLSearchParams(location.search);
  var id = params.get("brand");
  var b = id && BRANDS[id];
  if (!b) return; // no/unknown brand -> base app, unchanged
  var root = document.documentElement;

  // 0. Self-hosted brand webfonts (same-origin, so the CSP allows them; Google Fonts would be blocked).
  //    Only on the branded routes — the base /clinic and /screen apps never load this. Faces are fetched
  //    lazily, so pulling in every weight is cheap; Getronics' Helvetica is a system font (no file).
  var fontLink = document.createElement("link");
  fontLink.rel = "stylesheet";
  fontLink.href = "/brands/fonts.css";
  (document.head || root).appendChild(fontLink);

  // 1. Apply the brand's token overrides (inline style beats the stylesheet's :root rules).
  for (var k in b.vars) root.style.setProperty(k, b.vars[k]);
  root.setAttribute("data-brand", id);

  // Make invite links from the branded dashboard open the BRANDED questionnaire (not the base dark app).
  // The base clinic app reads this global when building a screening link (inert when unset).
  window.__DP_SCREEN_BASE__ = "/brands/screen?brand=" + id;

  // Each brand's dashboard authenticates (dev-shim) as its OWN clinician -> its own RLS-scoped org/roster,
  // so the three brands are INDEPENDENT: a patient added on one does not appear on the others. The seed
  // populates a matching roster per brand (see dev-seed DEMO_CLINICS). Must be set before auth.js reads it.
  window.__DP_CLINICIAN_ID__ = "demo-" + id;

  // 2. Per-brand language (read by i18n on init) + force light (no dark-mode toggle in the reskins).
  try { localStorage.setItem("dp_lang", b.lang); } catch (e) { /* private mode */ }
  try { localStorage.setItem("dp_theme", "light"); } catch (e) { /* private mode */ }
  root.setAttribute("data-theme", "light");

  // 3. Non-tokenised surfaces (hardcoded header band) + brand focus ring + hide the sign-in surfaces
  //    and the dark-mode toggle. We HIDE rather than remove them: the base app.js still references
  //    #signinNote/#themeBtn on init, so removing the nodes would crash it. In demo mode they never show
  //    anyway; this just guarantees the sign-in page and theme toggle are gone from the reskins.
  var style = document.createElement("style");
  style.textContent =
    "[data-brand] #signin,[data-brand] #reset,[data-brand] #mfa,[data-brand] #themeBtn{display:none !important}\n" +
    // Default the demos to a zoomed-out scale (was rendering too large; equivalent to browser zoom 75%).
    "[data-brand]{zoom:0.75}\n" +
    "[data-brand] *:focus-visible{outline-color:var(--focus,#4c8dff) !important}\n" +
    // Brand logo is the ONLY mark: hide the "dementIA" wordmark everywhere; in the sidebar header hide the
    // collapse toggle and centre the logo so it stands alone. (The questionnaire's horizontal top bar keeps
    // the logo left-aligned — centring only makes sense in the vertical sidebar.)
    "[data-brand] .logo__word{display:none !important}\n" +
    "[data-brand] .side__head{justify-content:center}\n" +
    "[data-brand] .side__head .side__toggle{display:none !important}\n" +
    "[data-brand] .side__head .logo{flex:1;justify-content:center}\n" +
    "[data-brand] .side__head .logo__img{height:34px}\n" +
    // Dedalus + Getronics: fill the header width (Läberit is left at the default size, per request).
    "[data-brand=dedalus] .side__head .logo__img,[data-brand=getronics] .side__head .logo__img{height:auto;width:100%;max-width:190px;max-height:70px}\n" +
    (b.css || "");
  (document.head || root).appendChild(style);

  // 4. Questionnaire (screen) demo bootstrap: it needs a ?token=. In demo mode the create-screening
  //    endpoint accepts the dev-shim clinician claim, so mint one and reload with it. (No real auth /
  //    no real patient — synthetic demo data only.) Runs before the app paints to avoid an "invalid" flash.
  //    IMPORTANT: mint under a SEPARATE, isolated clinician ("demo-screen"), NOT the dashboard clinician
  //    (clinician-001) — otherwise every questionnaire open drops a throwaway "Demo Patient" into the
  //    dashboard roster. RLS scopes the roster by org, so this screening is invisible to the dashboard.
  //    A fixed MRN makes repeat opens reuse ONE patient instead of piling up new ones.
  if (window.__BRAND_APP__ === "screen" && !params.get("token")) {
    root.style.visibility = "hidden";
    fetch("/clinic/screenings", {
      method: "POST",
      headers: { "content-type": "application/json", "x-dp-claims": '{"role":"clinician","clinician_id":"demo-screen"}' },
      body: JSON.stringify({ patientLabel: "Demo Patient", patientDob: "1949-03-14", mrn: "DEMO-SCREEN" }),
    })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error(String(r.status))); })
      .then(function (d) {
        var tok = ((d && d.path) || "").split("token=")[1] || "";
        if (!tok) throw new Error("no token");
        params.set("token", tok);
        location.replace(location.pathname + "?" + params.toString());
      })
      .catch(function () { root.style.visibility = ""; }); // fall back to the (branded) invalid page
  }

  // 5. DOM cleanup once parsed: remove the sign-in surfaces + the dark-mode toggle, and swap logos.
  function ready(fn) { document.readyState !== "loading" ? fn() : document.addEventListener("DOMContentLoaded", fn); }
  ready(swapLogos);

  // Replace the app mark with the brand logo, trying /brands/<id>/logo.svg then logo.png (drop in either).
  // Until a real file is added, fall back to a styled text wordmark so nothing shows a broken image.
  function swapLogos() {
    var imgs = document.querySelectorAll("img.logo__img");
    if (!imgs.length) return;
    var candidates = ["/brands/" + id + "/logo.svg", "/brands/" + id + "/logo.png"];
    (function tryNext(i) {
      if (i >= candidates.length) { imgs.forEach(wordmark); return; } // none found -> text wordmark
      var probe = new Image();
      probe.onload = function () { imgs.forEach(function (im) { im.src = candidates[i]; }); };
      probe.onerror = function () { tryNext(i + 1); };
      probe.src = candidates[i];
    })(0);
  }
  function wordmark(im) {
    var span = document.createElement("span");
    span.textContent = b.name;
    span.style.cssText = "font:800 17px " + b.vars["--sans"] + ";letter-spacing:-0.01em;color:currentColor;white-space:nowrap;display:inline-block;line-height:1;";
    if (im.parentNode) im.parentNode.replaceChild(span, im);
  }
})();
