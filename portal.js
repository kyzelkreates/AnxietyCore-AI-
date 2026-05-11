/**
 * AnxietyCore — portal.js
 * Standalone portal screens: User, Admin, Enterprise sign-in/register
 * Onboarding quiz (1 question at a time)
 * Portal tab routing
 */

'use strict';

/* ── helpers ── */
function _sbClient() {
  if (window.AnxietyCoreData && window.AnxietyCoreData._client) return window.AnxietyCoreData._client;
  if (window._supabaseClient) return window._supabaseClient;
  var sb = window.supabase || (window.supabaseJs && window.supabaseJs);
  if (sb && window.SUPABASE_URL && window.SUPABASE_ANON_KEY) {
    window._supabaseClient = sb.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    return window._supabaseClient;
  }
  return null;
}

function _portalErr(id, msg) {
  var el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
}

function _portalSetBtn(btnEl, loading, text) {
  if (!btnEl) return;
  btnEl.disabled = loading;
  btnEl.textContent = loading ? 'Please wait…' : text;
}

/* ── after login routing ── */
function _routeUser(user) {
  if (!user) return;
  var role = user.role || 'user';
  if (role === 'admin') {
    showScreen('admin');
    setTimeout(function() { if (typeof renderAdminUsersTable === 'function') renderAdminUsersTable(); }, 200);
  } else if (role === 'org_admin' || role === 'organization_admin') {
    if (typeof entLoadDashboard === 'function') entLoadDashboard();
    else showScreen('enterprise');
  } else if (user.onboarding) {
    showScreen('dashboard');
  } else {
    showScreen('onboarding');
  }
}

/* ═══════════════════════════════════════════════════════════════════
   USER SIGN IN PORTAL
═══════════════════════════════════════════════════════════════════ */
window.portalSignIn = async function() {
  var email = (document.getElementById('psiEmail') || {}).value || '';
  var pass  = (document.getElementById('psiPass')  || {}).value || '';
  var btn   = document.querySelector('#portal_signin .portal-btn');

  _portalErr('portalSignInError', '');

  if (!email) { _portalErr('portalSignInError', 'Enter your email'); return; }
  if (!pass)  { _portalErr('portalSignInError', 'Enter your password'); return; }

  _portalSetBtn(btn, true, 'Sign In →');

  try {
    // Try Supabase first
    var sb = _sbClient();
    if (sb) {
      var result = await sb.auth.signInWithPassword({ email: email.trim(), password: pass });
      if (result.error) throw result.error;
      // Wait for hydration
      await _waitForHydration();
      var u = window.currentSupabaseUser;
      showToast && showToast('Welcome back!', 'success');
      _routeUser(u);
      return;
    }
    // Fallback to existing doLogin
    if (typeof doLogin === 'function') {
      document.getElementById('loginUser').value = email;
      document.getElementById('loginPass').value = pass;
      doLogin();
    }
  } catch(e) {
    var msg = e.message || 'Sign in failed';
    if (msg.includes('Invalid login')) msg = 'Incorrect email or password';
    if (msg.includes('Email not confirmed')) msg = 'Check your email to confirm your account first';
    _portalErr('portalSignInError', '✕ ' + msg);
  } finally {
    _portalSetBtn(btn, false, 'Sign In →');
  }
};

