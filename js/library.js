window.Logit = window.Logit || {};

Logit.LibraryPage = {
  async init() {
    var API = Logit.Config.getApiKey();
    var esc = Logit.Utils.esc;
    var img = Logit.Utils.img;
    var $ = Logit.Utils.byId;

    if (!API) {
      document.body.innerHTML =
        '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;padding:20px;background:#0d0d0d;color:#fff;font-family:Inter,sans-serif;text-align:center;">' +
        '<h2 style="font-family:Poppins,sans-serif;margin-bottom:10px;">Welcome to Log!t</h2>' +
        '<p style="color:#888;font-size:13px;margin-bottom:20px;">Enter your TMDB API key to get started.<br><a href="https://www.themoviedb.org/settings/api" target="_blank" style="color:#e94560;">Get one free at themoviedb.org</a></p>' +
        '<input id="keyInput" type="text" placeholder="TMDB API Key" style="width:100%;max-width:320px;height:46px;background:#1a1a1a;border:none;border-radius:12px;padding:0 14px;color:#fff;font-size:14px;outline:none;margin-bottom:10px;">' +
        '<button id="keySave" style="width:100%;max-width:320px;height:44px;border:none;border-radius:12px;background:#fff;color:#000;font-size:14px;font-weight:700;cursor:pointer;">Save Key</button>' +
        '</div>';
      $('keySave').onclick = function () {
        Logit.Config.setApiKey($('keyInput').value.trim());
        location.reload();
      };
      return;
    }

    var state = {
      movies: [],
      current: null,
      openMonths: new Set(),
      _addDebounce: false
    };

    var library = $('library');
    var modal = $('modal');
    var results = $('results');
    var metaModal = $('metaModal');
    var queryInput = $('query');
    var yearInput = $('year');
    var watchDate = $('watchDate');

    watchDate.valueAsDate = new Date();
    Logit.Overlays.setupListeners();

    function handleImgError(e) {
      Logit.Utils.handleImgError(e);
    }

    function getMissingFields(movie) {
      var missing = [];
      if (!movie.rt) missing.push('Runtime');
      if (!movie.dr) missing.push('Director');
      if (!movie.g) missing.push('Genres');
      if (!movie.lg) missing.push('Language');
      if (!movie.ct) missing.push('Country');
      return missing;
    }

    var BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    var posterObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            function (entries) {
              entries.forEach(function (entry) {
                if (!entry.isIntersecting) return;
                var imgEl = entry.target;
                var pendingSrc = imgEl.getAttribute('data-src');
                if (pendingSrc) {
                  imgEl.removeAttribute('data-src');
                  imgEl.src = pendingSrc;
                }
                posterObserver.unobserve(imgEl);
              });
            },
            { rootMargin: '320px 0px', threshold: 0.01 }
          )
        : null;

    function hydrateSectionImages(section) {
      var imgs = section.querySelectorAll('img[data-src]');
      imgs.forEach(function (imgEl, idx) {
        if (posterObserver && idx >= 18) {
          posterObserver.observe(imgEl);
        } else {
          var pendingSrc = imgEl.getAttribute('data-src');
          if (pendingSrc) {
            imgEl.removeAttribute('data-src');
            imgEl.src = pendingSrc;
          }
          if (posterObserver) posterObserver.unobserve(imgEl);
        }
      });
    }

    function buildMovieCard(movie, cachedMissing, eagerLoad) {
      var date = new Date(movie.d);
      var formatted = Logit.Utils.formatDateShort(date);
      var rewatchBadge = Logit.Utils.isRewatch(movie)
        ? ' <span class="rewatch">R</span>'
        : '';
      var missing = cachedMissing || getMissingFields(movie);
      var missingBadge =
        missing.length > 0 ? ' <span class="missingDot"></span>' : '';
      var card = document.createElement('div');
      card.className = 'movie' + (missing.length > 0 ? ' hasMissing' : '');
      card.dataset.id = movie.id;
      if (movie.sp) card.dataset.sp = movie.sp;
      if (missing.length > 0) {
        card.title = 'Missing: ' + missing.join(', ');
      }
      var targetUrl = movie.sp ? img(movie.sp, 'w342') : Logit.POSTER_FALLBACK;
      var imgAttrs = eagerLoad
        ? 'src="' + esc(targetUrl) + '"'
        : 'src="' + BLANK_IMG + '" data-src="' + esc(targetUrl) + '"';
      card.innerHTML =
        '<img ' +
        imgAttrs +
        ' loading="lazy" decoding="async" onload="Logit.Utils.handleImgLoad(this)" onerror="Logit.Utils.handleImgError(this)">' +
        '<div class="movieDate"><span class="day">' +
        formatted.day +
        '</span> ' +
        formatted.month +
        rewatchBadge +
        missingBadge +
        '</div>';
      return card;
    }

    async function renderMovies() {
      if (posterObserver) posterObserver.disconnect();
      library.textContent = '';

      if (state.loadError) {
        var errorDiv = document.createElement('div');
        errorDiv.className = 'empty';
        var errorIcon = document.createElement('div');
        errorIcon.className = 'emptyIcon';
        errorIcon.innerHTML =
          '<svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
        var errorTitle = document.createElement('div');
        errorTitle.className = 'emptyTitle';
        errorTitle.textContent = state.loadError;
        var retryBtn = document.createElement('button');
        retryBtn.className = 'retryBtn';
        retryBtn.textContent = 'Retry';
        retryBtn.onclick = function () {
          state.loadError = null;
          loadAndRender();
        };
        errorDiv.append(errorIcon, errorTitle, retryBtn);
        library.append(errorDiv);
        return;
      }

      if (state.movies.length === 0) {
        var emptyDiv = document.createElement('div');
        emptyDiv.className = 'empty';
        emptyDiv.innerHTML =
          '<div class="emptyIcon"><svg width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="3"/><path d="M8 2v20M16 2v20M2 8h20M2 16h20"/></svg></div>';
        var title = document.createElement('div');
        title.className = 'emptyTitle';
        title.textContent = 'No movies yet';
        var hint = document.createElement('div');
        hint.className = 'emptyHint';
        hint.textContent = 'Tap + to log your first film';
        emptyDiv.append(title, hint);
        library.append(emptyDiv);
        return;
      }

      var sorted = state.movies.slice().sort(function (a, b) {
        return new Date(b.d) - new Date(a.d);
      });

      var grouped = {};
      sorted.forEach(function (movie) {
        var date = new Date(movie.d);
        var year = date.getFullYear();
        var month = date.getMonth();
        var monthKey = year + '-' + month;
        if (!grouped[monthKey]) {
          grouped[monthKey] = {
            label: date.toLocaleString('default', { month: 'long' }),
            movies: []
          };
        }
        grouped[monthKey].movies.push(movie);
      });

      var keys = Object.keys(grouped).sort(function (a, b) {
        var partsA = a.split('-');
        var partsB = b.split('-');
        return (
          parseInt(partsB[0]) * 12 +
          parseInt(partsB[1]) -
          (parseInt(partsA[0]) * 12 + parseInt(partsA[1]))
        );
      });

      if (state.openMonths.size === 0 && keys.length > 0) {
        state.openMonths.add(keys[0]);
      }

      var fragment = document.createDocumentFragment();

      keys.forEach(function (key) {
        var group = grouped[key];
        var section = document.createElement('div');
        section.className =
          'monthSection' + (state.openMonths.has(key) ? ' active' : '');

        var movieMissingCache = new Map();
        var hasMissing = false;
        var missingFieldCounts = {};

        group.movies.forEach(function (m) {
          var missing = getMissingFields(m);
          movieMissingCache.set(m, missing);
          if (missing.length > 0) hasMissing = true;
          missing.forEach(function (f) {
            missingFieldCounts[f] = (missingFieldCounts[f] || 0) + 1;
          });
        });

        var head = document.createElement('div');
        head.className = 'monthHead';
        if (hasMissing) {
          var tooltipParts = [];
          for (var field in missingFieldCounts) {
            tooltipParts.push(field + ': ' + missingFieldCounts[field]);
          }
          head.title = 'Missing metadata — ' + tooltipParts.join(', ');
        }
        var left = document.createElement('div');
        left.className = 'monthLeft';
        var arrow = document.createElement('div');
        arrow.className = 'monthArrow';
        arrow.textContent = '\u203A';
        var h2 = document.createElement('h2');
        h2.textContent = group.label;
        if (hasMissing) {
          var dot = document.createElement('span');
          dot.className = 'monthMissingDot';
          h2.appendChild(dot);
        }
        left.append(arrow, h2);
        var count = document.createElement('span');
        count.className = 'count';
        count.textContent = group.movies.length;
        head.append(left, count);

        var moviesWrap = document.createElement('div');
        moviesWrap.className = 'monthMovies';
        var gridWrap = document.createElement('div');
        gridWrap.className = 'moviesGridWrap';
        var grid = document.createElement('div');
        grid.className = 'moviesGrid';

        var isSectionOpen = state.openMonths.has(key);
        group.movies.forEach(function (movie, idx) {
          grid.append(
            buildMovieCard(movie, movieMissingCache.get(movie), isSectionOpen && idx < 18)
          );
        });

        gridWrap.append(grid);
        moviesWrap.append(gridWrap);
        section.append(head, moviesWrap);

        if (isSectionOpen) {
          hydrateSectionImages(section);
        }

        grid.addEventListener('click', function (e) {
          var card = e.target.closest('.movie');
          if (!card) return;
          var movie = state.movies.find(function (m) {
            return m.id === card.dataset.id;
          });
          if (movie) {
            state.current = movie;
            Logit.Modals.openMeta(movie);
          }
        });

        // Poster background on desktop hover (lightweight w185, debounced)
        var posterBg = document.getElementById('posterBg');
        if (posterBg && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
          var hoverTimer = null;
          grid.addEventListener('mouseover', function (e) {
            var card = e.target.closest('.movie');
            if (!card || !card.dataset.sp) return;
            clearTimeout(hoverTimer);
            var sp = card.dataset.sp;
            hoverTimer = setTimeout(function () {
              posterBg.style.backgroundImage = 'url(' + img(sp, 'w185') + ')';
              posterBg.classList.add('active');
            }, 90);
          });
        }

        head.addEventListener('click', function () {
          var opened = section.classList.toggle('active');
          if (opened) {
            state.openMonths.add(key);
            hydrateSectionImages(section);
          } else {
            state.openMonths.delete(key);
          }
        });

        fragment.append(section);
      });

      library.append(fragment);
    }

    async function loadAndRender() {
      try {
        var result = await Logit.Storage.loadMovies();
        state.movies = result.movies;
        state.loadError = result.error;
      } catch (e) {
        console.error('Load failed:', e);
        state.loadError = 'Failed to load movies';
      }
      renderMovies();
      startPosterCycle();
    }
    loadAndRender();

    // ========= RANDOM POSTER BACKGROUND CYCLE =========
    var _posterCycleTimer = null;
    function startPosterCycle() {
      var posterBg = document.getElementById('posterBg');
      if (!posterBg || _posterCycleTimer) return;

      // Create movie name label
      var nameLabel = document.createElement('div');
      nameLabel.className = 'posterBgName';
      nameLabel.innerHTML =
        '<span class="posterBgTitle"></span><span class="posterBgMeta"></span>';
      posterBg.parentNode.insertBefore(nameLabel, posterBg.nextSibling);

      _posterCycleTimer = setInterval(function () {
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!state.movies || state.movies.length === 0) return;
        var withPoster = state.movies.filter(function (m) {
          return m.sp;
        });
        if (withPoster.length === 0) return;
        var random = withPoster[Math.floor(Math.random() * withPoster.length)];
        posterBg.style.backgroundImage =
          'url(' + Logit.Utils.img(random.sp, 'w185') + ')';
        posterBg.classList.add('active');
        nameLabel.querySelector('.posterBgTitle').textContent = random.t || '';
        var meta = [
          random.yr,
          random.dr,
          random.r ? random.r + '/5' : 'No Rating',
          random.d
        ]
          .filter(Boolean)
          .join(' · ');
        nameLabel.querySelector('.posterBgMeta').textContent = meta;
        nameLabel.classList.add('active');
      }, 20000);
    }

    // ========= SETTINGS PANEL =========
    var settingsBtn = $('settingsBtn');
    var settingsPanel = $('settingsPanel');
    settingsBtn.onclick = function (e) {
      e.stopPropagation();
      var isOpen = settingsPanel.classList.toggle('open');
      settingsBtn.classList.toggle('active', isOpen);
    };
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.header')) {
        settingsPanel.classList.remove('open');
        settingsBtn.classList.remove('active');
      }
    });

    // ========= GRID COLS =========
    var isPC = window.innerWidth >= 1024;
    var gridCount =
      parseInt(localStorage.getItem('logit_grid_count')) || (isPC ? 10 : 4);
    var gridSlider = $('gridSlider');
    var gridValue = $('gridValue');
    if (gridSlider) {
      gridSlider.min = isPC ? 10 : 4;
      gridSlider.max = isPC ? 20 : 10;
      gridSlider.value = gridCount;
    }

    function setGridValue(val) {
      gridCount = Math.round(Number(val));
      if (gridSlider) gridSlider.value = gridCount;
      if (gridValue) gridValue.textContent = gridCount;
      document.documentElement.style.setProperty('--grid', gridCount);
      localStorage.setItem('logit_grid_count', gridCount);
    }
    if (gridSlider)
      gridSlider.oninput = function () {
        setGridValue(this.value);
      };
    setGridValue(gridCount);

    // ========= DATE TOGGLE =========
    var showDates = localStorage.getItem('logit_show_dates') !== 'false';
    var dateToggle = $('dateToggle');
    function updateDateBtn() {
      document.body.classList.toggle('hide-dates', !showDates);
      if (dateToggle) dateToggle.classList.toggle('on', showDates);
    }
    function toggleDates() {
      showDates = !showDates;
      localStorage.setItem('logit_show_dates', showDates);
      updateDateBtn();
    }
    if (dateToggle) dateToggle.onclick = toggleDates;
    updateDateBtn();

    // ========= SEARCH =========
    var libSearchInput = $('libSearch');
    var pcLibSearchInput = $('pcLibSearch');
    var clearSearchBtn = $('clearSearch');
    var pcClearSearchBtn = $('pcClearSearch');

    function handleSearchInput(val) {
      if (libSearchInput) libSearchInput.value = val;
      if (pcLibSearchInput) pcLibSearchInput.value = val;
      if (clearSearchBtn)
        clearSearchBtn.classList.toggle('visible', val.length > 0);
      if (pcClearSearchBtn)
        pcClearSearchBtn.classList.toggle('visible', val.length > 0);
      filterLibrary();
    }
    var debouncedFilter = Logit.Utils.debounce(handleSearchInput, 150);
    function handleSearchClear() {
      if (libSearchInput) libSearchInput.value = '';
      if (pcLibSearchInput) pcLibSearchInput.value = '';
      if (clearSearchBtn) clearSearchBtn.classList.remove('visible');
      if (pcClearSearchBtn) pcClearSearchBtn.classList.remove('visible');
      renderMovies();
    }
    if (libSearchInput)
      libSearchInput.addEventListener('input', function () {
        debouncedFilter(this.value);
      });
    if (pcLibSearchInput)
      pcLibSearchInput.addEventListener('input', function () {
        debouncedFilter(this.value);
      });
    if (clearSearchBtn) clearSearchBtn.onclick = handleSearchClear;
    if (pcClearSearchBtn) pcClearSearchBtn.onclick = handleSearchClear;

    function filterLibrary() {
      var q = (
        pcLibSearchInput && pcLibSearchInput.offsetParent !== null
          ? pcLibSearchInput.value
          : libSearchInput.value
      )
        .trim()
        .toLowerCase();
      var matches = Logit.Search.filterLibrary(state.movies, q);
      if (matches === null) {
        renderMovies();
        return;
      }
      library.textContent = '';
      if (matches.length === 0) {
        var noRes = document.createElement('div');
        noRes.className = 'noResults';
        noRes.textContent = 'No movies found';
        library.append(noRes);
        return;
      }
      var grid = document.createElement('div');
      grid.className = 'searchResults';
      matches.forEach(function (movie) {
        grid.append(buildMovieCard(movie));
      });
      library.append(grid);
    }

    // ========= ADD MODAL TRIGGER =========
    $('navAdd').onclick = function () {
      Logit.Modals.openAdd(modal, queryInput);
    };
    var pcAddBtn = $('pcAddMovieBtn');
    if (pcAddBtn)
      pcAddBtn.onclick = function () {
        Logit.Modals.openAdd(modal, queryInput);
      };
    if (new URLSearchParams(window.location.search).get('add') === 'true') {
      Logit.Modals.openAdd(modal, queryInput);
      history.replaceState(null, '', window.location.pathname);
    }
    $('closeBtn').onclick = function () {
      Logit.Overlays.closeTop();
    };
    metaModal.onclick = function (e) {
      if (e.target === metaModal) Logit.Overlays.closeTop();
    };
    modal.onclick = function (e) {
      if (e.target === modal) Logit.Overlays.closeTop();
    };

    // ========= ADD SEARCH TMDB =========
    var clearQuery = $('clearQuery');
    var debouncedSearch = Logit.Utils.debounce(function () {
      searchMovies();
    }, 180);
    queryInput.addEventListener('input', function () {
      clearQuery.classList.toggle('visible', queryInput.value.length > 0);
      debouncedSearch();
    });
    clearQuery.onclick = function () {
      queryInput.value = '';
      clearQuery.classList.remove('visible');
      results.innerHTML = '';
      queryInput.focus();
    };

    async function searchMovies() {
      var q = queryInput.value.trim();
      if (q.length < 2) {
        results.innerHTML = '';
        return;
      }
      Logit.UI.showLoading(results);

      var imdbMatch = q.match(/(tt\d{7,})/i);
      if (imdbMatch) {
        var findData = await Logit.Search.tmdb(
          'https://api.tmdb.org/3/find/' +
            imdbMatch[1] +
            '?api_key=' +
            API +
            '&external_source=imdb_id'
        );
        if (
          findData &&
          findData.movie_results &&
          findData.movie_results.length > 0
        ) {
          Logit.Modals.openRating(findData.movie_results[0], API, addMovieToDB);
          results.innerHTML = '';
          return;
        } else {
          Logit.UI.showError(results, 'No movie found for that IMDB ID.', esc);
          return;
        }
      }

      var data;
      try {
        var url =
          'https://api.tmdb.org/3/search/movie?api_key=' +
          API +
          '&query=' +
          encodeURIComponent(q);
        if (yearInput.value) url += '&year=' + yearInput.value;
        data = await Logit.Search.tmdb(url);
        if (!data) {
          Logit.UI.showError(
            results,
            'Could not reach TMDB. Check your connection.',
            esc
          );
          return;
        }
      } catch (err) {
        console.error('TMDB search error:', err);
        Logit.UI.showError(
          results,
          'An error occurred while searching. Please try again.',
          esc
        );
        return;
      }

      var items = (data.results || [])
        .filter(function (m) {
          return m.poster_path;
        })
        .slice(0, 20);
      if (items.length === 0) {
        var errorMsg = document.createElement('div');
        errorMsg.className = 'errorMsg';
        errorMsg.style.gridColumn = '1/-1';
        errorMsg.style.color = '#777';
        errorMsg.textContent = 'No results found';
        results.append(errorMsg);
        return;
      }

      results.innerHTML = '';
      var fragment = document.createDocumentFragment();
      items.forEach(function (movie) {
        var card = document.createElement('div');
        card.className = 'result';
        var image = document.createElement('img');
        image.src = esc(img(movie.poster_path, 'w342'));
        image.loading = 'lazy';
        image.onerror = handleImgError;
        var info = document.createElement('div');
        info.className = 'resultInfo';
        var titleEl = document.createElement('div');
        titleEl.className = 'resultTitle';
        titleEl.textContent = movie.title || '';
        var yearEl = document.createElement('div');
        yearEl.className = 'resultYear';
        yearEl.textContent = movie.release_date
          ? movie.release_date.slice(0, 4)
          : '';
        info.append(titleEl, yearEl);
        card.append(image, info);
        card.onclick = function () {
          Logit.Modals.openRating(movie, API, addMovieToDB);
        };
        fragment.append(card);
      });
      results.append(fragment);
    }

    async function addMovieToDB(d, rating, isRewatch) {
      if (state._addDebounce) return;
      state._addDebounce = true;

      // Check for duplicates by tmdb_id
      var existing = state.movies.find(function (m) {
        return m.tmdb_id === String(d.id);
      });
      if (existing && !isRewatch) {
        alert('This movie is already in your library.');
        state._addDebounce = false;
        return;
      }

      var watch;
      if (isRewatch) {
        var prevCount = state.movies.filter(function (m) {
          return m.t === (d.title || '');
        }).length;
        watch = 'Rewatch \u00B7 ' + (prevCount + 1) + 'x';
      } else {
        watch = Logit.Movies.watchType(state.movies, d.title || '');
      }

      var movie = Logit.MovieFactory.fromTMDB(
        d,
        rating,
        watch,
        watchDate.value
      );
      try {
        await Logit.Storage.saveMovie(movie, 'create');
        state.movies.unshift(movie);
      } catch (e) {
        alert('Failed to save movie: ' + e.message);
        state._addDebounce = false;
        return;
      }

      renderMovies();
      var ratingSheet = document.querySelector('.ratingSheet');
      if (ratingSheet) ratingSheet.remove();
      Logit.Modals.closeAdd(modal, queryInput);
      Logit.Overlays.clear();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      state._addDebounce = false;
    }

    // ========= EDIT & META ACTIONS =========
    function buildRatingEdit(currentRating) {
      var container = $('eRating');
      container.innerHTML = '';
      Logit.RATINGS.forEach(function (v) {
        var btn = document.createElement('button');
        btn.textContent = v;
        if (currentRating && String(v) === String(currentRating)) {
          btn.classList.add('active');
        }
        btn.onclick = function () {
          var wasActive = btn.classList.contains('active');
          container.querySelectorAll('button').forEach(function (b) {
            b.classList.remove('active');
          });
          if (!wasActive) {
            btn.classList.add('active');
          }
        };
        container.append(btn);
      });
    }

    $('editBtn').onclick = function () {
      document.querySelector('.meta').classList.add('editing');
      buildRatingEdit(state.current.r);
    };

    $('saveBtn').onclick = async function () {
      var m = state.current;
      var activeRating = $('eRating').querySelector('button.active');
      m.r = activeRating ? activeRating.textContent : null;
      m.dr = $('eDirector').value;
      m.lg = $('eLang').value;
      m.ct = $('eCountry').value;
      var runtimeVal = parseInt($('eRuntime').value);
      if (!isNaN(runtimeVal) && runtimeVal >= 0) m.rt = runtimeVal;
      if ($('eWatch').checked) {
        var prevCount = state.movies.filter(function (x) {
          return x.t === m.t && x.id !== m.id;
        }).length;
        m.w = 'Rewatch \u00B7 ' + (prevCount + 1) + 'x';
      } else {
        m.w = '1st Watch';
      }
      m.d = $('eLogged').value;
      m.c = $('eCast').value;
      m.sc = $('eSupporting').value;
      m.pc = $('eProduction').value;

      try {
        await Logit.Storage.saveMovie(m, 'update');
      } catch (e) {
        alert('Failed to save: ' + e.message);
        return;
      }
      renderMovies();
      Logit.Modals.openMeta(m);
    };

    $('deleteBtn').onclick = async function () {
      if (!confirm('Delete "' + state.current.t + '" ?')) return;
      try {
        await Logit.Storage.deleteMovie(state.current.id);
        state.movies = state.movies.filter(function (m) {
          return m.id !== state.current.id;
        });
      } catch (e) {
        alert('Failed to delete: ' + e.message);
        return;
      }
      state.current = null;
      Logit.Overlays.closeTop();
      renderMovies();
    };

    $('changePoster').onclick = function () {
      Logit.PosterPicker.open(state.current, API, async function (newPoster) {
        state.current.sp = newPoster;
        try {
          await Logit.Storage.saveMovie(state.current, 'update');
        } catch (e) {
          alert('Failed to save poster: ' + e.message);
          return;
        }
        renderMovies();
        $('mPoster').src = esc(img(newPoster, 'w500'));
        var posterBgModal = $('posterBgModal');
        if (posterBgModal) {
          posterBgModal.style.backgroundImage = 'url(' + img(newPoster, 'w185') + ')';
        }
      });
    };

    // ========= SCROLL HUD NAV =========
    Logit.UI.setupAutoHideNav(document.querySelector('.bottomNav'));
    $('navLibrary').onclick = function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
    $('navStats').onclick = function () {
      Logit.Utils.navTo('stats.html');
    };
  }
};
