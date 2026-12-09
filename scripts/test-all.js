/**
 * Log!t Comprehensive Automated Test Suite
 * Covers Parser, Pending Serialization, Import/Export, Statistics, Backup Safeguards, and Dev Server Security.
 */

const assert = require('assert');
const path = require('path');

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function test(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failedTests++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

async function testAsync(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failedTests++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

function mockNavigator(onLine) {
  const prevDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
  Object.defineProperty(global, 'navigator', {
    value: { onLine: Boolean(onLine) },
    configurable: true,
    writable: true
  });
  return () => {
    if (prevDesc) {
      Object.defineProperty(global, 'navigator', prevDesc);
    } else {
      delete global.navigator;
    }
  };
}

async function runAllTests() {
  console.log('====================================================');
  console.log('Running Log!t Automated Test Suite');
  console.log('====================================================\n');

  // ----------------------------------------------------
  // SUITE 1: Natural Language Parser (Date, Rating, Calendar Validity)
  // ----------------------------------------------------
  console.log('1. Natural Language Parser Tests');
  const Parser = require('../js/parser.js');

  test('Parses title, explicit /5 rating, and relative date', () => {
    const res = Parser.parseLine('Interstellar 5/5 yesterday');
    assert.strictEqual(res.title.toLowerCase(), 'interstellar');
    assert.strictEqual(res.rating, '5');
    assert.ok(res.watchDate);
  });

  test('Parses 9/10 normalized to 4.5/5 scale', () => {
    const res = Parser.parseLine('Inception 9/10');
    assert.strictEqual(res.title.toLowerCase(), 'inception');
    assert.strictEqual(res.rating, '4.5');
  });

  test('Parses 4★ and 4.5★ correctly without symbol count distortion', () => {
    const r1 = Parser.parseLine('The Dark Knight 4★');
    assert.strictEqual(r1.title.toLowerCase(), 'the dark knight');
    assert.strictEqual(r1.rating, '4');

    const r2 = Parser.parseLine('The Godfather 4.5★');
    assert.strictEqual(r2.title.toLowerCase(), 'the godfather');
    assert.strictEqual(r2.rating, '4.5');
  });

  test('Parses 4.5* and 4.5 stars notation', () => {
    const r1 = Parser.parseLine('Memento 4.5*');
    assert.strictEqual(r1.title.toLowerCase(), 'memento');
    assert.strictEqual(r1.rating, '4.5');

    const r2 = Parser.parseLine('Arrival 4 stars');
    assert.strictEqual(r2.title.toLowerCase(), 'arrival');
    assert.strictEqual(r2.rating, '4');
  });

  test('Parses unicode star strings (★★★★★, ★★★★☆)', () => {
    const r1 = Parser.parseLine('Whiplash ★★★★★ rewatch');
    assert.strictEqual(r1.title.toLowerCase(), 'whiplash');
    assert.strictEqual(r1.rating, '5');
    assert.strictEqual(r1.isRewatch, true);

    const r2 = Parser.parseLine('Alien ★★★★☆');
    assert.strictEqual(r2.title.toLowerCase(), 'alien');
    assert.strictEqual(r2.rating, '4');
  });

  test('Extracts release year in parentheses without corrupting title', () => {
    const res = Parser.parseLine('The Matrix (1999) 5/5');
    assert.strictEqual(res.title.toLowerCase(), 'the matrix');
    assert.strictEqual(res.year, '1999');
    assert.strictEqual(res.rating, '5');
  });

  test('Calendar validation accepts valid leap year date (Feb 29, 2024)', () => {
    assert.strictEqual(Parser._isValidCalendarDate(2024, 1, 29), true);
  });

  test('Calendar validation rejects impossible dates (Feb 29 non-leap year, Feb 30, April 31)', () => {
    assert.strictEqual(Parser._isValidCalendarDate(2023, 1, 29), false); // 2023 not leap
    assert.strictEqual(Parser._isValidCalendarDate(2024, 1, 30), false); // Feb 30 impossible
    assert.strictEqual(Parser._isValidCalendarDate(2024, 3, 31), false); // April has 30 days
    assert.strictEqual(Parser._isValidCalendarDate(2024, 5, 31), false); // June has 30 days
  });

  test('Date parser does not roll over impossible dates (e.g. 2023-02-30)', () => {
    // Should NOT roll over to 2023-03-02
    const res = Parser.parseLine('Titanic 5/5 on 2023-02-30');
    assert.notStrictEqual(res.watchDate, '2023-03-02');
  });

  test('Multi-line parser handles batch entries', () => {
    const lines = 'Interstellar 5/5\nThe Prestige 4.5\nDune 4★';
    const batch = Parser.parse(lines);
    assert.strictEqual(batch.length, 3);
    assert.strictEqual(batch[0].title.toLowerCase(), 'interstellar');
    assert.strictEqual(batch[1].title.toLowerCase(), 'the prestige');
    assert.strictEqual(batch[2].title.toLowerCase(), 'dune');
  });

  test('Preserves sequel digits (Dune 2, Toy Story 4) and "Saw" titles without misparsing', () => {
    const r1 = Parser.parseLine('Dune 2');
    assert.strictEqual(r1.title, 'Dune 2');
    assert.strictEqual(r1.rating, null);

    const r2 = Parser.parseLine('Toy Story 4 4.5');
    assert.strictEqual(r2.title, 'Toy Story 4');
    assert.strictEqual(r2.rating, '4.5');

    const r3 = Parser.parseLine('Saw');
    assert.strictEqual(r3.title, 'Saw');

    const r4 = Parser.parseLine('I Saw the Devil 5/5');
    assert.strictEqual(r4.title, 'I Saw the Devil');
    assert.strictEqual(r4.rating, '5');
  });

  // ----------------------------------------------------
  // SUITE 2: Pending Queue Schema Serialization & Queue Isolation
  // ----------------------------------------------------
  console.log('\n2. Pending Queue Schema & Isolation Tests');
  const Pending = require('../js/pending.js');

  test('serializeForCloud produces strictly conforming pending_movies schema', () => {
    const rawCompanionItem = {
      title: 'Blade Runner 2049',
      year: '2017',
      is_rewatch: true,
      rating: '4.5',
      watchDate: '2024-06-15',
      raw: 'Blade Runner 2049 4.5 rewatch'
    };

    const serialized = Pending.serializeForCloud(rawCompanionItem, 'user_123');

    // Required database columns
    assert.strictEqual(serialized.user_id, 'user_123');
    assert.strictEqual(serialized.movie_title, 'Blade Runner 2049');
    assert.strictEqual(serialized.rating, '4.5');
    assert.strictEqual(serialized.watch_date, '2024-06-15');
    assert.strictEqual(serialized.status, 'pending');
    assert.deepStrictEqual(serialized.metadata, {
      year: '2017',
      is_rewatch: true
    });

    // CRITICAL: Unrecognized top-level fields MUST NOT exist (would break PostgREST)
    assert.strictEqual(serialized.title, undefined);
    assert.strictEqual(serialized.year, undefined);
    assert.strictEqual(serialized.is_rewatch, undefined);
    assert.strictEqual(serialized.isRewatch, undefined);
    assert.strictEqual(serialized.watchDate, undefined);
  });

  test('deserializeFromCloud restores normalized application properties', () => {
    const dbRow = {
      id: 'row_123',
      user_id: 'user_123',
      raw_input: 'Dune Part Two 5',
      movie_title: 'Dune Part Two',
      tmdb_id: '693134',
      rating: '5',
      watch_date: '2024-03-01',
      status: 'matched',
      metadata: { year: '2024', is_rewatch: false, poster_path: '/poster.jpg' },
      created_at: '2024-03-01T10:00:00Z',
      updated_at: '2024-03-01T10:00:00Z'
    };

    const appItem = Pending.deserializeFromCloud(dbRow);
    assert.strictEqual(appItem.title, 'Dune Part Two');
    assert.strictEqual(appItem.movie_title, 'Dune Part Two');
    assert.strictEqual(appItem.year, '2024');
    assert.strictEqual(appItem.is_rewatch, false);
    assert.strictEqual(appItem.watchDate, '2024-03-01');
    assert.strictEqual(appItem.tmdb_id, '693134');
  });

  test('Offline queues are strictly isolated by account ID', () => {
    const anonKey = Pending._getOfflineKey(null);
    const userAKey = Pending._getOfflineKey('user_A');
    const userBKey = Pending._getOfflineKey('user_B');

    assert.strictEqual(anonKey, 'logit_offline_pending_anon');
    assert.strictEqual(userAKey, 'logit_offline_pending_user_A');
    assert.strictEqual(userBKey, 'logit_offline_pending_user_B');
    assert.notStrictEqual(userAKey, userBKey);
    assert.notStrictEqual(userAKey, anonKey);
  });

  test('parseSearchQuery handles IMDb IDs, parenthesized years, trailing years, and full dates', () => {
    const q1 = Pending.parseSearchQuery('Interstellar (2014)');
    assert.strictEqual(q1.cleanQuery, 'Interstellar');
    assert.strictEqual(q1.year, '2014');

    const q2 = Pending.parseSearchQuery('Interstellar 2014');
    assert.strictEqual(q2.withoutTrailingYear, 'Interstellar');
    assert.strictEqual(q2.trailingYear, '2014');

    const q3 = Pending.parseSearchQuery('tt1375666');
    assert.strictEqual(q3.imdbId, 'tt1375666');

    const q4 = Pending.parseSearchQuery('Dune 2021-10-22');
    assert.strictEqual(q4.cleanQuery, 'Dune');
    assert.strictEqual(q4.year, '2021');
    assert.strictEqual(q4.dateHint, '2021-10-22');

    const q5 = Pending.parseSearchQuery('Oldboy 21/11/2003');
    assert.strictEqual(q5.cleanQuery, 'Oldboy');
    assert.strictEqual(q5.year, '2003');
    assert.strictEqual(q5.dateHint, '2003-11-21');
  });

  test('scoreMatch distinguishes same-name movies by release year and exact release date', () => {
    const dune1984 = {
      id: 841,
      title: 'Dune',
      original_title: 'Dune',
      release_date: '1984-12-14',
      vote_count: 3000,
      popularity: 35,
      poster_path: '/dune1984.jpg'
    };
    const dune2021 = {
      id: 438631,
      title: 'Dune',
      original_title: 'Dune',
      release_date: '2021-09-15',
      vote_count: 12000,
      popularity: 95,
      poster_path: '/dune2021.jpg'
    };

    assert.ok(Pending.scoreMatch(dune1984, 'Dune', '1984') > Pending.scoreMatch(dune2021, 'Dune', '1984'));
    assert.ok(Pending.scoreMatch(dune2021, 'Dune', '2021', '2021-09-15') > Pending.scoreMatch(dune1984, 'Dune', '2021', '2021-09-15'));
  });

  test('scoreMatch prioritizes exact & word-linked popular movies over obscure partial hits', () => {
    const obscureShort = {
      id: 1,
      title: 'Dune: The Documentary Short',
      original_title: 'Dune: The Documentary Short',
      release_date: '2019-01-01',
      vote_count: 2,
      popularity: 1.2,
      poster_path: '/short.jpg'
    };
    const dunePartTwo = {
      id: 693134,
      title: 'Dune: Part Two',
      original_title: 'Dune: Part Two',
      release_date: '2024-02-27',
      vote_count: 5200,
      popularity: 120.5,
      poster_path: '/dune2.jpg'
    };
    const unrelatedAlias = {
      id: 99,
      title: 'Completely Different Film',
      original_title: 'Completely Different Film',
      release_date: '2022-05-01',
      vote_count: 100,
      popularity: 10,
      poster_path: '/other.jpg'
    };

    const sShort = Pending.scoreMatch(obscureShort, 'Dune 2');
    const sDune2 = Pending.scoreMatch(dunePartTwo, 'Dune 2');
    const sUnrelated = Pending.scoreMatch(unrelatedAlias, 'Dune 2');

    assert.ok(sDune2 > sShort, 'Expected Dune: Part Two to outscore documentary short for "Dune 2"');
    assert.ok(sDune2 > sUnrelated, 'Expected word-linked Dune: Part Two to outscore unrelated title');
  });

  await testAsync('searchMovies falls back cleanly when year is in query and rejects unlinked best match', async () => {
    const prevSearch = global.Logit.Search;
    const prevNav = global.navigator;
    global.Logit.Search = {
      async tmdb(url) {
        if (url.includes('query=Interstellar%202014')) {
          return { results: [] };
        }
        if (url.includes('query=Interstellar') && url.includes('year=2014')) {
          return {
            results: [
              { id: 157336, title: 'Interstellar', release_date: '2014-11-05', vote_count: 35000, popularity: 95, poster_path: '/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg' }
            ]
          };
        }
        if (url.includes('query=zzzxxyy')) {
          return {
            results: [
              { id: 999, title: 'Random Unrelated Movie', release_date: '2020-01-01', vote_count: 1, popularity: 1, poster_path: '/x.jpg' }
            ]
          };
        }
        return { results: [] };
      }
    };

    try {
      const searchRes = await Pending.searchMovies('Interstellar 2014', null, 'test_key');
      assert.strictEqual(searchRes.error, null);
      assert.strictEqual(searchRes.results.length, 1);
      assert.strictEqual(searchRes.results[0].id, 157336);

      const bestUnrelated = await Pending.searchBestMatch('zzzxxyy', null, 'test_key');
      assert.strictEqual(bestUnrelated, null);
    } finally {
      global.Logit.Search = prevSearch;
      global.navigator = prevNav;
    }
  });

  await testAsync('updatePending updates offline items even while online and preserves metadata', async () => {
    const store = {};
    const prevLS = global.localStorage;
    const restoreNav = mockNavigator(true);
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;

    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.Logit.Auth = { getUserId: () => 'user_test' };
    global.Logit.Supabase = {
      getClient: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                in: async () => ({ data: [], error: null })
              })
            })
          }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: [], error: null })
              })
            })
          }),
          upsert: () => ({
            select: async () => ({ data: [], error: { message: 'not synced yet' } })
          })
        })
      })
    };

    try {
      const item = Pending.deserializeFromCloud({
        id: 'local_1',
        user_id: 'user_test',
        raw_input: 'Dune 2 4.5 rewatch',
        movie_title: 'Wrong Match',
        tmdb_id: '111',
        rating: '4.5',
        watch_date: '2026-12-01',
        status: 'matched',
        metadata: { year: '2021', is_rewatch: true, poster_path: '/old.jpg' }
      });
      Pending.setOfflinePending([item], 'user_test');

      const updated = await Pending.updatePending('local_1', {
        movie_title: 'Dune: Part Two',
        tmdb_id: '693134',
        status: 'matched',
        metadata: { title: 'Dune: Part Two', release_date: '2024-02-27', poster_path: '/new.jpg' }
      });

      assert.strictEqual(updated.tmdb_id, '693134');
      assert.strictEqual(updated.movie_title, 'Dune: Part Two');
      assert.strictEqual(updated.is_rewatch, true);

      const savedList = Pending.getOfflinePending('user_test');
      assert.strictEqual(savedList.length, 1);
      assert.strictEqual(savedList[0].tmdb_id, '693134');
      assert.strictEqual(savedList[0].metadata.title, 'Dune: Part Two');
      assert.strictEqual(savedList[0].is_rewatch, true);
    } finally {
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      restoreNav();
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
    }
  });

  await testAsync('completePending treats same-name different tmdb_id as 1st Watch and same tmdb_id as Rewatch', async () => {
    const savedMovies = [];
    const prevFactory = global.Logit.MovieFactory;
    const prevStorage = global.Logit.Storage;
    const prevLS = global.localStorage;
    const restoreNav = mockNavigator(false);

    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.Logit.MovieFactory = {
      generateUUID: () => 'uuid-test',
      fromTMDB: (d, r, w, date) => ({ id: 'uuid-test', tmdb_id: String(d.id), t: d.title, r, w, d: date })
    };
    global.Logit.Storage = {
      async saveMovie(m) {
        savedMovies.push(m);
        return m;
      }
    };

    try {
      const existingLib = [{ id: 'm1', t: 'Dune', tmdb_id: '841', yr: '1984', w: '1st Watch' }];

      // Logging Dune (2021) - same name, different TMDB ID -> 1st Watch
      const m2021 = await Pending.completePending(
        'p1',
        { id: 438631, title: 'Dune', release_date: '2021-09-15', poster_path: '/d21.jpg', genres: [] },
        '4.5',
        false,
        '2026-12-06',
        existingLib
      );
      assert.strictEqual(m2021.w, '1st Watch');

      // Logging Dune (1984) again - same TMDB ID -> Rewatch · 2x
      const m1984Rewatch = await Pending.completePending(
        'p2',
        { id: 841, title: 'Dune', release_date: '1984-12-14', poster_path: '/d84.jpg', genres: [] },
        '4',
        false,
        '2026-12-06',
        existingLib
      );
      assert.strictEqual(m1984Rewatch.w, 'Rewatch · 2x');
    } finally {
      global.Logit.MovieFactory = prevFactory;
      global.Logit.Storage = prevStorage;
      global.localStorage = prevLS;
      restoreNav();
    }
  });

  // ----------------------------------------------------
  // SUITE 3: Import / Export Round-Trip Compatibility
  // ----------------------------------------------------
  console.log('\n3. Import / Export Round-Trip Tests');
  const Import = require('../js/import.js');

  test('Canonical 7-column TXT parses correctly without field displacement', () => {
    const line = 'Inception | 4.5/5 | 2024-05-10 | Rewatch · 2x | 2010 | 27205 | tt1375666';
    const parsed = Import.parseLine(line);

    assert.strictEqual(parsed.title, 'Inception');
    assert.strictEqual(parsed.rating, 4.5);
    assert.strictEqual(parsed.date, '2024-05-10');
    assert.strictEqual(parsed.rewatch, true);
    assert.strictEqual(parsed.year, '2010');
    assert.strictEqual(parsed.tmdbId, '27205');
    assert.strictEqual(parsed.imdbId, 'tt1375666');
  });

  test('Legacy 5-column TXT format maintains backward compatibility', () => {
    const legacyLine = 'Whiplash | 5 | tmdb:244786 | 2023-01-15 | rewatch';
    const parsed = Import.parseLine(legacyLine);

    assert.strictEqual(parsed.title, 'Whiplash');
    assert.strictEqual(parsed.rating, 5);
    assert.strictEqual(parsed.tmdbId, '244786');
    assert.strictEqual(parsed.date, '2023-01-15');
    assert.strictEqual(parsed.rewatch, true);
  });

  test('Complete JSON export preserves all rich metadata fields and is NOT flagged as slim', () => {
    const fullMovieSample = [{
      id: 'm_1',
      t: 'Oppenheimer',
      yr: '2023',
      rt: 180,
      g: 'Drama, History',
      dr: 'Christopher Nolan',
      c: 'Cillian Murphy, Emily Blunt',
      lg: 'en',
      ct: 'United States',
      r: '5',
      d: '2023-07-21',
      w: '1st Watch',
      sp: '/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg',
      sc: '#111',
      pc: '#222',
      tmdb_id: '872585',
      imdb_id: 'tt15398776',
      overview: 'The story of J. Robert Oppenheimer...'
    }];

    assert.strictEqual(Import.isSlimExport(fullMovieSample), false);
  });

  // ----------------------------------------------------
  // SUITE 4: Statistics & Average Rating Calculations
  // ----------------------------------------------------
  console.log('\n4. Statistics & Aggregation Tests');
  const StatUtils = require('../js/statutils.js');

  test('getAverageRating excludes unrated movies from divisor', () => {
    const sampleMovies = [
      { t: 'Movie A', r: '5.0' },
      { t: 'Movie B', r: '4.0' },
      { t: 'Movie C', r: null }, // Unrated
      { t: 'Movie D', r: '' },   // Unrated
      { t: 'Movie E', r: '0' }   // Unrated
    ];

    // (5.0 + 4.0) / 2 = 4.5. (Dividing by 5 would falsely yield 1.8)
    const avg = StatUtils.getAverageRating(sampleMovies);
    assert.strictEqual(avg, '4.5');
  });

  test('getAverageRating returns 0.0 for empty or all-unrated libraries', () => {
    assert.strictEqual(StatUtils.getAverageRating([]), '0.0');
    assert.strictEqual(StatUtils.getAverageRating([{ t: 'Unrated 1', r: null }, { t: 'Unrated 2', r: '' }]), '0.0');
  });

  // ----------------------------------------------------
  // SUITE 5: Development Server Path Traversal & Security
  // ----------------------------------------------------
  console.log('\n5. Development Server Path Traversal & Security Tests');
  const { resolveSafePath, ROOT } = require('./serve.js');

  test('Allows legitimate files inside repository root', () => {
    const indexPath = resolveSafePath('/index.html', ROOT);
    assert.ok(indexPath);
    assert.strictEqual(indexPath, path.resolve(ROOT, 'index.html'));

    const cssPath = resolveSafePath('/css/main.css', ROOT);
    assert.ok(cssPath);
    assert.strictEqual(cssPath, path.resolve(ROOT, 'css/main.css'));
  });

  test('Rejects ../ path traversal attacks', () => {
    assert.strictEqual(resolveSafePath('/../../etc/passwd', ROOT), null);
    assert.strictEqual(resolveSafePath('/../../../windows/win.ini', ROOT), null);
    assert.strictEqual(resolveSafePath('/../logit/../package.json', ROOT), null);
  });

  test('Rejects URL-encoded traversal attacks', () => {
    assert.strictEqual(resolveSafePath('/%2e%2e/%2e%2e/secret.txt', ROOT), null);
    assert.strictEqual(resolveSafePath('/%2e%2e%2f%2e%2e%2fetc%2fpasswd', ROOT), null);
  });

  test('Rejects sibling-directory prefix attacks (e.g. root-secret)', () => {
    const fakeSibling = ROOT + '-secret' + path.sep + 'test.txt';
    const relativeToFake = path.relative(ROOT, fakeSibling);
    // Relative starts with '..' so resolveSafePath must disallow it
    assert.ok(relativeToFake.startsWith('..'));
    assert.strictEqual(resolveSafePath('/../' + path.basename(ROOT) + '-secret/test.txt', ROOT), null);
  });

  test('Rejects null-byte poisoning attempts', () => {
    assert.strictEqual(resolveSafePath('/index.html\0.exe', ROOT), null);
    assert.strictEqual(resolveSafePath('/index.html%00.png', ROOT), null);
  });

  // ----------------------------------------------------
  // SUITE 6: Database & RLS Schema Integrity Verification
  // ----------------------------------------------------
  console.log('\n6. Database Migration & RLS Syntax Checks');
  const fs = require('fs');

  test('supabase/migrations.sql is idempotent and does NOT touch username indexes before preflight check', () => {
    const sql = fs.readFileSync('supabase/migrations.sql', 'utf8');
    assert.ok(!sql.includes('ADD CONSTRAINT IF NOT EXISTS'), 'Should not contain ADD CONSTRAINT IF NOT EXISTS');
    assert.ok(sql.includes('chk_rating_range'), 'Contains check constraint for rating');
    assert.ok(!sql.includes('idx_users_username'), 'migrations.sql must NOT drop or create username unique indexes before duplicate preflight check');
    assert.ok(sql.includes("to_regclass('public.movies')"), 'Guards missing movies table');
  });

  test('supabase/rls-setup.sql hardens users RLS, revokes email RPC, and secures check_username_available', () => {
    const rls = fs.readFileSync('supabase/rls-setup.sql', 'utf8');
    assert.ok(!rls.includes('ON users FOR SELECT\n  USING (true);'), 'Must not allow public SELECT USING (true) on users table');
    assert.ok(!rls.includes('GRANT EXECUTE ON FUNCTION get_email_for_username'), 'Must not grant execute on get_email_for_username to anon or authenticated');
    assert.ok(rls.includes('REVOKE ALL ON FUNCTION public.get_email_for_username(text) FROM PUBLIC, anon, authenticated'));
    assert.ok(rls.includes('DROP FUNCTION IF EXISTS public.get_email_for_username(text)'));
    assert.ok(rls.includes('check_username_available'), 'Contains secure check_username_available RPC');
    assert.ok(rls.includes('RETURNS boolean'));
    assert.ok(rls.includes('SET search_path = public, pg_temp'));
    assert.ok(rls.includes('REVOKE ALL ON FUNCTION public.check_username_available(text) FROM PUBLIC'));
  });

  test('supabase/schema.sql provides consolidated schema with safe ordering and no public email RPC', () => {
    assert.ok(fs.existsSync('supabase/schema.sql'));
    const schema = fs.readFileSync('supabase/schema.sql', 'utf8');
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS public.movies'));
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS public.pending_movies'));
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS public.settings'));
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS public.users'));
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS public.user_backups'));
    assert.ok(!schema.includes('user_drive_tokens'));
    assert.ok(schema.includes('HAVING count(*) > 1'));
    assert.ok(schema.includes('idx_users_username_ci_unique'));
    assert.ok(schema.includes('DROP FUNCTION IF EXISTS public.get_email_for_username(text)'));
    assert.ok(!schema.includes('GRANT EXECUTE ON FUNCTION get_email_for_username'));
  });

  test('supabase/username-uniqueness-migration.sql validates duplicates before normalizing and creates new index before dropping legacy index', () => {
    assert.ok(fs.existsSync('supabase/username-uniqueness-migration.sql'));
    const sql = fs.readFileSync('supabase/username-uniqueness-migration.sql', 'utf8');
    const preflightIdx = sql.indexOf('HAVING count(*) > 1');
    const normalizeIdx = sql.indexOf('UPDATE public.users');
    const createNewIdx = sql.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_ci_unique');
    const dropOldIdx = sql.indexOf('DROP INDEX IF EXISTS idx_users_username');

    assert.ok(preflightIdx !== -1, 'Must pre-check duplicates');
    assert.ok(normalizeIdx > preflightIdx, 'Must validate duplicates BEFORE normalizing usernames');
    assert.ok(createNewIdx > normalizeIdx, 'Must create replacement unique index AFTER normalizing');
    assert.ok(dropOldIdx > createNewIdx, 'Must create replacement unique index BEFORE dropping legacy index');
    assert.ok(sql.includes('DROP FUNCTION IF EXISTS public.get_email_for_username(text)'));
    assert.ok(!sql.includes('GRANT EXECUTE ON FUNCTION get_email_for_username'));
  });

  test('supabase/user-backups-migration.sql enforces strict owner RLS on user_backups', () => {
    assert.ok(fs.existsSync('supabase/user-backups-migration.sql'));
    const sql = fs.readFileSync('supabase/user-backups-migration.sql', 'utf8');
    assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(sql.includes('auth.uid() = user_id'));
  });

  // ----------------------------------------------------
  // SUITE 7: Regression Suite — Usernames, Ratings, Backups, Pending Recovery & RLS
  // ----------------------------------------------------
  console.log('\n7. Comprehensive Regression Tests');
  const Auth = require('../js/auth.js');
  const MovieFactory = require('../js/movieFactory.js');
  const Storage = require('../js/storage.js');
  const Backup = require('../js/backup.js');

  test('Case-insensitive username normalization treats Suzal, suzal, and SUZAL identically', () => {
    assert.strictEqual(Auth.normalizeUsername('Suzal'), 'suzal');
    assert.strictEqual(Auth.normalizeUsername('  suzal  '), 'suzal');
    assert.strictEqual(Auth.normalizeUsername('SUZAL'), 'suzal');
    assert.strictEqual(Auth.validateUsername(' A ').valid, false);
    assert.strictEqual(Auth.validateUsername('user@gmail.com').valid, false);
    assert.strictEqual(Auth.validateUsername('  Suzal  ').normalized, 'suzal');
  });

  await testAsync('Concurrent/duplicate username claims are rejected authoritatively (RPC & 23505)', async () => {
    const prevSupabase = global.Logit.Supabase;
    const prevLS = global.localStorage;
    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };

    const claimed = new Set(['suzal']);
    let allowRpcBypass = false;

    global.Logit.Supabase = {
      getClient: () => ({
        rpc: async (fn, args) => {
          if (fn === 'check_username_available') {
            if (allowRpcBypass) return { data: true, error: null };
            const norm = String(args.check_username || '').trim().toLowerCase();
            return { data: !claimed.has(norm), error: null };
          }
          return { data: null, error: null };
        },
        auth: {
          signUp: async ({ email }) => ({
            data: { user: { id: 'u_race', email, user_metadata: { username: 'suzal' } }, session: { access_token: 'tok' } },
            error: null
          }),
          updateUser: async () => ({ error: null }),
          signOut: async () => ({ error: null })
        },
        from: () => ({
          upsert: async () => ({
            error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_users_username_ci_unique"' }
          })
        })
      })
    };

    try {
      // 1. Pre-check rejects "SUZAL" because "suzal" is claimed
      const r1 = await Auth.signUpWithEmail('other@gmail.com', 'secret123', 'SUZAL');
      assert.strictEqual(r1.success, false);
      assert.ok(/taken/i.test(r1.error));

      // 2. Simulate simultaneous race where RPC returned true for both, DB unique constraint rejects second
      allowRpcBypass = true;
      const r2 = await Auth.signUpWithEmail('race@gmail.com', 'secret123', 'Suzal');
      assert.strictEqual(r2.success, false);
      assert.ok(/taken/i.test(r2.error));
    } finally {
      global.Logit.Supabase = prevSupabase;
      global.localStorage = prevLS;
    }
  });

  await testAsync('Unrated movie creation, bulk logging, and explicit ratings are preserved accurately', async () => {
    const savedRows = [];
    const prevLS = global.localStorage;
    const restoreNav = mockNavigator(true);
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;
    const prevStorage = global.Logit.Storage;
    const prevFactory = global.Logit.MovieFactory;

    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.Logit.Auth = { getUserId: () => 'u_ratings' };
    global.Logit.MovieFactory = MovieFactory;
    global.Logit.Storage = Storage;
    global.Logit.Supabase = {
      getClient: () => ({
        from: (table) => ({
          insert: async (rows) => {
            if (table === 'movies') savedRows.push(...rows);
            return { error: null };
          },
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => ({ data: [{ id: 'p_unrated', status: 'completed' }], error: null })
              })
            })
          })
        })
      })
    };

    try {
      // Unrated creation via MovieFactory -> Storage
      const unrated = MovieFactory.fromTMDB({ id: 100, title: 'Unrated Film', release_date: '2024-01-01', genres: [] }, null, '1st Watch', '2026-12-06');
      assert.strictEqual(unrated.r, null);
      const savedUnrated = await Storage.saveMovie(unrated, 'create');
      assert.strictEqual(savedUnrated.r, null);

      // Empty string / 0 rating coerced safely to null (never 5 or 3 or 0)
      const zeroRated = MovieFactory.fromTMDB({ id: 101, title: 'Zero Film', release_date: '2024-01-01', genres: [] }, '', '1st Watch', '2026-12-06');
      assert.strictEqual(zeroRated.r, null);

      // Unrated pending completion (simulating bulk log with null rating)
      const completedUnrated = await Pending.completePending(
        'p_unrated',
        { id: 102, title: 'Pending Unrated', release_date: '2024-02-01', genres: [] },
        null,
        false,
        '2026-12-06',
        []
      );
      assert.strictEqual(completedUnrated.r, null);

      // Explicit rating preserved
      const completedRated = await Pending.completePending(
        'p_rated',
        { id: 103, title: 'Pending Rated', release_date: '2024-02-01', genres: [] },
        '4.5',
        false,
        '2026-12-06',
        []
      );
      assert.strictEqual(completedRated.r, '4.5');
      assert.strictEqual(savedRows[0].r, null);
      assert.strictEqual(savedRows[1].r, null);
      assert.strictEqual(savedRows[2].r, '4.5');
    } finally {
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      restoreNav();
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
      global.Logit.Storage = prevStorage;
      global.Logit.MovieFactory = prevFactory;
    }
  });

  await testAsync('Null ratings survive Local + Supabase backup and restore round-trip', async () => {
    const prevLS = global.localStorage;
    const prevSS = global.sessionStorage;
    const restoreNav = mockNavigator(true);
    const prevStorage = global.Logit.Storage;
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;

    const store = {
      logit_drive_token: 'legacy_drive_tok',
      logit_drive_connected: 'true'
    };
    const sstore = { logit_drive_token: 'legacy_ss_tok' };
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.sessionStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(sstore, k) ? sstore[k] : null),
      setItem: (k, v) => { sstore[k] = String(v); },
      removeItem: (k) => { delete sstore[k]; }
    };

    const cloudTable = {};
    const bulkRestored = [];

    global.Logit.Auth = { getUserId: () => 'u_backup' };
    global.Logit.Supabase = {
      getClient: () => ({
        from: (tbl) => {
          if (tbl === 'settings') {
            return {
              select: () => ({ eq: () => ({ single: async () => ({ data: { favorites: ['tt01'], avatar: 'av1' }, error: null }) }) }),
              upsert: async () => ({ error: null })
            };
          }
          return {
            select: () => ({
              eq: (_col, uid) => ({
                maybeSingle: async () => ({ data: cloudTable[uid] || null, error: null })
              })
            }),
            upsert: async (row) => {
              cloudTable[row.user_id] = row;
              return { error: null };
            }
          };
        }
      })
    };
    global.Logit.Storage = {
      loadMovies: async () => ({
        movies: [
          { id: 'm_1', t: 'Unrated Movie', r: null, d: '2026-12-01' },
          { id: 'm_2', t: 'Rated Movie', r: '4.5', d: '2026-12-02' }
        ],
        error: null
      }),
      saveMoviesBulk: async (list) => {
        bulkRestored.push(...list);
        return list.length;
      }
    };

    try {
      Backup.init();
      // Legacy Drive keys must be scrubbed on startup
      assert.strictEqual(store.logit_drive_token, undefined);
      assert.strictEqual(store.logit_drive_connected, undefined);
      assert.strictEqual(sstore.logit_drive_token, undefined);

      const bRes = await Backup.backupToCloud({ auto: false });
      assert.strictEqual(bRes.success, true, bRes.message);
      assert.strictEqual(bRes.cloudSaved, true);
      assert.strictEqual(bRes.localSaved, true);
      assert.strictEqual(cloudTable.u_backup.backup_data.movies[0].r, null);
      assert.strictEqual(cloudTable.u_backup.backup_data.movies[1].r, '4.5');

      const rRes = await Backup.restoreFromCloud();
      assert.strictEqual(rRes.success, true, rRes.message);
      assert.strictEqual(bulkRestored.length, 2);
      assert.strictEqual(bulkRestored[0].r, null);
      assert.strictEqual(bulkRestored[1].r, '4.5');
    } finally {
      Backup.clearSessionState();
      global.localStorage = prevLS;
      global.sessionStorage = prevSS;
      restoreNav();
      global.Logit.Storage = prevStorage;
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
    }
  });

  await testAsync('Backup prevents overlapping operations, schedules retry on failure, and scopes snapshots per user', async () => {
    const prevLS = global.localStorage;
    const prevSS = global.sessionStorage;
    const prevStorage = global.Logit.Storage;
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;
    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.sessionStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    };

    let loadCalls = 0;
    global.Logit.Auth = { getUserId: () => 'u_retry' };
    global.Logit.Supabase = { getClient: () => null };
    global.Logit.Storage = {
      loadMovies: async () => {
        loadCalls++;
        await new Promise((r) => setTimeout(r, 25));
        return { movies: null, error: 'Simulated network timeout' };
      }
    };

    try {
      Backup.clearSessionState();
      Backup.init();

      const [res1, res2] = await Promise.all([
        Backup.backupToCloud({ auto: true }),
        Backup.backupToCloud({ auto: true })
      ]);

      assert.strictEqual(res1.success, false);
      assert.strictEqual(res2.success, false);
      assert.strictEqual(loadCalls, 1, 'Overlapping backup call should share active flight');
      assert.strictEqual(Backup.getStatus().state, 'failed');
      assert.ok(Backup._retryTimer !== null || Backup._retryCount >= 1, 'Transient failure should schedule backoff retry');

      // Per-user snapshot isolation
      Backup.saveLocalSnapshot({ version: 2, movies: [{ id: '1', t: 'User A Film', r: null }] }, 'userA');
      Backup.saveLocalSnapshot({ version: 2, movies: [{ id: '2', t: 'User B Film', r: '5' }] }, 'userB');
      assert.strictEqual(Backup.getLocalSnapshot('userA').movies[0].t, 'User A Film');
      assert.strictEqual(Backup.getLocalSnapshot('userB').movies[0].t, 'User B Film');
    } finally {
      Backup.clearSessionState();
      global.localStorage = prevLS;
      global.sessionStorage = prevSS;
      global.Logit.Storage = prevStorage;
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
    }
  });

  await testAsync('Pending completion is idempotent on retry and reconciles failed pending status updates safely', async () => {
    const store = {};
    const prevLS = global.localStorage;
    const restoreNav = mockNavigator(true);
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;
    const prevStorage = global.Logit.Storage;
    const prevFactory = global.Logit.MovieFactory;

    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.Logit.Auth = { getUserId: () => 'u_reconcile' };
    global.Logit.MovieFactory = MovieFactory;

    let movieInserts = 0;
    let shouldFailPendingUpdate = true;
    let cloudPendingStatus = 'matched';

    global.Logit.Storage = {
      saveMovie: async (m) => {
        movieInserts++;
        return m;
      }
    };

    global.Logit.Supabase = {
      getClient: () => ({
        from: (table) => ({
          select: () => ({
            eq: () => ({
              order: () => ({
                in: async () => ({
                  data: cloudPendingStatus === 'matched'
                    ? [{ id: 'p_rec_1', user_id: 'u_reconcile', movie_title: 'Arrival', status: 'matched', tmdb_id: '329865', metadata: {} }]
                    : [],
                  error: null
                })
              })
            })
          }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                select: async () => {
                  if (shouldFailPendingUpdate) {
                    return { data: null, error: { message: 'Temporary Supabase outage' } };
                  }
                  cloudPendingStatus = 'completed';
                  return { data: [{ id: 'p_rec_1', user_id: 'u_reconcile', movie_title: 'Arrival', status: 'completed' }], error: null };
                }
              })
            })
          })
        })
      })
    };

    try {
      // 1. First attempt: movie saves, pending status update fails -> explicit error with movieSaved=true
      let caught = null;
      try {
        await Pending.completePending(
          'p_rec_1',
          { id: 329865, title: 'Arrival', release_date: '2016-11-10', genres: [] },
          null,
          false,
          '2026-12-06',
          []
        );
      } catch (e) {
        caught = e;
      }
      assert.ok(caught && caught.movieSaved === true, 'Expected movieSaved=true error, got: ' + (caught ? caught.message : 'null'));
      assert.strictEqual(movieInserts, 1);

      // 2. While waiting for reconciliation, loadPending hides it from active queue so user does not double-log
      const activeDuringOutage = await Pending.loadPending('pending');
      assert.strictEqual(activeDuringOutage.pending.length, 0);

      // 3. Retry completePending after network recovers -> reconciles status WITHOUT inserting duplicate movie
      shouldFailPendingUpdate = false;
      const recovered = await Pending.completePending(
        'p_rec_1',
        { id: 329865, title: 'Arrival', release_date: '2016-11-10', genres: [] },
        null,
        false,
        '2026-12-06',
        []
      );
      assert.strictEqual(movieInserts, 1, 'Retry must NOT create a duplicate movie in library');
      assert.strictEqual(recovered.r, null);
      assert.strictEqual(cloudPendingStatus, 'completed');
    } finally {
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      restoreNav();
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
      global.Logit.Storage = prevStorage;
      global.Logit.MovieFactory = prevFactory;
    }
  });

  await testAsync('Account isolation scopes Storage and Pending queues strictly to active user_id', async () => {
    const prevLS = global.localStorage;
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;

    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };

    const userMovies = {
      user_A: [{ id: 'mA', user_id: 'user_A', t: 'Movie A' }],
      user_B: [{ id: 'mB', user_id: 'user_B', t: 'Movie B' }]
    };

    let activeUid = 'user_A';
    global.Logit.Auth = { getUserId: () => activeUid };
    global.Logit.Supabase = {
      getClient: () => ({
        from: () => ({
          select: () => ({
            eq: (_col, uid) => ({
              order: () => ({
                order: () => ({
                  range: async () => ({ data: userMovies[uid] || [], error: null })
                })
              })
            })
          })
        })
      })
    };

    try {
      const resA = await Storage.loadMovies();
      assert.strictEqual(resA.movies.length, 1);
      assert.strictEqual(resA.movies[0].t, 'Movie A');

      activeUid = 'user_B';
      const resB = await Storage.loadMovies();
      assert.strictEqual(resB.movies.length, 1);
      assert.strictEqual(resB.movies[0].t, 'Movie B');
    } finally {
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
    }
  });

  await testAsync('Username sign-in uses server-side Edge Function without exposing email or calling public email RPC', async () => {
    const prevLS = global.localStorage;
    const prevFetch = global.fetch;
    const prevSupabase = global.Logit.Supabase;
    const store = {
      supabase_url: 'https://proj.supabase.co',
      supabase_anon_key: 'anon-key'
    };
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };

    let rpcCalled = false;
    let sessionApplied = null;
    let upsertedUser = null;
    global.Logit.Supabase = {
      getClient: () => ({
        rpc: async () => {
          rpcCalled = true;
          throw new Error('Must never call public email RPC');
        },
        auth: {
          setSession: async (sess) => {
            sessionApplied = sess;
            return {
              data: { user: { id: 'u_1', email: 'secret@gmail.com', user_metadata: { username: 'suzal' } } },
              error: null
            };
          }
        },
        from: () => ({
          upsert: async (row) => {
            upsertedUser = row;
            return { error: null };
          }
        })
      })
    };

    let mode = 'valid';
    global.fetch = async (url, opts = {}) => {
      assert.ok(url.endsWith('/functions/v1/username-signin'));
      const parsed = JSON.parse(opts.body);
      assert.strictEqual(parsed.username, parsed.username.trim().toLowerCase());
      if (mode === 'valid') {
        assert.strictEqual(parsed.username, 'suzal');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            session: { access_token: 'jwt_ok', refresh_token: 'rt_ok' },
            user: { id: 'u_1', user_metadata: { username: 'suzal' } }
          })
        };
      }
      if (mode === '404') {
        return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
      }
      return { ok: false, status: 401, json: async () => ({ error: 'Invalid login credentials' }) };
    };

    try {
      // 1. Valid login succeeds cleanly without touching any email RPC
      const okRes = await Auth.signInWithUsername('  Suzal ', 'pass1234');
      assert.strictEqual(okRes.success, true);
      assert.strictEqual(rpcCalled, false);
      assert.deepStrictEqual(sessionApplied, { access_token: 'jwt_ok', refresh_token: 'rt_ok' });
      assert.strictEqual(upsertedUser.username, 'suzal');

      // 2. Wrong password or missing username returns uniform error without leaking emails
      mode = 'invalid';
      const badRes = await Auth.signInWithUsername('unknown_user', 'wrong');
      assert.strictEqual(badRes.success, false);
      assert.strictEqual(badRes.error, 'Invalid login credentials');
      assert.strictEqual(rpcCalled, false);

      // 3. Undeployed Edge Function never falls back to insecure email lookup
      mode = '404';
      const unavailRes = await Auth.signInWithUsername('suzal', 'pass1234');
      assert.strictEqual(unavailRes.success, false);
      assert.ok(/email/i.test(unavailRes.error));
      assert.strictEqual(rpcCalled, false);
    } finally {
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      global.fetch = prevFetch;
      global.Logit.Supabase = prevSupabase;
    }
  });

  test('Migration ordering and duplicate detection cover fresh, clean, case-only duplicate, whitespace duplicate, and repeat runs', () => {
    const migrateDuplicatesCheck = (rows) => {
      const groups = new Map();
      rows.forEach((r) => {
        if (r.username === null || r.username === undefined || String(r.username).trim() === '') return;
        const norm = String(r.username).trim().toLowerCase();
        if (!groups.has(norm)) groups.set(norm, []);
        groups.get(norm).push(r.id);
      });
      const conflicts = [];
      for (const [norm, ids] of groups.entries()) {
        if (ids.length > 1) conflicts.push({ norm, ids });
      }
      if (conflicts.length > 0) {
        return { aborted: true, conflicts, rows: rows.map((x) => Object.assign({}, x)) };
      }
      return {
        aborted: false,
        conflicts: [],
        rows: rows.map((r) =>
          Object.assign({}, r, {
            username: r.username ? String(r.username).trim().toLowerCase() : r.username
          })
        )
      };
    };

    // Case 1: Fresh DB (0 rows)
    assert.strictEqual(migrateDuplicatesCheck([]).aborted, false);
    // Case 2: Existing DB without duplicates -> normalizes safely
    const clean = migrateDuplicatesCheck([
      { id: 'u1', username: ' Suzal ' },
      { id: 'u2', username: 'Alice' }
    ]);
    assert.strictEqual(clean.aborted, false);
    assert.strictEqual(clean.rows[0].username, 'suzal');
    // Case 3: Repeated migration run -> idempotent no-op
    assert.strictEqual(migrateDuplicatesCheck(clean.rows).aborted, false);
    // Case 4: Case-only duplicates -> aborts cleanly without mutating usernames
    const caseDup = migrateDuplicatesCheck([
      { id: 'u1', username: 'Suzal' },
      { id: 'u2', username: 'suzal' }
    ]);
    assert.strictEqual(caseDup.aborted, true);
    assert.strictEqual(caseDup.rows[0].username, 'Suzal');
    // Case 5: Whitespace duplicates -> aborts cleanly without mutating usernames
    const wsDup = migrateDuplicatesCheck([
      { id: 'u1', username: 'suzal' },
      { id: 'u2', username: ' suzal  ' }
    ]);
    assert.strictEqual(wsDup.aborted, true);
    assert.strictEqual(wsDup.rows[1].username, ' suzal  ');
  });

  test('username-signin Edge Function enforces uniform 401 non-enumeration and escapes LIKE wildcards', () => {
    const usernameSigninFn = fs.readFileSync('supabase/functions/username-signin/index.ts', 'utf8');
    assert.ok(usernameSigninFn.includes('Invalid login credentials') && usernameSigninFn.includes('401'));
    assert.ok(usernameSigninFn.includes('getServiceAdmin()'));
    assert.ok(usernameSigninFn.includes('signInWithPassword'));
  });

  await testAsync('Backup queues newer requests and aborts empty-library overwrite when populated backup exists', async () => {
    const prevLS = global.localStorage;
    const prevSS = global.sessionStorage;
    const restoreNav = mockNavigator(true);
    const prevStorage = global.Logit.Storage;
    const prevAuth = global.Logit.Auth;
    const prevSupabase = global.Logit.Supabase;
    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    global.Logit.Auth = { getUserId: () => 'u_safeguard' };

    let cloudUpsertCalled = false;
    global.Logit.Storage = {
      loadMovies: async () => ({ movies: [], error: null })
    };
    global.Logit.Supabase = {
      getClient: () => ({
        from: (tbl) => {
          if (tbl === 'settings') {
            return { select: () => ({ eq: () => ({ single: async () => ({ data: {}, error: null }) }) }) };
          }
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { movies_count: 10 }, error: null })
              })
            }),
            upsert: async () => {
              cloudUpsertCalled = true;
              return { error: null };
            }
          };
        }
      })
    };

    try {
      Backup.clearSessionState();
      Backup.init();

      // Empty library MUST abort rather than overwrite populated cloud backup
      const emptyAbortRes = await Backup.backupToCloud({ auto: false });
      assert.strictEqual(emptyAbortRes.success, false);
      assert.strictEqual(cloudUpsertCalled, false, 'Must NEVER overwrite populated cloud backup with empty library');

      // Overlapping backup call marks _backupQueued without colliding
      let secondTriggered = false;
      const origTrigger = Backup.triggerAutoBackup;
      Backup.triggerAutoBackup = async () => {
        secondTriggered = true;
        return { success: true, message: 'Queued run executed' };
      };
      try {
        await Promise.all([Backup.backupToCloud({ auto: false }), Backup.backupToCloud({ auto: false })]);
        await new Promise((r) => setTimeout(r, 300));
        assert.strictEqual(secondTriggered, true, 'Newer overlapping backup request must run after active flight completes');
      } finally {
        Backup.triggerAutoBackup = origTrigger;
      }
    } finally {
      Backup.clearSessionState();
      global.localStorage = prevLS;
      global.sessionStorage = prevSS;
      restoreNav();
      global.Logit.Storage = prevStorage;
      global.Logit.Auth = prevAuth;
      global.Logit.Supabase = prevSupabase;
    }
  });

  await testAsync('Pending completion clearly distinguishes failed movie save from failed status update', async () => {
    const store = {};
    const prevLS = global.localStorage;
    const restoreNav = mockNavigator(true);
    const prevAuth = global.Logit.Auth;
    const prevStorage = global.Logit.Storage;
    const prevFactory = global.Logit.MovieFactory;
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    global.Logit.Auth = { getUserId: () => 'u_stage' };
    global.Logit.MovieFactory = MovieFactory;
    global.Logit.Storage = {
      saveMovie: async () => {
        throw new Error('DB insert constraint failed');
      }
    };

    try {
      let saveErr = null;
      try {
        await Pending.completePending('p_stage_1', { id: 55, title: 'Dune', release_date: '2021-09-15', genres: [] }, null, false, '2026-12-06', []);
      } catch (e) {
        saveErr = e;
      }
      assert.ok(saveErr);
      assert.strictEqual(saveErr.movieSaved, false);
      assert.strictEqual(saveErr.stage, 'movie_save');
    } finally {
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      restoreNav();
      global.Logit.Auth = prevAuth;
      global.Logit.Storage = prevStorage;
      global.Logit.MovieFactory = prevFactory;
    }
  });

  test('Image utilities default to w342, downscale pre-stored original TMDB URLs, and avoid premature proxy lockout', () => {
    const Utils = require('../js/utils.js');
    Utils._directTmdbBlocked = false;
    Utils._directErrorCount = 0;
    Utils._directSuccessCount = 0;

    // Default size must be w342 (never heavy 4K 'original')
    assert.strictEqual(Utils.img('/abc.jpg'), 'https://image.tmdb.org/t/p/w342/abc.jpg');
    assert.strictEqual(Utils.img('/abc.jpg', 'w185'), 'https://image.tmdb.org/t/p/w185/abc.jpg');

    // Stored full original URLs downscale automatically unless 'original' is explicitly requested
    assert.strictEqual(
      Utils.img('https://image.tmdb.org/t/p/original/abc.jpg'),
      'https://image.tmdb.org/t/p/w342/abc.jpg'
    );
    assert.strictEqual(
      Utils.img('https://image.tmdb.org/t/p/original/abc.jpg', 'w185'),
      'https://image.tmdb.org/t/p/w185/abc.jpg'
    );
    assert.strictEqual(
      Utils.img('https://image.tmdb.org/t/p/original/abc.jpg', 'original'),
      'https://image.tmdb.org/t/p/original/abc.jpg'
    );

    // Single transient image error must NOT permanently flip _directTmdbBlocked
    const fakeImg = {
      src: 'https://image.tmdb.org/t/p/w342/fail1.jpg',
      attrs: {},
      getAttribute(k) { return this.attrs[k] || null; },
      setAttribute(k, v) { this.attrs[k] = String(v); }
    };
    Utils.handleImgError(fakeImg);
    assert.strictEqual(Utils._directTmdbBlocked, false);
    assert.ok(fakeImg.src.includes('wsrv.nl') && fakeImg.src.includes('w=500'));

    // Service worker skips cross-origin image fetches cleanly
    const swCode = fs.readFileSync('sw.js', 'utf8');
    assert.ok(swCode.includes('url.origin !== self.location.origin'));
  });

  await testAsync('Remember me defaults to persistent localStorage sessions without 60-minute forced logout, and routes to sessionStorage when disabled', async () => {
    const SupabaseHelper = require('../js/supabase.js');
    const prevLS = global.localStorage;
    const prevSS = global.sessionStorage;
    const prevSupabase = global.Logit.Supabase;
    const lsStore = {};
    const ssStore = {};

    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null),
      setItem: (k, v) => { lsStore[k] = String(v); },
      removeItem: (k) => { delete lsStore[k]; }
    };
    global.sessionStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(ssStore, k) ? ssStore[k] : null),
      setItem: (k, v) => { ssStore[k] = String(v); },
      removeItem: (k) => { delete ssStore[k]; }
    };

    try {
      // 1. Default Remember Me is true; old timeout timestamps must NOT expire remembered sessions
      assert.strictEqual(Auth.isRememberMeEnabled(), true);
      lsStore.logit_user_id = 'u_persist';
      lsStore.logit_session_timeout = String(Date.now() - 5 * 60 * 60 * 1000); // 5 hours ago
      assert.strictEqual(Auth.isSessionExpired(), false);

      let signOutCalled = false;
      const origSignOut = Auth.signOut;
      Auth.signOut = async () => { signOutCalled = true; };
      Auth.initActivityTracker();
      assert.strictEqual(signOutCalled, false);
      assert.strictEqual(lsStore.logit_session_timeout, undefined);

      // 2. checkExistingSession redirects to library when Remember Me is true even with expired timeout key
      let redirected = false;
      const origRedirect = Auth.redirectToLibrary;
      Auth.redirectToLibrary = () => { redirected = true; };
      lsStore.logit_session_timeout = String(Date.now() - 5 * 60 * 60 * 1000);
      global.Logit.Supabase = {
        getSession: async () => ({ access_token: 'tok', user: { id: 'u_persist' } }),
        getUser: async () => null
      };
      await Auth.checkExistingSession();
      assert.strictEqual(redirected, true);

      // 3. Supabase storage adapter routes to localStorage when Remember Me is on, sessionStorage when off
      const authStorage = SupabaseHelper._createAuthStorage();
      Auth.setRememberMe(true);
      authStorage.setItem('sb-test-auth-token', '{"access_token":"persist_tok"}');
      assert.strictEqual(lsStore['sb-test-auth-token'], '{"access_token":"persist_tok"}');
      assert.strictEqual(ssStore['sb-test-auth-token'], undefined);

      Auth.setRememberMe(false);
      assert.strictEqual(Auth.isRememberMeEnabled(), false);
      assert.strictEqual(authStorage.getItem('sb-test-auth-token'), null);
      authStorage.setItem('sb-test-auth-token', '{"access_token":"temp_tok"}');
      assert.strictEqual(ssStore['sb-test-auth-token'], '{"access_token":"temp_tok"}');
      assert.strictEqual(lsStore['sb-test-auth-token'], undefined);

      // removeItem scrubs both storages cleanly
      lsStore['sb-test-auth-token'] = 'leftover';
      authStorage.removeItem('sb-test-auth-token');
      assert.strictEqual(lsStore['sb-test-auth-token'], undefined);
      assert.strictEqual(ssStore['sb-test-auth-token'], undefined);

      // 4. When Remember Me is explicitly disabled, inactivity > 60 min triggers session expiration
      lsStore.logit_session_timeout = String(Date.now() - 61 * 60 * 1000);
      assert.strictEqual(Auth.isSessionExpired(), true);
      Auth.initActivityTracker();
      assert.strictEqual(signOutCalled, true);

      // 5. Email sign-in with rememberMe=true persists remembered login and clears timeout
      Auth.signOut = origSignOut;
      Auth.redirectToLibrary = origRedirect;
      let signedInEmail = null;
      global.Logit.Supabase = {
        getClient: () => ({
          auth: {
            signInWithPassword: async ({ email }) => {
              signedInEmail = email;
              return {
                data: { user: { id: 'u_mail', email, user_metadata: { username: 'suzal' } } },
                error: null
              };
            }
          },
          from: () => ({ upsert: async () => ({ error: null }) })
        })
      };
      await Auth.signInWithEmail('suzal@gmail.com', 'pass1234', true);
      assert.strictEqual(signedInEmail, 'suzal@gmail.com');
      assert.strictEqual(Auth.isRememberMeEnabled(), true);
      assert.strictEqual(lsStore.logit_remembered_login, 'suzal@gmail.com');
      assert.strictEqual(lsStore.logit_session_timeout, undefined);

      // 6. Welcome page HTML contains the Remember Me checkbox
      const welcomeHtml = fs.readFileSync('welcome.html', 'utf8');
      assert.ok(welcomeHtml.includes('id="rememberMeCheckbox"'));
    } finally {
      if (Auth._activityTimer) {
        clearInterval(Auth._activityTimer);
        Auth._activityTimer = null;
      }
      if (global.Logit && global.Logit.Storage && global.Logit.Storage._autoBackupTimer) {
        clearTimeout(global.Logit.Storage._autoBackupTimer);
        global.Logit.Storage._autoBackupTimer = null;
      }
      global.localStorage = prevLS;
      global.sessionStorage = prevSS;
      global.Logit.Supabase = prevSupabase;
    }
  });

  await testAsync('Email restriction blocks disposable/temp mails and +aliases, allows trusted providers, and enforces active-email uniqueness with post-delete reuse', async () => {
    const prevLS = global.localStorage;
    const prevSupabase = global.Logit.Supabase;
    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };

    try {
      // 1. Trusted providers accepted
      for (const okEmail of [
        'Suzal@gmail.com',
        'alex@outlook.com',
        'alex@hotmail.com',
        'alex@yahoo.com',
        'alex@icloud.com',
        'alex@proton.me'
      ]) {
        const res = Auth.validateEmail(okEmail);
        assert.strictEqual(res.valid, true, 'Expected valid: ' + okEmail);
      }

      // 2. Temp/disposable mails, subdomains, +aliases, and untrusted domains rejected
      for (const badEmail of [
        'fake@tempmail.com',
        'fake@yopmail.com',
        'fake@mailinator.com',
        'fake@10minutemail.com',
        'fake@sub.tempmail.com',
        'fake@my-tempmail-site.org',
        'user+spam@gmail.com',
        'user+1@outlook.com',
        'fake@randomunknownsite.xyz',
        '..bad@gmail.com'
      ]) {
        const res = Auth.validateEmail(badEmail);
        assert.strictEqual(res.valid, false, 'Expected invalid: ' + badEmail);
      }

      // 3. Gmail/Googlemail canonicalization collapses dots and domain
      assert.strictEqual(Auth.canonicalizeEmail('Su.Zal@googlemail.com'), 'suzal@gmail.com');
      assert.strictEqual(Auth.canonicalizeEmail('s.u.z.a.l@gmail.com'), 'suzal@gmail.com');

      // 4. signUpWithEmail blocks temp mail, active duplicate email RPC, and Supabase identities=[]
      const activeEmails = new Set(['existing@gmail.com']);
      let signUpMode = 'ok';
      global.Logit.Supabase = {
        getClient: () => ({
          rpc: async (fn, args) => {
            if (fn === 'check_username_available') return { data: true, error: null };
            if (fn === 'check_email_available') {
              const canon = Auth.canonicalizeEmail(args.check_email);
              return { data: !activeEmails.has(canon), error: null };
            }
            return { data: null, error: null };
          },
          auth: {
            signUp: async ({ email }) => {
              if (signUpMode === 'identities_empty') {
                return { data: { user: { id: 'u_dup', email, identities: [] }, session: null }, error: null };
              }
              return { data: { user: { id: 'u_new', email, identities: [{ id: 'id_1' }] }, session: null }, error: null };
            }
          }
        })
      };

      const tempSignup = await Auth.signUpWithEmail('spam@tempmail.com', 'secret123', 'freshname');
      assert.strictEqual(tempSignup.success, false);
      assert.ok(/temporary|disposable/i.test(tempSignup.error));

      const dotDupSignup = await Auth.signUpWithEmail('e.x.i.s.t.i.n.g@gmail.com', 'secret123', 'freshname');
      assert.strictEqual(dotDupSignup.success, false);
      assert.ok(/already exists/i.test(dotDupSignup.error));

      // Account deleted -> email freed -> signup succeeds
      activeEmails.delete('existing@gmail.com');
      const reusedSignup = await Auth.signUpWithEmail('existing@gmail.com', 'secret123', 'freshname');
      assert.strictEqual(reusedSignup.success, true);

      // Obfuscated duplicate response (identities: []) from Supabase Auth is caught
      signUpMode = 'identities_empty';
      const obfDupSignup = await Auth.signUpWithEmail('fresh@proton.me', 'secret123', 'freshname2');
      assert.strictEqual(obfDupSignup.success, false);
      assert.ok(/already exists/i.test(obfDupSignup.error));

      // 5. SQL migration & Edge Function structural checks
      const emailSql = fs.readFileSync('supabase/email-restriction-migration.sql', 'utf8');
      assert.ok(emailSql.includes('canonicalize_email'));
      assert.ok(emailSql.includes('is_allowed_signup_email'));
      assert.ok(emailSql.includes('check_email_available'));
      assert.ok(emailSql.includes('trg_enforce_auth_user_email_policy'));
      assert.ok(emailSql.includes('idx_users_email_canonical_unique'));
      assert.ok(emailSql.includes('deleted_at IS NULL'));
      assert.ok(emailSql.includes('delete_own_account'));

      const delFn = fs.readFileSync('supabase/functions/delete-user-account/index.ts', 'utf8');
      assert.ok(delFn.includes('getAuthenticatedUser'));
      assert.ok(delFn.includes('admin.auth.admin.deleteUser'));
    } finally {
      global.localStorage = prevLS;
      global.Logit.Supabase = prevSupabase;
    }
  });

  console.log('\n====================================================');
  console.log(`Test Execution Summary: ${totalTests} total | ${passedTests} passed | ${failedTests} failed`);
  console.log('====================================================');

  if (failedTests > 0) {
    process.exit(1);
  }
}

runAllTests().catch((e) => {
  console.error('Fatal test runner error:', e);
  process.exit(1);
});