/* ═══════════════════════════════════════════════════════════════════
   USER REGISTER PORTAL
═══════════════════════════════════════════════════════════════════ */
window.portalRegister = async function() {
  var name  = (document.getElementById('prgName')  || {}).value || '';
  var email = (document.getElementById('prgEmail') || {}).value || '';
  var pass  = (document.getElementById('prgPass')  || {}).value || '';
  var pass2 = (document.getElementById('prgPass2') || {}).value || '';
  var btn   = document.querySelector('#portal_register .portal-btn');

  _portalErr('portalRegError', '');

  if (!email) { _portalErr('portalRegError', 'Email is required'); return; }
  if (pass.length < 6) { _portalErr('portalRegError', 'Password must be at least 6 characters'); return; }
  if (pass !== pass2)  { _portalErr('portalRegError', 'Passwords do not match'); return; }

  _portalSetBtn(btn, true, 'Create Account →');

  try {
    var sb = _sbClient();
    var D  = window.AnxietyCoreData;

    if (sb) {
      var result = await sb.auth.signUp({
        email: email.trim(),
        password: pass,
        options: {
          data: { display_name: name || email.split('@')[0], full_name: name || '' }
        }
      });
      if (result.error) throw result.error;

      // Process referral if any
      var refCode = sessionStorage.getItem('ac_ref');
      if (refCode && result.data && result.data.user) {
        if (window.AC_Referral && typeof AC_Referral.processRef === 'function') {
          await AC_Referral.processRef(result.data.user.id);
        }
      }

      // Check if email confirmation required
      if (result.data && result.data.session) {
        await _waitForHydration();
        showToast && showToast('Account created! Welcome to AnxietyCore.', 'success');
        showScreen('onboarding');
      } else {
        _portalErr('portalRegError', '');
        var btn2 = document.querySelector('#portal_register .portal-btn');
        if (btn2) {
          btn2.textContent = '✓ Check your email to confirm';
          btn2.style.background = 'rgba(34,211,160,0.2)';
          btn2.style.color = 'var(--green)';
          btn2.disabled = true;
        }
      }
    } else if (D && D.signUpWithEmail) {
      var r = await D.signUpWithEmail(email.trim(), pass, name);
      if (r.error) throw r.error;
      showToast && showToast('Account created!', 'success');
      showScreen('onboarding');
    }
  } catch(e) {
    var msg = e.message || 'Registration failed';
    if (msg.includes('already registered')) msg = 'An account with this email already exists. Sign in instead.';
    if (msg.includes('invalid email'))       msg = 'Please enter a valid email address';
    _portalErr('portalRegError', '✕ ' + msg);
  } finally {
    _portalSetBtn(btn, false, 'Create Account →');
  }
};

/* ═══════════════════════════════════════════════════════════════════
   ADMIN PORTAL SIGN IN
═══════════════════════════════════════════════════════════════════ */
window.portalAdminSignIn = async function() {
  var email = (document.getElementById('padEmail') || {}).value || '';
  var pass  = (document.getElementById('padPass')  || {}).value || '';
  var btn   = document.querySelector('#portal_admin .portal-btn');

  _portalErr('portalAdminError', '');
  if (!email || !pass) { _portalErr('portalAdminError', 'Email and password required'); return; }
  _portalSetBtn(btn, true, 'Access Admin Dashboard →');

  try {
    var sb = _sbClient();
    if (sb) {
      var result = await sb.auth.signInWithPassword({ email: email.trim(), password: pass });
      if (result.error) throw result.error;
      await _waitForHydration();
      var u = window.currentSupabaseUser;
      if (!u || (u.role !== 'admin')) {
        await sb.auth.signOut();
        window.currentSupabaseUser = null;
        _portalErr('portalAdminError', '✕ You do not have admin access. Contact support if this is an error.');
        return;
      }
      window._supabaseAdminActive = true;
      showToast && showToast('Admin access granted', 'success');
      showScreen('admin');
      setTimeout(function() { if (typeof renderAdminUsersTable === 'function') renderAdminUsersTable(); }, 200);
    }
  } catch(e) {
    var msg = e.message || 'Sign in failed';
    if (msg.includes('Invalid login')) msg = 'Incorrect credentials';
    _portalErr('portalAdminError', '✕ ' + msg);
  } finally {
    _portalSetBtn(btn, false, 'Access Admin Dashboard →');
  }
};

/* ═══════════════════════════════════════════════════════════════════
   ENTERPRISE PORTAL — tabs
═══════════════════════════════════════════════════════════════════ */
window.entPortalTab = function(tab) {
  ['login','create','join'].forEach(function(t) {
    var el = document.getElementById('entPortal_' + t);
    if (el) el.style.display = t === tab ? 'block' : 'none';
    var btn = document.getElementById('entPortalTab' + t.charAt(0).toUpperCase() + t.slice(1));
    if (btn) btn.classList.toggle('active', t === tab);
  });
};

