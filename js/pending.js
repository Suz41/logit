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
 * Log!t Pending System
 * Handles capture, TMDB matching, serialization, account-isolated queues, and library integration.
 */
Logit.Pending = {
  /**
   * Helper to get active user ID or null.
   * @returns {string|null}
   */
  _getUserId() {
    return Logit.Auth && typeof Logit.Auth.getUserId === 'function'
      ? Logit.Auth.getUserId()
      : localStorage.getItem('logit_user_id');
  },

  /**
   * Get storage key isolated by account.
   * @param {string|null} [userId]
   * @returns {string}
   */
  _getOfflineKey(userId) {
    const uid = userId !== undefined ? userId : this._getUserId();
    return uid ? 'logit_offline_pending_' + uid : 'logit_offline_pending_anon';
  },

  /**
   * Get pending items stored locally for offline resilience.
   * Isolated per account to prevent cross-account contamination.
   * @param {string|null} [userId]
   * @returns {Array}
   */
  getOfflinePending(userId) {
    try {
      const key = this._getOfflineKey(userId);
      const stored = localStorage.getItem(key);
      if (stored) {
        const parsed = JSON.parse(stored);
        return Array.isArray(parsed) ? parsed.map((item) => this.deserializeFromCloud(item)) : [];
      }

      // One-time seamless migration from legacy global key if present
      const legacy = localStorage.getItem('logit_offline_pending');
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (Array.isArray(parsed) && parsed.length > 0) {
          localStorage.removeItem('logit_offline_pending');
          localStorage.setItem(key, JSON.stringify(parsed));
          return parsed.map((item) => this.deserializeFromCloud(item));
        }
      }
      return [];
    } catch (e) {
      console.warn('Failed reading offline pending items:', e);
      return [];
    }
  },

  /**
   * Save pending items to offline storage.
   * @param {Array} items
   * @param {string|null} [userId]
   */
  setOfflinePending(items, userId) {
    try {
      const key = this._getOfflineKey(userId);
      localStorage.setItem(key, JSON.stringify(items || []));
    } catch (e) {
      console.warn('Failed writing offline pending items:', e);
    }
  },

  /**
   * Check if anonymous offline items exist from before signing in.
   * @returns {number}
   */
  getAnonOfflineCount() {
    try {
      const stored = localStorage.getItem('logit_offline_pending_anon');
      if (!stored) return 0;
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch (e) {
      return 0;
    }
  },

  /**
   * Explicitly import anonymous offline items into the current authenticated account upon user confirmation.
   * @param {string} userId
   * @returns {Promise<number>} count of imported items
   */
  async importAnonOfflineItems(userId) {
    if (!userId) return 0;
    const anonItems = this.getOfflinePending(null);
    if (anonItems.length === 0) return 0;

    const userQueue = this.getOfflinePending(userId);
    const existingIds = new Set(userQueue.map((x) => x.id));
    let imported = 0;

    for (const item of anonItems) {
      if (!existingIds.has(item.id)) {
        item.user_id = userId;
        userQueue.unshift(item);
        imported++;
      }
    }

    this.setOfflinePending(userQueue, userId);
    this.setOfflinePending([], null); // Clear anon queue
    this.updateBadges();

    // Trigger sync for the authenticated queue
    await this.syncOfflineQueue(userId);
    return imported;
  },

  /**
   * Explicitly discard anonymous offline items.
   */
  discardAnonOfflineItems() {
    this.setOfflinePending([], null);
  },

  /**
   * Serialization: Map application item to strict PostgreSQL pending_movies table schema.
   * Only includes valid database columns to avoid PostgREST schema errors.
   * @param {Object} item
   * @param {string|null} userId
   * @returns {Object} Database-safe row payload
   */
  serializeForCloud(item, userId) {
    if (!item) throw new Error('Cannot serialize empty pending item');

    const rawTitle = item.movie_title || item.title || item.raw_input || item.raw || '';
    const movieTitle = String(rawTitle).trim();
    if (!movieTitle) {
      throw new Error('Movie title is required for pending item');
    }

    const id = item.id || (Logit.MovieFactory && Logit.MovieFactory.generateUUID ? Logit.MovieFactory.generateUUID() : ('p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9)));
    const now = new Date().toISOString();

    const isRewatch = Boolean(
      item.is_rewatch !== undefined
        ? item.is_rewatch
        : item.isRewatch !== undefined
          ? item.isRewatch
          : (item.metadata && item.metadata.is_rewatch)
    );

    const year = item.year || (item.metadata && item.metadata.year) || null;

    const metadata = Object.assign({}, item.metadata || {}, {
      year: year,
      is_rewatch: isRewatch
    });

    const status = item.status || (item.tmdb_id ? 'matched' : 'pending');

    return {
      id: id,
      user_id: userId || item.user_id || null,
      raw_input: item.raw_input || item.raw || movieTitle,
      movie_title: movieTitle,
      tmdb_id: item.tmdb_id ? String(item.tmdb_id) : null,
      rating: item.rating !== undefined && item.rating !== null && item.rating !== '' ? String(item.rating) : null,
      watch_date: item.watch_date || item.watchDate || null,
      status: status,
      metadata: metadata,
      created_at: item.created_at || now,
      updated_at: now
    };
  },

  /**
   * Deserialization: Transform a database row into an application pending item with normalized properties.
   * Ensures backward compatibility and convenience getters for title, year, and rewatch.
   * @param {Object} row
   * @returns {Object}
   */
  deserializeFromCloud(row) {
    if (!row) return null;

    const meta = row.metadata || {};
    const title = row.movie_title || row.title || meta.title || row.raw_input || '';
    const year = meta.year || row.year || (meta.release_date ? meta.release_date.slice(0, 4) : null);
    const isRewatch = Boolean(meta.is_rewatch !== undefined ? meta.is_rewatch : (row.is_rewatch !== undefined ? row.is_rewatch : row.isRewatch));

    return {
      id: row.id,
      user_id: row.user_id,
      movie_title: title,
      title: title,
      raw_input: row.raw_input || title,
      raw: row.raw_input || title,
      tmdb_id: row.tmdb_id ? String(row.tmdb_id) : null,
      rating: row.rating !== undefined && row.rating !== null ? String(row.rating) : null,
      watch_date: row.watch_date || null,
      watchDate: row.watch_date || null,
      status: row.status || 'pending',
      metadata: meta,
      year: year,
      is_rewatch: isRewatch,
      isRewatch: isRewatch,
      created_at: row.created_at,
      updated_at: row.updated_at
    };
  },

  /**
   * Storage key for pending->library completion reconciliation map (account-isolated).
   * @param {string|null} [userId]
   * @returns {string}
   */
  _getReconcileKey(userId) {
    const uid = userId !== undefined ? userId : this._getUserId();
    return uid ? 'logit_pending_reconcile_' + uid : 'logit_pending_reconcile_anon';
  },

  _getReconcileMap(userId) {
    try {
      if (typeof localStorage === 'undefined') return {};
      const raw = localStorage.getItem(this._getReconcileKey(userId));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  },

  _setReconcileMap(map, userId) {
    try {
      if (typeof localStorage === 'undefined') return;
      const key = this._getReconcileKey(userId);
      if (!map || Object.keys(map).length === 0) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(map));
      }
    } catch (_) {}
  },

  /**
   * Reconcile any pending items whose library movie was saved but whose cloud status update previously failed.
   * @param {string|null} [userId]
   * @returns {Promise<{ reconciled: number, remaining: number }>}
   */
  async reconcilePendingCompletions(userId) {
    const uid = userId !== undefined ? userId : this._getUserId();
    const map = this._getReconcileMap(uid);
    const ids = Object.keys(map);
    if (ids.length === 0) return { reconciled: 0, remaining: 0 };

    const client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    if (!client || !uid || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      return { reconciled: 0, remaining: ids.length };
    }

    let reconciled = 0;
    for (const pendingId of ids) {
      const entry = map[pendingId];
      if (!entry || !entry.pendingUpdates) {
        delete map[pendingId];
        continue;
      }
      try {
        await this.updatePending(pendingId, entry.pendingUpdates);
        delete map[pendingId];
        reconciled++;
      } catch (e) {
        console.warn('Reconciliation retry failed for pending item', pendingId, e.message);
      }
    }

    this._setReconcileMap(map, uid);
    if (reconciled > 0) this.updateBadges();
    return { reconciled, remaining: Object.keys(map).length };
  },

  /**
   * Load pending movies for the current user.
   * @param {string} [status='pending'] - 'pending', 'matched', 'completed', or 'all'
   * @returns {Promise<{ pending: Array, error: string|null, isOffline: boolean }>}
   */
  async loadPending(status = 'pending') {
    const client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    const userId = this._getUserId();
    const reconcileMap = this._getReconcileMap(userId);

    const filterItems = (list) => {
      return list.filter((item) => {
        // Hide items already saved to library and awaiting completion status reconciliation from active 'pending' view
        if (status === 'pending' && reconcileMap[item.id]) return false;
        if (status === 'all') return true;
        if (status === 'pending') return item.status === 'pending' || item.status === 'matched';
        return item.status === status;
      });
    };

    if (!client || !userId) {
      const offline = this.getOfflinePending(userId);
      return { pending: filterItems(offline), error: null, isOffline: true };
    }

    try {
      // Sync offline queue and reconcile any pending completions before loading
      await this.syncOfflineQueue(userId);
      await this.reconcilePendingCompletions(userId);

      let query = client
        .from('pending_movies')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (status !== 'all') {
        if (status === 'pending') {
          query = query.in('status', ['pending', 'matched']);
        } else {
          query = query.eq('status', status);
        }
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);

      const deserializedCloud = (data || []).map((row) => this.deserializeFromCloud(row));

      // Merge any pending items still in local queue that haven't synced yet
      const offline = this.getOfflinePending(userId);
      const cloudIds = new Set(deserializedCloud.map((x) => x.id));
      const remainingOffline = offline.filter((x) => !cloudIds.has(x.id));

      const merged = remainingOffline.concat(deserializedCloud);
      return { pending: filterItems(merged), error: null, isOffline: false };
    } catch (e) {
      console.warn('Failed to load pending from cloud, falling back to local queue:', e);
      const offline = this.getOfflinePending(userId);
      return { pending: filterItems(offline), error: e.message, isOffline: true };
    }
  },

  /**
   * Save a single pending item with explicit schema mapping and error handling.
   * @param {Object} item
   * @returns {Promise<Object>}
   */
  async savePending(item) {
    const client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    const userId = this._getUserId();

    // 1. Serialize item safely
    let record;
    try {
      record = this.serializeForCloud(item, userId);
    } catch (e) {
      console.error('Invalid pending payload:', e);
      throw e;
    }

    // 2. If TMDB match not populated yet, attempt background search
    if (!record.tmdb_id && Logit.Config) {
      const apiKey = Logit.Config.getApiKey();
      if (apiKey) {
        try {
          const match = await this.searchBestMatch(record.movie_title, record.metadata.year, apiKey);
          if (match) {
            record.tmdb_id = String(match.id);
            record.status = 'matched';
            record.metadata = Object.assign({}, record.metadata, {
              title: match.title,
              release_date: match.release_date || '',
              poster_path: match.poster_path || '',
              backdrop_path: match.backdrop_path || '',
              overview: match.overview || '',
              vote_average: match.vote_average || 0,
              genre_ids: match.genre_ids || [],
              year: record.metadata.year || (match.release_date ? match.release_date.slice(0, 4) : null)
            });
          }
        } catch (matchErr) {
          console.warn('Auto TMDB match failed:', matchErr);
        }
      }
    }

    // 3. Offline / Unauthenticated: Queue locally to account-specific storage
    if (!client || !userId || !navigator.onLine) {
      const offline = this.getOfflinePending(userId);
      const appItem = this.deserializeFromCloud(record);
      appItem._syncStatus = 'local';
      offline.unshift(appItem);
      this.setOfflinePending(offline, userId);
      this.updateBadges();
      return appItem;
    }

    // 4. Authenticated & Online: Insert strictly conforming payload to Supabase
    try {
      const { data, error } = await client.from('pending_movies').insert([record]).select();
      if (error) {
        throw new Error(error.message);
      }
      const saved = (data && data[0]) ? this.deserializeFromCloud(data[0]) : this.deserializeFromCloud(record);
      saved._syncStatus = 'cloud';
      this.updateBadges();
      return saved;
    } catch (err) {
      console.warn('Cloud pending insert failed, queuing locally to device:', err.message);
      const offline = this.getOfflinePending(userId);
      const appItem = this.deserializeFromCloud(record);
      appItem._syncStatus = 'local';
      appItem._syncError = err.message;
      offline.unshift(appItem);
      this.setOfflinePending(offline, userId);
      this.updateBadges();
      return appItem;
    }
  },

  /**
   * Save multiple pending items in bulk.
   * @param {Array} items
   * @returns {Promise<Array>} Array of saved records with _syncStatus indicator
   */
  async savePendingBulk(items) {
    if (!Array.isArray(items) || items.length === 0) return [];

    const saved = [];
    for (const item of items) {
      try {
        const res = await this.savePending(item);
        saved.push(res);
      } catch (e) {
        console.error('Error saving pending movie item:', item, e);
      }
    }
    this.updateBadges();
    return saved;
  },

  /**
   * Update an existing pending movie in both local offline queue (if present) and cloud.
   * Preserves existing metadata keys unless explicitly overridden.
   * @param {string} id
   * @param {Object} updates
   * @returns {Promise<Object>}
   */
  async updatePending(id, updates) {
    const client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    const userId = this._getUserId();
    const now = new Date().toISOString();

    const offline = this.getOfflinePending(userId);
    const offlineIdx = offline.findIndex((x) => x.id === id);
    const existingOffline = offlineIdx !== -1 ? offline[offlineIdx] : null;

    // Clean updates payload
    const safeUpdates = { updated_at: now };
    if (updates.status !== undefined) safeUpdates.status = updates.status;
    if (updates.tmdb_id !== undefined) safeUpdates.tmdb_id = updates.tmdb_id ? String(updates.tmdb_id) : null;
    if (updates.movie_title !== undefined) safeUpdates.movie_title = String(updates.movie_title).trim();
    else if (updates.title !== undefined) safeUpdates.movie_title = String(updates.title).trim();
    if (updates.rating !== undefined) {
      safeUpdates.rating = updates.rating !== null && updates.rating !== '' ? String(updates.rating) : null;
    }
    if (updates.watch_date !== undefined) safeUpdates.watch_date = updates.watch_date || null;
    else if (updates.watchDate !== undefined) safeUpdates.watch_date = updates.watchDate || null;

    // Merge metadata safely so year / is_rewatch / poster fields are not accidentally wiped
    if (updates.metadata || updates.year !== undefined || updates.is_rewatch !== undefined || updates.isRewatch !== undefined) {
      safeUpdates.metadata = Object.assign(
        {},
        existingOffline ? existingOffline.metadata || {} : {},
        updates.metadata || {}
      );
      if (updates.year !== undefined) safeUpdates.metadata.year = updates.year;
      if (updates.is_rewatch !== undefined) safeUpdates.metadata.is_rewatch = Boolean(updates.is_rewatch);
      else if (updates.isRewatch !== undefined) safeUpdates.metadata.is_rewatch = Boolean(updates.isRewatch);
    }

    // Always keep offline copy in sync if present
    let updatedOfflineItem = null;
    if (offlineIdx !== -1) {
      const prev = offline[offlineIdx];
      const mergedMeta = safeUpdates.metadata ? safeUpdates.metadata : prev.metadata || {};
      updatedOfflineItem = this.deserializeFromCloud(
        Object.assign({}, prev, safeUpdates, {
          movie_title: safeUpdates.movie_title || prev.movie_title,
          metadata: mergedMeta
        })
      );
      updatedOfflineItem._syncStatus = prev._syncStatus || 'local';
      offline[offlineIdx] = updatedOfflineItem;
      this.setOfflinePending(offline, userId);
    }

    if (!client || !userId || !navigator.onLine) {
      this.updateBadges();
      return updatedOfflineItem || safeUpdates;
    }

    try {
      const { data, error } = await client
        .from('pending_movies')
        .update(safeUpdates)
        .eq('id', id)
        .eq('user_id', userId)
        .select();

      if (error) throw new Error(error.message);

      if (data && data.length > 0) {
        // Cloud updated successfully; remove duplicate from offline queue if present
        if (offlineIdx !== -1) {
          const remaining = this.getOfflinePending(userId).filter((x) => x.id !== id);
          this.setOfflinePending(remaining, userId);
        }
        const saved = this.deserializeFromCloud(data[0]);
        saved._syncStatus = 'cloud';
        this.updateBadges();
        return saved;
      }

      // 0 rows matched in cloud (e.g., item lived only in offline queue); attempt upsert
      if (updatedOfflineItem) {
        try {
          const payload = this.serializeForCloud(updatedOfflineItem, userId);
          const { data: upserted, error: upsertErr } = await client
            .from('pending_movies')
            .upsert([payload], { onConflict: 'id' })
            .select();
          if (!upsertErr && upserted && upserted.length > 0) {
            const remaining = this.getOfflinePending(userId).filter((x) => x.id !== id);
            this.setOfflinePending(remaining, userId);
            const saved = this.deserializeFromCloud(upserted[0]);
            saved._syncStatus = 'cloud';
            this.updateBadges();
            return saved;
          }
        } catch (syncErr) {
          console.warn('Pending upsert fallback failed, keeping local update:', syncErr);
        }
        this.updateBadges();
        return updatedOfflineItem;
      }

      this.updateBadges();
      return safeUpdates;
    } catch (err) {
      if (updatedOfflineItem) {
        console.warn('Cloud pending update failed, saved locally:', err.message);
        this.updateBadges();
        return updatedOfflineItem;
      }
      throw err;
    }
  },

  /**
   * Delete or mark removed a pending movie.
   * @param {string} id
   * @returns {Promise<void>}
   */
  async deletePending(id) {
    const client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    const userId = this._getUserId();

    // Remove from offline storage if present
    const offline = this.getOfflinePending(userId).filter((x) => x.id !== id);
    this.setOfflinePending(offline, userId);

    if (client && userId && navigator.onLine) {
      const { error } = await client
        .from('pending_movies')
        .delete()
        .eq('id', id)
        .eq('user_id', userId);
      if (error) throw new Error(error.message);
    }

    this.updateBadges();
  },

  _inFlightCompletions: new Set(),

  /**
   * Complete a pending movie into the library idempotently.
   * Preserves null ratings (never defaults unrated to 5), prevents duplicate movies on retry,
   * and records safe reconciliation state if pending status update fails after library save.
   * @param {string} pendingId
   * @param {Object} tmdbDetail - Full movie detail from TMDB
   * @param {string|null} rating
   * @param {boolean} isRewatch
   * @param {string} watchDate
   * @param {Array} currentMoviesList
   * @returns {Promise<Object>}
   */
  async completePending(pendingId, tmdbDetail, rating, isRewatch, watchDate, currentMoviesList = []) {
    if (this._inFlightCompletions.has(pendingId)) {
      throw new Error('Completion already in progress for this pending item');
    }
    this._inFlightCompletions.add(pendingId);

    const userId = this._getUserId();
    try {
      // Idempotency check: if movie was already saved in a prior interrupted completion, retry only the status update
      const reconcileMap = this._getReconcileMap(userId);
      if (reconcileMap[pendingId] && reconcileMap[pendingId].movie) {
        const existingRec = reconcileMap[pendingId];
        try {
          await this.updatePending(pendingId, existingRec.pendingUpdates);
          delete reconcileMap[pendingId];
          this._setReconcileMap(reconcileMap, userId);
          this.updateBadges();
          return existingRec.movie;
        } catch (recErr) {
          const err = new Error('Movie already saved to library; pending status reconciliation retry failed: ' + recErr.message);
          err.movieSaved = true;
          err.stage = 'pending_status_update';
          err.movie = existingRec.movie;
          err.reconcileQueued = true;
          throw err;
        }
      }

      const tmdbIdStr = tmdbDetail && tmdbDetail.id ? String(tmdbDetail.id) : '';
      const detailTitle = tmdbDetail && tmdbDetail.title ? tmdbDetail.title : '';
      const matchingEntries = currentMoviesList.filter((m) => {
        if (tmdbIdStr && m.tmdb_id) {
          return String(m.tmdb_id) === tmdbIdStr;
        }
        return m.t === detailTitle;
      });

      let watch;
      if (isRewatch || matchingEntries.length > 0) {
        watch = 'Rewatch \u00B7 ' + (matchingEntries.length + 1) + 'x';
      } else {
        watch = '1st Watch';
      }

      const normalizedRating =
        Logit.MovieFactory && typeof Logit.MovieFactory.normalizeRating === 'function'
          ? Logit.MovieFactory.normalizeRating(rating)
          : rating !== undefined && rating !== null && rating !== '' && Number(rating) >= 0.5
            ? String(rating)
            : null;
      const resolvedWatchDate = watchDate || new Date().toISOString().slice(0, 10);

      const movie = Logit.MovieFactory.fromTMDB(
        tmdbDetail,
        normalizedRating,
        watch,
        resolvedWatchDate
      );

      // Save to user library (explicitly tag movie save failures vs status update failures)
      try {
        await Logit.Storage.saveMovie(movie, 'create');
      } catch (saveErr) {
        saveErr.movieSaved = false;
        saveErr.stage = 'movie_save';
        throw saveErr;
      }

      const pendingUpdates = {
        status: 'completed',
        tmdb_id: String(tmdbDetail.id),
        movie_title: tmdbDetail.title,
        rating: normalizedRating,
        watch_date: resolvedWatchDate,
        is_rewatch: Boolean(isRewatch),
        year: (tmdbDetail.release_date || '').slice(0, 4) || null,
        metadata: {
          title: tmdbDetail.title,
          release_date: tmdbDetail.release_date || '',
          poster_path: tmdbDetail.poster_path || '',
          year: (tmdbDetail.release_date || '').slice(0, 4) || null,
          is_rewatch: Boolean(isRewatch)
        }
      };

      // Record reconciliation entry before updating pending status so retries never duplicate the movie
      reconcileMap[pendingId] = {
        movie,
        pendingUpdates,
        savedAt: new Date().toISOString()
      };
      this._setReconcileMap(reconcileMap, userId);

      // Update pending record status to completed — never silently swallow failures
      try {
        await this.updatePending(pendingId, pendingUpdates);
        delete reconcileMap[pendingId];
        this._setReconcileMap(reconcileMap, userId);
      } catch (statusErr) {
        const err = new Error('Movie saved to library, but failed to mark pending item completed: ' + statusErr.message);
        err.movieSaved = true;
        err.stage = 'pending_status_update';
        err.movie = movie;
        err.reconcileQueued = true;
        throw err;
      }

      this.updateBadges();
      return movie;
    } finally {
      this._inFlightCompletions.delete(pendingId);
    }
  },

  /**
   * Normalize text for resilient movie title comparison.
   * @param {string} str
   * @returns {string}
   */
  _normalizeText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/['’`]/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  },

  /**
   * Map sequel numbers, Roman numerals, and number words to canonical tokens.
   * Avoids mapping standalone "i" or leading "v" to prevent false positives like "I, Robot" or "V for Vendetta".
   * @param {string} token
   * @param {number} idx
   * @returns {string}
   */
  _canonicalSequelToken(token, idx) {
    const map = {
      '2': '2', ii: '2', two: '2',
      '3': '3', iii: '3', three: '3',
      '4': '4', iv: '4', four: '4',
      '5': '5', five: '5',
      '6': '6', vi: '6', six: '6',
      '7': '7', vii: '7', seven: '7',
      '8': '8', viii: '8', eight: '8'
    };
    if (token === 'v' && idx > 0) return '5';
    return map[token] || token;
  },

  /**
   * Parse a search query for optional IMDb ID, full date, parenthesized year, or trailing release year.
   * Supports e.g. "Dune (2021)", "Dune 2021", "Dune 2021-10-22", "Oldboy 22/11/2003".
   * @param {string} rawQuery
   * @returns {{ raw: string, cleanQuery: string, year: string|null, dateHint: string|null, withoutTrailingYear: string, trailingYear: string|null, imdbId: string|null }}
   */
  parseSearchQuery(rawQuery) {
    const trimmed = String(rawQuery || '').trim();
    if (!trimmed) {
      return {
        raw: '',
        cleanQuery: '',
        year: null,
        dateHint: null,
        withoutTrailingYear: '',
        trailingYear: null,
        imdbId: null
      };
    }

    const imdbMatch = trimmed.match(/\b(tt\d{7,})\b/i);
    if (imdbMatch) {
      return {
        raw: trimmed,
        cleanQuery: trimmed,
        year: null,
        dateHint: null,
        withoutTrailingYear: trimmed,
        trailingYear: null,
        imdbId: imdbMatch[1].toLowerCase()
      };
    }

    let working = trimmed;
    let year = null;
    let dateHint = null;

    // Full ISO date YYYY-MM-DD (optionally in parentheses)
    const isoDateMatch = working.match(/\(?(\d{4})-(\d{1,2})-(\d{1,2})\)?/);
    if (isoDateMatch) {
      const yr = parseInt(isoDateMatch[1], 10);
      const mo = parseInt(isoDateMatch[2], 10);
      const da = parseInt(isoDateMatch[3], 10);
      if (yr >= 1888 && yr <= 2040 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        year = String(yr);
        dateHint = `${year}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
        working = working.replace(isoDateMatch[0], ' ').replace(/\s+/g, ' ').trim();
      }
    }

    // Full DD/MM/YYYY or DD-MM-YYYY date
    if (!dateHint) {
      const dmyMatch = working.match(/\(?(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})\)?/);
      if (dmyMatch) {
        const da = parseInt(dmyMatch[1], 10);
        const mo = parseInt(dmyMatch[2], 10);
        const yr = parseInt(dmyMatch[3], 10);
        if (yr >= 1888 && yr <= 2040 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
          year = String(yr);
          dateHint = `${year}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
          working = working.replace(dmyMatch[0], ' ').replace(/\s+/g, ' ').trim();
        }
      }
    }

    if (!year) {
      const parenYearMatch = working.match(/\((\d{4})\)/);
      if (parenYearMatch) {
        const yr = parseInt(parenYearMatch[1], 10);
        if (yr >= 1888 && yr <= 2040) {
          year = String(yr);
          working = working.replace(parenYearMatch[0], ' ').replace(/\s+/g, ' ').trim();
        }
      }
    }

    let withoutTrailingYear = working;
    let trailingYear = null;
    if (!year) {
      const trailingMatch = working.match(/^(.+?)\s+(19\d{2}|20[0-3]\d)$/);
      if (trailingMatch && trailingMatch[1].trim().length >= 2) {
        withoutTrailingYear = trailingMatch[1].trim();
        trailingYear = trailingMatch[2];
      }
    }

    return {
      raw: trimmed,
      cleanQuery: working,
      year,
      dateHint,
      withoutTrailingYear,
      trailingYear,
      imdbId: null
    };
  },

  /**
   * Evaluate how well a TMDB movie candidate matches a search query and optional year/date.
   * @param {Object} movie
   * @param {string} query
   * @param {string|null} [targetYear]
   * @param {string|null} [targetDate]
   * @returns {{ score: number, wordCoverage: number, linkedWords: number, exact: boolean }}
   */
  evaluateMatch(movie, query, targetYear = null, targetDate = null) {
    if (!movie) return { score: -9999, wordCoverage: 0, linkedWords: 0, exact: false };

    const titleNorm = this._normalizeText(movie.title || '');
    const origNorm = this._normalizeText(movie.original_title || '');
    const queryNorm = this._normalizeText(query || '');

    if (!queryNorm) {
      const votes = movie.vote_count || 0;
      const pop = movie.popularity || 0;
      return {
        score: Math.log10(votes + 1) * 50 + Math.log10(pop + 1) * 25,
        wordCoverage: 0,
        linkedWords: 0,
        exact: false
      };
    }

    const titleCompact = titleNorm.replace(/\s+/g, '');
    const origCompact = origNorm.replace(/\s+/g, '');
    const queryCompact = queryNorm.replace(/\s+/g, '');

    const stripArticle = (s) => s.replace(/^(the|a|an)\s+/i, '').trim();
    const titleNoArt = stripArticle(titleNorm);
    const origNoArt = stripArticle(origNorm);
    const queryNoArt = stripArticle(queryNorm);

    const qTokens = queryNorm.split(' ').filter(Boolean);
    const tTokens = titleNorm.split(' ').filter(Boolean);
    const oTokens = origNorm.split(' ').filter(Boolean);

    const countLinked = (candidateTokens) => {
      if (qTokens.length === 0 || candidateTokens.length === 0) return 0;
      const canonCandidate = candidateTokens.map((t, i) => this._canonicalSequelToken(t, i));
      let hits = 0;
      qTokens.forEach((qt, qi) => {
        const qCanon = this._canonicalSequelToken(qt, qi);
        const matched = candidateTokens.some((tt, ti) => {
          const tCanon = canonCandidate[ti];
          if (tt === qt || tCanon === qCanon) return true;
          if (qt.length >= 2 && tt.startsWith(qt)) return true;
          if (qt.length >= 3 && tt.includes(qt)) return true;
          if (tt.length >= 3 && qt.includes(tt)) return true;
          return false;
        });
        if (matched) hits++;
      });
      return hits;
    };

    const titleHits = countLinked(tTokens);
    const origHits = countLinked(oTokens);
    const linkedWords = Math.max(titleHits, origHits);
    const wordCoverage = qTokens.length > 0 ? linkedWords / qTokens.length : 0;

    let score = 0;
    let exact = false;

    if (titleNorm === queryNorm || (queryCompact.length >= 3 && titleCompact === queryCompact)) {
      score += 1200;
      exact = true;
    } else if (origNorm === queryNorm || (queryCompact.length >= 3 && origCompact === queryCompact)) {
      score += 1000;
      exact = true;
    } else if (queryNoArt && (titleNoArt === queryNoArt || origNoArt === queryNoArt)) {
      score += 750;
      exact = true;
    } else if (titleNorm.startsWith(queryNorm) || (queryCompact.length >= 4 && titleCompact.startsWith(queryCompact))) {
      score += 450;
    } else if (titleNorm.includes(queryNorm) || (queryCompact.length >= 4 && titleCompact.includes(queryCompact))) {
      score += 300;
    } else if (origNorm.includes(queryNorm)) {
      score += 220;
    }

    if (wordCoverage >= 1) {
      score += 350;
    } else if (wordCoverage > 0) {
      score += Math.round(wordCoverage * 220);
    } else {
      score -= 350;
    }

    // Prefer tighter title lengths when multiple movies share prefix words (e.g. "Dune" vs "Dune: Part Two")
    if (tTokens.length > qTokens.length) {
      score -= Math.min(120, (tTokens.length - qTokens.length) * 15);
    }

    // Release date & year alignment
    const movieDate = String(movie.release_date || '');
    const movieYear = movieDate.slice(0, 4);
    if (targetDate && movieDate && movieDate === targetDate) {
      score += 400;
    }
    if (targetYear && movieYear) {
      const diff = Math.abs(parseInt(movieYear, 10) - parseInt(targetYear, 10));
      if (diff === 0) score += 260;
      else if (diff === 1) score += 80;
      else score -= 100;
    }

    // Popularity & vote count signal prevents obscure 0-vote shorts from beating real films
    const votes = movie.vote_count || 0;
    const pop = movie.popularity || 0;
    score += Math.min(200, Math.log10(votes + 1) * 50);
    score += Math.min(80, Math.log10(pop + 1) * 25);

    // Poster tie-breaker
    score += movie.poster_path ? 30 : -20;

    return { score, wordCoverage, linkedWords, exact };
  },

  /**
   * Score a TMDB movie candidate against a search query.
   * @param {Object} movie
   * @param {string} query
   * @param {string|null} [targetYear]
   * @param {string|null} [targetDate]
   * @returns {number}
   */
  scoreMatch(movie, query, targetYear = null, targetDate = null) {
    return this.evaluateMatch(movie, query, targetYear, targetDate).score;
  },

  /**
   * Generate fallback query strings when a primary TMDB search yields weak or empty results.
   * @param {Object} parsed
   * @param {string|null} explicitYear
   * @returns {Array<{ query: string, year: string|null }>}
   */
  _buildFallbackSearches(parsed, explicitYear) {
    const attempts = [];
    const seen = new Set();
    const push = (q, y) => {
      const clean = String(q || '').trim();
      if (!clean) return;
      const key = clean.toLowerCase() + '|' + (y || '');
      if (seen.has(key)) return;
      seen.add(key);
      attempts.push({ query: clean, year: y || null });
    };

    const baseQuery = parsed.cleanQuery;
    const baseYear = explicitYear || parsed.year || null;
    // Mark primary as already tried
    seen.add(baseQuery.toLowerCase() + '|' + (baseYear || ''));

    // 1. Retry without year constraint if a year was applied
    if (baseYear) {
      push(baseQuery, null);
    }

    // 2. Trailing unparenthesized year (e.g. "Interstellar 2014")
    if (parsed.trailingYear) {
      push(parsed.withoutTrailingYear, parsed.trailingYear);
      push(parsed.withoutTrailingYear, null);
    }

    // 3. Punctuation / connector cleanup
    const noPunct = baseQuery.replace(/[:\-–—.,!?/]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (noPunct && noPunct !== baseQuery) {
      push(noPunct, baseYear);
      if (baseYear) push(noPunct, null);
    }

    if (/\band\b/i.test(baseQuery)) {
      push(baseQuery.replace(/\band\b/gi, '&'), baseYear);
    } else if (baseQuery.includes('&')) {
      push(baseQuery.replace(/&/g, 'and'), baseYear);
    }

    // 4. Sequel expansion (e.g. "Dune 2" -> "Dune Part Two", "Dune")
    const sequelMatch = baseQuery.match(/^(.+?)\s+([2-5])$/);
    if (sequelMatch) {
      const wordMap = { '2': 'Two', '3': 'Three', '4': 'Four', '5': 'Five' };
      const stem = sequelMatch[1].trim();
      push(stem + ' Part ' + wordMap[sequelMatch[2]], baseYear);
      push(stem, baseYear);
    }

    // 5. Drop filler words or relax long multi-word queries
    const filler = new Set(['movie', 'film', 'cinema', 'watch', 'watched', 'the', 'a', 'an']);
    const words = noPunct.split(' ').filter(Boolean);
    const coreWords = words.filter((w) => !filler.has(w.toLowerCase()));
    if (coreWords.length > 0 && coreWords.join(' ') !== noPunct) {
      push(coreWords.join(' '), baseYear);
    }
    if (coreWords.length >= 3) {
      push(coreWords.slice(0, 2).join(' '), null);
    }

    // 6. Single joined word fallback (e.g. "spiderman" -> "spider")
    if (words.length === 1 && words[0].length >= 8) {
      push(words[0].slice(0, 6), baseYear);
    }

    return attempts;
  },

  /**
   * Search TMDB movies with smart query parsing, fallbacks, deduplication, and word-linked ranking.
   * @param {string} rawQuery
   * @param {string|null} [explicitYear]
   * @param {string} apiKey
   * @param {Object} [options]
   * @returns {Promise<{ results: Array, error: string|null, queryUsed: string }>}
   */
  async searchMovies(rawQuery, explicitYear, apiKey, options = {}) {
    if (!rawQuery || !apiKey) {
      return { results: [], error: null, queryUsed: '' };
    }

    const parsed = this.parseSearchQuery(rawQuery);
    const searchOpts = { priority: options.priority !== false };

    // Direct IMDb lookup
    if (parsed.imdbId) {
      const findUrl =
        'https://api.tmdb.org/3/find/' +
        parsed.imdbId +
        '?api_key=' +
        apiKey +
        '&external_source=imdb_id';
      const findData = await Logit.Search.tmdb(findUrl, 2, searchOpts);
      if (!findData) {
        return { results: [], error: 'Could not reach TMDB. Check your connection.', queryUsed: parsed.imdbId };
      }
      return {
        results: Array.isArray(findData.movie_results) ? findData.movie_results : [],
        error: null,
        queryUsed: parsed.imdbId
      };
    }

    const primaryQuery = parsed.cleanQuery;
    const explicitCleanYear = explicitYear ? String(explicitYear).trim().slice(0, 4) : null;
    const explicitFullDate = explicitYear && /^\d{4}-\d{2}-\d{2}$/.test(String(explicitYear).trim()) ? String(explicitYear).trim() : null;
    const primaryYear = explicitCleanYear || parsed.year || null;
    const scoringQuery = parsed.trailingYear ? parsed.withoutTrailingYear : primaryQuery;
    const scoringYear = primaryYear || parsed.trailingYear || null;
    const scoringDate = options.date || explicitFullDate || parsed.dateHint || null;

    const runQuery = async (q, y) => {
      let url =
        'https://api.tmdb.org/3/search/movie?api_key=' +
        apiKey +
        '&query=' +
        encodeURIComponent(q) +
        '&include_adult=false';
      if (y) url += '&year=' + encodeURIComponent(y);
      return Logit.Search.tmdb(url, 2, searchOpts);
    };

    const byId = new Map();
    let anySuccess = false;

    const addResults = (data) => {
      if (!data) return;
      anySuccess = true;
      if (Array.isArray(data.results)) {
        data.results.forEach((m) => {
          if (m && m.id && !byId.has(m.id)) {
            byId.set(m.id, m);
          }
        });
      }
    };

    const primaryData = await runQuery(primaryQuery, primaryYear);
    addResults(primaryData);

    // Check if primary results have any solid word-linked match
    const hasStrongHit = () => {
      for (const m of byId.values()) {
        const ev = this.evaluateMatch(m, scoringQuery, scoringYear);
        if (ev.wordCoverage >= 0.5) return true;
      }
      return false;
    };

    if (byId.size === 0 || !hasStrongHit()) {
      const fallbacks = this._buildFallbackSearches(parsed, explicitYear);
      // Limit fallback network calls to keep search snappy
      for (const fb of fallbacks.slice(0, 3)) {
        const fbData = await runQuery(fb.query, fb.year);
        addResults(fbData);
        if (byId.size > 0 && hasStrongHit()) break;
      }
    }

    if (!anySuccess) {
      return {
        results: [],
        error: 'Could not reach TMDB. Check your connection or proxy mode.',
        queryUsed: primaryQuery
      };
    }

    const scored = Array.from(byId.values()).map((movie) => ({
      movie,
      eval: this.evaluateMatch(movie, scoringQuery, scoringYear, scoringDate)
    }));

    scored.sort((a, b) => b.eval.score - a.eval.score);

    // Keep word-linked suggestions cleanly ahead; drop completely unlinked alias noise if enough linked matches exist
    const linked = scored.filter((entry) => entry.eval.linkedWords > 0);
    const finalList =
      linked.length >= 3
        ? linked.map((entry) => entry.movie)
        : scored.map((entry) => entry.movie);

    return {
      results: finalList,
      error: null,
      queryUsed: scoringQuery
    };
  },

  /**
   * Smart TMDB search helper to find the most accurate movie match.
   * Rejects totally unrelated results so unmatched titles stay flagged as "Needs Match".
   * @param {string} title
   * @param {string|null} year
   * @param {string} apiKey
   * @param {Object} [options]
   * @returns {Promise<Object|null>}
   */
  async searchBestMatch(title, year, apiKey, options = {}) {
    if (!title || !apiKey) return null;

    const searchRes = await this.searchMovies(title, year, apiKey, {
      priority: Boolean(options && options.priority)
    });
    if (!searchRes || !searchRes.results || searchRes.results.length === 0) {
      return null;
    }

    const parsed = this.parseSearchQuery(title);
    const scoringQuery = parsed.trailingYear ? parsed.withoutTrailingYear : parsed.cleanQuery;
    const scoringYear = year || parsed.year || parsed.trailingYear || null;

    const best = searchRes.results[0];
    const evaluation = this.evaluateMatch(best, scoringQuery, scoringYear);

    // Require at least one linked word or high compact similarity before auto-matching
    if (evaluation.linkedWords === 0 && !evaluation.exact && evaluation.score < 100) {
      return null;
    }

    return best;
  },

  /**
   * Sync offline pending items to cloud when online & authenticated.
   * Awaited and reliable — avoids fire-and-forget state issues.
   * @param {string|null} [userId]
   * @returns {Promise<{ success: boolean, synced: number, remaining: number, error: string|null }>}
   */
  async syncOfflineQueue(userId) {
    const client = Logit.Supabase ? Logit.Supabase.getClient() : null;
    const uid = userId || this._getUserId();
    if (!client || !uid || !navigator.onLine) {
      return { success: false, synced: 0, remaining: this.getOfflinePending(uid).length, error: 'Offline or not signed in' };
    }

    const offline = this.getOfflinePending(uid);
    if (offline.length === 0) {
      return { success: true, synced: 0, remaining: 0, error: null };
    }

    const payloads = [];
    for (const item of offline) {
      try {
        payloads.push(this.serializeForCloud(item, uid));
      } catch (err) {
        console.warn('Skipping un-serializable offline item:', item, err);
      }
    }

    if (payloads.length === 0) {
      this.setOfflinePending([], uid);
      return { success: true, synced: 0, remaining: 0, error: null };
    }

    try {
      const { error } = await client.from('pending_movies').upsert(payloads, { onConflict: 'id' });
      if (error) throw new Error(error.message);

      // Successfully synchronized all
      this.setOfflinePending([], uid);
      this.updateBadges();
      return { success: true, synced: payloads.length, remaining: 0, error: null };
    } catch (e) {
      console.warn('Offline pending queue sync failed, will retry later:', e);
      return { success: false, synced: 0, remaining: offline.length, error: e.message };
    }
  },

  /**
   * Get the active pending count for badge rendering.
   * @returns {Promise<number>}
   */
  async getPendingCount() {
    const res = await this.loadPending('pending');
    return res.pending ? res.pending.length : 0;
  },

  /**
   * Update badge elements across the page.
   */
  async updateBadges() {
    if (typeof document === 'undefined') return;
    try {
      const count = await this.getPendingCount();
      const badges = document.querySelectorAll('.pendingBadge, .listBadge[data-badge="pending"]');
      badges.forEach((el) => {
        if (count > 0) {
          el.textContent = count > 99 ? '99+' : count;
          el.style.display = 'flex';
        } else {
          el.textContent = '';
          el.style.display = 'none';
        }
      });
    } catch (e) {
      /* silent */
    }
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Logit.Pending;
}
