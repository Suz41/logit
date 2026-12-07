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
 * Log!t Local & Supabase Cloud Backup Module
 * Manages full-fidelity v2 backups (movies + settings) with:
 * - Strict per-user local snapshot storage & portable .json file export/import
 * - Supabase `user_backups` cloud snapshots protected by RLS
 * - Preserved null ratings for unrated movies
 * - Overlap prevention with queued follow-up backup requests
 * - Exponential backoff retry for transient network errors
 * - Empty-library overwrite protection
 */
Logit.Backup = {
  _LOCAL_BACKUP_PREFIX: 'logit_local_backup_',
  _STATUS_KEY: 'logit_backup_status',
  _LAST_BACKUP_KEY: 'logit_last_backup',
  _LEGACY_DRIVE_KEYS: [
    'logit_drive_token',
    'logit_drive_token_expires_at',
    'logit_drive_folder_id',
    'logit_drive_auth_mode',
    'logit_drive_connected',
    'logit_drive_user_email',
    'logit_drive_user_name',
    'logit_drive_status'
  ],

  _initialized: false,
  _backupInFlight: null,
  _backupQueued: false,
  _retryTimer: null,
  _retryCount: 0,
  _MAX_RETRIES: 3,
  _RETRY_BASE_MS: 5000,
  _statusListeners: [],
  _status: {
    state: 'local',
    lastBackup: null,
    lastError: null,
    moviesCount: 0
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

  _sessionRemove(key) {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key);
    } catch (_) {}
  },

  _getUserId() {
    return Logit.Auth && typeof Logit.Auth.getUserId === 'function'
      ? Logit.Auth.getUserId()
      : this._storageGet('logit_user_id');
  },

  _getLocalKey(userId) {
    var uid = userId !== undefined ? userId : this._getUserId();
    return this._LOCAL_BACKUP_PREFIX + (uid || 'anon');
  },

  _scrubLegacyDriveStorage() {
    for (var i = 0; i < this._LEGACY_DRIVE_KEYS.length; i++) {
      var k = this._LEGACY_DRIVE_KEYS[i];
      this._storageRemove(k);
      this._sessionRemove(k);
    }
  },

  _normalizeRating(rating) {
    if (Logit.MovieFactory && typeof Logit.MovieFactory.normalizeRating === 'function') {
      return Logit.MovieFactory.normalizeRating(rating);
    }
    if (rating === null || rating === undefined || rating === '') return null;
    var num = Number(rating);
    if (isNaN(num) || num < 0.5 || num > 5) return null;
    return String(Math.round(num * 2) / 2);
  },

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
    return Object.assign({}, this._status);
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

  init() {
    this._scrubLegacyDriveStorage();

    var savedStatusRaw = this._storageGet(this._STATUS_KEY);
    if (savedStatusRaw) {
      try {
        this._status = Object.assign({}, this._status, JSON.parse(savedStatusRaw));
      } catch (_) {}
    }

    var savedLast = this._storageGet(this._LAST_BACKUP_KEY);
    if (savedLast && !this._status.lastBackup) {
      this._status.lastBackup = parseInt(savedLast, 10) || null;
    }

    var userId = this._getUserId();
    var client = Logit.Supabase && Logit.Supabase.getClient ? Logit.Supabase.getClient() : null;
    if (client && userId) {
      this._setStatus({ state: 'connected', lastError: null });
    } else {
      this._setStatus({ state: 'local', lastError: null });
    }

    this._initialized = true;
  },

  clearSessionState() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    this._retryCount = 0;
    this._scrubLegacyDriveStorage();
    this._setStatus({
      state: 'local',
      lastError: null,
      moviesCount: 0
    });
  },

  async _loadSettings(userId) {
    var client = Logit.Supabase && Logit.Supabase.getClient ? Logit.Supabase.getClient() : null;
    if (!client || !userId) return {};
    try {
      var { data } = await client
        .from('settings')
        .select('*')
        .eq('user_id', userId)
        .single();
      return data || {};
    } catch (_) {
      return {};
    }
  },

  async _restoreSettings(settingsData, userId) {
    var client = Logit.Supabase && Logit.Supabase.getClient ? Logit.Supabase.getClient() : null;
    if (!client || !userId || !settingsData || typeof settingsData !== 'object') return false;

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
      if (settingsData.banner !== undefined) {
        payload.banner = settingsData.banner;
      }
      var { error } = await client.from('settings').upsert(payload, { onConflict: 'user_id' });
      return !error;
    } catch (e) {
      console.warn('[Backup] Failed restoring settings:', e);
      return false;
    }
  },

  getLocalSnapshot(userId) {
    var raw = this._storageGet(this._getLocalKey(userId));
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return parsed && Array.isArray(parsed.movies) ? parsed : null;
    } catch (_) {
      return null;
    }
  },

  saveLocalSnapshot(payload, userId) {
    if (!payload || !Array.isArray(payload.movies)) return false;
    try {
      var existing = this.getLocalSnapshot(userId);
      if (payload.movies.length === 0 && existing && existing.movies.length > 0) {
        return false;
      }
      this._storageSet(this._getLocalKey(userId), JSON.stringify(payload));
      return true;
    } catch (e) {
      console.warn('[Backup] Could not write local backup snapshot:', e);
      return false;
    }
  },

  async buildBackupPayload() {
    var result = await Logit.Storage.loadMovies();
    if (result.error) {
      throw new Error('Database fetch failed (' + result.error + '). Backup aborted to protect existing data.');
    }
    if (!result.movies || !Array.isArray(result.movies)) {
      throw new Error('Invalid movie data retrieved from storage. Backup aborted.');
    }

    var self = this;
    var movies = result.movies.map(function (m) {
      return Object.assign({}, m, {
        r: self._normalizeRating(m.r)
      });
    });

    var userId = this._getUserId();
    var settings = await this._loadSettings(userId);

    return {
      version: 2,
      app: 'Log!t',
      created: new Date().toISOString(),
      moviesCount: movies.length,
      movies: movies,
      settings: settings
    };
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

  async triggerAutoBackup() {
    if (!this._initialized) {
      this.init();
    }
    return await this.backupToCloud({ auto: true });
  },

  /**
   * Back up movies & settings to user's local snapshot and Supabase `user_backups` table.
   * Aborts cleanly if loading movies fails or would overwrite a populated backup with 0 movies.
   * @param {Object} [options]
   * @returns {Promise<{success: boolean, message: string, backupTime?: number, localSaved?: boolean, cloudSaved?: boolean}>}
   */
  async backupToCloud(options = {}) {
    if (this._backupInFlight) {
      this._backupQueued = true;
      return await this._backupInFlight;
    }

    var self = this;
    this._backupInFlight = (async function () {
      self._setStatus({ state: 'syncing', lastError: null });

      try {
        var userId = self._getUserId();
        var client = Logit.Supabase && Logit.Supabase.getClient ? Logit.Supabase.getClient() : null;
        var backupData = await self.buildBackupPayload();

        // Safeguard: Refuse to overwrite a populated local snapshot with 0 movies
        var existingLocal = self.getLocalSnapshot(userId);
        if (backupData.movies.length === 0 && existingLocal && existingLocal.movies.length > 0) {
          var localAbort =
            'Backup aborted: current library is empty but local backup contains ' +
            existingLocal.movies.length +
            ' movies.';
          self._setStatus({ state: 'failed', lastError: localAbort });
          return { success: false, message: localAbort };
        }

        // Check existing Supabase backup before allowing empty overwrite
        var cloudSaved = false;
        if (client && userId) {
          var isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
          if (!isOffline) {
            if (backupData.movies.length === 0) {
              var { data: existingCloud, error: checkErr } = await client
                .from('user_backups')
                .select('movies_count')
                .eq('user_id', userId)
                .maybeSingle();

              if (checkErr) {
                throw new Error('Could not verify existing cloud backup (' + checkErr.message + '). Aborted.');
              }
              if (existingCloud && existingCloud.movies_count > 0) {
                var cloudAbort =
                  'Backup aborted: current library is empty but cloud backup contains ' +
                  existingCloud.movies_count +
                  ' movies.';
                self._setStatus({ state: 'failed', lastError: cloudAbort });
                return { success: false, message: cloudAbort };
              }
            }

            var nowIso = new Date().toISOString();
            var { error: upsertErr } = await client.from('user_backups').upsert(
              {
                user_id: userId,
                backup_version: 2,
                movies_count: backupData.moviesCount,
                backup_data: backupData,
                updated_at: nowIso
              },
              { onConflict: 'user_id' }
            );
            if (upsertErr) {
              throw new Error(upsertErr.message);
            }
            cloudSaved = true;
          }
        }

        var localSaved = self.saveLocalSnapshot(backupData, userId);
        var backupTime = Date.now();
        self._retryCount = 0;
        if (self._retryTimer) {
          clearTimeout(self._retryTimer);
          self._retryTimer = null;
        }
        self._storageSet(self._LAST_BACKUP_KEY, String(backupTime));
        self._setStatus({
          state: cloudSaved ? 'connected' : 'local',
          lastBackup: backupTime,
          lastError: null,
          moviesCount: backupData.moviesCount
        });

        var msg = cloudSaved
          ? 'Cloud & local backup saved (' + backupData.moviesCount + ' movies)'
          : 'Local backup saved (' + backupData.moviesCount + ' movies)';

        return {
          success: true,
          message: msg,
          backupTime: backupTime,
          localSaved: localSaved,
          cloudSaved: cloudSaved
        };
      } catch (err) {
        console.error('[Backup] Cloud backup failed:', err);
        self._setStatus({
          state: 'failed',
          lastError: err.message
        });
        if (options && options.auto !== false) {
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
   * Download a full portable JSON backup file to the user's device and save local snapshot.
   * @returns {Promise<{success: boolean, count?: number, message: string}>}
   */
  async backupToFile() {
    try {
      var payload = await this.buildBackupPayload();
      var userId = this._getUserId();
      this.saveLocalSnapshot(payload, userId);

      var json = JSON.stringify(payload, null, 2);
      var dateStr = new Date().toISOString().slice(0, 10);
      var filename = 'logit-backup-' + payload.moviesCount + '-movies-' + dateStr + '.json';

      if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
        try {
          var handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [
              {
                description: 'Log!t Backup JSON',
                accept: { 'application/json': ['.json'] }
              }
            ]
          });
          var writable = await handle.createWritable();
          await writable.write(json);
          await writable.close();
          var ts = Date.now();
          this._storageSet(this._LAST_BACKUP_KEY, String(ts));
          this._setStatus({ lastBackup: ts, moviesCount: payload.moviesCount });
          return { success: true, count: payload.moviesCount, message: 'Local backup saved to ' + filename };
        } catch (pickerErr) {
          if (pickerErr && pickerErr.name === 'AbortError') {
            return { success: false, message: 'Backup cancelled' };
          }
        }
      }

      if (typeof document !== 'undefined' && typeof Blob !== 'undefined') {
        var blob = new Blob([json], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }

      var nowTs = Date.now();
      this._storageSet(this._LAST_BACKUP_KEY, String(nowTs));
      this._setStatus({ lastBackup: nowTs, moviesCount: payload.moviesCount });
      return { success: true, count: payload.moviesCount, message: 'Local backup downloaded: ' + filename };
    } catch (e) {
      return { success: false, message: 'Local backup failed: ' + e.message };
    }
  },

  /**
   * Parse and restore movies (preserving null ratings) + optional settings from a v2 payload or array.
   * @param {string|Object|Array} input
   * @returns {Promise<{success: boolean, count?: number, restoredSettings?: boolean, message: string}>}
   */
  async restoreFromPayload(input) {
    try {
      var parsed = typeof input === 'string' ? JSON.parse(input) : input;
      var movieList = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.movies)
          ? parsed.movies
          : null;

      if (!movieList) {
        return { success: false, message: 'Invalid backup file format' };
      }

      var self = this;
      var validMovies = movieList
        .filter(function (movie) {
          return movie && (movie.id || movie.t);
        })
        .map(function (movie) {
          return Object.assign({}, movie, {
            r: self._normalizeRating(movie.r)
          });
        });

      var restoredCount = await Logit.Storage.saveMoviesBulk(validMovies);

      var restoredSettings = false;
      var userId = this._getUserId();
      if (parsed && !Array.isArray(parsed) && parsed.settings && typeof parsed.settings === 'object') {
        restoredSettings = await this._restoreSettings(parsed.settings, userId);
      }

      return {
        success: true,
        count: restoredCount,
        restoredSettings: restoredSettings,
        message:
          restoredCount +
          ' movies ' +
          (restoredSettings ? 'and settings ' : '') +
          'restored cleanly'
      };
    } catch (err) {
      return { success: false, message: 'Restore failed: ' + err.message };
    }
  },

  async restoreFromCloud() {
    var userId = this._getUserId();
    var client = Logit.Supabase && Logit.Supabase.getClient ? Logit.Supabase.getClient() : null;
    if (!client || !userId) {
      var localFallback = this.getLocalSnapshot(userId);
      if (localFallback) {
        return await this.restoreFromPayload(localFallback);
      }
      return { success: false, message: 'Sign in required to restore from Supabase backup' };
    }

    try {
      var { data, error } = await client
        .from('user_backups')
        .select('backup_data, updated_at')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw new Error(error.message);
      if (!data || !data.backup_data) {
        var local = this.getLocalSnapshot(userId);
        if (local) {
          return await this.restoreFromPayload(local);
        }
        return { success: false, message: 'No cloud or local backup snapshot found yet' };
      }

      return await this.restoreFromPayload(data.backup_data);
    } catch (err) {
      return { success: false, message: 'Cloud restore failed: ' + err.message };
    }
  },

  async getLastBackupTime() {
    var userId = this._getUserId();
    var client = Logit.Supabase && Logit.Supabase.getClient ? Logit.Supabase.getClient() : null;
    if (client && userId) {
      try {
        var { data, error } = await client
          .from('user_backups')
          .select('updated_at')
          .eq('user_id', userId)
          .maybeSingle();
        if (!error && data && data.updated_at) {
          return new Date(data.updated_at).getTime();
        }
      } catch (_) {}
    }

    var local = this.getLocalSnapshot(userId);
    if (local && local.created) {
      var ts = new Date(local.created).getTime();
      if (!isNaN(ts)) return ts;
    }

    var saved = this._storageGet(this._LAST_BACKUP_KEY);
    return saved ? parseInt(saved, 10) || null : null;
  }
};

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    var path = (window.location && window.location.pathname) || '';
    if (!path.endsWith('welcome.html') && !path.endsWith('reset.html')) {
      setTimeout(function () {
        if (Logit.Backup && typeof Logit.Backup.init === 'function') {
          Logit.Backup.init();
        }
      }, 150);
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logit.Backup;
}