/* Enterprise Sign In */
window.portalEntSignIn = async function() {
  var email = (document.getElementById('pelEmail') || {}).value || '';
  var pass  = (document.getElementById('pelPass')  || {}).value || '';
  var btn   = document.querySelector('#entPortal_login .portal-btn');

  _portalErr('portalEntLoginError', '');
  if (!email || !pass) { _portalErr('portalEntLoginError', 'Email and password required'); return; }
  _portalSetBtn(btn, true, 'Sign In to Enterprise →');

  try {
    var sb = _sbClient();
    var result = await sb.auth.signInWithPassword({ email: email.trim(), password: pass });
    if (result.error) throw result.error;
    await _waitForHydration();
    var u = window.currentSupabaseUser;
    if (!u) throw new Error('Session not restored');

    if (u.role === 'admin' || u.role === 'org_admin' || u.role === 'organization_admin') {
      showToast && showToast('Welcome to Enterprise Portal', 'success');
      if (typeof entLoadDashboard === 'function') entLoadDashboard();
      else showScreen('enterprise');
    } else {
      // Regular user — route normally
      _routeUser(u);
    }
  } catch(e) {
    var msg = e.message || 'Sign in failed';
    if (msg.includes('Invalid login')) msg = 'Incorrect email or password';
    _portalErr('portalEntLoginError', '✕ ' + msg);
  } finally {
    _portalSetBtn(btn, false, 'Sign In to Enterprise →');
  }
};

/* Enterprise Create Org */
window.portalEntCreate = async function() {
  var name    = (document.getElementById('pecName')    || {}).value || '';
  var email   = (document.getElementById('pecEmail')   || {}).value || '';
  var pass    = (document.getElementById('pecPass')    || {}).value || '';
  var orgName = (document.getElementById('pecOrgName') || {}).value || '';
  var orgType = (document.getElementById('pecOrgType') || {}).value || 'corporate';
  var btn     = document.querySelector('#entPortal_create .portal-btn');

  _portalErr('portalEntCreateError', '');
  if (!email || !pass || !orgName) { _portalErr('portalEntCreateError', 'All fields are required'); return; }
  if (pass.length < 6) { _portalErr('portalEntCreateError', 'Password must be at least 6 characters'); return; }
  _portalSetBtn(btn, true, 'Create Organisation →');

  try {
    var sb = _sbClient();
    // 1. Register user
    var regResult = await sb.auth.signUp({
      email: email.trim(), password: pass,
      options: { data: { display_name: name || email.split('@')[0], full_name: name || '' } }
    });
    if (regResult.error) throw regResult.error;

    await _waitForHydration(3000);
    var u = window.currentSupabaseUser;
    var userId = (regResult.data && regResult.data.user) ? regResult.data.user.id : (u ? u.id : null);
    if (!userId) throw new Error('User not created');

    // 2. Create org
    var D    = window.AnxietyCoreData;
    var slug = orgName.trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').substring(0,40) + '-' + Date.now().toString(36);
    var orgResult = await D.createOrganization(orgName.trim(), slug, orgType, null, userId, email.trim(), []);
    if (orgResult && orgResult.error) throw new Error(orgResult.error);

    // 3. Set user as org_admin
    await sb.from('profiles').update({ role: 'org_admin', org_id: orgResult.data.id }).eq('id', userId);
    if (window.currentSupabaseUser) {
      window.currentSupabaseUser.role   = 'org_admin';
      window.currentSupabaseUser.org_id = orgResult.data.id;
    }

    window._currentOrgId = orgResult.data.id;
    showToast && showToast('Organisation created! Welcome.', 'success');
    if (typeof entLoadDashboard === 'function') entLoadDashboard(orgResult.data.id);
    else showScreen('enterprise');

  } catch(e) {
    var msg = e.message || 'Failed';
    if (msg.includes('already registered')) msg = 'An account with this email already exists. Use the Sign In tab.';
    _portalErr('portalEntCreateError', '✕ ' + msg);
  } finally {
    _portalSetBtn(btn, false, 'Create Organisation →');
  }
};

