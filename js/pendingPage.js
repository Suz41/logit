window.Logit = window.Logit || {};

/**
 * Log!t Pending Page Controller
 */
Logit.PendingPage = {
  state: {
    pending: [],
    libraryMovies: [],
    activeMatchItem: null,
    activeEditItem: null,
    loading: true,
    _matchSearchSeq: 0,
    _applyingMatch: false,
    _bgResolving: false
  },

  async init() {
    this.container = document.getElementById('pendingGrid');
    this.countPill = document.getElementById('pendingCountPill');
    this.refreshBtn = document.getElementById('refreshPendingBtn');
    this.matchModal = document.getElementById('matchModal');
    this.matchInput = document.getElementById('matchSearchInput');
    this.clearMatchSearchBtn = document.getElementById('clearMatchSearchBtn');
    this.matchRawHint = document.getElementById('matchRawHint');
    this.matchResults = document.getElementById('matchResultsList');
    this.closeMatchBtn = document.getElementById('closeMatchBtn');

    this.editModal = document.getElementById('editPendingModal');
    this.closeEditBtn = document.getElementById('closeEditPendingBtn');
    this.editTitleInput = document.getElementById('editPendingTitle');
    this.editRatingSelect = document.getElementById('editPendingRating');
    this.editDateInput = document.getElementById('editPendingDate');
    this.editRewatchToggle = document.getElementById('editPendingRewatch');
    this.editSaveBtn = document.getElementById('editSaveBtn');
    this.editSaveRematchBtn = document.getElementById('editSaveRematchBtn');

    this.setupListeners();

    if (Logit.Supabase) {
      Logit.Supabase.init();
      const session = await Logit.Supabase.getSession();
      if (session && session.user) {
        localStorage.setItem('logit_user_id', session.user.id);
      }
    }

    await this.loadData();
  },

  setupListeners() {
    const self = this;

    if (this.refreshBtn) {
      this.refreshBtn.addEventListener('click', () => {
        self.loadData();
      });
    }

    // Match Search Modal
    if (this.closeMatchBtn) {
      this.closeMatchBtn.addEventListener('click', () => {
        self.closeMatchModal();
      });
    }

    if (this.matchModal) {
      this.matchModal.addEventListener('click', (e) => {
        if (e.target === self.matchModal) self.closeMatchModal();
      });
    }

    if (this.clearMatchSearchBtn) {
      this.clearMatchSearchBtn.addEventListener('click', () => {
        self.matchInput.value = '';
        self.clearMatchSearchBtn.classList.remove('visible');
        self._matchSearchSeq++;
        self.searchMatchTMDB('');
        self.matchInput.focus();
      });
    }

    if (this.matchInput) {
      const debouncedSearch = Logit.Utils.debounce(() => {
        self.searchMatchTMDB(self.matchInput.value.trim());
      }, 200);
      this.matchInput.addEventListener('input', () => {
        const val = self.matchInput.value;
        if (self.clearMatchSearchBtn) {
          self.clearMatchSearchBtn.classList.toggle('visible', val.length > 0);
        }
        debouncedSearch();
      });
      this.matchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          self.searchMatchTMDB(self.matchInput.value.trim());
        }
      });
    }

    // Edit Pending Modal
    if (this.closeEditBtn) {
      this.closeEditBtn.addEventListener('click', () => self.closeEditModal());
    }
    if (this.editModal) {
      this.editModal.addEventListener('click', (e) => {
        if (e.target === self.editModal) self.closeEditModal();
      });
    }
    if (this.editSaveBtn) {
      this.editSaveBtn.addEventListener('click', () => self.saveEditModal(false));
    }
    if (this.editSaveRematchBtn) {
      this.editSaveRematchBtn.addEventListener('click', () => self.saveEditModal(true));
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (self.editModal && self.editModal.classList.contains('active')) {
          self.closeEditModal();
        } else if (self.matchModal && self.matchModal.classList.contains('active')) {
          self.closeMatchModal();
        }
      }
    });
  },

  async loadData() {
    this.state.loading = true;
    Logit.UI.showLoading(this.container);

    try {
      // Load both pending movies and user's existing library
      const [pendingRes, libRes] = await Promise.all([
        Logit.Pending.loadPending('pending'),
        Logit.Storage.loadMovies().catch(() => ({ movies: [] }))
      ]);

      this.state.pending = pendingRes.pending || [];
      this.state.libraryMovies = libRes.movies || [];
    } catch (e) {
      console.error('Failed to load pending movies:', e);
      this.state.pending = Logit.Pending.getOfflinePending();
    } finally {
      this.state.loading = false;
      this.render();
      Logit.Pending.updateBadges();
      this.resolveUnmatchedInBg();
    }
  },

  render() {
    const esc = Logit.Utils.esc;
    const img = Logit.Utils.img;
    const items = this.state.pending;

    if (this.countPill) {
      this.countPill.textContent = items.length;
    }

    if (items.length === 0) {
      this.container.innerHTML = `
        <div class="pendingEmpty">
          <div class="pendingEmptyIcon">
            <svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          </div>
          <div class="pendingEmptyTitle">No Pending Movies</div>
          <p class="pendingEmptySubtitle">Quickly capture movies using Log!t Companion on mobile or desktop, then review and log them here.</p>
          <a href="companion.html" class="quickCaptureBtn" style="text-decoration:none; margin-top: 8px;">
            <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            Open Quick Capture
          </a>
        </div>
      `;
      return;
    }

    this.container.innerHTML = '';
    const fragment = document.createDocumentFragment();

    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'pendingCard';
      card.dataset.id = item.id;

      const meta = item.metadata || {};
      const posterPath = meta.poster_path || '';
      const posterUrl = posterPath ? img(posterPath, 'w185') : Logit.POSTER_FALLBACK;
      const displayTitle = meta.title || item.movie_title || 'Untitled';
      const releaseYear = (meta.release_date || '').slice(0, 4) || item.year || '';
      const isMatched = item.status === 'matched' || !!item.tmdb_id;

      // Rating chip
      const ratingBadge = item.rating
        ? `<span class="metaItemChip ratingChip">★ ${parseFloat(item.rating).toFixed(1)}</span>`
        : '';

      // Date chip
      let dateText = item.watch_date || '';
      if (dateText) {
        try {
          const d = new Date(dateText);
          if (!isNaN(d.getTime())) {
            const short = Logit.Utils.formatDateShort(d);
            dateText = short.month + ' ' + short.day;
          }
        } catch (_) {}
      }
      const dateBadge = dateText
        ? `<span class="metaItemChip"><svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> ${esc(dateText)}</span>`
        : '';

      // Rewatch chip
      const isRewatch = item.is_rewatch || Logit.Utils.isRewatch(item);
      const rewatchBadge = isRewatch
        ? `<span class="metaItemChip rewatchChip">Rewatch</span>`
        : '';

      card.innerHTML = `
        <div class="pendingPosterWrap" data-action="match" title="Click to change movie match" style="cursor:pointer;">
          <img class="pendingPosterImg" src="${esc(posterUrl)}" alt="${esc(displayTitle)}" onerror="Logit.Utils.handleImgError(this)" loading="lazy" />
        </div>
        <div class="pendingInfo">
          <div class="pendingTitleRow">
            <div class="pendingMovieTitle">
              ${esc(displayTitle)}
              ${releaseYear ? `<span class="pendingYear">(${releaseYear})</span>` : ''}
            </div>
            <span class="statusBadge ${isMatched ? 'matched' : 'pending'}">
              ${isMatched ? 'Matched' : 'Needs Match'}
            </span>
          </div>

          <div class="pendingMetaRow">
            ${ratingBadge}
            ${dateBadge}
            ${rewatchBadge}
            ${item.raw_input && item.raw_input !== displayTitle ? `<span class="rawInputQuote" title="Captured: ${esc(item.raw_input)}">&ldquo;${esc(item.raw_input)}&rdquo;</span>` : ''}
          </div>

          <div class="pendingActionsRow">
            <button type="button" class="changeMatchBtn" data-action="edit">Edit</button>
            <button type="button" class="changeMatchBtn" data-action="match">Change Match</button>
            <button type="button" class="removePendingBtn" data-action="remove" title="Remove from Pending">&times;</button>
            <button type="button" class="logMovieBtn" data-action="log">
              <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>
              Log Movie
            </button>
          </div>
        </div>
      `;

      // Event handlers
      card.querySelector('[data-action="log"]').onclick = () => this.handleLogMovie(item);
      card.querySelector('[data-action="edit"]').onclick = () => this.openEditModal(item);
      card.querySelectorAll('[data-action="match"]').forEach((el) => {
        el.onclick = () => this.openMatchModal(item);
      });
      card.querySelector('[data-action="remove"]').onclick = () => this.handleRemove(item);

      fragment.appendChild(card);
    });

    this.container.appendChild(fragment);
  },

  /**
   * Log movie workflow from pending entry.
   * @param {Object} item
   */
  async handleLogMovie(item) {
    const API = Logit.Config.getApiKey();
    if (!API) {
      alert('TMDB API Key missing. Please set your TMDB API key in settings or profile.');
      return;
    }

    let tmdbId = item.tmdb_id;

    // If no TMDB ID yet, search now
    if (!tmdbId) {
      const match = await Logit.Pending.searchBestMatch(item.movie_title, item.year, API);
      if (!match) {
        alert('Could not find a TMDB match for "' + item.movie_title + '". Please use "Change Match" to search manually.');
        this.openMatchModal(item);
        return;
      }
      tmdbId = String(match.id);
      item.tmdb_id = tmdbId;
      item.metadata = {
        title: match.title,
        release_date: match.release_date,
        poster_path: match.poster_path
      };
    }

    // Fetch full TMDB movie detail
    let movieDetail;
    try {
      movieDetail = await Logit.Search.tmdb(
        'https://api.tmdb.org/3/movie/' +
          tmdbId +
          '?api_key=' +
          API +
          '&append_to_response=credits,images'
      );
    } catch (err) {
      console.error('TMDB detail fetch failed:', err);
    }

    if (!movieDetail) {
      alert('Failed to fetch movie details from TMDB. Please check your connection.');
      return;
    }

    // Open logging sheet pre-filled with parsed values
    this.openPendingLogModal(item, movieDetail);
  },

  /**
   * Custom modal for completing pending movie with pre-filled rating and watch date.
   */
  openPendingLogModal(item, detail) {
    const self = this;
    const old = document.querySelector('.ratingSheet');
    if (old) old.remove();

    const sheet = document.createElement('div');
    sheet.className = 'ratingSheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Confirm & Log Movie');

    let ratesHtml = '';
    const initialRating = item.rating ? String(parseFloat(item.rating).toFixed(1)) : '5.0';

    Logit.RATINGS.forEach((v) => {
      const isSelected = String(parseFloat(v).toFixed(1)) === initialRating;
      ratesHtml += `<button class="${isSelected ? 'active' : ''}" aria-label="Rate ${v} stars">${v}</button>`;
    });

    const isRewatch = item.is_rewatch || Logit.Utils.isRewatch(item);
    const watchDateVal = item.watch_date || new Date().toISOString().slice(0, 10);

    sheet.innerHTML = `
      <div class="sheetBg" aria-hidden="true"></div>
      <div class="sheet">
        <img src="${Logit.Utils.esc(Logit.Utils.img(detail.poster_path))}" onerror="Logit.Utils.handleImgError(this)" alt="${Logit.Utils.esc(detail.title)} poster">
        <h3>${Logit.Utils.esc(detail.title)} <span style="font-weight:400;color:#888;">(${(detail.release_date || '').slice(0, 4)})</span></h3>
        
        <div style="width:100%; display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <label style="font-size:12px;color:var(--muted);text-transform:uppercase;font-weight:600;">Rating</label>
        </div>
        <div class="rates">
          ${ratesHtml}
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; padding:10px 0 6px; border-top:0.5px solid rgba(255,255,255,0.08); border-bottom:0.5px solid rgba(255,255,255,0.08); margin: 6px 0 10px;">
          <div style="display:flex; align-items:center; gap:8px;">
            <label style="font-size:12px;color:var(--muted);text-transform:uppercase;font-weight:600;">Date</label>
            <input type="date" id="pendingWatchDateInput" value="${watchDateVal}" style="background:#222;border:0.5px solid rgba(255,255,255,0.15);border-radius:8px;color:#fff;padding:4px 8px;font-family:inherit;font-size:12px;" />
          </div>

          <label class="sheetToggle" style="margin:0;">
            <input type="checkbox" id="rewatchToggle" ${isRewatch ? 'checked' : ''}>
            <div class="toggle-track"></div>
            Rewatch
          </label>
        </div>

        <button class="sheetAdd enabled" id="confirmLogBtn" aria-label="Confirm and save to library">Log to Library</button>
      </div>
    `;

    document.body.append(sheet);

    let selectedRating = item.rating || '5';
    const confirmBtn = sheet.querySelector('#confirmLogBtn');

    sheet.querySelectorAll('.rates button').forEach((btn) => {
      btn.onclick = () => {
        sheet.querySelectorAll('.rates button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        selectedRating = btn.textContent;
      };
    });

    sheet.querySelector('.sheetBg').onclick = () => sheet.remove();

    confirmBtn.onclick = async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Saving...';

      const rewatchVal = sheet.querySelector('#rewatchToggle').checked;
      const dateVal = sheet.querySelector('#pendingWatchDateInput').value;

      try {
        const loggedMovie = await Logit.Pending.completePending(
          item.id,
          detail,
          selectedRating,
          rewatchVal,
          dateVal,
          self.state.libraryMovies
        );

        if (loggedMovie) {
          self.state.libraryMovies.unshift(loggedMovie);
        }
        // Remove from local pending list & re-render
        self.state.pending = self.state.pending.filter((x) => x.id !== item.id);
        sheet.remove();
        self.render();
      } catch (saveErr) {
        console.error('Failed to log pending movie:', saveErr);
        alert('Failed to log movie: ' + saveErr.message);
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Log to Library';
      }
    };
  },

  /**
   * Delete pending item.
   * @param {Object} item
   */
  async handleRemove(item) {
    if (!confirm('Remove "' + (item.metadata?.title || item.movie_title) + '" from Pending?')) return;
    try {
      await Logit.Pending.deletePending(item.id);
      this.state.pending = this.state.pending.filter((x) => x.id !== item.id);
      this.render();
    } catch (e) {
      alert('Failed to remove: ' + e.message);
    }
  },

  /**
   * Open edit modal for changing a pending entry's title, rating, date, or rewatch status.
   * @param {Object} item
   */
  openEditModal(item) {
    if (!this.editModal) return;
    this.state.activeEditItem = item;
    this.editTitleInput.value = item.movie_title || item.title || item.metadata?.title || '';
    const normRating = item.rating ? String(parseFloat(item.rating)) : '';
    this.editRatingSelect.value = normRating;
    this.editDateInput.value = item.watch_date || '';
    this.editRewatchToggle.checked = Boolean(item.is_rewatch || Logit.Utils.isRewatch(item));
    this.editModal.classList.add('active');
    document.body.classList.add('no-scroll');
    this.editTitleInput.focus();
  },

  closeEditModal() {
    if (!this.editModal) return;
    this.editModal.classList.remove('active');
    document.body.classList.remove('no-scroll');
    this.state.activeEditItem = null;
  },

  /**
   * Save edits made to a pending entry and optionally open Change Match modal.
   * @param {boolean} [openMatchAfter=false]
   */
  async saveEditModal(openMatchAfter = false) {
    const item = this.state.activeEditItem;
    if (!item) return;

    const newTitle = this.editTitleInput.value.trim();
    if (!newTitle) {
      alert('Movie title cannot be empty.');
      this.editTitleInput.focus();
      return;
    }

    const newRating = this.editRatingSelect.value || null;
    const newDate = this.editDateInput.value || null;
    const newRewatch = Boolean(this.editRewatchToggle.checked);
    const titleChanged = newTitle.toLowerCase() !== String(item.movie_title || item.title || '').trim().toLowerCase();

    const mergedMetadata = Object.assign({}, item.metadata || {}, {
      is_rewatch: newRewatch
    });
    if (titleChanged) {
      mergedMetadata.title = newTitle;
    }

    const updates = {
      movie_title: newTitle,
      title: newTitle,
      rating: newRating,
      watch_date: newDate,
      watchDate: newDate,
      is_rewatch: newRewatch,
      isRewatch: newRewatch,
      metadata: mergedMetadata
    };

    if (titleChanged && openMatchAfter) {
      updates.tmdb_id = null;
      updates.status = 'pending';
    }

    const btn = openMatchAfter ? this.editSaveRematchBtn : this.editSaveBtn;
    const origText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Saving...';
    }

    try {
      const saved = await Logit.Pending.updatePending(item.id, updates);
      Object.assign(item, updates, saved || {});
      item.movie_title = newTitle;
      item.title = newTitle;
      item.rating = newRating;
      item.watch_date = newDate;
      item.watchDate = newDate;
      item.is_rewatch = newRewatch;
      item.isRewatch = newRewatch;
      item.metadata = mergedMetadata;

      this.closeEditModal();
      this.render();
      Logit.Pending.updateBadges();

      if (openMatchAfter) {
        this.openMatchModal(item);
      }
    } catch (err) {
      alert('Failed to save changes: ' + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  },

  /**
   * Open match selection modal.
   * @param {Object} item
   */
  openMatchModal(item) {
    this.state.activeMatchItem = item;
    const initialQuery = item.movie_title || item.title || item.metadata?.title || item.raw_input || '';
    this.matchInput.value = initialQuery;
    if (this.clearMatchSearchBtn) {
      this.clearMatchSearchBtn.classList.toggle('visible', initialQuery.length > 0);
    }
    if (this.matchRawHint) {
      if (item.raw_input) {
        this.matchRawHint.textContent = 'Captured: "' + item.raw_input + '"';
        this.matchRawHint.style.display = 'block';
      } else {
        this.matchRawHint.style.display = 'none';
      }
    }
    this.matchModal.classList.add('active');
    document.body.classList.add('no-scroll');
    this.matchInput.focus();
    this.searchMatchTMDB(initialQuery.trim());
  },

  closeMatchModal() {
    this.state._matchSearchSeq++;
    this.matchModal.classList.remove('active');
    document.body.classList.remove('no-scroll');
    this.state.activeMatchItem = null;
    this.state._applyingMatch = false;
    this.matchResults.innerHTML = '';
  },

  /**
   * Render an inline TMDB API key prompt when no API key is configured.
   * @param {string} pendingQuery
   */
  _renderApiKeyPrompt(pendingQuery) {
    const self = this;
    this.matchResults.innerHTML = `
      <div class="matchEmptyState">
        <div>TMDB API key is required to search movie suggestions.</div>
        <div style="display:flex;gap:8px;width:100%;max-width:340px;">
          <input type="text" id="inlineTmdbKeyInput" class="matchSearchInput" placeholder="Paste TMDB API Key..." style="height:36px;font-size:13px;" />
          <button type="button" id="inlineTmdbKeySave" class="logMovieBtn" style="height:36px;white-space:nowrap;">Save</button>
        </div>
      </div>
    `;
    const keyInput = document.getElementById('inlineTmdbKeyInput');
    const saveBtn = document.getElementById('inlineTmdbKeySave');
    if (saveBtn && keyInput) {
      saveBtn.onclick = () => {
        const key = keyInput.value.trim();
        if (!key) return;
        Logit.Config.setApiKey(key);
        self.searchMatchTMDB(pendingQuery);
      };
    }
  },

  /**
   * Search TMDB to change match with word-linked ranking and stale-response cancellation.
   * @param {string} q
   */
  async searchMatchTMDB(q) {
    const seq = ++this.state._matchSearchSeq;
    const API = Logit.Config.getApiKey();

    if (!API) {
      this._renderApiKeyPrompt(q);
      return;
    }

    if (!q) {
      this.matchResults.innerHTML =
        '<div class="matchEmptyState">Type movie title words, release year, or IMDb ID (e.g. tt1375666) to search.</div>';
      return;
    }

    Logit.UI.showLoading(this.matchResults);

    try {
      const activeItem = this.state.activeMatchItem;
      const hintYear = activeItem && activeItem.year && q === activeItem.movie_title ? activeItem.year : null;
      const searchRes = await Logit.Pending.searchMovies(q, hintYear, API, { priority: true });

      // Ignore stale results if user kept typing or closed modal
      if (seq !== this.state._matchSearchSeq) return;

      if (searchRes.error) {
        this.matchResults.innerHTML = `
          <div class="matchEmptyState">
            <div style="color:var(--red);">${Logit.Utils.esc(searchRes.error)}</div>
            <button type="button" class="changeMatchBtn" id="retryMatchSearchBtn">Retry Search</button>
          </div>
        `;
        const retryBtn = document.getElementById('retryMatchSearchBtn');
        if (retryBtn) retryBtn.onclick = () => this.searchMatchTMDB(this.matchInput.value.trim());
        return;
      }

      if (!searchRes.results || searchRes.results.length === 0) {
        this.matchResults.innerHTML = `
          <div class="matchEmptyState">
            <div>No movies found linking to &ldquo;${Logit.Utils.esc(q)}&rdquo;.</div>
            <div style="font-size:11px;opacity:0.7;">Try fewer words, check spelling, or include the release year.</div>
          </div>
        `;
        return;
      }

      this.matchResults.innerHTML = '';
      const currentTmdbId = activeItem && activeItem.tmdb_id ? String(activeItem.tmdb_id) : null;

      searchRes.results.slice(0, 20).forEach((m) => {
        const itemEl = document.createElement('div');
        const isCurrent = currentTmdbId && String(m.id) === currentTmdbId;
        itemEl.className = 'matchResultItem' + (isCurrent ? ' selectedMatch' : '');
        const posterUrl = m.poster_path ? Logit.Utils.img(m.poster_path, 'w92') : Logit.POSTER_FALLBACK;
        const year = (m.release_date || '').slice(0, 4);
        const origDiff =
          m.original_title && m.original_title.toLowerCase() !== (m.title || '').toLowerCase()
            ? ' · ' + m.original_title
            : '';

        itemEl.innerHTML = `
          <img class="matchResultPoster" src="${Logit.Utils.esc(posterUrl)}" alt="" onerror="Logit.Utils.handleImgError(this)" />
          <div class="matchResultInfo">
            <div class="matchResultTitle">${Logit.Utils.esc(m.title)}${isCurrent ? ' ✓' : ''}</div>
            <div class="matchResultYear">${year ? year : 'Unknown year'}${Logit.Utils.esc(origDiff)}</div>
            ${m.overview ? `<div class="matchResultOverview">${Logit.Utils.esc(m.overview)}</div>` : ''}
          </div>
        `;

        itemEl.onclick = async () => {
          await this.applyMatch(m, itemEl);
        };

        this.matchResults.appendChild(itemEl);
      });
    } catch (e) {
      if (seq !== this.state._matchSearchSeq) return;
      this.matchResults.innerHTML = '<div style="color:var(--red);padding:10px;text-align:center;">Search failed. Please try again.</div>';
    }
  },

  /**
   * Apply user-selected TMDB match to active pending item.
   * @param {Object} tmdbMovie
   * @param {HTMLElement} [itemEl]
   */
  async applyMatch(tmdbMovie, itemEl) {
    const item = this.state.activeMatchItem;
    if (!item || this.state._applyingMatch) return;

    this.state._applyingMatch = true;
    if (itemEl) itemEl.classList.add('saving');

    const releaseYear = (tmdbMovie.release_date || '').slice(0, 4) || item.year || null;
    const mergedMetadata = Object.assign({}, item.metadata || {}, {
      title: tmdbMovie.title,
      release_date: tmdbMovie.release_date || '',
      poster_path: tmdbMovie.poster_path || '',
      backdrop_path: tmdbMovie.backdrop_path || '',
      overview: tmdbMovie.overview || '',
      vote_average: tmdbMovie.vote_average || 0,
      genre_ids: tmdbMovie.genre_ids || [],
      year: releaseYear,
      is_rewatch: Boolean(item.is_rewatch)
    });

    const updates = {
      movie_title: tmdbMovie.title,
      title: tmdbMovie.title,
      year: releaseYear,
      tmdb_id: String(tmdbMovie.id),
      status: 'matched',
      metadata: mergedMetadata
    };

    try {
      const saved = await Logit.Pending.updatePending(item.id, updates);
      Object.assign(item, updates, saved || {});
      item.movie_title = tmdbMovie.title;
      item.title = tmdbMovie.title;
      item.year = releaseYear;
      item.tmdb_id = String(tmdbMovie.id);
      item.status = 'matched';
      item.metadata = mergedMetadata;

      this.closeMatchModal();
      this.render();
      Logit.Pending.updateBadges();
    } catch (err) {
      alert('Failed to update match: ' + err.message);
      if (itemEl) itemEl.classList.remove('saving');
      this.state._applyingMatch = false;
    }
  },

  /**
   * Silently resolve only truly unmatched TMDB entries in the background.
   * Never overwrites manually or previously matched items.
   */
  async resolveUnmatchedInBg() {
    if (this.state._bgResolving) return;
    const API = Logit.Config.getApiKey();
    if (!API) return;

    this.state._bgResolving = true;
    let changed = false;

    try {
      for (const item of this.state.pending) {
        // Only auto-resolve items without a TMDB match; never overwrite existing matches
        if (item.tmdb_id || item.status === 'matched') continue;
        // Skip item if user is currently editing/matching it
        if (this.state.activeMatchItem && this.state.activeMatchItem.id === item.id) continue;
        if (this.state.activeEditItem && this.state.activeEditItem.id === item.id) continue;

        try {
          const match = await Logit.Pending.searchBestMatch(item.movie_title, item.year, API, { priority: false });
          if (match) {
            const releaseYear = (match.release_date || '').slice(0, 4) || item.year || null;
            const mergedMeta = Object.assign({}, item.metadata || {}, {
              title: match.title,
              release_date: match.release_date || '',
              poster_path: match.poster_path || '',
              backdrop_path: match.backdrop_path || '',
              overview: match.overview || '',
              vote_average: match.vote_average || 0,
              genre_ids: match.genre_ids || [],
              year: releaseYear,
              is_rewatch: Boolean(item.is_rewatch)
            });
            const updates = {
              tmdb_id: String(match.id),
              status: 'matched',
              year: releaseYear,
              metadata: mergedMeta
            };
            await Logit.Pending.updatePending(item.id, updates);
            Object.assign(item, updates);
            changed = true;
          }
        } catch (_) {}
      }
    } finally {
      this.state._bgResolving = false;
    }

    if (changed) {
      this.render();
    }
  }
};

document.addEventListener('DOMContentLoaded', () => {
  Logit.PendingPage.init();
});
