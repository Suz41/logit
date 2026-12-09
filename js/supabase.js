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
 * Supabase Client Configuration
 * Initialize the Supabase client with environment variables
 *
 * Required environment variables (set via config.html or environment):
 * - SUPABASE_URL
 * - SUPABASE_ANON_KEY
 */
Logit.Supabase = {
  _client: null,
  _initialized: false,
  _REMEMBER_ME_KEY: 'logit_remember_me',

  /**
   * Initialize Supabase client
   * @returns {Object} Supabase client
   */
  _defaults: {
    url: 'https://rxhkexxpsfaxctmkrlyl.supabase.co',
    key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJ4aGtleHhwc2ZheGN0bWtybHlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM3NzE3MjgsImV4cCI6MjA5OTM0NzcyOH0.KohaWfHtwhsDA0FJ1kHCliWU1_2nZ5Ihany_2v3TkIE'
  },

  _getLocalStorage() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (_) {
      return null;
    }
  },

  _getSessionStorage() {
    try {
      if (typeof sessionStorage !== 'undefined') return sessionStorage;
      if (typeof window !== 'undefined' && window.sessionStorage) {
        return window.sessionStorage;
      }
      return null;
    } catch (_) {
      return null;
    }
  },

  _isRememberMeEnabled() {
    const ls = this._getLocalStorage();
    if (!ls) return true;
    try {
      return ls.getItem(this._REMEMBER_ME_KEY) !== 'false';
    } catch (_) {
      return true;
    }
  },

  /**
   * Storage adapter that persists Supabase sessions in localStorage when
   * "Remember me" is enabled (default), or sessionStorage when disabled.
   * @returns {{ getItem: Function, setItem: Function, removeItem: Function }}
   */
  _createAuthStorage() {
    const self = this;
    return {
      getItem(key) {
        const ls = self._getLocalStorage();
        const ss = self._getSessionStorage();
        try {
          if (self._isRememberMeEnabled()) {
            return ls ? ls.getItem(key) : null;
          }
          return ss ? ss.getItem(key) : null;
        } catch (_) {
          return null;
        }
      },
      setItem(key, value) {
        const ls = self._getLocalStorage();
        const ss = self._getSessionStorage();
        try {
          if (self._isRememberMeEnabled()) {
            if (ls) ls.setItem(key, value);
            if (ss) ss.removeItem(key);
          } else {
            if (ss) ss.setItem(key, value);
            if (ls) ls.removeItem(key);
          }
        } catch (_) {
          /* ignore storage quota/privacy mode errors */
        }
      },
      removeItem(key) {
        const ls = self._getLocalStorage();
        const ss = self._getSessionStorage();
        try {
          if (ls) ls.removeItem(key);
        } catch (_) {}
        try {
          if (ss) ss.removeItem(key);
        } catch (_) {}
      }
    };
  },

  init() {
    if (this._initialized) return this._client;

    const ls = this._getLocalStorage();
    const url = (ls && ls.getItem('supabase_url')) || this._defaults.url;
    const key = (ls && ls.getItem('supabase_anon_key')) || this._defaults.key;

    if (!url || !key) {
      console.warn(
        'Supabase credentials not configured. Cloud features disabled.'
      );
      return null;
    }

    try {
      this._client = window.supabase.createClient(url, key, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storage: this._createAuthStorage()
        }
      });
      this._initialized = true;
      return this._client;
    } catch (e) {
      console.error('Failed to initialize Supabase:', e);
      return null;
    }
  },

  /**
   * Get Supabase client (must be initialized first)
   * @returns {Object} Supabase client
   */
  getClient() {
    if (!this._initialized) return this.init();
    return this._client;
  },

  /**
   * Get authenticated user
   * @returns {Promise<Object|null>}
   */
  async getUser() {
    const client = this.getClient();
    if (!client) return null;

    try {
      const {
        data: { user }
      } = await client.auth.getUser();
      return user;
    } catch (e) {
      console.error('Failed to get user:', e);
      return null;
    }
  },

  /**
   * Get session
   * @returns {Promise<Object|null>}
   */
  async getSession() {
    const client = this.getClient();
    if (!client) return null;

    try {
      const {
        data: { session }
      } = await client.auth.getSession();
      return session;
    } catch (e) {
      console.error('Failed to get session:', e);
      return null;
    }
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logit.Supabase;
}