/* Enterprise Join with Code */
window.portalEntJoin = async function() {
  var email = (document.getElementById('pejEmail') || {}).value || '';
  var pass  = (document.getElementById('pejPass')  || {}).value || '';
  var code  = (document.getElementById('pejCode')  || {}).value || '';
  var btn   = document.querySelector('#entPortal_join .portal-btn');

  _portalErr('portalEntJoinError', '');
  if (!email || !pass || !code) { _portalErr('portalEntJoinError', 'All fields required'); return; }
  _portalSetBtn(btn, true, 'Join Organisation →');

  try {
    var sb = _sbClient();
    // Sign in or up
    var result = await sb.auth.signInWithPassword({ email: email.trim(), password: pass });
    if (result.error) {
      // Try registering
      var regR = await sb.auth.signUp({ email: email.trim(), password: pass, options: { data: { display_name: email.split('@')[0] } } });
      if (regR.error) throw regR.error;
    }
    await _waitForHydration();
    var u = window.currentSupabaseUser;
    if (!u) throw new Error('Could not restore session');

    // Find org by code
    var orgRow = await sb.from('organizations').select('id,name').eq('org_code', code.trim().toUpperCase()).maybeSingle();
    if (!orgRow.data) throw new Error('Organisation code not found. Check the code and try again.');

    // Add as member
    await sb.from('org_members').upsert({ org_id: orgRow.data.id, user_id: u.id, org_role: 'member', active: true }, { onConflict: 'org_id,user_id' });
    await sb.from('profiles').update({ org_id: orgRow.data.id }).eq('id', u.id);

    showToast && showToast('Joined ' + orgRow.data.name + '!', 'success');
    _routeUser(u);
  } catch(e) {
    _portalErr('portalEntJoinError', '✕ ' + (e.message || 'Failed'));
  } finally {
    _portalSetBtn(btn, false, 'Join Organisation →');
  }
};

/* ═══════════════════════════════════════════════════════════════════
   WAIT FOR HYDRATION HELPER
═══════════════════════════════════════════════════════════════════ */
function _waitForHydration(maxMs) {
  return new Promise(function(resolve) {
    maxMs = maxMs || 4000;
    var start = Date.now();
    var interval = setInterval(function() {
      if (window.currentSupabaseUser || Date.now() - start > maxMs) {
        clearInterval(interval);
        resolve(window.currentSupabaseUser);
      }
    }, 80);
  });
}

/* ═══════════════════════════════════════════════════════════════════
   ONBOARDING QUIZ ENGINE — 1 question at a time
═══════════════════════════════════════════════════════════════════ */
var OB = window.OB || {};
OB.questions = [
  {
    key: 'type',
    question: 'How would you best describe your anxiety?',
    options: [
      { icon:'⚡', label:'Racing thoughts and overthinking',        value:'overthinking' },
      { icon:'💓', label:'Physical symptoms (heart, chest, breath)', value:'physical' },
      { icon:'😰', label:'Social situations or being judged',        value:'social' },
      { icon:'🌀', label:'Panic attacks or sudden intense fear',     value:'panic' },
      { icon:'🔄', label:'Constant low-level worry I can\'t shake',  value:'generalised' },
    ]
  },
  {
    key: 'severity',
    question: 'How much is anxiety currently affecting your life?',
    options: [
      { icon:'🟢', label:'Mildly — noticeable but manageable',       value:3 },
      { icon:'🟡', label:'Moderately — affecting some areas',        value:5 },
      { icon:'🟠', label:'Significantly — limiting daily activities', value:7 },
      { icon:'🔴', label:'Severely — controlling most of my life',   value:9 },
    ]
  },
  {
    key: 'duration',
    question: 'How long have you been dealing with this?',
    options: [
      { icon:'📅', label:'Less than 3 months',   value:'recent' },
      { icon:'📆', label:'3–12 months',           value:'months' },
      { icon:'🗓️', label:'1–5 years',             value:'years' },
      { icon:'⏳', label:'More than 5 years',     value:'chronic' },
    ]
  },
  {
    key: 'tried',
    question: 'What have you tried before?',
    options: [
      { icon:'🧘', label:'Meditation or mindfulness apps',   value:'meditation' },
      { icon:'💊', label:'Medication',                       value:'medication' },
      { icon:'🗣️', label:'Therapy or counselling',          value:'therapy' },
      { icon:'📚', label:'Self-help books or courses',       value:'selfhelp' },
      { icon:'❌', label:'Nothing yet',                      value:'nothing' },
    ]
  },
  {
    key: 'goal',
    question: 'What\'s your primary goal with AnxietyCore?',
    options: [
      { icon:'🧠', label:'Understand and rewire my patterns',     value:'rewire' },
      { icon:'🛌', label:'Sleep better and switch off at night',   value:'sleep' },
      { icon:'💼', label:'Perform better under pressure at work',  value:'performance' },
      { icon:'💬', label:'Feel confident in social situations',    value:'social' },
      { icon:'🔋', label:'Recover from burnout and exhaustion',   value:'burnout' },
    ]
  },
  {
    key: 'readiness',
    question: 'How committed are you to doing the work?',
    options: [
      { icon:'🚶', label:'Curious — exploring options',            value:'curious' },
      { icon:'🏃', label:'Ready — willing to do the work',         value:'ready' },
      { icon:'🏋️', label:'All in — this is a priority for me',    value:'committed' },
    ]
  },
];
OB.answers   = {};
OB.current   = 0;

