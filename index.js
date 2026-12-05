// SoundCloud Stream & Metadata Providers for Audion
// Registers both a MetadataProvider and a StreamProvider using SoundCloud v2 API.

(function () {
  'use strict';

  const PROVIDER_ID = 'soundcloud';
  const PROVIDER_NAME = 'SoundCloud';
  const PROVIDER_VERSION = '1.0.0';
  const SOURCE_TYPE = 'soundcloud';
  const SC_API = 'https://api-v2.soundcloud.com';

  const CLIENT_ID_TTL_MS = 24 * 60 * 60 * 1000;
  const TRACK_CACHE_TTL_MS = 5 * 60 * 1000;
  const TRACK_CACHE_MAX_ENTRIES = 300;
  const CLIENT_ID_STORAGE_KEY = 'sc_client_state_v1';

  const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0'
  ];

  function randomUserAgent() {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function responseErrorLabel(resp) {
    if (!resp) return 'no response';
    if (resp.error) return String(resp.error);
    return typeof resp.status === 'number' ? 'HTTP ' + resp.status : 'missing HTTP status';
  }

  function hiResArtwork(url) {
    if (!url) return '';
    return String(url).replace('-large.', '-t500x500.');
  }

  function originalArtwork(url) {
    if (!url) return '';
    return String(url).replace('-large.', '-original.');
  }

  function formatDate(dateStr) {
    if (!dateStr) return '';
    return String(dateStr).substring(0, 10);
  }

  function extractYear(dateStr) {
    const clean = formatDate(dateStr);
    if (!clean || clean.length < 4) return undefined;
    const year = Number(clean.slice(0, 4));
    return Number.isFinite(year) && year > 1000 ? year : undefined;
  }

  function normalizeText(text) {
    if (!text) return '';
    return String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripTrackTitleAnnotations(value) {
    return String(value || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(
        /\(\s*(?:(?:feat\.?|ft\.?|featuring|with|prod\.?\s*(?:by)?)\s+[^)]+|from\s+["\u201c][^)]+["\u201d]|official(?:\s+(?:audio|video|music\s*video|lyric\s*video))?|radio\s*edit(?:\s*[-–].*)?|original(?:\s+version)?|album\s+version|explicit|clean|audio|lyrics?|hd|hq|(?:medium|high|low)\s*quality|full\s*(?:version|song))\s*\)/gi,
        function (annotation) {
          if (
            /^\(\s*with\b/i.test(annotation) &&
            /\b(?:mix|remix|live|acoustic|demo|instrumental|karaoke|edit|extended|slowed|sped|reverb|cover)\b/i.test(annotation)
          ) {
            return annotation;
          }
          return ' ';
        }
      )
      .replace(/\b(?:feat\.?|ft\.?|featuring)\s+.+$/i, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractPrimaryArtist(artist) {
    const raw = String(artist || '').trim();
    if (!raw) return '';
    return raw.split(/\s*(?:,|&|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b)\s*/i)[0].trim();
  }

  function stripArtistFromTitle(cleanTitle, normArtist) {
    if (!cleanTitle || !normArtist) return cleanTitle;
    const escaped = normArtist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return cleanTitle
      .replace(new RegExp('(?:^|\\s)' + escaped + '(?=\\s|$)', 'g'), ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function compareStrings(a, b) {
    const normA = normalizeText(a);
    const normB = normalizeText(b);
    if (!normA || !normB) return 0;
    if (normA === normB) return 1;
    if (normA.length < 2 || normB.length < 2) {
      return normA === normB ? 1 : 0;
    }

    const bigramsA = new Map();
    for (let i = 0; i < normA.length - 1; i++) {
      const bg = normA.slice(i, i + 2);
      bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
    }

    let intersection = 0;
    for (let i = 0; i < normB.length - 1; i++) {
      const bg = normB.slice(i, i + 2);
      const count = bigramsA.get(bg) || 0;
      if (count > 0) {
        bigramsA.set(bg, count - 1);
        intersection++;
      }
    }

    return (2 * intersection) / ((normA.length - 1) + (normB.length - 1));
  }

  function compareDuration(targetMs, candidateMs) {
    if (!targetMs || !candidateMs) return 0;
    const diff = Math.abs(targetMs - candidateMs);
    if (diff <= 2000) return 1;
    if (diff >= 15000) return 0;
    return Math.max(0, 1 - (diff - 2000) / 13000);
  }

  function findBestMatch(tracks, targetName, targetArtist, targetDurationMs, minScore, verifyRecording) {
    if (!tracks || tracks.length === 0) return null;

    let bestScore = -1;
    let bestTrack = null;
    const rawTargetTitle = String(targetName || '');
    const targetTitle = stripTrackTitleAnnotations(rawTargetTitle);
    const expectedTitleNorm = normalizeText(targetTitle);
    const primaryArtist = extractPrimaryArtist(targetArtist);
    const primaryArtistNorm = normalizeText(primaryArtist);
    const fullArtistNorm = normalizeText(targetArtist);
    const versionRe = /\b(?:mix|remix|bootleg|remake|mashup|cover|live|acoustic|demo|instrumental|karaoke|edit|extended|slowed|sped|reverb|reverbed|nightcore|bassboost|bassboosted|8d)\b/;

    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (!t || !isFullPlayableTrack(t)) continue;

      const rawCandidateTitle = String(t.title || '');
      const candidateStripped = stripTrackTitleAnnotations(rawCandidateTitle);
      const rawCandidateNorm = normalizeText(rawCandidateTitle);
      const candidateTitleNorm = normalizeText(candidateStripped);

      const pubArtist = (t.publisher_metadata && t.publisher_metadata.artist) || t.metadata_artist || '';
      const uploader = (t.user && t.user.username) || '';
      const artistCandidates = [pubArtist, uploader].filter(Boolean);
      let directArtistScore = 0;
      for (const aCand of artistCandidates) {
        directArtistScore = Math.max(
          directArtistScore,
          fullArtistNorm ? compareStrings(fullArtistNorm, aCand) : 0,
          primaryArtistNorm ? compareStrings(primaryArtistNorm, aCand) : 0
        );
      }

      const artistInTitle = Boolean(
        primaryArtistNorm &&
          primaryArtistNorm.length >= 2 &&
          (' ' + rawCandidateNorm + ' ').includes(' ' + primaryArtistNorm + ' ')
      );

      if (verifyRecording) {
        const expectedHasVersion = versionRe.test(normalizeText(rawTargetTitle));
        const candidateHasVersion = versionRe.test(rawCandidateNorm);
        if (candidateHasVersion && !expectedHasVersion) continue;
        if (expectedHasVersion && expectedTitleNorm !== candidateTitleNorm && !candidateHasVersion) continue;

        if (primaryArtistNorm && directArtistScore < 0.5 && !artistInTitle) continue;
        const candDurationMs = t.full_duration || t.duration || 0;
        if (targetDurationMs > 0 && candDurationMs > 0 && Math.abs(targetDurationMs - candDurationMs) > 15000) {
          continue;
        }
      }

      const effectiveTitle = artistInTitle
        ? stripArtistFromTitle(candidateTitleNorm, primaryArtistNorm) || candidateTitleNorm
        : candidateTitleNorm;
      const titleScore = compareStrings(expectedTitleNorm, effectiveTitle);
      if (verifyRecording && titleScore < 0.55) continue;

      const effectiveArtistScore = artistInTitle ? Math.max(directArtistScore, 0.85) : directArtistScore;
      const candDurationMs = t.full_duration || t.duration || 0;
      let score = 0;
      score += titleScore * 50;
      score += effectiveArtistScore * 30;
      score += (targetDurationMs > 0 && candDurationMs > 0 ? compareDuration(targetDurationMs, candDurationMs) : 0.7) * 20;

      if (score > bestScore) {
        bestScore = score;
        bestTrack = t;
      }
    }

    const threshold = typeof minScore === 'number' ? minScore : 60;
    return bestScore >= threshold ? bestTrack : null;
  }

  function isFullPlayableTrack(track) {
    if (!track || track.streamable === false) return false;
    if (track.access && track.access !== 'playable') return false;
    if (/^(?:SNIP|BLOCK)$/i.test(String(track.policy || ''))) return false;
    return true;
  }

  function transcodingFormat(transcoding) {
    const mime = String((transcoding.format && transcoding.format.mime_type) || '').toLowerCase();
    const preset = String(transcoding.preset || '').toLowerCase();
    if (/mpeg|mp3/.test(mime) || /^mp3_/.test(preset)) return 'mp3';
    if (/aac|mp4|mp4a/.test(mime) || /^aac_/.test(preset)) return 'm4a';
    if (/opus/.test(mime) || /^opus_/.test(preset)) return 'opus';
    return '';
  }

  function normalizePreferredFormat(quality) {
    const q = String(quality || '').trim().toLowerCase();
    if (!q || q === 'high' || q === 'lossless' || q === 'best') return '';
    if (q === 'aac' || q === 'm4a') return 'm4a';
    if (q === 'mp3' || q === 'opus') return q;
    return '';
  }

  function parseTranscodingBitrate(transcoding, resolvedUrl) {
    const preset = String((transcoding && transcoding.preset) || '').toLowerCase();
    const match = preset.match(/_(\d+)k/);
    if (match) {
      const kbps = Number(match[1]);
      if (Number.isFinite(kbps) && kbps > 0) return kbps;
    }
    const urlMatch = String(resolvedUrl || '').match(/\.(\d{2,3})\.(?:mp3|m4a|aac|opus)(?:[?#]|$)/i);
    if (urlMatch) {
      const kbps = Number(urlMatch[1]);
      if (Number.isFinite(kbps) && kbps > 0) return kbps;
    }
    if (/^mp3_(?:0|1|standard)/.test(preset)) return 128;
    if (/^opus_0/.test(preset)) return 64;
    if (/^(?:aac_(?:0|1|standard|sq)|abr_sq)/.test(preset)) return 160;
    return undefined;
  }

  function rankTranscodings(transcodings, quality) {
    const preferFormat = normalizePreferredFormat(quality);
    const ranked = [];

    for (let i = 0; i < transcodings.length; i++) {
      const t = transcodings[i];
      if (!t || !t.url || !t.format || t.snipped || /preview/i.test(t.preset || '')) continue;
      const protocol = t.format.protocol;
      if (protocol !== 'progressive' && protocol !== 'hls') continue;

      const format = transcodingFormat(t);
      if (!format) continue;

      // Always prefer progressive HTTPS streams so Audion uses its native rodio engine,
      // and fall back to HLS when SoundCloud only provides segmented playlists.
      let score = protocol === 'progressive' ? 1000 : 0;
      score += format === 'mp3' ? 50 : format === 'm4a' ? 45 : 35;
      if (preferFormat && format === preferFormat) score += 100;

      const bitrate = parseTranscodingBitrate(t) || 0;
      score += Math.min(320, bitrate) / 100;
      if (t.quality === 'hq') score += 5;

      ranked.push({ value: t, score });
    }

    ranked.sort((a, b) => b.score - a.score);
    return ranked.map((item) => item.value);
  }

  function extractClientIdFromText(body) {
    if (!body) return null;
    let cidMatch = body.match(/["']?client_id["']?\s*[:=]\s*["']([a-zA-Z0-9]{32})["']/);
    if (!cidMatch) {
      cidMatch = body.match(/\("client_id=([a-zA-Z0-9]{32})"\)/);
    }
    if (!cidMatch) {
      const idx = body.indexOf('client_id=');
      if (idx !== -1) {
        const candidate = body.substring(idx + 10, idx + 42);
        if (/^[a-zA-Z0-9]{32}$/.test(candidate)) {
          return candidate;
        }
      }
    }
    return cidMatch ? cidMatch[1] : null;
  }

  function cleanIdPrefix(id, typeHint) {
    let raw = String(id || '').trim();
    if (!raw) return '';
    if (typeHint === 'album' && raw.startsWith('title-')) {
      return raw;
    }
    if (typeHint === 'artist' && raw.startsWith('name-')) {
      return raw;
    }
    raw = raw.replace(/^soundcloud:\/\//i, '').replace(/^soundcloud:/i, '');
    if (typeHint === 'track') raw = raw.replace(/^track-/, '');
    if (typeHint === 'album') raw = raw.replace(/^(?:album|playlist)-/, '');
    if (typeHint === 'artist') raw = raw.replace(/^artist-/, '');
    return raw.trim();
  }

  const SoundCloudPlugin = {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    version: PROVIDER_VERSION,
    description: 'SoundCloud stream and metadata providers for tracks, albums, playlists, and artists.',
    api: null,
    _clientId: null,
    _clientIdExpiry: 0,
    _scVersion: null,
    _storageLoaded: false,
    _clientIdPromise: null,
    _trackCache: new Map(),

    async init(api) {
      this.api = api;
      await this._loadCachedClientId();

      if (api.metadata && typeof api.metadata.registerProvider === 'function') {
        api.metadata.registerProvider({
          id: PROVIDER_ID,
          name: PROVIDER_NAME,
          version: PROVIDER_VERSION,
          description: 'Search SoundCloud tracks, albums, and artists.',
          search: (query, type, page) => this.search(query, type, page),
          getTrack: (id) => this.getTrack(id),
          getAlbum: (id) => this.getAlbum(id),
          getArtist: (id) => this.getArtist(id)
        });
      }

      if (api.stream && typeof api.stream.registerProvider === 'function') {
        api.stream.registerProvider({
          id: PROVIDER_ID,
          name: PROVIDER_NAME,
          version: PROVIDER_VERSION,
          description: 'Stream full progressive or HLS audio from SoundCloud.',
          getStream: (songId, quality) => this.getStream(songId, quality),
          resolveByQuery: (track, quality) => this.resolveByQuery(track, quality)
        });
      }

      console.log(`[${PROVIDER_NAME}] Initialized providers`);
    },

    start() {},

    stop() {},

    destroy() {
      if (this.api) {
        if (this.api.metadata && typeof this.api.metadata.unregisterProvider === 'function') {
          this.api.metadata.unregisterProvider(PROVIDER_ID);
        }
        if (this.api.stream && typeof this.api.stream.unregisterProvider === 'function') {
          this.api.stream.unregisterProvider(PROVIDER_ID);
        }
      }
      this._trackCache.clear();
      this._clientIdPromise = null;
      this.api = null;
      console.log(`[${PROVIDER_NAME}] Destroyed providers`);
    },

    async _fetch(url, opts) {
      if (this.api && typeof this.api.fetch === 'function') {
        return await this.api.fetch(url, opts);
      }
      return await fetch(url, opts);
    },

    async _loadCachedClientId() {
      if (this._storageLoaded) return;
      this._storageLoaded = true;
      if (!this.api || !this.api.storage || typeof this.api.storage.get !== 'function') return;
      try {
        const saved = await this.api.storage.get(CLIENT_ID_STORAGE_KEY);
        if (saved && saved.clientId && saved.clientIdExpiry && Date.now() < saved.clientIdExpiry) {
          this._clientId = saved.clientId;
          this._clientIdExpiry = saved.clientIdExpiry;
          this._scVersion = saved.scVersion || null;
        }
      } catch (e) {
        console.debug('[SC] Failed to read cached client_id:', e);
      }
    },

    async _persistClientId() {
      if (!this.api || !this.api.storage || typeof this.api.storage.set !== 'function') return;
      try {
        await this.api.storage.set(CLIENT_ID_STORAGE_KEY, {
          clientId: this._clientId,
          clientIdExpiry: this._clientIdExpiry,
          scVersion: this._scVersion
        });
      } catch (e) {
        console.debug('[SC] Failed to persist client_id:', e);
      }
    },

    _trackCacheGet(trackId) {
      const entry = this._trackCache.get(String(trackId));
      if (!entry) return null;
      if (Date.now() > entry.expiresAt) {
        this._trackCache.delete(String(trackId));
        return null;
      }
      return entry.value;
    },

    _trackCacheSet(trackId, value) {
      const key = String(trackId);
      if (this._trackCache.has(key)) this._trackCache.delete(key);
      this._trackCache.set(key, {
        value,
        expiresAt: Date.now() + TRACK_CACHE_TTL_MS
      });
      while (this._trackCache.size > TRACK_CACHE_MAX_ENTRIES) {
        this._trackCache.delete(this._trackCache.keys().next().value);
      }
      return value;
    },

    async _httpGetText(url, headers) {
      let resp = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          resp = await this._fetch(url, { method: 'GET', headers: headers || {} });
          const text = resp && typeof resp.text === 'function' ? await resp.text() : '';
          const status = resp ? resp.status : 0;
          const result = {
            ok: Boolean(resp && resp.ok),
            status,
            headers: (resp && resp.headers) || {},
            body: text
          };
          const retryable = status === 408 || status >= 500 || status === 0;
          if (attempt === 1 || !retryable) return result;
        } catch (err) {
          if (attempt === 1) {
            return { ok: false, status: 0, headers: {}, body: '', error: err && err.message ? err.message : String(err) };
          }
        }
        await sleep(250);
      }
      return { ok: false, status: 0, headers: {}, body: '', error: 'request failed' };
    },

    async _fetchClientId() {
      console.log('[SC] Fetching SoundCloud client_id...');
      const pageResp = await this._httpGetText('https://soundcloud.com/', {
        'User-Agent': randomUserAgent()
      });

      if (!pageResp || pageResp.error || pageResp.status !== 200) {
        throw new Error('Failed to fetch soundcloud.com: ' + responseErrorLabel(pageResp));
      }

      const body = pageResp.body || '';
      const versionMatch = body.match(/__sc_version="(\d{10})"/);
      if (versionMatch) {
        const newVersion = versionMatch[1];
        if (newVersion === this._scVersion && this._clientId) {
          this._clientIdExpiry = Date.now() + CLIENT_ID_TTL_MS;
          await this._persistClientId();
          return this._clientId;
        }
        this._scVersion = newVersion;
      }

      const directId = extractClientIdFromText(body);
      if (directId) {
        this._clientId = directId;
        this._clientIdExpiry = Date.now() + CLIENT_ID_TTL_MS;
        await this._persistClientId();
        return this._clientId;
      }

      let scriptMatches = body.match(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g);
      if (!scriptMatches) {
        scriptMatches = body.match(/src="(https:\/\/[^"]*sndcdn\.com[^"]*\.js)"/g);
      }

      let lastBundleError = null;
      if (scriptMatches) {
        for (let i = scriptMatches.length - 1; i >= 0 && i >= scriptMatches.length - 8; i--) {
          const srcMatch = scriptMatches[i].match(/src="([^"]+)"/);
          if (!srcMatch) continue;
          const bundleUrl = srcMatch[1];
          try {
            const bundleResp = await this._httpGetText(bundleUrl, {
              'User-Agent': randomUserAgent()
            });
            if (bundleResp && !bundleResp.error && bundleResp.status === 200) {
              const cid = extractClientIdFromText(bundleResp.body || '');
              if (cid) {
                this._clientId = cid;
                this._clientIdExpiry = Date.now() + CLIENT_ID_TTL_MS;
                await this._persistClientId();
                return this._clientId;
              }
            } else {
              lastBundleError = responseErrorLabel(bundleResp);
            }
          } catch (err) {
            lastBundleError = err && err.message ? err.message : String(err);
          }
        }
      }

      throw new Error(
        'Could not find SoundCloud client_id in page or JS bundles' +
          (lastBundleError ? ': ' + lastBundleError : '')
      );
    },

    async _ensureClientId(forceRefresh) {
      await this._loadCachedClientId();
      if (!forceRefresh && this._clientId && Date.now() < this._clientIdExpiry) {
        return this._clientId;
      }
      if (!this._clientIdPromise) {
        this._clientIdPromise = this._fetchClientId().finally(() => {
          this._clientIdPromise = null;
        });
      }
      return await this._clientIdPromise;
    },

    async _scGet(path, extraParams) {
      await this._ensureClientId(false);

      const buildUrl = () => {
        const sep = path.indexOf('?') === -1 ? '?' : '&';
        let url = SC_API + '/' + path + sep + 'client_id=' + encodeURIComponent(this._clientId);
        if (extraParams) url += '&' + extraParams;
        return url;
      };

      const headers = {
        'User-Agent': randomUserAgent(),
        'Accept': 'application/json'
      };

      let resp = await this._httpGetText(buildUrl(), headers);
      if (resp.status === 401 || resp.status === 403) {
        console.log('[SC] Authorization rejected, refreshing client_id...');
        this._clientId = null;
        this._clientIdExpiry = 0;
        await this._ensureClientId(true);
        resp = await this._httpGetText(buildUrl(), {
          'User-Agent': randomUserAgent(),
          'Accept': 'application/json'
        });
      }

      if (!resp || resp.error || resp.status !== 200) {
        throw new Error('SoundCloud API failed: ' + responseErrorLabel(resp));
      }

      return JSON.parse(resp.body);
    },

    async _scResolve(url) {
      return await this._scGet('resolve?url=' + encodeURIComponent(url));
    },

    _normalizeTrack(track, overrides) {
      if (!track || !track.id) return null;
      const user = track.user || {};
      const pub = track.publisher_metadata || {};
      const extId = String(track.id);
      const durationMs = track.full_duration || track.duration || 0;
      const durationSec = durationMs > 0 ? Math.round(durationMs / 1000) : 0;

      const coverURL = hiResArtwork(track.artwork_url) || hiResArtwork(user.avatar_url) || undefined;
      const releaseDate = formatDate(track.display_date || track.created_at) || undefined;
      const artistName = pub.artist || track.metadata_artist || user.username || 'Unknown Artist';
      const albumTitle = (overrides && overrides.album) || pub.album_title || pub.release_title || '';
      const albumId = (overrides && overrides.album_id) || undefined;

      return {
        id: 'track-' + extId,
        external_id: extId,
        source_type: SOURCE_TYPE,
        provider_id: PROVIDER_ID,
        title: track.title || 'Unknown Title',
        artist: artistName,
        artist_id: user.id ? String(user.id) : undefined,
        album: albumTitle,
        album_id: albumId,
        duration: durationSec,
        duration_ms: durationMs,
        cover_url: coverURL,
        track_number: (overrides && overrides.track_number) || 1,
        disc_number: 1,
        genre: track.genre || undefined,
        release_date: releaseDate,
        isrc: pub.isrc || track.isrc || undefined,
        external_urls: track.permalink_url || undefined
      };
    },

    _normalizeAlbum(playlist) {
      if (!playlist || !playlist.id) return null;
      const user = playlist.user || {};
      const isAlbum = Boolean(
        playlist.is_album ||
          playlist.set_type === 'album' ||
          playlist.set_type === 'ep' ||
          playlist.set_type === 'compilation' ||
          playlist.set_type === 'single'
      );
      const coverURL = hiResArtwork(playlist.artwork_url) || hiResArtwork(user.avatar_url) || undefined;
      const releaseDate = formatDate(playlist.display_date || playlist.published_at || playlist.created_at);
      const albumId = String(playlist.id);

      return {
        id: albumId,
        album_id: albumId,
        title: playlist.title || 'Unknown Album',
        artist: user.username || 'Unknown Artist',
        artist_id: user.id ? String(user.id) : undefined,
        cover_url: coverURL,
        year: extractYear(releaseDate),
        release_date: releaseDate || undefined,
        track_count: playlist.track_count || 0,
        release_type: playlist.set_type || (isAlbum ? 'album' : 'playlist'),
        genres: playlist.genre ? [playlist.genre] : undefined,
        external_urls: playlist.permalink_url || undefined,
        provider_id: PROVIDER_ID,
        source_type: SOURCE_TYPE
      };
    },

    _normalizeArtist(user) {
      if (!user || !user.id) return null;
      const artistId = String(user.id);
      const avatarURL = hiResArtwork(user.avatar_url) || undefined;
      return {
        id: artistId,
        artist_id: artistId,
        name: user.username || user.full_name || 'Unknown Artist',
        avatar_url: avatarURL,
        followers: user.followers_count || 0,
        external_urls: user.permalink_url || undefined,
        provider_id: PROVIDER_ID,
        source_type: SOURCE_TYPE
      };
    },

    async _fetchTrackData(trackId) {
      const cleanId = cleanIdPrefix(trackId, 'track');
      if (!cleanId) throw new Error('Missing SoundCloud track ID');

      if (/^https?:\/\//i.test(cleanId)) {
        const resolved = await this._scResolve(cleanId);
        if (!resolved || resolved.kind !== 'track') {
          throw new Error('URL does not point to a SoundCloud track');
        }
        return this._trackCacheSet(resolved.id, resolved);
      }

      const cached = this._trackCacheGet(cleanId);
      if (cached) return cached;

      const data = await this._scGet('tracks/' + encodeURIComponent(cleanId));
      if (data && data.id) {
        this._trackCacheSet(data.id, data);
      }
      return data;
    },

    async search(query, type = 'all', page = 1) {
      const cleanQuery = String(query || '').trim();
      if (!cleanQuery) return { tracks: [], albums: [], artists: [] };

      try {
        await this._ensureClientId(false);
        const pageNum = Math.max(1, Number(page) || 1);
        const isAll = !type || type === 'all';
        const limit = isAll ? 20 : 25;
        const offset = (pageNum - 1) * limit;

        const jobs = [];
        if (isAll || type === 'track') {
          jobs.push(
            this._scGet(
              'search/tracks?q=' + encodeURIComponent(cleanQuery),
              'limit=' + limit + '&offset=' + offset + '&access=playable'
            )
              .then((data) => ({ kind: 'track', items: (data && data.collection) || [] }))
              .catch(() => ({ kind: 'track', items: [] }))
          );
        }
        if (isAll || type === 'album') {
          const albumLimit = isAll ? 10 : limit;
          jobs.push(
            this._scGet(
              'search/albums?q=' + encodeURIComponent(cleanQuery),
              'limit=' + albumLimit + '&offset=' + (isAll ? (pageNum - 1) * albumLimit : offset)
            )
              .then((data) => ({ kind: 'album', items: (data && data.collection) || [] }))
              .catch(() => ({ kind: 'album', items: [] }))
          );
        }
        if (isAll || type === 'artist') {
          const artistLimit = isAll ? 10 : limit;
          jobs.push(
            this._scGet(
              'search/users?q=' + encodeURIComponent(cleanQuery),
              'limit=' + artistLimit + '&offset=' + (isAll ? (pageNum - 1) * artistLimit : offset)
            )
              .then((data) => ({ kind: 'artist', items: (data && data.collection) || [] }))
              .catch(() => ({ kind: 'artist', items: [] }))
          );
        }

        const responses = await Promise.all(jobs);
        const tracks = [];
        const albums = [];
        const artists = [];

        for (const res of responses) {
          if (res.kind === 'track') {
            const ordered = [
              ...res.items.filter((item) => isFullPlayableTrack(item)),
              ...res.items.filter((item) => !isFullPlayableTrack(item))
            ];
            for (const item of ordered) {
              if (item && item.id) this._trackCacheSet(item.id, item);
              const t = this._normalizeTrack(item);
              if (t) tracks.push(t);
            }
          } else if (res.kind === 'album') {
            for (const item of res.items) {
              const a = this._normalizeAlbum(item);
              if (a) albums.push(a);
            }
          } else if (res.kind === 'artist') {
            for (const item of res.items) {
              const ar = this._normalizeArtist(item);
              if (ar) artists.push(ar);
            }
          }
        }

        return { tracks, albums, artists };
      } catch (err) {
        console.error('[SC] search error:', err && err.message ? err.message : err);
        return { tracks: [], albums: [], artists: [] };
      }
    },

    async getTrack(id) {
      try {
        const data = await this._fetchTrackData(id);
        return this._normalizeTrack(data);
      } catch (err) {
        console.warn('[SC] getTrack failed:', err && err.message ? err.message : err);
        return null;
      }
    },

    async getAlbum(id) {
      try {
        let cleanId = cleanIdPrefix(id, 'album');
        if (!cleanId) return null;

        let playlistData = null;
        if (cleanId.startsWith('title-')) {
          const titleQuery = decodeURIComponent(cleanId.slice('title-'.length)).trim();
          if (!titleQuery) return null;
          const searchData = await this._scGet(
            'search/albums?q=' + encodeURIComponent(titleQuery),
            'limit=5'
          );
          const first = searchData && searchData.collection && searchData.collection[0];
          if (!first || !first.id) return null;
          cleanId = String(first.id);
        } else if (/^https?:\/\//i.test(cleanId)) {
          playlistData = await this._scResolve(cleanId);
          if (!playlistData || playlistData.kind !== 'playlist') return null;
        }

        if (!playlistData) {
          if (!/^\d+$/.test(cleanId)) return null;
          playlistData = await this._scGet('playlists/' + cleanId + '?representation=full');
        }

        const albumInfo = this._normalizeAlbum(playlistData);
        if (!albumInfo) return null;

        const rawTracks = Array.isArray(playlistData.tracks) ? playlistData.tracks : [];
        const needFullFetch = [];
        for (const t of rawTracks) {
          if (t && !t.title && t.id) {
            needFullFetch.push(t.id);
          }
        }

        const fetchedById = new Map();
        if (needFullFetch.length > 0) {
          const batchJobs = [];
          for (let b = 0; b < needFullFetch.length; b += 50) {
            const batch = needFullFetch.slice(b, b + 50);
            batchJobs.push(
              this._scGet('tracks?ids=' + batch.join(','))
                .then((items) => {
                  if (Array.isArray(items)) {
                    for (const fullTrack of items) {
                      if (fullTrack && fullTrack.id) {
                        this._trackCacheSet(fullTrack.id, fullTrack);
                        fetchedById.set(String(fullTrack.id), fullTrack);
                      }
                    }
                  }
                })
                .catch(() => {})
            );
          }
          await Promise.all(batchJobs);
        }

        const tracks = [];
        for (let i = 0; i < rawTracks.length; i++) {
          const item = rawTracks[i];
          if (!item) continue;
          const full = item.title ? item : fetchedById.get(String(item.id));
          if (!full) continue;
          if (item.title && full.id) this._trackCacheSet(full.id, full);
          const formatted = this._normalizeTrack(full, {
            album: albumInfo.title,
            album_id: albumInfo.id,
            track_number: tracks.length + 1
          });
          if (formatted) tracks.push(formatted);
        }

        albumInfo.tracks = tracks;
        albumInfo.track_count = tracks.length || albumInfo.track_count;
        return albumInfo;
      } catch (err) {
        console.warn('[SC] getAlbum failed:', err && err.message ? err.message : err);
        return null;
      }
    },

    async getArtist(id) {
      try {
        let cleanId = cleanIdPrefix(id, 'artist');
        if (!cleanId) return null;

        let userData = null;
        if (cleanId.startsWith('name-') || !/^\d+$/.test(cleanId)) {
          if (/^https?:\/\//i.test(cleanId)) {
            userData = await this._scResolve(cleanId);
            if (!userData || userData.kind !== 'user') return null;
            cleanId = String(userData.id);
          } else {
            const query = decodeURIComponent(cleanId.replace(/^name-/, '')).trim();
            if (!query) return null;
            const searchRes = await this._scGet(
              'search/users?q=' + encodeURIComponent(query),
              'limit=3'
            );
            const candidates = (searchRes && searchRes.collection) || [];
            if (!candidates.length) return null;
            const exact =
              candidates.find((c) => normalizeText(c.username) === normalizeText(query)) || candidates[0];
            userData = exact;
            cleanId = String(exact.id);
          }
        }

        const [resolvedUser, tracksData, albumsData] = await Promise.all([
          userData ? Promise.resolve(userData) : this._scGet('users/' + cleanId),
          this._scGet('users/' + cleanId + '/toptracks', 'limit=20').catch(() =>
            this._scGet('users/' + cleanId + '/tracks', 'limit=20').catch(() => null)
          ),
          this._scGet('users/' + cleanId + '/albums', 'limit=50').catch(() => null)
        ]);

        const artistInfo = this._normalizeArtist(resolvedUser);
        if (!artistInfo) return null;

        const rawTopTracks = (tracksData && tracksData.collection) || (Array.isArray(tracksData) ? tracksData : []);
        const tracks = [];
        for (const t of rawTopTracks) {
          if (t && t.id) this._trackCacheSet(t.id, t);
          const formatted = this._normalizeTrack(t);
          if (formatted) tracks.push(formatted);
        }

        const rawAlbums = (albumsData && albumsData.collection) || (Array.isArray(albumsData) ? albumsData : []);
        const albums = [];
        for (const a of rawAlbums) {
          const formatted = this._normalizeAlbum(a);
          if (formatted) albums.push(formatted);
        }

        return {
          ...artistInfo,
          tracks,
          albums
        };
      } catch (err) {
        console.warn('[SC] getArtist failed:', err && err.message ? err.message : err);
        return null;
      }
    },

    async _resolveStreamURL(transcoding, trackData) {
      let currentTrack = trackData;

      for (let attempt = 0; attempt < 2; attempt++) {
        await this._ensureClientId(false);
        const parsed = new URL(transcoding.url);
        const params = new URLSearchParams(parsed.search || '');
        params.set('client_id', this._clientId);
        if (currentTrack.track_authorization) {
          params.set('track_authorization', currentTrack.track_authorization);
        }
        const endpoint = parsed.origin + parsed.pathname + '?' + params.toString() + (parsed.hash || '');

        const resp = await this._httpGetText(endpoint, {
          'User-Agent': randomUserAgent(),
          'Accept': 'application/json'
        });

        if (resp && !resp.error && resp.status === 200) {
          const data = JSON.parse(resp.body || '{}');
          if (data && data.url) {
            return data.url;
          }
          throw new Error('SoundCloud returned no stream URL');
        }

        if (attempt === 0 && resp && (resp.status === 401 || resp.status === 403)) {
          this._clientId = null;
          this._clientIdExpiry = 0;
          await this._ensureClientId(true);
          currentTrack = await this._scGet('tracks/' + encodeURIComponent(String(currentTrack.id)));
          if (currentTrack && currentTrack.id) {
            this._trackCacheSet(currentTrack.id, currentTrack);
          }
          if (!isFullPlayableTrack(currentTrack)) {
            throw new Error('SoundCloud track is no longer playable');
          }
          continue;
        }

        throw new Error('SoundCloud stream request failed: ' + responseErrorLabel(resp));
      }

      return null;
    },

    async _resolveFromTrackData(trackData, quality) {
      if (!isFullPlayableTrack(trackData)) {
        return null;
      }

      const rawTranscodings = (trackData.media && trackData.media.transcodings) || [];
      const candidates = rankTranscodings(rawTranscodings, quality);
      if (candidates.length === 0) {
        return null;
      }

      let lastErr = null;
      for (const candidate of candidates) {
        try {
          const url = await this._resolveStreamURL(candidate, trackData);
          if (!url) continue;
          const isHls = candidate.format && candidate.format.protocol === 'hls';
          const format = isHls ? 'hls' : transcodingFormat(candidate);
          const bitrate = parseTranscodingBitrate(candidate, url);
          return {
            url,
            format: format || undefined,
            ...(bitrate ? { bitrate } : {})
          };
        } catch (err) {
          lastErr = err;
        }
      }

      if (lastErr) {
        console.warn('[SC] Transcoding candidates failed:', lastErr && lastErr.message ? lastErr.message : lastErr);
      }
      return null;
    },

    async getStream(songId, quality) {
      try {
        const cleanId = cleanIdPrefix(songId, 'track');
        if (!cleanId) return null;
        if (!/^\d+$/.test(cleanId) && !/^https?:\/\//i.test(cleanId)) {
          return null;
        }
        const trackData = await this._fetchTrackData(cleanId);
        if (!trackData) return null;
        return await this._resolveFromTrackData(trackData, quality);
      } catch (err) {
        console.warn('[SC] getStream failed:', err && err.message ? err.message : err);
        return null;
      }
    },

    async resolveByQuery(track, quality) {
      try {
        const trackObj = typeof track === 'string' ? { title: track, artist: '' } : track || {};
        const trackName = String(trackObj.title || '').trim();
        const artistName = String(trackObj.artist || '').trim();
        const query = (trackName + ' ' + artistName).trim();
        if (!query) return null;

        await this._ensureClientId(false);

        const durationSec = Number(trackObj.duration) || 0;
        const durationMs =
          Number(trackObj.duration_ms) || (durationSec > 0 ? durationSec * 1000 : 0);

        const primaryArtist = extractPrimaryArtist(artistName);
        const strippedTitle = stripTrackTitleAnnotations(trackName);
        const queries = [query];
        if (strippedTitle && (strippedTitle !== trackName || primaryArtist !== artistName)) {
          const cleanQuery = (strippedTitle + ' ' + primaryArtist).trim();
          if (cleanQuery && !queries.includes(cleanQuery)) queries.push(cleanQuery);
        }

        for (const q of queries) {
          const data = await this._scGet(
            'search/tracks?q=' + encodeURIComponent(q),
            'limit=15&access=playable'
          );
          const items = (data && data.collection) || [];
          const best = findBestMatch(items, trackName, artistName, durationMs, 60, true);
          if (best && isFullPlayableTrack(best)) {
            this._trackCacheSet(best.id, best);
            const stream = await this._resolveFromTrackData(best, quality);
            if (stream && stream.url) return stream;
          }
        }

        return null;
      } catch (err) {
        console.warn('[SC] resolveByQuery failed:', err && err.message ? err.message : err);
        return null;
      }
    }
  };

  if (typeof Audion !== 'undefined' && typeof Audion.register === 'function') {
    Audion.register(SoundCloudPlugin);
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.SoundCloudPlugin = SoundCloudPlugin;
    globalThis.AudionPlugin = SoundCloudPlugin;
  }
  if (typeof window !== 'undefined') {
    window.SoundCloudPlugin = SoundCloudPlugin;
    window.AudionPlugin = SoundCloudPlugin;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SoundCloudPlugin;
  }
})();
