window.Logit = window.Logit || {};

Logit.ProfilePage = {
  _user: null,
  _movies: [],
  _favorites: [],
  _LAST_BACKUP_KEY: 'logit_last_backup',

  _setAvatar(url) {
    var avatarEl = document.getElementById('profileAvatar');
    if (!avatarEl) return;
    avatarEl.textContent = '';
    var img = document.createElement('img');
    img.src = url;
    img.style.cssText =
      'width:100%;height:100%;border-radius:50%;object-fit:cover;';
    avatarEl.appendChild(img);
  },

  async init() {
    try {
      await this.checkAuth();
      if (!this._user) {
        Logit.Utils.navTo('welcome.html');
        return;
      }
    } catch (e) {
      Logit.Utils.navTo('welcome.html');
      return;
    }

    try {
      this.setupListeners();
      this.setupTabs();
      this.loadProfile();
      await this.loadAvatarFromCloud();
      await this.loadMoviesFromCloud();
      if (typeof Logit.PosterCycle !== 'undefined' && this._movies)
        Logit.PosterCycle.start(this._movies, false);
      this.loadStats();
      await this.loadFavoritesFromCloud();
      this.loadFavorites();
      this.updateStorageInfo();
      // Initialize Log!t Local + Supabase Cloud Backup & live status updates
      if (Logit.Backup) {
        Logit.Backup.init();
        this.refreshBackupTime();
      }
      this.showLastBackup();
    } catch (e) {
      console.error('Profile init error:', e);
    }
  },

  showLastBackup() {
    var el = document.getElementById('lastBackupTime');
    if (!el) return;

    var lastBackup = localStorage.getItem(this._LAST_BACKUP_KEY);
    if (lastBackup) {
      var diff = Date.now() - parseInt(lastBackup);
      var mins = Math.floor(diff / 60000);
      var hours = Math.floor(mins / 60);
      var days = Math.floor(hours / 24);
      if (days > 0) el.textContent = days + 'd ago';
      else if (hours > 0) el.textContent = hours + 'h ago';
      else if (mins > 0) el.textContent = mins + 'm ago';
      else el.textContent = 'Just now';
    } else {
      el.textContent = 'Never';
    }
  },

  async refreshBackupTime() {
    var el = document.getElementById('lastBackupTime');
    if (!el || !Logit.Backup) return;

    try {
      var backupTs = await Logit.Backup.getLastBackupTime();
      if (backupTs) {
        localStorage.setItem(this._LAST_BACKUP_KEY, String(backupTs));
        this.showLastBackup();
      }
    } catch (e) {
      console.error('Backup timestamp refresh failed:', e);
    }
  },

  updateLastBackup() {
    localStorage.setItem(this._LAST_BACKUP_KEY, String(Date.now()));
    this.showLastBackup();
  },

  async checkAuth() {
    this._user = null;
    try {
      var session = await Logit.Supabase.getSession();
      if (!session) return;

      var client = Logit.Supabase.getClient();
      if (client) {
        try {
          var {
            data: { user },
            error
          } = await client.auth.getUser();
          if (user) {
            this._user = user;
          } else if (
            session.user &&
            (!error || (error.status !== 401 && error.status !== 403))
          ) {
            // Preserve valid local session when offline or on transient fetch errors
            this._user = session.user;
          }
        } catch (_) {
          if (session.user) this._user = session.user;
        }
      } else if (session.user) {
        this._user = session.user;
      }

      if (this._user && this._user.id) {
        localStorage.setItem('logit_user_id', this._user.id);
      }
    } catch (e) {
      /* silent */
    }
  },

  async loadMoviesFromCloud() {
    try {
      var result = await Logit.Storage.loadMovies();
      this._movies = result.movies;
      this._loadError = result.error;
    } catch (e) {
      this._movies = [];
      this._loadError = 'Failed to load movies';
    }
  },

  loadProfile() {
    var user = this._user;
    var nameEl = document.getElementById('profileName');
    var avatarEl = document.getElementById('profileAvatar');

    if (user) {
      var username =
        (user.user_metadata && user.user_metadata.username) ||
        (user.email || '').split('@')[0] ||
        'User';
      if (nameEl) nameEl.textContent = username;
      // Only set initial letter if no avatar loaded yet
      if (avatarEl && !avatarEl.querySelector('img')) {
        avatarEl.textContent = username[0].toUpperCase();
      }
    }
  },

  async updateStorageInfo() {
    try {
      var usage = await Logit.Storage.getCloudStorageUsage();
      var countEl = document.getElementById('moviesCount');
      var usageEl = document.getElementById('cloudStorageUsage');
      if (countEl) countEl.textContent = usage.count;
      if (usageEl) usageEl.textContent = usage.formatted + ' / 500 MB';
    } catch (e) {
      console.error('Storage info update failed:', e);
    }
  },

  async loadStats() {
    var movies = this._movies;
    var stats = Logit.StatUtils.aggregate(movies);

    var filmsEl = document.getElementById('statFilms');
    if (filmsEl) filmsEl.textContent = movies.length;

    var avgRating = Logit.StatUtils && typeof Logit.StatUtils.getAverageRating === 'function'
      ? Logit.StatUtils.getAverageRating(movies)
      : (movies.filter(m => Number(m.r) > 0).length > 0 ? (movies.filter(m => Number(m.r) > 0).reduce((a, b) => a + Number(b.r), 0) / movies.filter(m => Number(m.r) > 0).length).toFixed(1) : '0.0');
    var ratingEl = document.getElementById('statRating');
    if (ratingEl) ratingEl.textContent = avgRating;

    var rewatchCount = movies.filter(function (m) {
      return Logit.Utils.isRewatch(m);
    }).length;
    var rewatchEl = document.getElementById('statRewatch');
    if (rewatchEl) rewatchEl.textContent = rewatchCount;

    var totalMins = movies.reduce(function (a, b) {
      return a + (Number(b.rt) || 0);
    }, 0);
    var hours = Math.round(totalMins / 60);
    var hoursEl = document.getElementById('statHours');
    if (hoursEl) hoursEl.textContent = hours;

    var statTotalFilms = document.getElementById('statTotalFilms');
    var statAvgRating = document.getElementById('statAvgRating');
    var statTotalRewatch = document.getElementById('statTotalRewatch');
    var statTotalHours = document.getElementById('statTotalHours');
    if (statTotalFilms) statTotalFilms.textContent = movies.length;
    if (statAvgRating) statAvgRating.textContent = avgRating;
    if (statTotalRewatch) statTotalRewatch.textContent = rewatchCount;
    if (statTotalHours) statTotalHours.textContent = hours;
  },

  setupTabs() {
    var tabs = document.querySelectorAll('.profileTab');
    var panels = document.querySelectorAll('.tabPanel');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.dataset.tab;
        tabs.forEach(function (t) {
          t.classList.remove('active');
        });
        panels.forEach(function (p) {
          p.classList.remove('active');
        });
        tab.classList.add('active');
        var panel = document.getElementById('panel-' + target);
        if (panel) panel.classList.add('active');
      });
    });
  },

  // ========= FAVORITES (stored in settings table) =========
  async loadFavoritesFromCloud() {
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth.getUserId();
    if (!client || !userId) return;
    try {
      var { data } = await client
        .from('settings')
        .select('favorites')
        .eq('user_id', userId)
        .single();
      if (data && data.favorites) {
        this._favorites = data.favorites;
      } else {
        this._favorites = [];
      }
    } catch (e) {
      this._favorites = [];
    }
  },

  loadFavorites() {
    var favs = this._favorites || [];
    var grid = document.getElementById('favFilmsGrid');
    if (!grid) return;
    var self = this;

    var fragment = document.createDocumentFragment();
    for (var i = 0; i < 4; i++) {
      if (favs[i]) {
        var card = document.createElement('div');
        card.className = 'favPoster';
        card.dataset.index = i;
        card.title = (favs[i].t || '') + ' - Click to change';
        card.innerHTML =
          '<img src="' +
          Logit.Utils.esc(favs[i].poster || '') +
          '" alt="' +
          Logit.Utils.esc(favs[i].t || '') +
          '">' +
          '<button class="favRemove" data-index="' +
          i +
          '">&times;</button>';
        card.addEventListener(
          'click',
          (function (idx) {
            return function (e) {
              if (e.target.classList.contains('favRemove')) return;
              var fav = self._favorites[idx];
              if (fav && fav.id) self.changeFavPoster(idx, fav);
            };
          })(i)
        );
        card.querySelector('.favRemove').addEventListener(
          'click',
          (function (idx) {
            return function (e) {
              e.stopPropagation();
              self.removeFavorite(idx);
            };
          })(i)
        );
        fragment.append(card);
      } else {
        var placeholder = document.createElement('div');
        placeholder.className = 'favPosterPlaceholder';
        placeholder.dataset.slot = i;
        placeholder.innerHTML =
          '<svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add</span>';
        placeholder.addEventListener('click', function () {
          self._editingFavIndex = null;
          self.openFavModal();
        });
        fragment.append(placeholder);
      }
    }
    grid.textContent = '';
    grid.append(fragment);
  },

  openFavModal() {
    var modal = document.getElementById('favModal');
    if (modal) {
      modal.classList.add('active');
      var input = document.getElementById('favSearchInput');
      if (input) {
        input.value = '';
        input.focus();
      }
      this._selectedFav = null;
      var selected = document.getElementById('favSelected');
      if (selected) selected.style.display = 'none';
      var results = document.getElementById('favSearchResults');
      if (results) results.innerHTML = '';
      var confirmBtn = document.getElementById('favConfirmBtn');
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent =
          this._editingFavIndex !== null ? 'Change Poster' : 'Add to Favorites';
      }
    }
  },

  closeFavModal() {
    var modal = document.getElementById('favModal');
    if (modal) modal.classList.remove('active');
  },

  async searchFavMovies(query) {
    if (this._favSearchController) this._favSearchController.abort();
    this._favSearchController = new AbortController();

    var API = Logit.Config.getApiKey();
    var results = document.getElementById('favSearchResults');
    if (!results || !API || !query) {
      if (results) results.innerHTML = '';
      return;
    }

    try {
      var data = await Logit.Search.tmdb(
        'https://api.tmdb.org/3/search/movie?api_key=' +
          API +
          '&query=' +
          encodeURIComponent(query)
      );
      if (!data || !data.results) return;
      var self = this;
      var fragment = document.createDocumentFragment();
      data.results.slice(0, 6).forEach(function (m) {
        var item = document.createElement('div');
        item.className = 'favSearchItem';
        item.dataset.id = m.id;
        item.dataset.title = m.title;
        item.dataset.poster = m.poster_path || '';
        var poster = m.poster_path
          ? '<img src="' +
            Logit.Utils.esc(Logit.Utils.img(m.poster_path, 'w185')) +
            '" onerror="Logit.Utils.handleImgError(this)" alt="' +
            Logit.Utils.esc(m.title) +
            '">'
          : '';
        item.innerHTML =
          poster +
          '<span>' +
          Logit.Utils.esc(m.title) +
          ' (' +
          (m.release_date || '').slice(0, 4) +
          ')</span>';
        item.addEventListener('click', function () {
          self._selectedFav = {
            id: item.dataset.id,
            t: item.dataset.title,
            poster: item.dataset.poster
              ? Logit.Utils.img(item.dataset.poster, 'w342')
              : ''
          };
          var sel = document.getElementById('favSelected');
          var posterImg = document.getElementById('favSelectedPoster');
          var titleEl = document.getElementById('favSelectedTitle');
          if (sel) sel.style.display = 'flex';
          if (posterImg) posterImg.src = self._selectedFav.poster;
          if (titleEl) titleEl.textContent = self._selectedFav.t;
          var confirmBtn = document.getElementById('favConfirmBtn');
          if (confirmBtn) confirmBtn.disabled = false;
          results.textContent = '';
        });
        fragment.append(item);
      });
      results.textContent = '';
      results.append(fragment);
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.error('TMDB search error:', e);
    }
  },

  async addFavorite() {
    if (!this._selectedFav) return;
    var favs = this._favorites || [];

    if (this._editingFavIndex !== null && this._editingFavIndex < favs.length) {
      favs[this._editingFavIndex] = this._selectedFav;
    } else {
      if (favs.length >= 4) return;
      favs.push(this._selectedFav);
    }

    this._favorites = favs;
    await this.syncFavoritesToCloud(favs);
    this._editingFavIndex = null;
    this.closeFavModal();
    this.loadFavorites();
  },

  async removeFavorite(index) {
    var favs = this._favorites || [];
    favs.splice(index, 1);
    this._favorites = favs;
    await this.syncFavoritesToCloud(favs);
    this.loadFavorites();
  },

  changeFavPoster(index, fav) {
    var API = Logit.Config.getApiKey();
    if (!API) {
      alert('TMDB API key not set');
      return;
    }
    var posterPath = fav.poster ? fav.poster.replace(/.*\/t\/p\/\w+/, '') : '';
    var movie = { tmdb_id: fav.id, sp: posterPath };
    var self = this;
    Logit.PosterPicker.open(movie, API, async function (newPoster) {
      var favs = self._favorites || [];
      if (favs[index]) {
        favs[index].poster = Logit.Utils.img(newPoster, 'w342');
        self._favorites = favs;
        await self.syncFavoritesToCloud(favs);
        self.loadFavorites();
      }
    });
  },

  async syncFavoritesToCloud(favorites) {
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth.getUserId();
    if (!client || !userId) return;
    try {
      await client.from('settings').upsert(
        {
          user_id: userId,
          favorites: favorites,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'user_id' }
      );
      if (Logit.Storage && typeof Logit.Storage.scheduleAutoBackup === 'function') {
        Logit.Storage.scheduleAutoBackup();
      }
    } catch (e) {
      console.error('Failed to sync favorites:', e);
    }
  },

  // ========= AVATAR =========
  async loadAvatarFromCloud() {
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth.getUserId();
    if (!client || !userId) return;
    try {
      var { data, error } = await client
        .from('settings')
        .select('avatar')
        .eq('user_id', userId)
        .single();
      if (error) {
        console.warn('Avatar load error:', error.message);
        return;
      }
      if (data && data.avatar) {
        this._setAvatar(data.avatar);
      }
    } catch (e) {
      console.warn('Avatar load failed:', e);
    }
  },

  async syncAvatarToCloud(avatarData) {
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth.getUserId();
    if (!client || !userId) {
      console.warn('Avatar sync: no client or userId');
      return;
    }
    try {
      var { error } = await client.from('settings').upsert(
        {
          user_id: userId,
          avatar: avatarData,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'user_id' }
      );
      if (error) {
        console.warn('Avatar sync error:', error.message);
      } else if (Logit.Storage && typeof Logit.Storage.scheduleAutoBackup === 'function') {
        Logit.Storage.scheduleAutoBackup();
      }
    } catch (e) {
      console.warn('Avatar sync failed:', e);
    }
  },

  async clearAvatarFromCloud() {
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth.getUserId();
    if (!client || !userId) return;
    try {
      await client.from('settings').upsert(
        {
          user_id: userId,
          avatar: null,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'user_id' }
      );
      if (Logit.Storage && typeof Logit.Storage.scheduleAutoBackup === 'function') {
        Logit.Storage.scheduleAutoBackup();
      }
    } catch (e) {}
  },

  // ========= LISTENERS =========
  setupListeners() {
    var $ = function (id) {
      return document.getElementById(id);
    };
    var self = this;

    if ($('backBtn'))
      $('backBtn').addEventListener('click', function () {
        window.history.back();
      });

    if ($('editAvatarBtn'))
      $('editAvatarBtn').addEventListener('click', function () {
        self.openDirectorModal();
      });

    if ($('clearAvatarBtn'))
      $('clearAvatarBtn').addEventListener('click', function () {
        if (!confirm('Remove avatar?')) return;
        self.clearAvatarFromCloud();
        var user = self._user;
        var username =
          (user && user.user_metadata && user.user_metadata.username) || 'User';
        var avatarEl = $('profileAvatar');
        if (avatarEl) {
          avatarEl.textContent = '';
          avatarEl.textContent = username[0].toUpperCase();
        }
      });

    if ($('avatarInput'))
      $('avatarInput').addEventListener('change', function (e) {
        var file = e.target.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
          var img = new Image();
          img.onload = function () {
            var canvas = document.createElement('canvas');
            var size = 200;
            canvas.width = size;
            canvas.height = size;
            var ctx = canvas.getContext('2d');
            var scale = Math.max(size / img.width, size / img.height);
            var x = (size - img.width * scale) / 2;
            var y = (size - img.height * scale) / 2;
            ctx.drawImage(img, x, y, img.width * scale, img.height * scale);
            var compressed = canvas.toDataURL('image/jpeg', 0.7);
            self._setAvatar(compressed);
            self.syncAvatarToCloud(compressed);
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });

    if ($('editUsernameBtn'))
      $('editUsernameBtn').addEventListener('click', async function () {
        var currentRaw = ($('profileName') || {}).textContent || '';
        var currentNorm = Logit.Auth && Logit.Auth.normalizeUsername
          ? Logit.Auth.normalizeUsername(currentRaw)
          : currentRaw.trim().toLowerCase();
        var inputName = prompt('Enter new username:', currentNorm);
        if (inputName === null) return;

        var check = Logit.Auth && Logit.Auth.validateUsername
          ? Logit.Auth.validateUsername(inputName)
          : { valid: inputName.trim().length >= 2 && inputName.trim().length <= 60, normalized: inputName.trim().toLowerCase(), error: 'Invalid username' };

        if (!check.valid) {
          alert(check.error);
          return;
        }

        var newName = check.normalized;
        if (newName === currentNorm) return;

        var client = Logit.Supabase.getClient();
        if (client && self._user) {
          // 1. Pre-check availability via SECURITY DEFINER RPC
          try {
            var { data: isAvailable, error: rpcErr } = await client.rpc('check_username_available', {
              check_username: newName
            });
            if (!rpcErr && isAvailable === false) {
              alert('Username "' + newName + '" is already taken.');
              return;
            }
          } catch (_) {}

          // 2. Commit to users table FIRST so DB unique index is authoritative on concurrent claims
          var { error: dbErr } = await client
            .from('users')
            .upsert(
              { id: self._user.id, email: self._user.email, username: newName },
              { onConflict: 'id' }
            );
          if (dbErr) {
            if (Logit.Auth && Logit.Auth.isUniqueUsernameViolation && Logit.Auth.isUniqueUsernameViolation(dbErr)) {
              alert('Username "' + newName + '" is already taken.');
            } else {
              alert('Failed to update username: ' + dbErr.message);
            }
            return;
          }

          // 3. Sync auth user_metadata after DB claim succeeds
          var { error: authErr } = await client.auth.updateUser({
            data: { username: newName }
          });
          if (authErr) {
            alert('Username saved, but profile metadata sync failed: ' + authErr.message);
          } else if (self._user.user_metadata) {
            self._user.user_metadata.username = newName;
          }
        }
        if ($('profileName')) $('profileName').textContent = newName;
        var avatarEl = $('profileAvatar');
        if (avatarEl && !avatarEl.querySelector('img')) {
          avatarEl.textContent = newName[0].toUpperCase();
        }
      });

    // Local + Supabase Cloud Backup Management
    function updateBackupStatusUI(statusSnapshot) {
      var badge = $('backupStatusBadge');
      var statusText = $('backupStatusText');
      var subtitleEl = $('backupStatusSubtitle');
      var syncBtn = $('syncBackupBtn');

      if (!badge || !subtitleEl) return;

      var status = statusSnapshot || (Logit.Backup && typeof Logit.Backup.getStatus === 'function' ? Logit.Backup.getStatus() : null);
      var state = status ? status.state : 'local';

      if (state === 'syncing') {
        badge.className = 'driveStatusBadge syncing';
        if (statusText) statusText.textContent = 'Syncing...';
        subtitleEl.textContent = 'Updating local & Supabase backup...';
        if (syncBtn) syncBtn.disabled = true;
        return;
      }

      if (syncBtn) syncBtn.disabled = false;

      if (state === 'failed') {
        badge.className = 'driveStatusBadge failed';
        if (statusText) statusText.textContent = 'Failed';
        subtitleEl.textContent = (status && status.lastError) || 'Sync failed — retry below';
        self.showLastBackup();
        return;
      }

      if (state === 'connected') {
        badge.className = 'driveStatusBadge connected';
        if (statusText) statusText.textContent = 'Synced';
        var countLabel = status && status.moviesCount ? ' (' + status.moviesCount + ' movies)' : '';
        subtitleEl.textContent = (self._user && self._user.email ? self._user.email : 'Supabase Cloud') + countLabel;
        self.showLastBackup();
      } else {
        badge.className = 'driveStatusBadge disconnected';
        if (statusText) statusText.textContent = 'Local Only';
        subtitleEl.textContent = 'Saved on device';
      }
    }

    if (Logit.Backup && typeof Logit.Backup.onStatusChange === 'function') {
      Logit.Backup.onStatusChange(function (st) {
        updateBackupStatusUI(st);
      });
    } else {
      updateBackupStatusUI();
    }

    async function runCloudBackup(triggerBtn) {
      if (!Logit.Backup) return;
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        var result = await Logit.Backup.backupToCloud({ auto: false });
        if (result.success) self.updateLastBackup();
        alert(result.message);
      } catch (e) {
        alert('Backup failed: ' + e.message);
      }
      if (triggerBtn) triggerBtn.disabled = false;
      updateBackupStatusUI();
    }

    if ($('syncBackupBtn'))
      $('syncBackupBtn').addEventListener('click', function () {
        runCloudBackup($('syncBackupBtn'));
      });

    if ($('cloudBackupBtn'))
      $('cloudBackupBtn').addEventListener('click', function () {
        runCloudBackup($('cloudBackupBtn'));
      });

    if ($('cloudRestoreBtn'))
      $('cloudRestoreBtn').addEventListener('click', async function () {
        if (!Logit.Backup) return;
        if (!confirm('Restore movies & settings from your Supabase backup snapshot?')) return;
        var btn = $('cloudRestoreBtn');
        btn.disabled = true;
        try {
          var result = await Logit.Backup.restoreFromCloud();
          alert(result.message);
          if (result.success) location.reload();
        } catch (e) {
          alert('Restore failed: ' + e.message);
        }
        btn.disabled = false;
      });

    if ($('localBackupBtn'))
      $('localBackupBtn').addEventListener('click', async function () {
        if (!Logit.Backup) return;
        var btn = $('localBackupBtn');
        btn.disabled = true;
        try {
          var result = await Logit.Backup.backupToFile();
          if (result.success) self.updateLastBackup();
          alert(result.message);
        } catch (e) {
          alert('Local backup failed: ' + e.message);
        }
        btn.disabled = false;
      });

    if ($('localRestoreBtn') && $('localBackupFileInput')) {
      $('localRestoreBtn').addEventListener('click', function () {
        $('localBackupFileInput').value = '';
        $('localBackupFileInput').click();
      });

      $('localBackupFileInput').addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file || !Logit.Backup) return;
        if (!confirm('Restore movies & settings from "' + file.name + '"?')) return;
        var reader = new FileReader();
        reader.onload = async function (ev) {
          var res = await Logit.Backup.restoreFromPayload(ev.target.result);
          alert(res.message);
          if (res.success) location.reload();
        };
        reader.readAsText(file);
      });
    }

    // Import / Export
    if ($('exportBtn'))
      $('exportBtn').addEventListener('click', function () {
        Logit.Utils.openModal($('exportModal'));
      });
    if ($('exportJsonBtn'))
      $('exportJsonBtn').addEventListener('click', async function () {
        var result = await Logit.Storage.loadMovies();
        Logit.Export.doExport(result.movies, 'json', function () {
          Logit.Utils.closeModal($('exportModal'));
        });
      });
    if ($('exportTxtBtn'))
      $('exportTxtBtn').addEventListener('click', async function () {
        var result = await Logit.Storage.loadMovies();
        Logit.Export.doExport(result.movies, 'txt', function () {
          Logit.Utils.closeModal($('exportModal'));
        });
      });
    if ($('exportCancelBtn'))
      $('exportCancelBtn').addEventListener('click', function () {
        Logit.Utils.closeModal($('exportModal'));
      });

    if ($('importBtn'))
      $('importBtn').addEventListener('click', function () {
        Logit.Utils.openModal($('importModal'));
        var t = $('importText');
        if (t) t.value = '';
        var s = $('importStatus');
        if (s) s.textContent = '';
        if (t) t.focus();
      });
    if ($('importModalClose'))
      $('importModalClose').addEventListener('click', function () {
        Logit.Utils.closeModal($('importModal'));
      });
    if ($('fileInput'))
      $('fileInput').addEventListener('change', function (e) {
        var file = e.target.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
          var t = $('importText');
          var s = $('importStatus');
          if (t) t.value = ev.target.result;
          if (s) s.textContent = 'File loaded: ' + file.name;
        };
        reader.readAsText(file);
      });

    if ($('importStartBtn'))
      $('importStartBtn').onclick = async function () {
        var text = ($('importText') || {}).value;
        if (!text || !text.trim()) return;
        var API = Logit.Config.getApiKey();
        var loadRes = await Logit.Storage.loadMovies();
        var movies = (loadRes && Array.isArray(loadRes.movies)) ? loadRes.movies : [];
        var statusEl = $('importStatus');
        var btn = $('importStartBtn');

        if (text.trim().charAt(0) === '[' || text.trim().charAt(0) === '{') {
          try {
            var parsed = JSON.parse(text);
            var arr = Array.isArray(parsed) ? parsed : parsed.movies || [];
            if (Logit.Import.isSlimExport(arr)) {
              if (!API) {
                if (statusEl) statusEl.textContent = 'TMDB API key required.';
                return;
              }
              btn.disabled = true;
              var existingTmdbIds = new Set(
                movies.map(function (m) {
                  return m.tmdb_id || '';
                })
              );
              var imported = 0,
                failed = 0;
              for (var i = 0; i < arr.length; i++) {
                var entry = arr[i];
                if ((!entry.t && !entry.id) || !entry.tmdb_id) {
                  failed++;
                  continue;
                }
                if (existingTmdbIds.has(entry.tmdb_id)) continue;
                if (statusEl)
                  statusEl.textContent =
                    'Fetching ' + (i + 1) + '/' + arr.length;
                try {
                  var detail = await Logit.Search.tmdb(
                    'https://api.tmdb.org/3/movie/' +
                      entry.tmdb_id +
                      '?api_key=' +
                      API +
                      '&append_to_response=credits,images'
                  );
                  if (!detail) {
                    failed++;
                    continue;
                  }
                  var slimRating =
                    entry.r !== undefined && entry.r !== null && entry.r !== '' && Number(entry.r) > 0
                      ? entry.r
                      : null;
                  var newMovie = Logit.MovieFactory.fromTMDB(
                    detail,
                    slimRating,
                    entry.w || '1st Watch',
                    entry.d || Logit.Import.normalizeDate(null)
                  );
                  await Logit.Storage.saveMovie(newMovie, 'create');
                  movies.unshift(newMovie);
                  imported++;
                } catch (err) {
                  failed++;
                }
              }
              if (statusEl)
                statusEl.textContent =
                  imported +
                  ' imported' +
                  (failed > 0 ? ', ' + failed + ' failed' : '');
              btn.disabled = false;
              setTimeout(function () {
                Logit.Utils.closeModal($('importModal'));
                self.updateStorageInfo();
              }, 1000);
              return;
            }
            var count = 0;
            var existingIds = new Set(
              movies.map(function (m) {
                return m.id;
              })
            );
            var existingTmdbIds2 = new Set(
              movies.map(function (m) {
                return m.tmdb_id || '';
              })
            );
            for (var j = 0; j < arr.length; j++) {
              var m = arr[j];
              if (!m.t && !m.id) continue;
              if (existingIds.has(m.id)) continue;
              if (m.tmdb_id && existingTmdbIds2.has(m.tmdb_id)) continue;
              await Logit.Storage.saveMovie(m, 'create');
              movies.unshift(m);
              count++;
            }
            if (statusEl) statusEl.textContent = count + ' imported from JSON';
            setTimeout(function () {
              Logit.Utils.closeModal($('importModal'));
              self.updateStorageInfo();
            }, 1000);
            return;
          } catch (err) {
            if (statusEl) statusEl.textContent = 'Invalid JSON';
            return;
          }
        }

        if (!API) {
          if (statusEl) statusEl.textContent = 'TMDB API key required.';
          return;
        }
        var lines = text.split('\n').filter(function (l) {
          return l.trim();
        });
        if (lines.length === 0) {
          if (statusEl) statusEl.textContent = 'No valid lines found';
          return;
        }
        btn.disabled = true;
        var imported2 = 0,
          failed2 = 0,
          skipped = 0;
        var existingTmdbIds3 = new Set(
          movies
            .filter(function (m) {
              return m.tmdb_id;
            })
            .map(function (m) {
              return String(m.tmdb_id);
            })
        );
        for (var k = 0; k < lines.length; k++) {
          var entry2 = Logit.Import.parseLine(lines[k]);
          if (!entry2) {
            failed2++;
            continue;
          }
          if (statusEl)
            statusEl.textContent = 'Importing ' + (k + 1) + '/' + lines.length;
          try {
            var tmdbId = entry2.tmdbId || '';
            if (!tmdbId && entry2.imdbId) {
              var fd = await Logit.Search.tmdb(
                'https://api.tmdb.org/3/find/' +
                  entry2.imdbId +
                  '?api_key=' +
                  API +
                  '&external_source=imdb_id'
              );
              if (fd && fd.movie_results && fd.movie_results.length > 0)
                tmdbId = String(fd.movie_results[0].id);
            }
            if (!tmdbId && entry2.title) {
              var sUrl =
                'https://api.tmdb.org/3/search/movie?api_key=' +
                API +
                '&query=' +
                encodeURIComponent(entry2.title);
              if (entry2.year) sUrl += '&year=' + entry2.year;
              var sd = await Logit.Search.tmdb(sUrl);
              if (sd && sd.results && sd.results.length > 0)
                tmdbId = String(sd.results[0].id);
            }
            if (!tmdbId) {
              failed2++;
              continue;
            }
            if (existingTmdbIds3.has(tmdbId)) {
              skipped++;
              continue;
            }
            var detail2 = await Logit.Search.tmdb(
              'https://api.tmdb.org/3/movie/' +
                tmdbId +
                '?api_key=' +
                API +
                '&append_to_response=credits,images'
            );
            if (!detail2) {
              failed2++;
              continue;
            }
            var watch = entry2.rewatch
              ? 'Rewatch'
              : Logit.Movies.watchType(movies, detail2.title || '');
            var newMovie2 = Logit.MovieFactory.fromTMDB(
              detail2,
              entry2.rating !== undefined && entry2.rating !== null && entry2.rating !== '' && Number(entry2.rating) > 0
                ? entry2.rating
                : null,
              watch,
              Logit.Import.normalizeDate(entry2.date)
            );
            await Logit.Storage.saveMovie(newMovie2, 'create');
            movies.unshift(newMovie2);
            existingTmdbIds3.add(tmdbId);
            imported2++;
          } catch (err2) {
            failed2++;
          }
        }
        if (statusEl)
          statusEl.textContent =
            imported2 +
            ' imported' +
            (skipped > 0 ? ', ' + skipped + ' skipped' : '') +
            (failed2 > 0 ? ', ' + failed2 + ' failed' : '');
        btn.disabled = false;
        setTimeout(function () {
          Logit.Utils.closeModal($('importModal'));
          self.updateStorageInfo();
        }, 1000);
      };

    // Account

    if ($('changePasswordBtn'))
      $('changePasswordBtn').addEventListener('click', function () {
        Logit.Utils.openModal($('changePasswordModal'));
        $('changeCurrentPassword').value = '';
        $('changeNewPassword').value = '';
        $('changeConfirmPassword').value = '';
        $('changeCurrentPassword').type = 'password';
        $('changeNewPassword').type = 'password';
        $('changeConfirmPassword').type = 'password';
        $('toggleCurrentPasswordBtn').innerHTML = Logit.EYE_CLOSED_SVG;
        $('toggleNewPasswordBtn').innerHTML = Logit.EYE_CLOSED_SVG;
        $('toggleConfirmPasswordBtn').innerHTML = Logit.EYE_CLOSED_SVG;
        $('changePasswordStatus').textContent = '';
        $('changeCurrentPassword').focus();
      });

    function setupPasswordToggle(inputId, toggleId) {
      var input = $(inputId);
      var toggle = $(toggleId);
      if (!input || !toggle) return;
      toggle.addEventListener('click', function () {
        if (input.type === 'password') {
          input.type = 'text';
          toggle.innerHTML = Logit.EYE_OPEN_SVG;
        } else {
          input.type = 'password';
          toggle.innerHTML = Logit.EYE_CLOSED_SVG;
        }
      });
    }
    setupPasswordToggle('changeCurrentPassword', 'toggleCurrentPasswordBtn');
    setupPasswordToggle('changeNewPassword', 'toggleNewPasswordBtn');
    setupPasswordToggle('changeConfirmPassword', 'toggleConfirmPasswordBtn');

    if ($('changePasswordModalClose'))
      $('changePasswordModalClose').addEventListener('click', function () {
        Logit.Utils.closeModal($('changePasswordModal'));
      });

    if ($('modalChangePasswordStartBtn'))
      $('modalChangePasswordStartBtn').addEventListener(
        'click',
        async function () {
          var statusEl = $('changePasswordStatus');
          var currentPass = $('changeCurrentPassword').value;
          var newPass = $('changeNewPassword').value;
          var confirmPass = $('changeConfirmPassword').value;

          if (!currentPass) {
            statusEl.textContent = 'Please enter your current password.';
            return;
          }
          if (!newPass || newPass.length < 6) {
            statusEl.textContent = 'New password must be 6+ characters.';
            return;
          }
          if (newPass !== confirmPass) {
            statusEl.textContent = 'Passwords do not match.';
            return;
          }

          statusEl.textContent = 'Updating...';
          statusEl.style.color = 'var(--text)';

          var client = Logit.Supabase.getClient();
          if (!client) {
            statusEl.textContent = 'Database client not connected.';
            statusEl.style.color = 'var(--red)';
            return;
          }

          var user = await client.auth.getUser();
          var email = user.data && user.data.user && user.data.user.email;
          if (!email) {
            statusEl.textContent = 'No email found. Are you logged in?';
            statusEl.style.color = 'var(--red)';
            return;
          }

          var { error: loginError } = await client.auth.signInWithPassword({
            email: email,
            password: currentPass
          });
          if (loginError) {
            statusEl.textContent = 'Current password is incorrect.';
            statusEl.style.color = 'var(--red)';
            return;
          }

          var { error } = await client.auth.updateUser({ password: newPass });
          if (error) {
            statusEl.textContent = error.message;
            statusEl.style.color = 'var(--red)';
            return;
          }

          statusEl.textContent = 'Password updated successfully!';
          statusEl.style.color = 'var(--green)';
          setTimeout(function () {
            Logit.Utils.closeModal($('changePasswordModal'));
          }, 1500);
        }
      );

    if ($('modalForgotPasswordBtn'))
      $('modalForgotPasswordBtn').addEventListener('click', async function () {
        var statusEl = $('changePasswordStatus');
        statusEl.textContent = 'Sending password reset email...';
        statusEl.style.color = 'var(--text)';

        var client = Logit.Supabase.getClient();
        if (!client) {
          statusEl.textContent = 'Database client not connected.';
          statusEl.style.color = 'var(--red)';
          return;
        }

        var user = await client.auth.getUser();
        var email = user.data && user.data.user && user.data.user.email;
        if (!email) {
          statusEl.textContent = 'No email found. Are you logged in?';
          statusEl.style.color = 'var(--red)';
          return;
        }

        var redirectUrl =
          window.location.origin +
          window.location.pathname.substring(
            0,
            window.location.pathname.lastIndexOf('/')
          ) +
          '/reset.html';
        var { error } = await client.auth.resetPasswordForEmail(email, {
          redirectTo: redirectUrl
        });
        if (error) {
          statusEl.textContent = error.message;
          statusEl.style.color = 'var(--red)';
        } else {
          statusEl.textContent = 'Reset link sent! Please check your inbox.';
          statusEl.style.color = 'var(--green)';
        }
      });

    
    // Setup TMDB & Proxy settings
    var tmdbKeyInput = $('profileTmdbKey');
    var proxyModeSelect = $('profileProxyMode');
    var customProxyRow = $('customProxyRow');
    var customProxyInput = $('profileCustomProxy');
    var saveProxyBtn = $('saveProxySettingsBtn');

    if (tmdbKeyInput) tmdbKeyInput.value = Logit.Config.getApiKey() || '';
    if (proxyModeSelect) {
      proxyModeSelect.value = Logit.Config.getProxyMode();
      var updateCustomRow = function () {
        if (customProxyRow) {
          customProxyRow.style.display =
            proxyModeSelect.value === 'custom' ? 'flex' : 'none';
        }
      };
      proxyModeSelect.addEventListener('change', updateCustomRow);
      updateCustomRow();
    }
    if (customProxyInput)
      customProxyInput.value = Logit.Config.getCustomProxy() || '';

    if (saveProxyBtn) {
      saveProxyBtn.addEventListener('click', function () {
        if (tmdbKeyInput) Logit.Config.setApiKey(tmdbKeyInput.value);
        if (proxyModeSelect) Logit.Config.setProxyMode(proxyModeSelect.value);
        if (customProxyInput) Logit.Config.setCustomProxy(customProxyInput.value);
        alert('TMDB & Proxy settings saved!');
      });
    }

    if ($('signOutBtn'))
      $('signOutBtn').addEventListener('click', function () {
        if (confirm('Sign out?')) Logit.Auth.signOut();
      });

    if ($('deleteAccountBtn'))
      $('deleteAccountBtn').addEventListener('click', function () {
        self.deleteAccount();
      });

    if ($('clearDataBtn'))
      $('clearDataBtn').addEventListener('click', async function () {
        if (!confirm('Clear all your movie data and pending queues?')) return;
        if (!confirm('This will permanently delete all your movies, pending captures, and local queues. Continue?')) return;
        var client = Logit.Supabase.getClient();
        var userId = Logit.Auth ? Logit.Auth.getUserId() : localStorage.getItem('logit_user_id');
        if (!client || !userId) {
          alert('Not authenticated.');
          return;
        }

        try {
          var btn = $('clearDataBtn');
          if (btn) btn.disabled = true;

          // 1. Delete all movies for this user
          var { error: movieErr } = await client.from('movies').delete().eq('user_id', userId);
          if (movieErr) throw new Error('Movies deletion failed: ' + movieErr.message);

          // 2. Delete all pending movies for this user
          var { error: pendingErr } = await client.from('pending_movies').delete().eq('user_id', userId);
          if (pendingErr) console.warn('Pending movies deletion warning:', pendingErr.message);

          // 3. Clear user offline queues
          if (Logit.Pending && typeof Logit.Pending.setOfflinePending === 'function') {
            Logit.Pending.setOfflinePending([], userId);
          }

          alert('All movie and pending data successfully cleared.');
          location.reload();
        } catch (e) {
          console.error('Clear data failed:', e);
          alert('Failed to clear data: ' + e.message);
        } finally {
          var btn2 = $('clearDataBtn');
          if (btn2) btn2.disabled = false;
        }
      });

    // Favorite movies
    if ($('favModalClose'))
      $('favModalClose').addEventListener('click', function () {
        self.closeFavModal();
      });
    if ($('favSearchInput'))
      $('favSearchInput').addEventListener(
        'input',
        Logit.Utils.debounce(function (e) {
          self.searchFavMovies(e.target.value);
        }, 300)
      );
    if ($('favConfirmBtn'))
      $('favConfirmBtn').addEventListener('click', function () {
        self.addFavorite();
      });
    if ($('favRemoveSelect'))
      $('favRemoveSelect').addEventListener('click', function () {
        self._selectedFav = null;
        var selected = $('favSelected');
        if (selected) selected.style.display = 'none';
        var confirmBtn = $('favConfirmBtn');
        if (confirmBtn) confirmBtn.disabled = true;
      });

    // Director avatar
    if ($('directorModalClose'))
      $('directorModalClose').addEventListener('click', function () {
        self.closeDirectorModal();
      });
    if ($('directorSearchInput'))
      $('directorSearchInput').addEventListener(
        'input',
        Logit.Utils.debounce(function (e) {
          self.searchDirectors(e.target.value);
        }, 300)
      );
    var directorResults = $('directorResults');
    if (directorResults) {
      directorResults.addEventListener('click', function (e) {
        var item = e.target.closest('.directorItem');
        if (item) {
          var url = item.getAttribute('data-url');
          if (url) self.setDirectorAvatar(url);
        }
      });
    }
  },

  openDirectorModal() {
    var modal = document.getElementById('directorModal');
    if (modal) {
      modal.classList.add('active');
      var input = document.getElementById('directorSearchInput');
      if (input) {
        input.value = '';
        input.focus();
      }
      var results = document.getElementById('directorResults');
      if (results) results.innerHTML = '';
    }
  },

  closeDirectorModal() {
    var modal = document.getElementById('directorModal');
    if (modal) modal.classList.remove('active');
  },

  async searchDirectors(query) {
    if (this._dirSearchController) this._dirSearchController.abort();
    this._dirSearchController = new AbortController();

    var API = Logit.Config.getApiKey();
    var results = document.getElementById('directorResults');
    if (!results || !API || !query || query.length < 2) {
      if (results) results.innerHTML = '';
      return;
    }

    try {
      var data = await Logit.Search.tmdb(
        'https://api.tmdb.org/3/search/person?api_key=' +
          API +
          '&query=' +
          encodeURIComponent(query)
      );
      if (!data || !data.results) return;
      var directors = data.results.filter(function (p) {
        return p.known_for_department === 'Directing' && p.profile_path;
      });
      var fragment = document.createDocumentFragment();
      for (var i = 0; i < Math.min(directors.length, 8); i++) {
        var p = directors[i];
        var imgUrl = Logit.Utils.img(p.profile_path, 'w185');
        var item = document.createElement('div');
        item.className = 'directorItem';
        item.setAttribute('data-url', imgUrl);
        item.innerHTML =
          '<img src="' +
          Logit.Utils.esc(imgUrl) +
          '" alt="' +
          Logit.Utils.esc(p.name) +
          '"><div class="directorItemInfo"><div class="directorItemName">' +
          Logit.Utils.esc(p.name) +
          '</div><div class="directorItemKnown">Director</div></div>';
        fragment.append(item);
      }
      results.textContent = '';
      if (directors.length === 0) {
        var noRes = document.createElement('div');
        noRes.style.cssText =
          'text-align:center;padding:20px;color:var(--muted);';
        noRes.textContent = 'No directors found';
        results.append(noRes);
      } else {
        results.append(fragment);
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.error('TMDB director search error:', e);
    }
  },

  async setDirectorAvatar(imgUrl) {
    this._setAvatar(imgUrl);
    await this.syncAvatarToCloud(imgUrl);
    this.closeDirectorModal();
  },

  async deleteAccount() {
    var client = Logit.Supabase.getClient();
    var userId = Logit.Auth ? Logit.Auth.getUserId() : localStorage.getItem('logit_user_id');
    if (!client || !userId || !this._user) {
      alert('You must be signed in to request account deletion.');
      return;
    }

    var password = prompt('To confirm account deletion, please enter your current password:');
    if (!password) {
      alert('Account deletion cancelled.');
      return;
    }

    // Verify password via reauthentication
    try {
      var { error: authErr } = await client.auth.signInWithPassword({
        email: this._user.email,
        password: password
      });
      if (authErr) {
        alert('Incorrect password. Account deletion aborted.');
        return;
      }
    } catch (reauthErr) {
      alert('Verification failed: ' + reauthErr.message);
      return;
    }

    var confirmation = prompt("WARNING: This will delete all your movies, pending items, settings, and profile data.\n\nType 'DELETE' to confirm:");
    if (confirmation !== 'DELETE') {
      alert('Confirmation text did not match. Account deletion cancelled.');
      return;
    }

    try {
      var session = await Logit.Supabase.getSession();
      var accessToken = session && session.access_token ? session.access_token : '';
      var supabaseUrl =
        localStorage.getItem('supabase_url') ||
        (Logit.Supabase && Logit.Supabase._defaults && Logit.Supabase._defaults.url) ||
        '';
      var anonKey =
        localStorage.getItem('supabase_anon_key') ||
        (Logit.Supabase && Logit.Supabase._defaults && Logit.Supabase._defaults.key) ||
        '';

      // 1. Delete user data across all application tables
      await client.from('movies').delete().eq('user_id', userId);
      await client.from('pending_movies').delete().eq('user_id', userId);
      await client.from('user_backups').delete().eq('user_id', userId);
      await client.from('settings').delete().eq('user_id', userId);
      await client.from('users').delete().eq('id', userId);

      // 2. Purge auth.users record so email & username can be re-registered if desired
      var authPurged = false;
      if (supabaseUrl && anonKey && accessToken) {
        try {
          var delRes = await fetch(
            supabaseUrl.replace(/\/+$/, '') + '/functions/v1/delete-user-account',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                apikey: anonKey,
                Authorization: 'Bearer ' + accessToken
              }
            }
          );
          if (delRes.ok) {
            authPurged = true;
          }
        } catch (_) {}
      }

      if (!authPurged) {
        try {
          var { error: rpcDelErr } = await client.rpc('delete_own_account');
          if (!rpcDelErr) authPurged = true;
        } catch (_) {}
      }

      // 3. Clear local backup state
      if (Logit.Backup && typeof Logit.Backup.clearSessionState === 'function') {
        Logit.Backup.clearSessionState();
      }

      // 4. Clear local storage
      localStorage.clear();
      sessionStorage.clear();

      // 5. Sign out auth session (may already be invalidated by auth.users purge)
      try {
        await client.auth.signOut();
      } catch (_) {}

      alert('Your account and all associated user data have been permanently deleted.');
      Logit.Utils.navTo('welcome.html');
    } catch (e) {
      console.error('Account deletion failed:', e);
      alert('Account deletion encountered an error: ' + e.message);
    }
  }
};