window.obRenderQuestion = function() {
  var q    = OB.questions[OB.current];
  var area = document.getElementById('obArea');
  var fill = document.getElementById('obFill');
  if (!q || !area) return;

  var pct = Math.round(((OB.current) / OB.questions.length) * 100);
  if (fill) fill.style.width = pct + '%';

  area.innerHTML = ''
    + '<div class="ob-step-label">Step ' + (OB.current+1) + ' of ' + OB.questions.length + '</div>'
    + '<div class="ob-question">' + q.question + '</div>'
    + '<div class="ob-options" id="obOptions">'
    + q.options.map(function(opt, i) {
        var isSelected = OB.answers[q.key] === opt.value;
        return '<button class="ob-option' + (isSelected ? ' selected' : '') + '" '
          + 'onclick="obSelect(\'' + q.key + '\', ' + JSON.stringify(opt.value) + ', this)">'
          + '<span class="ob-option-icon">' + opt.icon + '</span>'
          + '<span>' + opt.label + '</span>'
          + '</button>';
      }).join('')
    + '</div>'
    + '<div class="ob-progress-label">'
    + OB.questions.filter(function(qq) { return OB.answers[qq.key] !== undefined; }).length
    + ' of ' + OB.questions.length + ' completed</div>'
    + '<div class="ob-nav">'
    + (OB.current > 0 ? '<button class="ob-back-btn" onclick="obBack()">← Back</button>' : '<div></div>')
    + '<button class="ob-next-btn" id="obNextBtn" onclick="obNext()">'
    + (OB.current === OB.questions.length - 1 ? 'See My Results →' : 'Continue →')
    + '</button>'
    + '</div>';

  // Animation
  var card = document.querySelector('.ob-quiz-card');
  if (card) {
    card.style.animation = 'none';
    card.offsetHeight;
    card.style.animation = 'obCardIn 0.3s ease';
  }
};

window.obSelect = function(key, value, el) {
  OB.answers[key] = value;
  // Deselect siblings
  document.querySelectorAll('#obOptions .ob-option').forEach(function(btn) {
    btn.classList.remove('selected');
  });
  el.classList.add('selected');
  // Auto-advance after short delay
  setTimeout(function() { obNext(); }, 300);
};

window.obNext = function() {
  var q = OB.questions[OB.current];
  if (!q) return;
  if (OB.answers[q.key] === undefined) {
    // Highlight options to prompt selection
    document.querySelectorAll('#obOptions .ob-option').forEach(function(btn) {
      btn.style.borderColor = 'rgba(212,175,55,0.5)';
      setTimeout(function() { btn.style.borderColor = ''; }, 800);
    });
    return;
  }
  if (OB.current < OB.questions.length - 1) {
    OB.current++;
    obRenderQuestion();
  } else {
    obComplete();
  }
};

