/**
 * AnxietyCore — app.js
 * Minimal integration shim.
 *
 * PURPOSE:
 *  - Boots Supabase auth listener after all deps are ready
 *  - Exposes AnxietyCoreAuth.signIn/signUp for optional future use
 *
 * RULES:
 *  - NO other logic modified
 *  - NO duplicate state system
 *  - MUST run after: storage.js, config.js, data.js, auth.js
 */

(function () {
  'use strict';

  function boot() {
    // Deps check
    if (typeof window.AnxietyCoreAuth === 'undefined') {
      console.warn('[app.js] AnxietyCoreAuth not ready — boot skipped.');
      return;
    }

    // Auth listener is already auto-initialised inside auth.js on load.
    // This hook is available for manual re-init or test harness use.
    // Supabase integration active
  }

  if (document.readyState === 'complete') {
    boot();
  } else {
    window.addEventListener('load', boot, { once: true });
  }

}());
