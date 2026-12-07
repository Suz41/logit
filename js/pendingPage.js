window.Logit = window.Logit || {};

/**
 * Log!t Pending Page Controller
 */
Logit.PendingPage = {
  state: {
    pending: [],
    libraryMovies: [],
    selectedIds: new Set(),
    searchQuery: '',
    activeMatchItem: null,
    activeEditItem: null,
    loading: true,
    _matchSearchSeq: 0,
    _applyingMatch: false,
    _bulkPushing: false,
    _bgResolving: false
  },

  async init() {
    this.container = document.getElementById('pendingGrid');
    this.countPill = document.getElementById('pendingCountPill');
    this.refreshBtn = document.getElementById('refreshPendingBtn');

    this.pendingToolbar = document.getElementById('pendingToolbar');
    this.pendingSearchInput = document.getElementById('pendingSearchInput');
    this.clearPendingSearchBtn = document.getElementById('clearPendingSearchBtn');
    this.selectAllPendingBtn = document.getElementById('selectAllPendingBtn');
    this.selectAllLabel = document.getElementById('selectAllLabel');
    this.selectedCountText = document.getElementById('selectedCountText');
    this.pushSelectedBtn = document.getElementById('pushSelectedBtn');
    this.pushAllBtn = document.getElementById('pushAllBtn');
    this.bulkStatusBanner = document.getElementById('bulkStatusBanner');

    this.matchModal = document.getElementById('matchModal');
    this.matchInput = document.getElementById('matchSearchInput');
    this.matchYearInput = document.getElementById('matchYearInput');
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

    // Pending queue search (movie name + dates)
    if (this.pendingSearchInput) {
      const debouncedPendingFilter = Logit.Utils.debounce(() => {
        self.state.searchQuery = self.pendingSearchInput.value.trim();
        self.render();
      }, 120);
      this.pendingSearchInput.addEventListener('input', () => {
        const val = self.pendingSearchInput.value;
        if (self.clearPendingSearchBtn) {
          self.clearPendingSearchBtn.classList.toggle('visible', val.length > 0);
        }
        debouncedPendingFilter();
      });
    }

    if (this.clearPendingSearchBtn) {
      this.clearPendingSearchBtn.addEventListener('click', () => {
        self.pendingSearchInput.value = '';
        self.state.searchQuery = '';
        self.clearPendingSearchBtn.classList.remove('visible');
        self.render();
        self.pendingSearchInput.focus();
      });
    }

    // Bulk selection & push to logs
    if (this.selectAllPendingBtn) {
      this.selectAllPendingBtn.addEventListener('click', () => {
        self.toggleSelectAll();
      });
    }

    if (this.pushSelectedBtn) {
      this.pushSelectedBtn.addEventListener('click', () => {
        const selected = self.state.pending.filter((item) => self.state.selectedIds.has(item.id));
        if (selected.length > 0) {
          self.pushItemsToLogs(selected, 'selected');
        }
      });
    }

    if (this.pushAllBtn) {
      this.pushAllBtn.addEventListener('click', () => {
        const target = self.getFilteredPending();
        if (target.length > 0) {
          self.pushItemsToLogs(target, self.state.searchQuery ? 'filtered' : 'all');
        }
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

    if (this.matchYearInput) {
      const debouncedYearSearch = Logit.Utils.debounce(() => {
        if (self.matchInput && self.matchInput.value.trim()) {
          self.searchMatchTMDB(self.matchInput.value.trim());
        }
      }, 200);
      this.matchYearInput.addEventListener('input', debouncedYearSearch);
      this.matchYearInput.addEventListener('keydown', (e) => {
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

  /**
   * Build searchable string including movie title, raw text, release date/year, and watch date.
   * @param {Object} item
   * @returns {string}
   */
  _buildSearchHaystack(item) {
    const meta = item.metadata || {};
    const parts = [
      meta.title || '',
      meta.original_title || '',
      item.movie_title || '',
      item.raw_input || '',
      meta.release_date || '',
      item.year || '',
      item.watch_date || ''
    ];

    if (item.watch_date) {
      try {
        const d = new Date(item.watch_date);
        if (!isNaN(d.getTime())) {
          const short = Logit.Utils.formatDateShort(d);
          parts.push(short.month + ' ' + short.day, short.day + ' ' + short.month);
        }
      } catch (_) {}
    }

    if (meta.release_date) {
      try {
        const rd = new Date(meta.release_date);
        if (!isNaN(rd.getTime())) {
          const rShort = Logit.Utils.formatDateShort(rd);
          parts.push(rShort.month + ' ' + rShort.day, String(rd.getFullYear()));
        }
      } catch (_) {}
    }

    return parts.join(' ').toLowerCase();
  },

  /**
   * Filter pending queue by movie name and/or dates.
   * @returns {Array}
   */
  getFilteredPending() {
    const q = (this.state.searchQuery || '').trim().toLowerCase();
    if (!q) return this.state.pending;
    const tokens = q.split(/\s+/).filter(Boolean);
    return this.state.pending.filter((item) => {
      const hay = this._buildSearchHaystack(item);
      return tokens.every((tok) => hay.includes(tok));
    });
  },

  toggleSelection(id) {
    if (this.state.selectedIds.has(id)) {
      this.state.selectedIds.delete(id);
    } else {
      this.state.selectedIds.add(id);
    }
    this.render();
  },

  toggleSelectAll() {
    const visible = this.getFilteredPending();
    if (visible.length === 0) return;
    const allSelected = visible.every((item) => this.state.selectedIds.has(item.id));
    if (allSelected) {
      visible.forEach((item) => this.state.selectedIds.delete(item.id));
    } else {
      visible.forEach((item) => this.state.selectedIds.add(item.id));
    }
    this.render();
  },

  updateBulkUI(visibleItems) {
    const validIds = new Set(this.state.pending.map((x) => x.id));
    for (const id of Array.from(this.state.selectedIds)) {
      if (!validIds.has(id)) this.state.selectedIds.delete(id);
    }

    const selectedCount = this.state.selectedIds.size;
    const allVisibleSelected =
      visibleItems.length > 0 && visibleItems.every((item) => this.state.selectedIds.has(item.id));

    if (this.selectAllPendingBtn) {
      this.selectAllPendingBtn.classList.toggle('active', allVisibleSelected);
    }
    if (this.selectAllLabel) {
      this.selectAllLabel.textContent = allVisibleSelected ? 'Deselect All' : 'Select All';
    }
    if (this.selectedCountText) {
      this.selectedCountText.textContent = selectedCount > 0 ? `${selectedCount} selected` : '';
    }
    if (this.pushSelectedBtn) {
      this.pushSelectedBtn.disabled = this.state._bulkPushing || selectedCount === 0;
      this.pushSelectedBtn.textContent = `Push Selected (${selectedCount})`;
    }
    if (this.pushAllBtn) {
      this.pushAllBtn.disabled = this.state._bulkPushing || visibleItems.length === 0;
      const label = this.state.searchQuery ? `Push Filtered (${visibleItems.length})` : `Push All (${visibleItems.length})`;
      this.pushAllBtn.innerHTML = `<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg> ${label}`;
    }
  },

  _showBulkBanner(message, variant = '') {
    if (!this.bulkStatusBanner) return;
    this.bulkStatusBanner.className = 'bulkStatusBanner' + (variant ? ' ' + variant : '');
    this.bulkStatusBanner.textContent = message;
    this.bulkStatusBanner.style.display = message ? 'block' : 'none';
  },

  /**
   * Push multiple pending items (selected or all) into library logs.
   * @param {Array} itemsToPush
   * @param {string} modeLabel
   */
  async pushItemsToLogs(itemsToPush, modeLabel) {
    if (this.state._bulkPushing || !itemsToPush || itemsToPush.length === 0) return;

    const API = Logit.Config.getApiKey();
    if (!API) {
      alert('TMDB API Key missing. Please set your TMDB API key in settings or Change Match first.');
      return;
    }

    const unmatchedCount = itemsToPush.filter((x) => !x.tmdb_id).length;
    const confirmMsg =
      `Push ${itemsToPush.length} ${modeLabel} movie(s) to your library logs?` +
      (unmatchedCount > 0
        ? `\n\n(${unmatchedCount} unmatched item(s) will be auto-matched if found; any unresolved items will stay in Pending.)`
        : '');

    if (!confirm(confirmMsg)) return;

    this.state._bulkPushing = true;
    this.updateBulkUI(this.getFilteredPending());

    let loggedCount = 0;
    let unmatchedSkipped = 0;
    let failedCount = 0;
    const total = itemsToPush.length;

    try {
      for (let i = 0; i < total; i++) {
        const item = itemsToPush[i];
        this._showBulkBanner(`Logging ${i + 1} of ${total}: ${item.metadata?.title || item.movie_title}...`);

        let tmdbId = item.tmdb_id;
        if (!tmdbId) {
          try {
            const match = await Logit.Pending.searchBestMatch(item.movie_title, item.year, API, { priority: true });
            if (match) {
              tmdbId = String(match.id);
              item.tmdb_id = tmdbId;
            }
          } catch (_) {}
        }

        if (!tmdbId) {
          unmatchedSkipped++;
          continue;
        }

        let detail = null;
        try {
          detail = await Logit.Search.tmdb(
            'https://api.tmdb.org/3/movie/' +
              tmdbId +
              '?api_key=' +
              API +
              '&append_to_response=credits,images',
            2,
            { priority: true }
          );
        } catch (_) {}

        if (!detail) {
          failedCount++;
          continue;
        }

        try {
          const isRewatch = Boolean(item.is_rewatch || Logit.Utils.isRewatch(item));
          const watchDate = item.watch_date || new Date().toISOString().slice(0, 10);
          const rating =
            item.rating !== undefined && item.rating !== null && item.rating !== '' && Number(item.rating) >= 0.5
              ? String(item.rating)
              : null;

          const loggedMovie = await Logit.Pending.completePending(
            item.id,
            detail,
            rating,
            isRewatch,
            watchDate,
            this.state.libraryMovies
          );

          if (loggedMovie) {
            this.state.libraryMovies.unshift(loggedMovie);
          }
          this.state.pending = this.state.pending.filter((x) => x.id !== item.id);
          this.state.selectedIds.delete(item.id);
          loggedCount++;
        } catch (err) {
          console.error('Failed bulk logging item:', item, err);
          if (err && err.movieSaved && err.movie) {
            this.state.libraryMovies.unshift(err.movie);
            this.state.pending = this.state.pending.filter((x) => x.id !== item.id);
            this.state.selectedIds.delete(item.id);
            loggedCount++;
          } else {
            failedCount++;
          }
        }
      }
    } finally {
      this.state._bulkPushing = false;
      this.render();
      Logit.Pending.updateBadges();

      const parts = [`Logged ${loggedCount} movie(s) to your library.`];
      if (unmatchedSkipped > 0) parts.push(`${unmatchedSkipped} could not be auto-matched (kept in Pending).`);
      if (failedCount > 0) parts.push(`${failedCount} failed to save.`);
      this._showBulkBanner(parts.join(' '), failedCount > 0 || unmatchedSkipped > 0 ? 'warn' : 'success');
    }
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
    const allItems = this.state.pending;

    if (this.countPill) {
      this.countPill.textContent = allItems.length;
    }

    if (this.pendingToolbar) {
      this.pendingToolbar.style.display = allItems.length > 0 ? 'flex' : 'none';
    }

    if (allItems.length === 0) {
      this.state.selectedIds.clear();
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

    const items = this.getFilteredPending();
    this.updateBulkUI(items);

    if (items.length === 0) {
      this.container.innerHTML = `
        <div class="pendingEmpty">
          <div class="pendingEmptyTitle">No Matching Pending Movies</div>
          <p class="pendingEmptySubtitle">No entries matched &ldquo;${esc(this.state.searchQuery)}&rdquo;. Try searching a different movie title or date.</p>
          <button type="button" class="changeMatchBtn" id="resetPendingSearchBtn">Clear Search</button>
        </div>
      `;
      const resetBtn = document.getElementById('resetPendingSearchBtn');
      if (resetBtn) {
        resetBtn.onclick = () => {
          if (this.pendingSearchInput) this.pendingSearchInput.value = '';
          this.state.searchQuery = '';
          if (this.clearPendingSearchBtn) this.clearPendingSearchBtn.classList.remove('visible');
          this.render();
        };
      }
      return;
    }

    this.container.innerHTML = '';
    const fragment = document.createDocumentFragment();

    items.forEach((item) => {
      const isSelected = this.state.selectedIds.has(item.id);
      const card = document.createElement('div');
      card.className = 'pendingCard' + (isSelected ? ' selected' : '');
      card.dataset.id = item.id;

      const meta = item.metadata || {};
      const posterPath = meta.poster_path || '';
      const posterUrl = posterPath ? img(posterPath, 'w185') : Logit.POSTER_FALLBACK;
      const displayTitle = meta.title || item.movie_title || 'Untitled';
      const releaseDate = meta.release_date || '';
      const releaseYear = releaseDate.slice(0, 4) || item.year || '';
      const releaseLabel = releaseDate || releaseYear;
      const isMatched = item.status === 'matched' || !!item.tmdb_id;

      // Rating chip (explicitly render No Rating for unrated items)
      const hasCardRating =
        item.rating !== undefined && item.rating !== null && item.rating !== '' && Number(item.rating) >= 0.5;
      const ratingBadge = hasCardRating
        ? `<span class="metaItemChip ratingChip">★ ${parseFloat(item.rating).toFixed(1)}</span>`
        : `<span class="metaItemChip ratingChip unrated">No Rating</span>`;

      // Watch Date chip
      let dateText = item.watch_date || '';
      if (dateText) {
        try {
          const d = new Date(dateText);
          if (!isNaN(d.getTime())) {
            const short = Logit.Utils.formatDateShort(d);
            dateText = short.month + ' ' + short.day + ', ' + d.getFullYear();
          }
        } catch (_) {}
      }
      const dateBadge = dateText
        ? `<span class="metaItemChip" title="Watch date: ${esc(item.watch_date || '')}"><svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> ${esc(dateText)}</span>`
        : '';

      // Rewatch chip
      const isRewatch = item.is_rewatch || Logit.Utils.isRewatch(item);
      const rewatchBadge = isRewatch
        ? `<span class="metaItemChip rewatchChip">Rewatch</span>`
        : '';

      card.innerHTML = `
        <div class="pendingPosterWrap" data-action="match" title="Click to change movie match" style="cursor:pointer;">
          <button type="button" class="pendingSelectBtn ${isSelected ? 'checked' : ''}" data-action="select" aria-label="Select ${esc(displayTitle)}" title="Select for bulk push"></button>
          <img class="pendingPosterImg" src="${esc(posterUrl)}" alt="${esc(displayTitle)}" onerror="Logit.Utils.handleImgError(this)" loading="lazy" />
        </div>
        <div class="pendingInfo">
          <div class="pendingTitleRow">
            <div class="pendingMovieTitle">
              ${esc(displayTitle)}
              ${releaseLabel ? `<span class="pendingYear" title="Release date">(${esc(releaseLabel)})</span>` : ''}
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
      card.querySelector('[data-action="select"]').onclick = (e) => {
        e.stopPropagation();
        this.toggleSelection(item.id);
      };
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
    const hasInitialRating =
      item.rating !== undefined && item.rating !== null && item.rating !== '' && Number(item.rating) >= 0.5;
    const initialRating = hasInitialRating ? String(parseFloat(item.rating).toFixed(1)) : null;

    Logit.RATINGS.forEach((v) => {
      const isSelected = initialRating !== null && String(parseFloat(v).toFixed(1)) === initialRating;
      ratesHtml += `<button class="${isSelected ? 'active' : ''}" aria-label="Rate ${v} stars">${v}</button>`;
    });

    const isRewatch = item.is_rewatch || Logit.Utils.isRewatch(item);
    const watchDateVal = item.watch_date || new Date().toISOString().slice(0, 10);

    sheet.innerHTML = `
      <div class="sheetBg" aria-hidden="true"></div>
      <div class="sheet">
        <img src="${Logit.Utils.esc(Logit.Utils.img(detail.poster_path, 'w342'))}" decoding="async" onerror="Logit.Utils.handleImgError(this)" alt="${Logit.Utils.esc(detail.title)} poster">
        <h3>${Logit.Utils.esc(detail.title)} <span style="font-weight:400;color:#888;">(${(detail.release_date || '').slice(0, 4)})</span></h3>
        
        <div style="width:100%; display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <label style="font-size:12px;color:var(--muted);text-transform:uppercase;font-weight:600;">Rating</label>
          <span id="pendingLogRatingStatus" style="font-size:12px;color:var(--muted);font-weight:600;">${hasInitialRating ? '★ ' + parseFloat(item.rating).toFixed(1) : 'No Rating'}</span>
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

    let selectedRating = hasInitialRating ? String(item.rating) : null;
    const confirmBtn = sheet.querySelector('#confirmLogBtn');
    const ratingStatusEl = sheet.querySelector('#pendingLogRatingStatus');

    sheet.querySelectorAll('.rates button').forEach((btn) => {
      btn.onclick = () => {
        const wasActive = btn.classList.contains('active');
        sheet.querySelectorAll('.rates button').forEach((b) => b.classList.remove('active'));
        if (wasActive) {
          selectedRating = null;
          if (ratingStatusEl) ratingStatusEl.textContent = 'No Rating';
        } else {
          btn.classList.add('active');
          selectedRating = btn.textContent;
          if (ratingStatusEl) ratingStatusEl.textContent = '★ ' + parseFloat(selectedRating).toFixed(1);
        }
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
        if (saveErr && saveErr.movieSaved && saveErr.movie) {
          self.state.libraryMovies.unshift(saveErr.movie);
          self.state.pending = self.state.pending.filter((x) => x.id !== item.id);
          sheet.remove();
          self.render();
          self._showBulkBanner(saveErr.message, 'warn');
        } else {
          alert('Failed to log movie: ' + saveErr.message);
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Log to Library';
        }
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
    if (this.matchYearInput) {
      // Only pre-fill year filter when item wasn't already auto-matched (so wrong auto-match years don't hide the real movie)
      this.matchYearInput.value = !item.tmdb_id && item.year ? item.year : '';
    }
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
    if (this.matchYearInput) this.matchYearInput.value = '';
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
      const yearFilterRaw = this.matchYearInput ? this.matchYearInput.value.trim() : '';
      const parsedFilter = yearFilterRaw ? Logit.Pending.parseSearchQuery('x ' + yearFilterRaw) : null;
      const explicitYear = yearFilterRaw
        ? (parsedFilter && (parsedFilter.year || parsedFilter.trailingYear)) || (/^\d{4}$/.test(yearFilterRaw) ? yearFilterRaw : null)
        : null;
      const explicitDate =
        parsedFilter && parsedFilter.dateHint
          ? parsedFilter.dateHint
          : /^\d{4}-\d{2}-\d{2}$/.test(yearFilterRaw)
            ? yearFilterRaw
            : null;
      const hintYear = explicitYear || (activeItem && activeItem.year && q === activeItem.movie_title ? activeItem.year : null);
      const searchRes = await Logit.Pending.searchMovies(q, hintYear, API, {
        priority: true,
        date: explicitDate
      });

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
            <div style="font-size:11px;opacity:0.7;">Try fewer words, check spelling, or include the release year/date.</div>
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
        const releaseDate = m.release_date || '';
        const origDiff =
          m.original_title && m.original_title.toLowerCase() !== (m.title || '').toLowerCase()
            ? ' · ' + m.original_title
            : '';

        itemEl.innerHTML = `
          <img class="matchResultPoster" src="${Logit.Utils.esc(posterUrl)}" alt="" onerror="Logit.Utils.handleImgError(this)" />
          <div class="matchResultInfo">
            <div class="matchResultTitle">${Logit.Utils.esc(m.title)}${isCurrent ? ' ✓' : ''}</div>
            <div class="matchResultYear">${releaseDate ? Logit.Utils.esc(releaseDate) : 'Unknown date'}${Logit.Utils.esc(origDiff)}</div>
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
