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

/**
 * Google Drive Integration Module for Logit
 * Supports persistent server-side OAuth2 Authorization Code flow via Supabase Edge Functions
 * (refresh tokens encrypted at rest server-side, never stored in browser storage)
 * with safe browser-token expiry detection, auto-backup retries, overlap prevention, and status tracking.
 */
Logit.Drive = {
  _CLIENT_ID:
    '526761149863-6hd6eg1mqjnj41ajtesr2k8g7ch70ail.apps.googleusercontent.com',
  // Least-privilege scope: drive.file only accesses files created/opened by Log!t
  _SCOPE:
    'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
  _FOLDER_NAME: 'Logit',
  _FOLDER_KEY: 'logit_drive_folder_id',
  _TOKEN_KEY: 'logit_drive_token',
  _EXPIRY_KEY: 'logit_drive_token_expires_at',
  _AUTH_MODE_KEY: 'logit_drive_auth_mode',
  _CONNECTED_KEY: 'logit_drive_connected',
  _USER_EMAIL_KEY: 'logit_drive_user_email',
  _USER_NAME_KEY: 'logit_drive_user_name',
  _STATUS_KEY: 'logit_drive_status',
  _LAST_BACKUP_KEY: 'logit_last_backup',

  _tokenClient: null,
  _codeClient: null,
  _accessToken: null,
  _expiresAt: 0,
  _authMode: 'browser',
  _initialized: false,

  _backupInFlight: null,
  _backupQueued: false,
  _retryTimer: null,
  _retryCount: 0,
  _MAX_RETRIES: 3,
  _RETRY_BASE_MS: 5000,
  _statusListeners: [],
  _status: {
    state: 'disconnected',
    lastBackup: null,
    lastError: null,
    email: null,
    name: null
  },

  _storageGet(key) {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  },

  _storageSet(key, val) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, String(val));
    } catch (_) {}
  },

  _storageRemove(key) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
    } catch (_) {}
  },

  _sessionGet(key) {
    try {
      return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  },

  _sessionSet(key, val) {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, String(val));
    } catch (_) {}
  },

  _sessionRemove(key) {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key);
    } catch (_) {}
  },

  /**
   * Subscribe to backup/connection status changes.
   * @param {Function} listener
   * @returns {Function} unsubscribe
   */
  onStatusChange(listener) {
    if (typeof listener !== 'function') return function () {};
    this._statusListeners.push(listener);
    try {
      listener(this.getStatus());
    } catch (_) {}
    var self = this;
    return function () {
      self._statusListeners = self._statusListeners.filter(function (fn) {
        return fn !== listener;
      });
    };
  },

  getStatus() {
    return Object.assign({}, this._status, { authMode: this._authMode });
  },

  _setStatus(patch) {
    this._status = Object.assign({}, this._status, patch);
    try {
      this._storageSet(this._STATUS_KEY, JSON.stringify(this._status));
    } catch (_) {}
    var snapshot = this.getStatus();
    this._statusListeners.forEach(function (fn) {
      try {
        fn(snapshot);
      } catch (_) {}
    });
  },

  /**
   * Check if the current in-memory access token has expired (with 60s safety buffer).
   * @returns {boolean}
   */
  isTokenExpired() {
    if (!this._accessToken) return true;
    if (!this._expiresAt) return false;
    return Date.now() >= this._expiresAt - 60000;
  },

  /**
   * Check if client currently holds a valid, non-expired access token.
   * Never treats an expired browser token as permanently connected.
   * @returns {boolean}
   */
  isAuthenticated() {
    if (!this._accessToken) return false;
    if (this.isTokenExpired()) {
      return false;
    }
    return true;
  },

  /**
   * Check if Drive is connected (either valid token or persistent server-side Edge auth).
   * @returns {boolean}
   */
  isConnected() {
    return this.isAuthenticated() || (this._authMode === 'edge' && this._storageGet(this._CONNECTED_KEY) === 'true');
  },

  /**
   * Scrub any legacy persisted Google access tokens or expiry metadata from browser storage.
   * Access tokens must live in JS memory only; persistent reconnection uses server-side Edge Functions.
   */
  _scrubLegacyStoredTokens() {
    this._sessionRemove(this._TOKEN_KEY);
    this._storageRemove(this._TOKEN_KEY);
    this._storageRemove(this._EXPIRY_KEY);
  },

  /**
   * Initialize Google Auth clients, remove any legacy stored access tokens, and restore Edge session if available.
   */
  init() {
    var savedStatusRaw = this._storageGet(this._STATUS_KEY);
    if (savedStatusRaw) {
      try {
        this._status = Object.assign({}, this._status, JSON.parse(savedStatusRaw));
      } catch (_) {}
    }

    var savedLastBackup = this._storageGet(this._LAST_BACKUP_KEY);
    if (savedLastBackup && !this._status.lastBackup) {
      this._status.lastBackup = parseInt(savedLastBackup, 10) || null;
    }

    var hadLegacyToken = Boolean(this._sessionGet(this._TOKEN_KEY) || this._storageGet(this._TOKEN_KEY));
    this._scrubLegacyStoredTokens();

    this._authMode = this._storageGet(this._AUTH_MODE_KEY) || 'browser';
    var savedEmail = this._storageGet(this._USER_EMAIL_KEY);
    var savedName = this._storageGet(this._USER_NAME_KEY);

    if (this._accessToken && this.isTokenExpired()) {
      this._handleExpiredToken();
    } else if (this._accessToken) {
      this._setStatus({
        state: 'connected',
        lastError: null,
        email: savedEmail,
        name: savedName
      });
    } else if (this._authMode === 'edge' && this._storageGet(this._CONNECTED_KEY) === 'true') {
      this._setStatus({
        state: 'connected',
        lastError: null,
        email: savedEmail,
        name: savedName
      });
      this.refreshTokenFromServer().catch(function () {});
    } else if (hadLegacyToken || (this._authMode !== 'edge' && this._storageGet(this._CONNECTED_KEY) === 'true')) {
      this._storageRemove(this._CONNECTED_KEY);
      this._setStatus({
        state: 'failed',
        lastError: 'Google Drive session expired. Please reconnect.'
      });
    } else if (!this._initialized) {
      // Probe Edge Function status if user is signed into Supabase
      this._probeEdgeConnection();
    }

    this._initialized = true;
    if (typeof window !== 'undefined') {
      this._waitForSDK();
    }
  },

  _handleExpiredToken() {
    this._accessToken = null;
    this._expiresAt = 0;
    this._scrubLegacyStoredTokens();

    if (this._authMode === 'edge') {
      this.refreshTokenFromServer().catch(function () {});
    } else {
      this._storageRemove(this._CONNECTED_KEY);
      this._setStatus({
        state: 'failed',
        lastError: 'Google Drive session expired. Please reconnect.'
      });
    }
  },

  async _probeEdgeConnection() {
    var token = await this._getSupabaseJwt();
    if (!token) return;
    try {
      var res = await this._invokeEdgeFunction('google-drive-token', { statusOnly: true }, token);
      if (res && res.connected) {
        this._authMode = 'edge';
        this._storageSet(this._AUTH_MODE_KEY, 'edge');
        this._storageSet(this._CONNECTED_KEY, 'true');
        if (res.email) this._storageSet(this._USER_EMAIL_KEY, res.email);
        if (res.name) this._storageSet(this._USER_NAME_KEY, res.name);
        this._setStatus({
          state: 'connected',
          lastError: null,
          email: res.email || null,
          name: res.name || null
        });
        await this.refreshTokenFromServer();
      }
    } catch (_) {
      /* Edge functions not deployed yet or user not linked; remain disconnected */
    }
  },

  _waitForSDK(retries = 0) {
    if (typeof window === 'undefined') return;
    var self = this;
    if (window.google && google.accounts && google.accounts.oauth2) {
      if (typeof google.accounts.oauth2.initTokenClient === 'function') {
        this._tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: this._CLIENT_ID,
          scope: this._SCOPE,
          callback: function (response) {
            self._onBrowserTokenResponse(response);
          }
        });
      }
      if (typeof google.accounts.oauth2.initCodeClient === 'function') {
        this._codeClient = google.accounts.oauth2.initCodeClient({
          client_id: this._CLIENT_ID,
          scope: this._SCOPE,
          ux_mode: 'popup',
          callback: function () {}
        });
      }
    } else if (retries < 10) {
      setTimeout(function () {
        self._waitForSDK(retries + 1);
      }, 500);
    } else {
      console.warn('[Drive] Google SDK not loaded.');
    }
  },

  _onBrowserTokenResponse(response) {
    if (!response || response.error) {
      console.error('[Drive] Auth error:', response);
      this._setStatus({
        state: 'failed',
        lastError: (response && (response.error_description || response.error)) || 'Google authorization failed'
      });
      return;
    }
    var expiresIn = Number(response.expires_in || 3600);
    this._accessToken = response.access_token;
    this._expiresAt = Date.now() + expiresIn * 1000;
    this._authMode = 'browser';
    this._scrubLegacyStoredTokens();
    this._storageSet(this._AUTH_MODE_KEY, 'browser');
    this._storageSet(this._CONNECTED_KEY, 'true');
    this._setStatus({ state: 'connected', lastError: null });
  },

  async _getSupabaseJwt() {
    try {
      if (!Logit.Supabase || typeof Logit.Supabase.getSession !== 'function') return null;
      var session = await Logit.Supabase.getSession();
      return session && session.access_token ? session.access_token : null;
    } catch (_) {
      return null;
    }
  },

  async _invokeEdgeFunction(fnName, payload, jwt) {
    var supabaseUrl =
      this._storageGet('supabase_url') ||
      (Logit.Supabase && Logit.Supabase._defaults && Logit.Supabase._defaults.url) ||
      '';
    var anonKey =
      this._storageGet('supabase_anon_key') ||
      (Logit.Supabase && Logit.Supabase._defaults && Logit.Supabase._defaults.key) ||
      '';
    if (!supabaseUrl || !anonKey) {
      throw new Error('Supabase URL/Key missing');
    }
    var authToken = jwt || (await this._getSupabaseJwt());
    if (!authToken) {
      throw new Error('Not signed in to Log!t');
    }

    var res = await fetch(supabaseUrl.replace(/\/+$/, '') + '/functions/v1/' + fnName, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + authToken,
        apikey: anonKey
      },
      body: JSON.stringify(payload || {})
    });

    var data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }

    if (!res.ok) {
      var err = new Error((data && data.error) || 'Edge Function error (' + res.status + ')');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  },

  /**
   * Request OAuth authorization from the user.
   * Uses Authorization Code flow via Supabase Edge Functions when available (persistent offline refresh),
   * falling back to GIS token popup if Edge Functions are not deployed yet.
   * @param {Function} [onSuccess]
   * @param {Function} [onError]
   * @param {boolean} [forcePrompt=false]
   */
  async requestAuth(onSuccess, onError, forcePrompt = false) {
    if (!this._tokenClient && !this._codeClient) {
      this.init();
    }

    if (!forcePrompt && this.isAuthenticated()) {
      if (onSuccess) onSuccess({ access_token: this._accessToken });
      return;
    }

    if (!forcePrompt && this._authMode === 'edge') {
      var refreshed = await this.refreshTokenFromServer();
      if (refreshed) {
        if (onSuccess) onSuccess({ access_token: this._accessToken });
        return;
      }
    }

    if (!this._tokenClient && !this._codeClient) {
      var sdkErr = new Error('Google Identity Services SDK not loaded.');
      console.error('[Drive]', sdkErr.message);
      if (onError) onError(sdkErr);
      return;
    }

    var self = this;
    var jwt = await this._getSupabaseJwt();

    // Prefer secure Authorization Code flow with server-side encrypted refresh token when signed in and code client exists
    if (jwt && this._codeClient && typeof google.accounts.oauth2.initCodeClient === 'function') {
      try {
        var codeClient = google.accounts.oauth2.initCodeClient({
          client_id: this._CLIENT_ID,
          scope: this._SCOPE,
          ux_mode: 'popup',
          callback: async function (resp) {
            if (!resp || resp.error || !resp.code) {
              var msg = (resp && (resp.error_description || resp.error)) || 'Authorization cancelled';
              self._setStatus({ state: 'failed', lastError: msg });
              if (onError) onError(new Error(msg));
              return;
            }
            try {
              var exchanged = await self._invokeEdgeFunction(
                'google-drive-auth',
                { code: resp.code, redirect_uri: 'postmessage' },
                jwt
              );
              self._accessToken = exchanged.access_token;
              self._expiresAt = exchanged.expires_at || Date.now() + Number(exchanged.expires_in || 3600) * 1000;
              self._authMode = 'edge';
              self._scrubLegacyStoredTokens();
              self._storageSet(self._AUTH_MODE_KEY, 'edge');
              self._storageSet(self._CONNECTED_KEY, 'true');
              if (exchanged.email) self._storageSet(self._USER_EMAIL_KEY, exchanged.email);
              if (exchanged.name) self._storageSet(self._USER_NAME_KEY, exchanged.name);
              self._setStatus({
                state: 'connected',
                lastError: null,
                email: exchanged.email || null,
                name: exchanged.name || null
              });
              if (onSuccess) onSuccess(exchanged);
            } catch (edgeErr) {
              // If Edge Function is not deployed yet (404/501), fall back cleanly to browser token popup
              if (edgeErr && (edgeErr.status === 404 || edgeErr.status === 501)) {
                console.warn('[Drive] Persistent OAuth Edge Function not configured; using browser token flow:', edgeErr.message);
                self._requestBrowserToken(onSuccess, onError, forcePrompt);
              } else {
                self._setStatus({ state: 'failed', lastError: edgeErr.message });
                if (onError) onError(edgeErr);
              }
            }
          }
        });
        codeClient.requestCode();
        return;
      } catch (e) {
        console.warn('[Drive] Code client failed, falling back to token client:', e);
      }
    }

    this._requestBrowserToken(onSuccess, onError, forcePrompt);
  },

  _requestBrowserToken(onSuccess, onError, forcePrompt) {
    if (!this._tokenClient) {
      var err = new Error('Google Identity Services SDK not loaded.');
      if (onError) onError(err);
      return;
    }
    var self = this;
    this._tokenClient.callback = async function (response) {
      if (!response || response.error) {
        self._setStatus({
          state: 'failed',
          lastError: (response && (response.error_description || response.error)) || 'Google authorization failed'
        });
        if (onError) onError(response || new Error('Authorization failed'));
        return;
      }
      self._onBrowserTokenResponse(response);
      try {
        await self.getUserInfo();
      } catch (e) {
        console.warn('[Drive] Failed to fetch user info during auth:', e);
      }
      if (onSuccess) onSuccess(response);
    };
    this._tokenClient.requestAccessToken(forcePrompt ? { prompt: 'consent' } : {});
  },

  /**
   * Refresh short-lived Google access token using the encrypted server-side refresh token.
   * @returns {Promise<boolean>}
   */
  async refreshTokenFromServer() {
    try {
      var data = await this._invokeEdgeFunction('google-drive-token', { statusOnly: false });
      if (!data || !data.connected || !data.access_token) {
        this._accessToken = null;
        this._expiresAt = 0;
        this._authMode = 'browser';
        this._scrubLegacyStoredTokens();
        this._storageRemove(this._CONNECTED_KEY);
        this._storageRemove(this._AUTH_MODE_KEY);
        this._setStatus({
          state: data && (data.expired || data.revoked) ? 'failed' : 'disconnected',
          lastError: (data && data.error) || null
        });
        return false;
      }
      this._accessToken = data.access_token;
      this._expiresAt = data.expires_at || Date.now() + Number(data.expires_in || 3600) * 1000;
      this._authMode = 'edge';
      this._scrubLegacyStoredTokens();
      this._storageSet(this._AUTH_MODE_KEY, 'edge');
      this._storageSet(this._CONNECTED_KEY, 'true');
      if (data.email) this._storageSet(this._USER_EMAIL_KEY, data.email);
      if (data.name) this._storageSet(this._USER_NAME_KEY, data.name);
      this._setStatus({
        state: 'connected',
        lastError: null,
        email: data.email || this._status.email,
        name: data.name || this._status.name
      });
      return true;
    } catch (err) {
      if (err && err.status === 401) {
        this._accessToken = null;
        this._expiresAt = 0;
        this._authMode = 'browser';
        this._scrubLegacyStoredTokens();
        this._storageRemove(this._CONNECTED_KEY);
        this._storageRemove(this._AUTH_MODE_KEY);
        this._setStatus({
          state: 'failed',
          lastError: err.message || 'Google Drive authorization expired or revoked. Please reconnect.'
        });
      }
      return false;
    }
  },

  /**
   * Ensure a valid, unexpired access token is available before making a Drive API call.
   * Never pretends an expired browser token is valid.
   * @returns {Promise<boolean>}
   */
  async ensureValidToken() {
    if (this.isAuthenticated()) {
      return true;
    }

    if (this._authMode === 'edge') {
      return await this.refreshTokenFromServer();
    }

    if (this._accessToken && this.isTokenExpired()) {
      this._handleExpiredToken();
    }
    return false;
  },

  /**
   * Fetch connected Google user profile info (email, name, picture).
   * @returns {Promise<{email: string, name: string, picture: string} | null>}
   */
  async getUserInfo() {
    var ok = await this.ensureValidToken();
    if (!ok) return null;

    try {
      var res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: 'Bearer ' + this._accessToken }
      });

      if (res.status === 401) {
        if (this._authMode === 'edge' && (await this.refreshTokenFromServer())) {
          res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: 'Bearer ' + this._accessToken }
          });
        } else {
          this._handleExpiredToken();
          return null;
        }
      }

      if (res.ok) {
        var data = await res.json();
        if (data && (data.email || data.name)) {
          var info = {
            email: data.email || '',
            name: data.name || '',
            picture: data.picture || ''
          };
          if (info.email) this._storageSet(this._USER_EMAIL_KEY, info.email);
          if (info.name) this._storageSet(this._USER_NAME_KEY, info.name);
          this._setStatus({ email: info.email || null, name: info.name || null });
          return info;
        }
      }
    } catch (e) {
      console.warn('[Drive] OAuth2 userinfo fetch failed:', e);
    }

    try {
      var aboutRes = await this._apiFetch(
        'https://www.googleapis.com/drive/v3/about?fields=user'
      );
      var aboutData = await aboutRes.json();
      if (aboutData && aboutData.user) {
        var info2 = {
          email: aboutData.user.emailAddress || '',
          name: aboutData.user.displayName || '',
          picture: aboutData.user.photoLink || ''
        };
        if (info2.email) this._storageSet(this._USER_EMAIL_KEY, info2.email);
        if (info2.name) this._storageSet(this._USER_NAME_KEY, info2.name);
        this._setStatus({ email: info2.email || null, name: info2.name || null });
        return info2;
      }
    } catch (e) {
      console.warn('[Drive] Drive about API fetch failed:', e);
    }

    return null;
  },

  /**
   * Clear access token and cached folder ID & user info.
   */
  clearToken() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    this._retryCount = 0;
    this._accessToken = null;
    this._expiresAt = 0;
    this._authMode = 'browser';
    this._scrubLegacyStoredTokens();
    this._storageRemove(this._AUTH_MODE_KEY);
    this._storageRemove(this._CONNECTED_KEY);
    this._storageRemove(this._FOLDER_KEY);
    this._storageRemove(this._USER_EMAIL_KEY);
    this._storageRemove(this._USER_NAME_KEY);
    this._setStatus({
      state: 'disconnected',
      lastError: null,
      email: null,
      name: null
    });
  },

  /**
   * Sign out, revoke Google token (server-side & browser), and clear local credentials.
   */
  async signOut() {
    if (this._authMode === 'edge') {
      try {
        await this._invokeEdgeFunction('google-drive-disconnect', {});
      } catch (e) {
        console.warn('[Drive] Edge disconnect warning:', e);
      }
    }
    if (this._accessToken && typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
      try {
        google.accounts.oauth2.revoke(this._accessToken, function () {
          console.log('[Drive] Access token revoked.');
        });
      } catch (e) {
        console.warn('[Drive] Error revoking token:', e);
      }
    }
    this.clearToken();
  },

  /**
   * Trigger automatic backup when connected (used by Storage auto-backup hook).
   * @returns {Promise<{success: boolean, message: string, backupTime?: number}>}
   */
  async triggerAutoBackup() {
    if (!this._initialized) {
      this.init();
    }
    var valid = await this.ensureValidToken();
    if (!valid) {
      return {
        success: false,
        message: this._status.lastError || 'Not authenticated with Google Drive'
      };
    }
    return await this.backup({ auto: true });
  },

  _scheduleRetry() {
    if (this._retryTimer || this._retryCount >= this._MAX_RETRIES) return;
    var delay = this._RETRY_BASE_MS * Math.pow(3, this._retryCount);
    this._retryCount++;
    var self = this;
    this._retryTimer = setTimeout(function () {
      self._retryTimer = null;
      self.triggerAutoBackup().catch(function () {});
    }, delay);
  },

  /**
   * Perform backup to Google Drive with overlap prevention, status tracking, and retry backoff.
   * Safeguarded: Never overwrites a valid backup with empty or incomplete data on query error.
   * @param {Object} [options]
   * @returns {Promise<{success: boolean, message: string, backupTime?: number}>}
   */
  async backup(options = {}) {
    if (this._backupInFlight) {
      this._backupQueued = true;
      return await this._backupInFlight;
    }

    var self = this;
    this._backupInFlight = (async function () {
      var hasToken = await self.ensureValidToken();
      if (!hasToken) {
        var msg = self._status.lastError || 'Not authenticated with Google Drive';
        return { success: false, message: msg };
      }

      self._setStatus({ state: 'syncing', lastError: null });

      try {
        var result = await Logit.Storage.loadMovies();

        // Safeguard 1: Abort if load error occurred
        if (result.error) {
          throw new Error('Database fetch failed (' + result.error + '). Backup aborted to protect existing data.');
        }

        if (!result.movies || !Array.isArray(result.movies)) {
          throw new Error('Invalid movie data retrieved from storage. Backup aborted.');
        }

        // Preserve null for unrated movies in backup payload
        var movies = result.movies.map(function (m) {
          var normalizedR =
            m.r !== undefined && m.r !== null && m.r !== '' && Number(m.r) > 0
              ? String(m.r)
              : null;
          return Object.assign({}, m, { r: normalizedR });
        });
        var settings = await self._loadSettings();

        var folderId = await self._getOrCreateFolder();
        var existingFile = await self._findAndCleanBackupFiles(folderId);

        // Safeguard 2: Never overwrite a populated backup with an empty library
        if (movies.length === 0 && existingFile) {
          var existingChecked = false;
          try {
            var rawExisting = await self._downloadFileContent(existingFile.id);
            var parsedExisting = JSON.parse(rawExisting);
            existingChecked = true;
            if (parsedExisting && Array.isArray(parsedExisting.movies) && parsedExisting.movies.length > 0) {
              console.warn('[Drive] Attempted to overwrite populated backup with 0 movies. Aborted.');
              var abortMsg = 'Backup aborted: current library is empty but existing backup contains ' + parsedExisting.movies.length + ' movies. Refusing to overwrite.';
              self._setStatus({ state: 'failed', lastError: abortMsg });
              return { success: false, message: abortMsg };
            }
          } catch (checkErr) {
            console.warn('[Drive] Could not verify existing backup content before empty backup:', checkErr);
          }
          if (!existingChecked) {
            throw new Error('Backup aborted: local library is empty and existing backup could not be verified.');
          }
        }

        var backupData = {
          version: 2,
          app: 'Log!t',
          created: new Date().toISOString(),
          moviesCount: movies.length,
          movies: movies,
          settings: settings
        };

        var content = JSON.stringify(backupData, null, 2);
        var now = new Date();
        var dateStr =
          now.getFullYear() +
          '-' +
          String(now.getMonth() + 1).padStart(2, '0') +
          '-' +
          String(now.getDate()).padStart(2, '0');
        var fileName = 'logit-' + movies.length + '-movies-' + dateStr + '.json';

        if (existingFile) {
          await self._updateAndRenameFile(existingFile.id, fileName, content);
        } else {
          await self._createFile(fileName, content, folderId);
        }

        var backupTime = Date.now();
        self._retryCount = 0;
        if (self._retryTimer) {
          clearTimeout(self._retryTimer);
          self._retryTimer = null;
        }
        self._storageSet(self._LAST_BACKUP_KEY, String(backupTime));
        self._setStatus({
          state: 'connected',
          lastBackup: backupTime,
          lastError: null
        });

        return {
          success: true,
          message: 'Backup saved: ' + fileName,
          backupTime: backupTime
        };
      } catch (err) {
        console.error('[Drive] Backup failed:', err);
        var isAuthErr = err && /expired|Not authenticated|authorization/i.test(err.message || '');
        self._setStatus({
          state: 'failed',
          lastError: err.message
        });
        if (!isAuthErr && options && options.auto !== false) {
          self._scheduleRetry();
        }
        return { success: false, message: 'Backup failed: ' + err.message };
      } finally {
        self._backupInFlight = null;
        if (self._backupQueued) {
          self._backupQueued = false;
          setTimeout(function () {
            self.triggerAutoBackup().catch(function () {});
          }, 250);
        }
      }
    })();

    return await this._backupInFlight;
  },

  /**
   * Restore movies and settings from latest Google Drive backup.
   * Preserves null ratings for unrated movies.
   * @returns {Promise<{success: boolean, count?: number, restoredSettings?: boolean, message: string}>}
   */
  async restore() {
    var hasToken = await this.ensureValidToken();
    if (!hasToken) {
      return { success: false, message: this._status.lastError || 'Not authenticated with Google Drive' };
    }

    try {
      var folderId = await this._getOrCreateFolder();
      var files = await this._listBackupFiles(folderId);

      if (!files || files.length === 0) {
        return {
          success: false,
          message: 'No backup files found in Logit folder'
        };
      }

      files.sort(function (a, b) {
        var timeA = a.createdTime || a.modifiedTime || a.name;
        var timeB = b.createdTime || b.modifiedTime || b.name;
        return timeB.localeCompare(timeA);
      });

      var latestFile = files[0];
      var rawContent = await this._downloadFileContent(latestFile.id);
      var backupData = JSON.parse(rawContent);

      if (!backupData || !Array.isArray(backupData.movies)) {
        return { success: false, message: 'Invalid backup file format' };
      }

      var validMovies = backupData.movies
        .filter(function (movie) {
          return movie && (movie.id || movie.t);
        })
        .map(function (movie) {
          var r =
            movie.r !== undefined && movie.r !== null && movie.r !== '' && Number(movie.r) > 0
              ? String(movie.r)
              : null;
          return Object.assign({}, movie, { r: r });
        });

      var restoredCount = await Logit.Storage.saveMoviesBulk(validMovies);

      var restoredSettings = false;
      if (backupData.settings && typeof backupData.settings === 'object') {
        restoredSettings = await this._restoreSettings(backupData.settings);
      }

      return {
        success: true,
        count: restoredCount,
        restoredSettings: restoredSettings,
        message: restoredCount + ' movies ' + (restoredSettings ? 'and settings ' : '') + 'restored from ' + latestFile.name
      };
    } catch (err) {
      console.error('[Drive] Restore failed:', err);
      return { success: false, message: 'Restore failed: ' + err.message };
    }
  },

  // ==========================================
  // Private Helper & API Methods
  // ==========================================

  async _apiFetch(url, options = {}) {
    var hasToken = await this.ensureValidToken();
    if (!hasToken) {
      throw new Error(this._status.lastError || 'Not authenticated with Google Drive');
    }

    var makeHeaders = () =>
      Object.assign({}, options.headers || {}, {
        Authorization: 'Bearer ' + this._accessToken
      });

    var response = await fetch(url, Object.assign({}, options, { headers: makeHeaders() }));

    if (response.status === 401) {
      if (this._authMode === 'edge' && (await this.refreshTokenFromServer())) {
        response = await fetch(url, Object.assign({}, options, { headers: makeHeaders() }));
      }
      if (response.status === 401) {
        this._handleExpiredToken();
        throw new Error('Google Drive authorization expired. Please connect to Google Drive again.');
      }
    }

    if (!response.ok) {
      var errText = '';
      try {
        var errJson = await response.json();
        errText = (errJson.error && errJson.error.message) || response.statusText;
      } catch (e) {
        errText = (await response.text()) || response.statusText;
      }
      throw new Error('Drive API Error (' + response.status + '): ' + errText);
    }

    return response;
  },

  async _loadSettings() {
    if (!Logit.Supabase || !Logit.Supabase.getClient) return {};
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth ? Logit.Auth.getUserId() : this._storageGet('logit_user_id');
    if (!client || !userId) return {};
    try {
      var { data } = await client
        .from('settings')
        .select('*')
        .eq('user_id', userId)
        .single();
      return data || {};
    } catch (e) {
      return {};
    }
  },

  async _restoreSettings(settingsData) {
    if (!Logit.Supabase || !Logit.Supabase.getClient) return false;
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth ? Logit.Auth.getUserId() : this._storageGet('logit_user_id');
    if (!client || !userId || !settingsData) return false;

    try {
      var payload = {
        user_id: userId,
        updated_at: new Date().toISOString()
      };
      if (Array.isArray(settingsData.favorites)) {
        payload.favorites = settingsData.favorites;
      }
      if (settingsData.avatar !== undefined) {
        payload.avatar = settingsData.avatar;
      }
      var { error } = await client.from('settings').upsert(payload, { onConflict: 'user_id' });
      return !error;
    } catch (e) {
      console.warn('[Drive] Failed restoring settings from backup:', e);
      return false;
    }
  },

  async _getOrCreateFolder() {
    var cachedId = this._storageGet(this._FOLDER_KEY);
    if (cachedId) {
      try {
        var res = await this._apiFetch(
          'https://www.googleapis.com/drive/v3/files/' + cachedId + '?fields=id,trashed'
        );
        var folder = await res.json();
        if (folder && !folder.trashed) {
          return cachedId;
        }
      } catch (e) {
        this._storageRemove(this._FOLDER_KEY);
      }
    }

    var q = encodeURIComponent(
      "mimeType = 'application/vnd.google-apps.folder' and name = '" + this._FOLDER_NAME + "' and trashed = false"
    );
    var res2 = await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name)'
    );
    var data = await res2.json();

    if (data.files && data.files.length > 0) {
      var folderId = data.files[0].id;
      this._storageSet(this._FOLDER_KEY, folderId);
      return folderId;
    }

    var createRes = await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({
          name: this._FOLDER_NAME,
          mimeType: 'application/vnd.google-apps.folder'
        })
      }
    );
    var newFolder = await createRes.json();
    this._storageSet(this._FOLDER_KEY, newFolder.id);
    return newFolder.id;
  },

  async _listBackupFiles(folderId) {
    var q = encodeURIComponent(
      "'" + folderId + "' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false"
    );
    var res = await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name,createdTime,modifiedTime)'
    );
    var data = await res.json();
    if (!data.files) return [];

    return data.files.filter(function (f) {
      return f.name && (f.name.startsWith('logit-') || f.name.endsWith('.json'));
    });
  },

  /**
   * Get the last backup time from Google Drive
   * @returns {Promise<number|null>} timestamp or null
   */
  async getLastBackupTime() {
    var ok = await this.ensureValidToken();
    if (!ok) return null;
    try {
      var folderId = await this._getOrCreateFolder();
      var files = await this._listBackupFiles(folderId);
      if (!files || files.length === 0) return null;
      files.sort(function (a, b) {
        return (b.modifiedTime || '').localeCompare(a.modifiedTime || '');
      });
      return files[0].modifiedTime
        ? new Date(files[0].modifiedTime).getTime()
        : null;
    } catch (e) {
      return null;
    }
  },

  async _createFile(fileName, contentText, folderId) {
    var metadata = {
      name: fileName,
      parents: [folderId],
      mimeType: 'application/json'
    };

    var boundary = 'logit_drive_boundary_' + Date.now().toString(36);
    var delimiter = '\r\n--' + boundary + '\r\n';
    var closeDelimiter = '\r\n--' + boundary + '--';

    var body =
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      contentText +
      closeDelimiter;

    var res = await this._apiFetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'multipart/related; boundary=' + boundary
        },
        body: body
      }
    );

    return await res.json();
  },

  async _downloadFileContent(fileId) {
    var res = await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files/' + fileId + '?alt=media'
    );
    return await res.text();
  },

  async _findAndCleanBackupFiles(folderId) {
    var q = encodeURIComponent(
      "'" + folderId + "' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false"
    );
    var res = await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files?q=' + q + '&fields=files(id,name,createdTime)'
    );
    var data = await res.json();
    if (!data.files) return null;

    var backups = data.files.filter(function (f) {
      return f.name && f.name.startsWith('logit-') && f.name.endsWith('.json');
    });
    if (backups.length === 0) return null;

    backups.sort(function (a, b) {
      return (b.createdTime || '').localeCompare(a.createdTime || '');
    });

    var targetFile = backups[0];

    // Clean up older duplicate backup files to keep folder orderly
    for (var i = 1; i < backups.length; i++) {
      try {
        await this._deleteFile(backups[i].id);
      } catch (e) {
        console.warn('[Drive] Failed to delete older backup file:', e);
      }
    }

    return targetFile;
  },

  async _updateAndRenameFile(fileId, newName, contentText) {
    await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files/' + fileId,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ name: newName })
      }
    );

    await this._apiFetch(
      'https://www.googleapis.com/upload/drive/v3/files/' + fileId + '?uploadType=media',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: contentText
      }
    );
  },

  async _deleteFile(fileId) {
    return await this._apiFetch(
      'https://www.googleapis.com/drive/v3/files/' + fileId,
      {
        method: 'DELETE'
      }
    );
  }
};

// Automatically initialize Drive on startup across authenticated pages
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    var path = (window.location && window.location.pathname) || '';
    if (!path.endsWith('welcome.html') && !path.endsWith('reset.html')) {
      setTimeout(function () {
        if (Logit.Drive && typeof Logit.Drive.init === 'function') {
          Logit.Drive.init();
        }
      }, 150);
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logit.Drive;
}
