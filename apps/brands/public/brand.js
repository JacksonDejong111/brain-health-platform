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
  var HELVETICA = '"Helvetica Neue", Helvetica, Arial, "Segoe UI", sans-serif';
  var ROBOTO = '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  var BRANDS = {
    dedalus: {
      name: "Dedalus", lang: "es",
      vars: {
        "--sans": MONTSERRAT, "--mono": MONTSERRAT,
        "--primary": "#1d4f91", "--primary-hover": "#163b6e", "--on-primary": "#ffffff", "--focus": "#1d4f91",
        "--bg": "#eef2f6", "--surface": "#ffffff", "--inset": "#f2f5f9", "--hover": "#eef2f6",
        "--border": "#dbe2ea", "--border-strong": "#c7d1dd", "--divider": "#e6ecf2", "--row-divider": "#eef2f6",
        "--ink": "#1a2740", "--text": "#26364f", "--text-muted": "#5b6b82", "--text-dim": "#5b6b82", "--text-faint": "#7d8ba0",
        "--avatar-bg": "#e3ecf7", "--avatar-fg": "#1d4f91", "--domain-tile": "#e3ecf7", "--domain-fg": "#1d4f91",
        "--side-bg": "#1d4f91", "--side-active-bar": "#c5e86c", "--side-active-bg": "rgba(255,255,255,0.10)",
        "--side-logo-tile": "#c5e86c", "--side-name": "#eef4fb", "--side-nav": "#b7c8de", "--side-nav-active": "#ffffff",
        "--side-avatar-bg": "#2c5c9c", "--side-sub": "#9fb4d2", "--side-label": "#7f9ac0", "--side-divider": "rgba(255,255,255,0.14)",
        "--patient-body": "#3a4a63", "--patient-strong": "#1a2740", "--word-bg": "#e8f0fb", "--word-border": "#d5e2f4", "--progress-track": "#dbe6f2",
        "--r-card": "8px", "--r-control": "8px", "--r-chip": "8px", "--r-patient": "8px",
      },
      css: "[data-brand=dedalus] .topbar{background:linear-gradient(180deg,#1d4f91,#16436e);border-bottom-color:#0f3059}",
    },

    getronics: {
      name: "Getronics", lang: "en",
      vars: {
        "--sans": HELVETICA, "--mono": HELVETICA,
        "--primary": "#111111", "--primary-hover": "#000000", "--on-primary": "#ffffff", "--focus": "#02e600",
        "--bg": "#f6f6f6", "--surface": "#ffffff", "--inset": "#f2f2f2", "--hover": "#eeeeee",
        "--border": "#e3e3e3", "--border-strong": "#cfcfcf", "--divider": "#ededed", "--row-divider": "#f0f0f0",
        "--ink": "#0a0a0a", "--text": "#141414", "--text-muted": "#697377", "--text-dim": "#697377", "--text-faint": "#8a9296",
        "--avatar-bg": "#e9f7e9", "--avatar-fg": "#0a0a0a", "--domain-tile": "#eaeaea", "--domain-fg": "#111111",
        "--side-bg": "#0d0d0d", "--side-active-bar": "#02e600", "--side-active-bg": "rgba(2,230,0,0.12)",
        "--side-logo-tile": "#02e600", "--side-name": "#ffffff", "--side-nav": "#b0b0b0", "--side-nav-active": "#02e600",
        "--side-avatar-bg": "#1f1f1f", "--side-sub": "#8a8a8a", "--side-label": "#6a6a6a", "--side-divider": "rgba(255,255,255,0.10)",
        "--patient-body": "#333333", "--patient-strong": "#0a0a0a", "--word-bg": "#f0f0f0", "--word-border": "#e0e0e0", "--progress-track": "#e3e3e3",
        "--r-card": "8px", "--r-control": "8px", "--r-chip": "8px", "--r-patient": "8px",
      },
      // Getronics header stays WHITE (playbook) — brand shows via the neon-green rail + accents. The
      // questionnaire's dark navy top band is flipped to white with a green underline + dark text.
      css: [
        "[data-brand=getronics] .topbar{background:#ffffff;border-bottom:2px solid #02e600}",
        "[data-brand=getronics] .topbar .logo__word{color:#0a0a0a}",
        "[data-brand=getronics] .topbar .tag{color:#0a0a0a;border-color:#cfcfcf}",
        "[data-brand=getronics] .topbar .langsel{color:#0a0a0a;background:#f2f2f2;border-color:#e0e0e0}",
        "[data-brand=getronics] .topbar .langsel option{color:#0a0a0a}",
        "[data-brand=getronics] .topbar .listenbtn{color:#0a0a0a;background:#f2f2f2;border-color:#e0e0e0}",
        "[data-brand=getronics] .topbar .listenbtn--on{background:#02e600;color:#0a0a0a;border-color:#02e600}",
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
    "[data-brand] *:focus-visible{outline-color:var(--focus,#4c8dff) !important}\n" +
    (b.css || "");
  (document.head || root).appendChild(style);

  // 4. Questionnaire (screen) demo bootstrap: it needs a ?token=. In demo mode the create-screening
  //    endpoint accepts the dev-shim clinician claim, so mint one and reload with it. (No real auth /
  //    no real patient — synthetic demo data only.) Runs before the app paints to avoid an "invalid" flash.
  if (window.__BRAND_APP__ === "screen" && !params.get("token")) {
    root.style.visibility = "hidden";
    fetch("/clinic/screenings", {
      method: "POST",
      headers: { "content-type": "application/json", "x-dp-claims": '{"role":"clinician","clinician_id":"clinician-001"}' },
      body: JSON.stringify({ patientLabel: "Demo Patient", patientDob: "1949-03-14" }),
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

  // Replace the app mark with the brand logo (served from /brands/<id>/logo.png). Until the real PNG is
  // dropped in, fall back to a styled text wordmark so nothing shows a broken image.
  function swapLogos() {
    var src = "/brands/" + id + "/logo.png";
    var imgs = document.querySelectorAll("img.logo__img");
    if (!imgs.length) return;
    var probe = new Image();
    probe.onload = function () { imgs.forEach(function (im) { im.src = src; }); };
    probe.onerror = function () { imgs.forEach(wordmark); };
    probe.src = src;
  }
  function wordmark(im) {
    var span = document.createElement("span");
    span.textContent = b.name;
    span.style.cssText = "font:800 17px " + b.vars["--sans"] + ";letter-spacing:-0.01em;color:currentColor;white-space:nowrap;display:inline-block;line-height:1;";
    if (im.parentNode) im.parentNode.replaceChild(span, im);
  }
})();