window.obBack = function() {
  if (OB.current > 0) {
    OB.current--;
    obRenderQuestion();
  }
};

window.obComplete = function() {
  var fill = document.getElementById('obFill');
  if (fill) fill.style.width = '100%';

  // Compute results
  var severity = OB.answers['severity'] || 5;
  var tier = severity >= 8 ? 'elite' : severity >= 5 ? 'executive' : 'core';
  var anxType = OB.answers['type'] || 'generalised';

  // Save to storage
  if (typeof AppStorage !== 'undefined') {
    AppStorage.setState({ anxietyType: anxType, severityScore: severity, recommendedTier: tier });
  }

  // Save to Supabase if logged in
  var u = window.currentSupabaseUser;
  var sb = _sbClient();
  if (sb && u) {
    sb.from('onboarding_profiles').upsert({
      user_id: u.id,
      anxiety_type: anxType,
      severity_score: severity,
      tier: tier,
      onboarding_complete: true,
      completed_at: new Date().toISOString()
    }, { onConflict: 'user_id' }).then(function() {
      sb.from('profiles').update({ onboarding_completed: true }).eq('id', u.id);
      if (window.currentSupabaseUser) window.currentSupabaseUser.onboarding = true;
    });
  }

  // Show plan picker
  var wrap = document.getElementById('obQuizWrap');
  var picker = document.getElementById('obPlanPicker');
  if (wrap)   wrap.style.display   = 'none';
  if (picker) picker.style.display = 'block';

  // Highlight recommended plan
  var allCards = document.querySelectorAll('.plan-card');
  allCards.forEach(function(c) { c.classList.remove('popular'); });
  var rec = document.getElementById('planCard_' + tier);
  if (rec) {
    rec.classList.add('popular');
    var existing = rec.querySelector('.plan-badge');
    if (existing) existing.textContent = '✅ Recommended for You';
    rec.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Call existing obComplete if it exists
  if (typeof window._legacyObComplete === 'function') window._legacyObComplete();
};

// Preserve legacy obComplete
document.addEventListener('DOMContentLoaded', function() {
  if (typeof window.obComplete === 'function' && !window._obOverridden) {
    window._legacyObComplete = window.obComplete;
    window._obOverridden = true;
  }
  // Also override the ob area renderer to use new quiz layout
  var origInitOb = window.initOnboarding || window.startOnboarding;
  // Trigger first question render when onboarding screen shows
});

/* ── Intercept showScreen('onboarding') to reset quiz ── */
(function() {
  var _safetyPoll = setInterval(function() {
    if (typeof window.showScreen === 'function' && !window.showScreen._portalPatched) {
      var _orig = window.showScreen;
      window.showScreen = function(id) {
        if (id === 'onboarding') {
          OB.current = 0;
          // Don't reset answers if returning from back
        }
        var result = _orig.call(this, id);
        if (id === 'onboarding') {
          setTimeout(function() {
            // Only render if obArea has no custom content
            var obWrap = document.getElementById('obQuizWrap');
            if (obWrap && obWrap.style.display !== 'none') {
              obRenderQuestion();
            }
          }, 50);
        }
        return result;
      };
      window.showScreen._portalPatched = true;
      clearInterval(_safetyPoll);
    }
  }, 100);
})();

/* ── Init quiz on DOMContentLoaded if onboarding is active ── */
document.addEventListener('DOMContentLoaded', function() {
  setTimeout(function() {
    var obArea = document.getElementById('obArea');
    if (obArea && !obArea.innerHTML.trim()) {
      obRenderQuestion();
    }
    var obWrap = document.getElementById('obQuizWrap');
    if (obWrap) obRenderQuestion();
  }, 400);
});

/* ═══════════════════════════════════════════════════════════════════
   KEYBOARD SHORTCUT: ESC to close portal, go home
═══════════════════════════════════════════════════════════════════ */
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') {
    var active = document.querySelector('.screen.active');
    if (active && ['portal_signin','portal_register','portal_admin','portal_enterprise'].includes(active.id)) {
      showScreen('home');
    }
  }
});

console.log('[portal.js] Loaded ✓');
