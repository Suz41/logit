if (typeof window !== 'undefined') {
  window.Logit = window.Logit || {};
} else if (typeof global !== 'undefined') {
  global.Logit = global.Logit || {};
}
var Logit =
  typeof window !== 'undefined'
    ? window.Logit
    : typeof global !== 'undefined'
      ? global.Logit
      : {};

Logit.Auth = {
  _currentUser: null,
  _mode: 'signin',
  _SESSION_TIMEOUT_KEY: 'logit_session_timeout',
  _REMEMBER_ME_KEY: 'logit_remember_me',
  _REMEMBERED_LOGIN_KEY: 'logit_remembered_login',
  _SESSION_TIMEOUT: 60 * 60 * 1000, // 60 minutes (applies only when Remember Me is off)
  _activityTimer: null,
  _lastActivityUpdate: 0,

  /**
   * Whether persistent session ("Remember me") is enabled. Defaults to true.
   * @returns {boolean}
   */
  isRememberMeEnabled() {
    try {
      return (
        typeof localStorage === 'undefined' ||
        localStorage.getItem(this._REMEMBER_ME_KEY) !== 'false'
      );
    } catch (_) {
      return true;
    }
  },

  /**
   * Persist the "Remember me" preference and clear saved login identifier when disabled.
   * @param {boolean} enabled
   * @returns {boolean}
   */
  setRememberMe(enabled) {
    var val = enabled !== false;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this._REMEMBER_ME_KEY, val ? 'true' : 'false');
        if (!val) {
          localStorage.removeItem(this._REMEMBERED_LOGIN_KEY);
        }
      }
    } catch (_) {}
    return val;
  },

  _getRememberMeSelection() {
    if (typeof document !== 'undefined') {
      var cb = document.getElementById('rememberMeCheckbox');
      if (cb) return !!cb.checked;
    }
    return this.isRememberMeEnabled();
  },

  restoreRememberMeUI() {
    if (typeof document === 'undefined') return;
    var remembered = this.isRememberMeEnabled();
    var cb = document.getElementById('rememberMeCheckbox');
    if (cb) cb.checked = remembered;

    var emailInput = document.getElementById('authEmail');
    if (emailInput && !emailInput.value && remembered) {
      try {
        var savedLogin =
          typeof localStorage !== 'undefined'
            ? localStorage.getItem(this._REMEMBERED_LOGIN_KEY)
            : null;
        if (savedLogin) emailInput.value = savedLogin;
      } catch (_) {}
    }
  },

  initWelcomePage() {
    this.restoreRememberMeUI();
    this.checkExistingSession();
    this.setupButtons();
  },

  async checkExistingSession() {
    try {
      // Only enforce inactivity timeout when Remember Me is explicitly disabled
      if (!this.isRememberMeEnabled()) {
        var lastActivity = localStorage.getItem(this._SESSION_TIMEOUT_KEY);
        if (
          lastActivity &&
          Date.now() - parseInt(lastActivity, 10) > this._SESSION_TIMEOUT
        ) {
          localStorage.removeItem(this._SESSION_TIMEOUT_KEY);
          localStorage.removeItem('logit_user_id');
          return; // Session expired
        }
      }

      var session = await Logit.Supabase.getSession();
      var user =
        session && session.user
          ? session.user
          : session
            ? await Logit.Supabase.getUser()
            : null;
      if (session && user) {
        this._currentUser = user;
        if (user.id && typeof localStorage !== 'undefined') {
          localStorage.setItem('logit_user_id', user.id);
          if (this.isRememberMeEnabled()) {
            localStorage.removeItem(this._SESSION_TIMEOUT_KEY);
          } else {
            localStorage.setItem(this._SESSION_TIMEOUT_KEY, String(Date.now()));
          }
        }
        this.redirectToLibrary();
        return;
      }
    } catch (e) {
      /* silent */
    }
  },

  /**
   * Update the user activity timestamp. Debounced to avoid excessive localStorage writes.
   */
  updateActivity() {
    if (this.isRememberMeEnabled()) return;
    var now = Date.now();
    if (now - this._lastActivityUpdate > 15000) { // at most once every 15s
      this._lastActivityUpdate = now;
      localStorage.setItem(this._SESSION_TIMEOUT_KEY, String(now));
    }
  },

  /**
   * Check if the client session has exceeded the inactivity limit (only when Remember Me is off).
   * @returns {boolean}
   */
  isSessionExpired() {
    if (this.isRememberMeEnabled()) return false;
    var lastActivity = localStorage.getItem(this._SESSION_TIMEOUT_KEY);
    if (!lastActivity) return false;
    return Date.now() - parseInt(lastActivity, 10) > this._SESSION_TIMEOUT;
  },

  /**
   * Initialize inactivity tracking on authenticated pages when Remember Me is disabled.
   */
  initActivityTracker() {
    var self = this;
    var uid = this.getUserId();
    if (!uid) return;

    // Remembered sessions stay signed in across app closes and idle periods
    if (this.isRememberMeEnabled()) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(this._SESSION_TIMEOUT_KEY);
        }
      } catch (_) {}
      return;
    }

    // Check if session is already expired
    if (this.isSessionExpired()) {
      console.warn('Session expired due to inactivity');
      this.signOut('timeout');
      return;
    }

    // Set initial activity
    this.updateActivity();

    // Attach user activity listeners
    var events = ['mousedown', 'keydown', 'touchstart', 'scroll'];
    var onUserActivity = function () {
      self.updateActivity();
    };

    events.forEach(function (evt) {
      window.addEventListener(evt, onUserActivity, { passive: true });
    });

    // Periodic heartbeat check for expiration
    if (this._activityTimer) clearInterval(this._activityTimer);
    this._activityTimer = setInterval(function () {
      if (self.isSessionExpired()) {
        console.warn('Session expired during inactivity check');
        self.signOut('timeout');
      }
    }, 60000);
  },

  /**
   * Get current user ID (single source of truth)
   * @returns {string|null}
   */
  getUserId() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem('logit_user_id') : null;
    } catch (_) {
      return null;
    }
  },

  setupButtons() {
    var self = this;
    var signInBtn = document.getElementById('signInBtn');
    var createBtn = document.getElementById('createAccountBtn');
    var toggleBtn = document.getElementById('togglePassword');
    var forgotBtn = document.getElementById('forgotPasswordBtn');
    var backBtn = document.getElementById('backToSignIn');
    var rememberCb = document.getElementById('rememberMeCheckbox');

    if (rememberCb)
      rememberCb.addEventListener('change', function () {
        self.setRememberMe(rememberCb.checked);
      });
    if (signInBtn)
      signInBtn.addEventListener('click', function () {
        self.handleSignIn();
      });
    if (createBtn)
      createBtn.addEventListener('click', function () {
        if (self._mode === 'signin') self.toggleMode();
        else self.handleCreateAccount();
      });
    if (backBtn)
      backBtn.addEventListener('click', function () {
        self.toggleMode();
      });
    if (toggleBtn)
      toggleBtn.addEventListener('click', function () {
        self.togglePassword();
      });
    if (forgotBtn)
      forgotBtn.addEventListener('click', function () {
        self.handleForgotPassword();
      });

    var passwordInput = document.getElementById('authPassword');
    if (passwordInput) {
      passwordInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (self._mode === 'signin') self.handleSignIn();
          else self.handleCreateAccount();
        }
      });
    }

    // Check query params for timeout message
    if (window.location.search.includes('reason=timeout')) {
      this.setMessage('Your session timed out due to inactivity. Please sign in again.');
    }
  },

  toggleMode() {
    var usernameField = document.getElementById('authUsername');
    var signInBtn = document.getElementById('signInBtn');
    var createBtn = document.getElementById('createAccountBtn');
    var forgotBtn = document.getElementById('forgotPasswordBtn');
    var optionsRow = document.getElementById('authOptionsRow');
    var backBtn = document.getElementById('backToSignIn');
    var divider = document.querySelector('.authDivider');

    if (this._mode === 'signin') {
      this._mode = 'signup';
      if (usernameField) usernameField.style.display = 'block';
      if (signInBtn) signInBtn.style.display = 'none';
      if (createBtn) createBtn.textContent = 'Create Account';
      if (optionsRow) optionsRow.style.display = 'none';
      if (forgotBtn) forgotBtn.style.display = 'none';
      if (backBtn) backBtn.style.display = 'flex';
      if (divider) divider.style.display = 'none';
    } else {
      this._mode = 'signin';
      if (usernameField) usernameField.style.display = 'none';
      if (signInBtn) signInBtn.style.display = 'block';
      if (createBtn) createBtn.textContent = 'Create Account';
      if (optionsRow) optionsRow.style.display = 'flex';
      if (forgotBtn) forgotBtn.style.display = 'block';
      if (backBtn) backBtn.style.display = 'none';
      if (divider) divider.style.display = 'flex';
    }
    this.setMessage('');
  },

  togglePassword() {
    var input = document.getElementById('authPassword');
    var btn = document.getElementById('togglePassword');
    if (!input || !btn) return;
    if (input.type === 'password') {
      input.type = 'text';
      btn.innerHTML = Logit.EYE_OPEN_SVG;
    } else {
      input.type = 'password';
      btn.innerHTML = Logit.EYE_CLOSED_SVG;
    }
  },

  setMessage(msg) {
    if (typeof document === 'undefined') return;
    var el = document.getElementById('authMessage');
    if (el) el.textContent = msg;
  },

  _TRUSTED_EMAIL_DOMAINS: [
    'gmail.com',
    'googlemail.com',
    'outlook.com',
    'hotmail.com',
    'live.com',
    'msn.com',
    'yahoo.com',
    'yahoo.co.in',
    'yahoo.co.uk',
    'ymail.com',
    'icloud.com',
    'me.com',
    'mac.com',
    'proton.me',
    'protonmail.com',
    'pm.me'
  ],

  _DISPOSABLE_EMAIL_DOMAINS: [
    'tempmail.com',
    'temp-mail.org',
    'temp-mail.io',
    'tempmailo.com',
    'tempmailaddress.com',
    'tempmails.net',
    'tempail.com',
    'tempinbox.com',
    'tempr.email',
    'mailinator.com',
    'guerrillamail.com',
    'guerrillamail.info',
    'guerrillamail.net',
    'guerrillamailblock.com',
    'sharklasers.com',
    'grr.la',
    'pokemail.net',
    'yopmail.com',
    'yopmail.fr',
    '10minutemail.com',
    '10minutemail.net',
    'trashmail.com',
    'trashmail.net',
    'getnada.com',
    'nada.email',
    'maildrop.cc',
    'dispostable.com',
    'mohmal.com',
    'fakeinbox.com',
    'fakemail.net',
    'throwawaymail.com',
    'emailondeck.com',
    'burnermail.io',
    'mailnesia.com',
    'mintemail.com',
    'spamgourmet.com',
    'mytemp.email',
    'mailcatch.com',
    'discard.email',
    'dropmail.me',
    'moakt.com',
    'emailfake.com',
    'tmailor.com',
    'tmpmail.org',
    'tmpmail.net',
    'inboxbear.com',
    'spambox.us',
    'binkmail.com',
    'anonbox.net',
    'harakirimail.com',
    'mailnull.com',
    'mytrashmail.com',
    'meltmail.com',
    'incognitomail.org',
    'wegwerfmail.de',
    'jetable.org',
    'filzmail.com',
    'getairmail.com',
    'instantemailaddress.com',
    '1secmail.com',
    '1secmail.org',
    '1secmail.net',
    'crazymailing.com',
    'emailtemp.org',
    'mail.tm',
    'mail.gw'
  ],

  /**
   * Check whether a domain belongs to a known disposable or temporary email service.
   * @param {string} domain
   * @returns {boolean}
   */
  isDisposableEmailDomain(domain) {
    var clean = String(domain || '').trim().toLowerCase();
    if (!clean) return false;
    for (var i = 0; i < this._DISPOSABLE_EMAIL_DOMAINS.length; i++) {
      var blocked = this._DISPOSABLE_EMAIL_DOMAINS[i];
      if (clean === blocked || clean.endsWith('.' + blocked)) return true;
    }
    return /(tempmail|temp-mail|10minutemail|guerrillamail|mailinator|yopmail|throwaway|trashmail|fakeinbox|fakemail|disposable|burnermail|1secmail)/i.test(
      clean
    );
  },

  /**
   * Canonicalize an email address for duplicate detection (collapses Gmail/Googlemail
   * dot-variants and +tag aliases to the underlying mailbox).
   * @param {string} email
   * @returns {string}
   */
  canonicalizeEmail(email) {
    var clean = String(email || '').trim().toLowerCase();
    var atIdx = clean.indexOf('@');
    if (atIdx <= 0) return clean;
    var local = clean.slice(0, atIdx);
    var domain = clean.slice(atIdx + 1);
    if (domain === 'gmail.com' || domain === 'googlemail.com') {
      var plusIdx = local.indexOf('+');
      if (plusIdx !== -1) local = local.slice(0, plusIdx);
      local = local.replace(/\./g, '');
      domain = 'gmail.com';
    }
    return local + '@' + domain;
  },

  /**
   * Validate an email address against format, +alias abuse, disposable/temp-mail domains,
   * and trusted real email providers.
   * @param {string} email
   * @returns {{ valid: boolean, normalized: string, canonical: string, error: string|null }}
   */
  validateEmail(email) {
    var normalized = String(email || '').trim().toLowerCase();
    if (!normalized || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(normalized)) {
      return { valid: false, normalized: normalized, canonical: normalized, error: 'Enter a valid email address' };
    }
    var parts = normalized.split('@');
    var local = parts[0];
    var domain = parts[1];
    if (
      parts.length !== 2 ||
      !local ||
      local.length > 64 ||
      local.startsWith('.') ||
      local.endsWith('.') ||
      local.indexOf('..') !== -1 ||
      domain.indexOf('..') !== -1
    ) {
      return { valid: false, normalized: normalized, canonical: normalized, error: 'Enter a valid email address' };
    }
    if (local.indexOf('+') !== -1) {
      return {
        valid: false,
        normalized: normalized,
        canonical: this.canonicalizeEmail(normalized),
        error: 'Email aliases with "+" are not allowed'
      };
    }
    if (this.isDisposableEmailDomain(domain)) {
      return {
        valid: false,
        normalized: normalized,
        canonical: normalized,
        error: 'Temporary or disposable email addresses are not allowed'
      };
    }
    if (this._TRUSTED_EMAIL_DOMAINS.indexOf(domain) === -1) {
      return {
        valid: false,
        normalized: normalized,
        canonical: normalized,
        error: 'Please use a supported email (Gmail, Outlook, Yahoo, iCloud, or Proton)'
      };
    }
    return {
      valid: true,
      normalized: normalized,
      canonical: this.canonicalizeEmail(normalized),
      error: null
    };
  },

  isTrustedEmail(email) {
    return this.validateEmail(email).valid;
  },

  /**
   * Normalize usernames consistently (trim + lowercase) before checking or saving.
   * @param {string} username
   * @returns {string}
   */
  normalizeUsername(username) {
    return String(username || '').trim().toLowerCase();
  },

  /**
   * Validate a normalized username.
   * @param {string} username
   * @returns {{ valid: boolean, normalized: string, error: string|null }}
   */
  validateUsername(username) {
    const normalized = this.normalizeUsername(username);
    if (!normalized || normalized.length < 2) {
      return { valid: false, normalized, error: 'Username must be at least 2 characters' };
    }
    if (normalized.length > 60) {
      return { valid: false, normalized, error: 'Username must be 60 characters or fewer' };
    }
    if (normalized.includes('@')) {
      return { valid: false, normalized, error: 'Username cannot contain @' };
    }
    return { valid: true, normalized, error: null };
  },

  /**
   * Detect PostgreSQL unique constraint violation for username collisions (23505).
   * @param {Object|null} err
   * @returns {boolean}
   */
  isUniqueUsernameViolation(err) {
    if (!err) return false;
    const code = String(err.code || '');
    const msg = String(err.message || '') + ' ' + String(err.details || '');
    return (
      code === '23505' ||
      /idx_users_username|users_username|duplicate key|unique constraint/i.test(msg)
    );
  },

  _persistLoginState(userId, loginIdentifier, rememberMe) {
    try {
      if (typeof localStorage === 'undefined') return;
      if (userId) localStorage.setItem('logit_user_id', userId);
      if (rememberMe) {
        localStorage.removeItem(this._SESSION_TIMEOUT_KEY);
        if (loginIdentifier) {
          localStorage.setItem(this._REMEMBERED_LOGIN_KEY, String(loginIdentifier));
        }
      } else {
        localStorage.setItem(this._SESSION_TIMEOUT_KEY, String(Date.now()));
        localStorage.removeItem(this._REMEMBERED_LOGIN_KEY);
      }
    } catch (_) {}
  },

  async handleSignIn() {
    var input = (document.getElementById('authEmail') || {}).value;
    var password = (document.getElementById('authPassword') || {}).value;
    if (!input || !password) {
      this.setMessage('Enter email/username and password');
      return;
    }

    var rememberMe = this._getRememberMeSelection();
    var trimmed = input.trim();
    if (!trimmed.includes('@')) {
      return await this.signInWithUsername(trimmed, password.trim(), rememberMe);
    }
    var emailCheck = this.validateEmail(trimmed);
    if (!emailCheck.valid) {
      this.setMessage(emailCheck.error);
      return;
    }
    await this.signInWithEmail(emailCheck.normalized, password.trim(), rememberMe);
  },

  /**
   * Sign in with username via server-side Supabase Edge Function (`username-signin`).
   * Credentials are verified server-side so account email addresses are never exposed
   * to anonymous callers or returned during failed login lookups.
   * @param {string} username
   * @param {string} password
   * @param {boolean} [rememberMe]
   * @returns {Promise<{ success: boolean, error: string|null }>}
   */
  async signInWithUsername(username, password, rememberMe) {
    var check = this.validateUsername(username);
    if (!check.valid || !password) {
      this.setMessage('Invalid login credentials');
      return { success: false, error: 'Invalid login credentials' };
    }

    var shouldRemember =
      typeof rememberMe === 'boolean' ? rememberMe : this._getRememberMeSelection();
    this.setRememberMe(shouldRemember);

    var client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    if (!client) {
      this.setMessage('Cloud not configured');
      return { success: false, error: 'Cloud not configured' };
    }

    var supabaseUrl = '';
    var anonKey = '';
    try {
      supabaseUrl =
        (typeof localStorage !== 'undefined' && localStorage.getItem('supabase_url')) ||
        (Logit.Supabase && Logit.Supabase._defaults && Logit.Supabase._defaults.url) ||
        '';
      anonKey =
        (typeof localStorage !== 'undefined' && localStorage.getItem('supabase_anon_key')) ||
        (Logit.Supabase && Logit.Supabase._defaults && Logit.Supabase._defaults.key) ||
        '';
    } catch (_) {}

    if (!supabaseUrl || !anonKey) {
      this.setMessage('Username sign-in is unavailable. Please sign in with your email address.');
      return { success: false, error: 'Supabase configuration missing' };
    }

    try {
      var res = await fetch(supabaseUrl.replace(/\/+$/, '') + '/functions/v1/username-signin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: 'Bearer ' + anonKey
        },
        body: JSON.stringify({
          username: check.normalized,
          password: password
        })
      });

      var payload = null;
      try {
        payload = await res.json();
      } catch (_) {
        payload = null;
      }

      if (res.status === 404 || res.status === 501) {
        var unavailMsg = 'Username sign-in service is not deployed. Please sign in with your email address.';
        this.setMessage(unavailMsg);
        return { success: false, error: unavailMsg };
      }

      if (!res.ok || !payload || !payload.session || !payload.session.access_token) {
        var authErrMsg = (payload && payload.error) || 'Invalid login credentials';
        this.setMessage(authErrMsg);
        return { success: false, error: authErrMsg };
      }

      var sessionUser = payload.user || null;
      if (client.auth && typeof client.auth.setSession === 'function') {
        var { data: sessionData, error: setErr } = await client.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token
        });
        if (setErr) {
          this.setMessage(setErr.message || 'Sign-in failed');
          return { success: false, error: setErr.message || 'Sign-in failed' };
        }
        if (sessionData && sessionData.user) {
          sessionUser = sessionData.user;
        }
      }

      if (!sessionUser || !sessionUser.id) {
        this.setMessage('Sign-in failed');
        return { success: false, error: 'Missing user session' };
      }

      this._currentUser = sessionUser;
      this._persistLoginState(sessionUser.id, check.normalized, shouldRemember);

      var initRes = await this.initializeCloudUser();
      if (initRes && !initRes.success && initRes.error) {
        this.setMessage(initRes.error);
        return { success: false, error: initRes.error };
      }

      this.redirectToLibrary();
      return { success: true, error: null };
    } catch (e) {
      var fallbackMsg = 'Username sign-in unavailable. Please sign in with your email address.';
      this.setMessage(fallbackMsg);
      return { success: false, error: (e && e.message) || fallbackMsg };
    }
  },

  async handleCreateAccount() {
    var rawUsername = (document.getElementById('authUsername') || {}).value;
    var email = (document.getElementById('authEmail') || {}).value;
    var password = (document.getElementById('authPassword') || {}).value;
    if (!rawUsername || !email || !password) {
      this.setMessage('Fill all fields');
      return;
    }
    var check = this.validateUsername(rawUsername);
    if (!check.valid) {
      this.setMessage(check.error);
      return;
    }
    var emailCheck = this.validateEmail(email);
    if (!emailCheck.valid) {
      this.setMessage(emailCheck.error);
      return;
    }
    if (password.length < 6) {
      this.setMessage('Password must be 6+ characters');
      return;
    }
    await this.signUpWithEmail(emailCheck.normalized, password.trim(), check.normalized);
  },

  async handleForgotPassword() {
    var email = (document.getElementById('authEmail') || {}).value;
    if (!email) {
      this.setMessage('Enter your email first');
      return;
    }
    var emailCheck = this.validateEmail(email);
    if (!emailCheck.valid) {
      this.setMessage(emailCheck.error);
      return;
    }
    email = emailCheck.normalized;
    var client = Logit.Supabase.getClient();
    if (!client) {
      this.setMessage('Cloud not configured');
      return;
    }
    try {
      var { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + '/reset.html'
      });
      if (error) {
        this.setMessage(error.message);
        return;
      }
      this.setMessage('Reset link sent! Check your email.');
    } catch (e) {
      this.setMessage('Failed to send reset link');
    }
  },

  async signInWithEmail(email, password, rememberMe) {
    var shouldRemember =
      typeof rememberMe === 'boolean' ? rememberMe : this._getRememberMeSelection();
    this.setRememberMe(shouldRemember);

    var client = Logit.Supabase.getClient();
    if (!client) {
      this.setMessage('Cloud not configured');
      return;
    }
    try {
      var { data, error } = await client.auth.signInWithPassword({
        email: email,
        password: password
      });
      if (error) {
        this.setMessage(error.message);
        return;
      }
      this._currentUser = data.user;
      this._persistLoginState(data.user.id, email, shouldRemember);
      var initRes = await this.initializeCloudUser();
      if (initRes && !initRes.success && initRes.error) {
        this.setMessage(initRes.error);
        return;
      }
      this.redirectToLibrary();
    } catch (e) {
      this.setMessage('Sign-in failed');
    }
  },

  async signUpWithEmail(email, password, username) {
    var shouldRemember = this._getRememberMeSelection();
    this.setRememberMe(shouldRemember);

    var emailCheck = this.validateEmail(email);
    if (!emailCheck.valid) {
      this.setMessage(emailCheck.error);
      return { success: false, error: emailCheck.error };
    }
    var cleanEmail = emailCheck.normalized;

    var client = Logit.Supabase.getClient();
    if (!client) {
      this.setMessage('Cloud not configured');
      return { success: false, error: 'Cloud not configured' };
    }

    var check = this.validateUsername(username);
    if (!check.valid) {
      this.setMessage(check.error);
      return { success: false, error: check.error };
    }
    var cleanUsername = check.normalized;

    try {
      // Secure availability check via SECURITY DEFINER RPC (never exposes user emails)
      var { data: isAvailable, error: rpcErr } = await client.rpc('check_username_available', {
        check_username: cleanUsername
      });
      if (rpcErr) {
        this.setMessage('Could not verify username availability. Please try again.');
        return { success: false, error: rpcErr.message };
      }
      if (isAvailable === false) {
        this.setMessage('Username already taken');
        return { success: false, error: 'Username already taken' };
      }
    } catch (e) {
      this.setMessage('Could not verify username availability. Please try again.');
      return { success: false, error: e.message };
    }

    try {
      // Check canonical email uniqueness (blocks duplicate active accounts and Gmail dot variants)
      var { data: isEmailAvailable, error: emailRpcErr } = await client.rpc('check_email_available', {
        check_email: cleanEmail
      });
      if (!emailRpcErr && isEmailAvailable === false) {
        this.setMessage('An account with this email already exists');
        return { success: false, error: 'An account with this email already exists' };
      }
    } catch (_) {
      /* Ignore if check_email_available RPC is not deployed yet; server trigger / auth handles it */
    }

    try {
      var origin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
      var { data, error } = await client.auth.signUp({
        email: cleanEmail,
        password: password,
        options: {
          emailRedirectTo: origin + '/index.html',
          data: { username: cleanUsername }
        }
      });
      if (error) {
        var rawMsg = String(error.message || '');
        var msg = /already/i.test(rawMsg)
          ? 'An account with this email already exists'
          : /temp|disposable|not allowed|trusted/i.test(rawMsg)
            ? rawMsg
            : rawMsg || 'Sign-up failed';
        this.setMessage(msg);
        return { success: false, error: msg };
      }

      // Supabase returns identities=[] without error when email confirmation is enabled and email already exists
      if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        this.setMessage('An account with this email already exists');
        return { success: false, error: 'An account with this email already exists' };
      }

      // If session is immediately active, claim normalized username atomically in DB (DB unique index is authoritative)
      if (data && data.user && data.session) {
        this._currentUser = data.user;
        var claimRes = await this.initializeCloudUser();
        if (!claimRes.success) {
          // Another concurrent signup claimed this username first
          try {
            await client.auth.updateUser({ data: { username: null } });
            await client.auth.signOut();
          } catch (_) {}
          this._currentUser = null;
          localStorage.removeItem('logit_user_id');
          this.setMessage(claimRes.error || 'Username already taken');
          return { success: false, error: claimRes.error || 'Username already taken' };
        }
        this._persistLoginState(data.user.id, cleanUsername, shouldRemember);
      }

      this.setMessage('Check your email to confirm your account.');
      return { success: true, error: null };
    } catch (e) {
      this.setMessage('Sign-up failed');
      return { success: false, error: 'Sign-up failed' };
    }
  },

  async signOut(reason) {
    if (this._activityTimer) clearInterval(this._activityTimer);
    var client = Logit.Supabase.getClient();
    if (client) {
      try {
        await client.auth.signOut();
      } catch (e) {
        /* silent */
      }
    }
    localStorage.removeItem('logit_user_id');
    localStorage.removeItem(this._SESSION_TIMEOUT_KEY);
    if (!this.isRememberMeEnabled()) {
      localStorage.removeItem(this._REMEMBERED_LOGIN_KEY);
    }

    // Clear backup session state & scrub any legacy tokens on sign-out to prevent account mix-ups
    if (Logit.Backup && typeof Logit.Backup.clearSessionState === 'function') {
      Logit.Backup.clearSessionState();
    } else if (typeof localStorage !== 'undefined') {
      ['logit_drive_token', 'logit_drive_token_expires_at', 'logit_drive_connected'].forEach(function (k) {
        try { localStorage.removeItem(k); } catch (_) {}
      });
    }

    var target = 'welcome.html';
    if (reason === 'timeout') target += '?reason=timeout';

    if (window.Logit && window.Logit.Utils && typeof window.Logit.Utils.navTo === 'function') {
      Logit.Utils.navTo(target);
    } else {
      window.location.href = target;
    }
  },

  async initializeCloudUser() {
    if (!this._currentUser) return { success: false, error: 'Not signed in' };
    var client = Logit.Supabase.getClient();
    if (!client) return { success: false, error: 'Cloud not configured' };
    try {
      var rawUsername =
        (this._currentUser.user_metadata &&
          this._currentUser.user_metadata.username) ||
        (this._currentUser.email || '').split('@')[0] ||
        'user';
      var username = this.normalizeUsername(rawUsername);
      var { error } = await client.from('users').upsert(
        {
          id: this._currentUser.id,
          email: this._currentUser.email,
          username: username,
          created_at: new Date().toISOString()
        },
        { onConflict: 'id' }
      );
      if (error) {
        if (this.isUniqueUsernameViolation(error)) {
          return {
            success: false,
            error: 'Username "' + username + '" is already taken by another account. Please choose another username in Profile.'
          };
        }
        return { success: false, error: error.message };
      }
      localStorage.setItem('logit_user_id', this._currentUser.id);
      return { success: true, error: null };
    } catch (e) {
      return { success: false, error: e.message || 'Failed to initialize user' };
    }
  },

  redirectToLibrary() {
    if (typeof window === 'undefined') return;
    setTimeout(function () {
      if (window.Logit && window.Logit.Utils && typeof window.Logit.Utils.navTo === 'function') {
        Logit.Utils.navTo('index.html');
      } else {
        window.location.href = 'index.html';
      }
    }, 300);
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logit.Auth;
}

// Initialize activity tracking when DOM is ready on authenticated pages
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    var path = (typeof window !== 'undefined' && window.location && window.location.pathname) || '';
    if (!/\/?(welcome|reset)(\.html)?$/i.test(path)) {
      Logit.Auth.initActivityTracker();
    }
  });
}
