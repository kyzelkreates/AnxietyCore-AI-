/**
 * AnxietyCore — auth_guard.js
 * Production-grade authentication guard + session persistence.
 *
 * FIXES:
 *  - Admin dashboard redirect loop after Vercel deployment
 *  - Supabase session hydration race condition on page refresh
 *  - isAdminLoggedIn() returning false before async auth completes
 *  - showScreen('admin') firing before session is restored
 *  - Token refresh causing false logout
 *
 * ARCHITECTURE:
 *  - Single global AC_AUTH_GUARD object
 *  - Wraps isAdminLoggedIn, showScreen, renderAdminDashboard
 *  - Uses a loading state + deferred queue
 *  - Protected routes wait for auth init before redirecting
 *  - Admin role validated via Supabase profile (role='admin')
 *    with localStorage as fast-path fallback
 *
 * LOAD ORDER: After config.js, data.js, storage.js, auth.js
 * ─────────────────────────────────────────────────────────
 */

(function (global) {
  'use strict';

  // ── Constants ─────────────────────────────────────────────────────────────
  var ADMIN_SESSION_KEY   = 'ac_admin_session';
  var ADMIN_SUPABASE_FLAG = 'ac_supa_admin';    // persisted flag for fast-path
  var INIT_TIMEOUT_MS     = 8000;               // max wait for auth init

  // ── State ─────────────────────────────────────────────────────────────────
  var _state = {
    initialized:    false,   // has getSession() resolved?
    initializing:   false,   // getSession() in flight?
    isAdmin:        false,   // confirmed admin (Supabase or localStorage)
    isSupabaseUser: false,   // has valid Supabase session
    profile:        null,    // cached profile from profiles table
    deferredQueue:  [],      // showScreen calls queued during init
    initPromise:    null,    // promise resolves when auth ready
    initResolver:   null     // resolve fn for initPromise
  };

  // ── Logging ───────────────────────────────────────────────────────────────
  function _log() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[AuthGuard]');
    console.log.apply(console, args);
  }
  function _warn() {
    var args = Array.prototype.slice.call(arguments);
    args.unshift('[AuthGuard]');
    console.warn.apply(console, args);
  }

  // ── Fast-path: check persistent admin flags before async completes ─────────
  function _fastPathAdmin() {
    // 1. Supabase role flag persisted to sessionStorage (survives Vercel refresh in same tab)
    try {
      var supaFlag = sessionStorage.getItem(ADMIN_SUPABASE_FLAG);
      if (supaFlag === 'true') {
        _log('Fast-path: sessionStorage admin flag active');
        return true;
      }
    } catch (e) {}

    // 2. Existing localStorage admin session (hasn't expired)
    try {
      var s = JSON.parse(localStorage.getItem(ADMIN_SESSION_KEY) || 'null');
      if (s && s.loggedIn === true && s.expires > Date.now()) {
        _log('Fast-path: localStorage admin session valid, expires in',
             Math.round((s.expires - Date.now()) / 60000), 'min');
        return true;
      }
    } catch (e) {}

    // 3. In-memory Supabase admin active flag (set by auth.js hydration)
    if (global._supabaseAdminActive === true) {
      _log('Fast-path: _supabaseAdminActive flag set');
      return true;
    }

    // 4. currentSupabaseUser with admin role
    if (global.currentSupabaseUser && global.currentSupabaseUser.role === 'admin') {
      _log('Fast-path: currentSupabaseUser.role === admin');
      return true;
    }

    return false;
  }

  // ── Persist Supabase admin flag to sessionStorage ─────────────────────────
  function _persistSupabaseAdminFlag(isAdmin) {
    try {
      if (isAdmin) {
        sessionStorage.setItem(ADMIN_SUPABASE_FLAG, 'true');
        _log('Persisted Supabase admin flag to sessionStorage');
      } else {
        sessionStorage.removeItem(ADMIN_SUPABASE_FLAG);
      }
    } catch (e) {}
  }

  // ── Show loading overlay during auth init ──────────────────────────────────
  function _showAuthLoader() {
    if (document.getElementById('ac-auth-loader')) return;
    var el = document.createElement('div');
    el.id = 'ac-auth-loader';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-label', 'Loading session...');
    el.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:99999',
      'background:rgba(10,10,15,0.92)',
      'display:flex', 'flex-direction:column',
      'align-items:center', 'justify-content:center',
      'font-family:inherit', 'color:#D4AF37'
    ].join(';');
    el.innerHTML = [
      '<div style="width:40px;height:40px;border:3px solid rgba(212,175,55,0.2);',
      'border-top-color:#D4AF37;border-radius:50%;animation:acSpin 0.8s linear infinite;',
      'margin-bottom:16px"></div>',
      '<div style="font-size:0.9rem;opacity:0.8;letter-spacing:0.05em">Restoring session...</div>',
      '<style>@keyframes acSpin{to{transform:rotate(360deg)}}</style>'
    ].join('');
    document.body.appendChild(el);
  }

  function _hideAuthLoader() {
    var el = document.getElementById('ac-auth-loader');
    if (el) {
      el.style.transition = 'opacity 0.2s';
      el.style.opacity = '0';
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
    }
  }

  // ── Core: initialize auth state ────────────────────────────────────────────
  // Resolves once Supabase getSession() returns (or times out).
  // Safe to call multiple times — returns same promise.
  function _initAuth() {
    if (_state.initPromise) return _state.initPromise;

    _state.initPromise = new Promise(function (resolve) {
      _state.initResolver = resolve;
    });

    // Safety timeout — always resolve after INIT_TIMEOUT_MS
    var timeout = setTimeout(function () {
      if (!_state.initialized) {
        _warn('Auth init timed out after', INIT_TIMEOUT_MS, 'ms — resolving with fast-path check');
        _state.isAdmin      = _fastPathAdmin();
        _state.initialized  = true;
        _state.initResolver();
        _hideAuthLoader();
        _flushQueue();
      }
    }, INIT_TIMEOUT_MS);

    // Wait for AnxietyCoreData to be available (data.js may load async)
    function _waitForData(attempt) {
      if (typeof global.AnxietyCoreData === 'undefined') {
        if (attempt > 40) {
          _warn('AnxietyCoreData not found after 2s — using fast-path');
          _state.isAdmin     = _fastPathAdmin();
          _state.initialized = true;
          clearTimeout(timeout);
          _state.initResolver();
          _hideAuthLoader();
          _flushQueue();
          return;
        }
        setTimeout(function () { _waitForData(attempt + 1); }, 50);
        return;
      }
      _runGetSession(timeout);
    }

    _waitForData(0);
    return _state.initPromise;
  }

  function _runGetSession(timeout) {
    _log('Calling getSession()...');
    var sb = global.AnxietyCoreData && global.AnxietyCoreData.supabase;

    if (!sb) {
      _warn('Supabase client not found on AnxietyCoreData — using fast-path');
      _state.isAdmin     = _fastPathAdmin();
      _state.initialized = true;
      clearTimeout(timeout);
      _state.initResolver();
      _hideAuthLoader();
      _flushQueue();
      return;
    }

    sb.auth.getSession().then(function (result) {
      clearTimeout(timeout);
      var session = result && result.data && result.data.session;

      if (session && session.user) {
        _log('getSession() — session found, user:', session.user.email);
        _state.isSupabaseUser = true;

        // Fetch profile to confirm admin role
        _fetchProfileAndResolve(sb, session.user);
      } else {
        _log('getSession() — no session found');
        _state.isAdmin      = _fastPathAdmin(); // allow localStorage admin if present
        _state.initialized  = true;
        _state.initResolver();
        _hideAuthLoader();
        _flushQueue();
      }
    }).catch(function (err) {
      clearTimeout(timeout);
      _warn('getSession() error:', err);
      _state.isAdmin     = _fastPathAdmin();
      _state.initialized = true;
      _state.initResolver();
      _hideAuthLoader();
      _flushQueue();
    });
  }

  function _fetchProfileAndResolve(sb, user) {
    sb.from('profiles')
      .select('id, role, tier, banned, onboarding_completed, display_name')
      .eq('id', user.id)
      .maybeSingle()
      .then(function (res) {
        var profile = res && res.data;
        _state.profile = profile;

        var isAdmin = !!(profile && profile.role === 'admin');
        _state.isAdmin = isAdmin || _fastPathAdmin();

        _log('Profile fetched — role:', (profile && profile.role) || 'none',
             '| isAdmin:', _state.isAdmin);

        // Persist Supabase admin flag for fast-path on next refresh
        if (isAdmin) {
          _persistSupabaseAdminFlag(true);
          global._supabaseAdminActive = true;
          // Also extend localStorage session so it survives longer
          try {
            localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({
              loggedIn: true,
              expires: Date.now() + 8 * 60 * 60 * 1000 // 8 hours
            }));
          } catch (e) {}
        }

        // Sync to window.currentSupabaseUser
        if (!global.currentSupabaseUser) {
          global.currentSupabaseUser = {
            id:          user.id,
            email:       user.email,
            displayName: (user.user_metadata && user.user_metadata.display_name) || '',
            role:        (profile && profile.role) || 'user',
            tier:        (profile && profile.tier) || null,
            banned:      !!(profile && profile.banned),
            onboarding:  !!(profile && profile.onboarding_completed),
            provider:    'supabase'
          };
        }

        _state.initialized = true;
        _state.initResolver();
        _hideAuthLoader();
        _flushQueue();
      })
      .catch(function (err) {
        _warn('Profile fetch error:', err);
        _state.isAdmin     = _fastPathAdmin();
        _state.initialized = true;
        _state.initResolver();
        _hideAuthLoader();
        _flushQueue();
      });
  }

  // ── Deferred queue: showScreen calls made before auth is ready ─────────────
  function _flushQueue() {
    _log('Flushing deferred queue — length:', _state.deferredQueue.length);
    var queue = _state.deferredQueue.slice();
    _state.deferredQueue = [];
    queue.forEach(function (item) {
      _log('Flushing deferred showScreen:', item.id);
      _guardedShowScreen(item.id, true); // isFlush=true prevents re-queuing
    });
  }

  // ── Guarded showScreen ─────────────────────────────────────────────────────
  // Called instead of original showScreen('admin') etc.
  function _guardedShowScreen(id, isFlush) {
    var PROTECTED_ADMIN = ['admin'];

    if (PROTECTED_ADMIN.indexOf(id) !== -1) {
      if (!_state.initialized && !isFlush) {
        // Auth not ready — queue it, show loader, wait
        _log('showScreen("' + id + '") deferred — auth not initialized yet');
        _state.deferredQueue.push({ id: id });
        _showAuthLoader();
        _initAuth(); // kick off if not already running
        return;
      }

      // Auth is ready (or this is a flush) — check admin status
      if (_state.isAdmin) {
        _log('showScreen("admin") ALLOWED — isAdmin:', _state.isAdmin);
        _callOriginalShowScreen('admin');
        if (typeof global.renderAdminDashboard === 'function') {
          global.renderAdminDashboard();
        }
      } else {
        _log('showScreen("admin") BLOCKED — not admin, redirecting to home');
        _callOriginalShowScreen('home');
        if (typeof global.openAdminPortal === 'function') {
          // Small delay so home renders first
          setTimeout(function () {
            if (typeof global.openAdminPortal === 'function') global.openAdminPortal();
          }, 100);
        }
      }
      return;
    }

    // Non-admin protected screen
    _callOriginalShowScreen(id);
  }

  // ── Call the original showScreen (bypassing our wrapper) ──────────────────
  var _originalShowScreen = null;
  function _callOriginalShowScreen(id) {
    if (typeof _originalShowScreen === 'function') {
      _originalShowScreen.call(global, id);
    }
  }

  // ── Patch global functions ─────────────────────────────────────────────────
  function _applyPatches() {
    // 1. Patch isAdminLoggedIn — never return false during loading
    var _origIsAdmin = global.isAdminLoggedIn;
    global.isAdminLoggedIn = function () {
      // If auth initialized, use resolved state
      if (_state.initialized) {
        var result = _state.isAdmin;
        _log('isAdminLoggedIn() →', result, '(initialized)');
        return result;
      }
      // Not initialized yet — use fast-path
      var fp = _fastPathAdmin();
      _log('isAdminLoggedIn() →', fp, '(fast-path, not yet initialized)');
      return fp;
    };

    // 2. Patch showScreen — gate admin routes
    if (typeof global.showScreen === 'function') {
      _originalShowScreen = global.showScreen;
      // Expose for renderAdminDashboard internal bypass
      global._acOrigShowScreen = global.showScreen;
    }
    global.showScreen = function (id) {
      _log('showScreen("' + id + '") intercepted');
      _guardedShowScreen(id, false);
    };

    // 3. Patch renderAdminDashboard — guard against false calls
    var _origRender = global.renderAdminDashboard;
    if (typeof _origRender === 'function') {
      global.renderAdminDashboard = function () {
        if (!_state.initialized) {
          _log('renderAdminDashboard() deferred — auth not ready');
          _initAuth().then(function () {
            if (_state.isAdmin && typeof _origRender === 'function') {
              _origRender.call(global);
            }
          });
          return;
        }
        if (!_state.isAdmin) {
          _log('renderAdminDashboard() BLOCKED — not admin');
          return;
        }
        _origRender.call(global);
      };
    }

    // 4. Listen to Supabase auth state changes to keep _state in sync
    function _listenAuthChanges() {
      var data = global.AnxietyCoreData;
      if (!data || !data.supabase) {
        setTimeout(_listenAuthChanges, 200);
        return;
      }
      data.supabase.auth.onAuthStateChange(function (event, session) {
        _log('onAuthStateChange:', event);

        if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
          if (session && session.user) {
            _state.isSupabaseUser = true;
            // Re-fetch profile to confirm role
            _fetchAndUpdateRole(data.supabase, session.user);
          }
        } else if (event === 'SIGNED_OUT') {
          _log('Signed out — clearing admin state');
          _state.isAdmin        = false;
          _state.isSupabaseUser = false;
          _state.profile        = null;
          global._supabaseAdminActive = false;
          _persistSupabaseAdminFlag(false);
          try { localStorage.removeItem(ADMIN_SESSION_KEY); } catch (e) {}
        }
      });
    }
    _listenAuthChanges();

    _log('All patches applied');
  }

  function _fetchAndUpdateRole(sb, user) {
    sb.from('profiles')
      .select('id, role, tier, banned, onboarding_completed')
      .eq('id', user.id)
      .maybeSingle()
      .then(function (res) {
        var profile = res && res.data;
        if (!profile) return;
        _state.profile = profile;
        var isAdmin = profile.role === 'admin';
        _state.isAdmin = isAdmin || _fastPathAdmin();
        _log('Auth state change — role update:', profile.role, '| isAdmin:', _state.isAdmin);

        if (isAdmin) {
          _persistSupabaseAdminFlag(true);
          global._supabaseAdminActive = true;
          try {
            localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({
              loggedIn: true,
              expires: Date.now() + 8 * 60 * 60 * 1000
            }));
          } catch (e) {}
        }

        // Update currentSupabaseUser role
        if (global.currentSupabaseUser) {
          global.currentSupabaseUser.role = profile.role;
        }
      })
      .catch(function (err) {
        _warn('Role update fetch error:', err);
      });
  }

  // ── Public API ─────────────────────────────────────────────────────────────
  global.AC_AUTH_GUARD = {
    init:           _initAuth,
    isAdmin:        function () { return _state.isAdmin; },
    isInitialized:  function () { return _state.initialized; },
    getProfile:     function () { return _state.profile; },
    waitForAuth:    function () { return _initAuth(); },
    // Force re-check (call after doAdminLogin)
    onAdminLogin:   function () {
      _state.isAdmin = true;
      _state.initialized = true;
      _persistSupabaseAdminFlag(true);
      global._supabaseAdminActive = true;
      _log('onAdminLogin() called — admin state set');
    },
    // Call after doAdminLogout
    onAdminLogout:  function () {
      _state.isAdmin        = false;
      _state.isSupabaseUser = false;
      _state.profile        = null;
      _persistSupabaseAdminFlag(false);
      global._supabaseAdminActive = false;
      _log('onAdminLogout() called — admin state cleared');
    }
  };

  // ── Bootstrap ──────────────────────────────────────────────────────────────
  // Patches must run after DOM + all scripts are loaded
  function _bootstrap() {
    _log('Bootstrapping auth guard...');

    // Show loader immediately if user is on /admin path or has fast-path flag
    if (_fastPathAdmin()) {
      _log('Fast-path admin detected on load — showing loader during async verification');
      _showAuthLoader();
    }

    // Apply patches
    _applyPatches();

    // Kick off auth init immediately
    _initAuth().then(function () {
      _log('Auth init complete — isAdmin:', _state.isAdmin,
           '| isSupabaseUser:', _state.isSupabaseUser);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      // Small delay so all inline scripts in index.html have registered their functions
      setTimeout(_bootstrap, 50);
    });
  } else {
    setTimeout(_bootstrap, 50);
  }

})(window);
