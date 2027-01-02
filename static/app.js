// StreamSync Frontend: Unified Dual-Track Player (Web/Electron + Native Android ExoPlayer Bridge)
// + RTT-Compensated Watch-Party Room Synchronization & Buffering Barrier

const form = document.getElementById("extract-form");
const urlInput = document.getElementById("url-input");
const extractBtn = document.getElementById("extract-btn");
const directVideoInput = document.getElementById("direct-video-input");
const directAudioInput = document.getElementById("direct-audio-input");
const directPlayBtn = document.getElementById("direct-play-btn");
const statusBox = document.getElementById("status-box");

const extractCard = document.getElementById("extract-card");
const playerSection = document.getElementById("player-section");
const tracksSection = document.getElementById("tracks-section");
const mediaTitle = document.getElementById("media-title");
const mediaExtractor = document.getElementById("media-extractor");
const mediaDuration = document.getElementById("media-duration");
const mediaLive = document.getElementById("media-live");
const nowPlayingEl = document.getElementById("now-playing");
const syncIndicator = document.getElementById("sync-indicator");
const roomStatusStrip = document.getElementById("room-status-strip");
const roomSyncLog = document.getElementById("room-sync-log");
const bufferBarrierBanner = document.getElementById("buffer-barrier-banner");
const waitingHostBanner = document.getElementById("waiting-host-banner");

const videoEl = document.getElementById("video-player");
const audioEl = document.getElementById("audio-player");
const playerStage = document.getElementById("player-stage");
const autoplayOverlay = document.getElementById("autoplay-overlay");
const btnSeekBack10 = document.getElementById("btn-seek-back-10");
const btnSeekFwd10 = document.getElementById("btn-seek-fwd-10");
const btnOverlayPlay = document.getElementById("btn-overlay-play");
const manifestAudioBar = document.getElementById("manifest-audio-bar");
const manifestAudioSelect = document.getElementById("manifest-audio-select");

const pairControls = document.getElementById("pair-controls");
const pairVideoSelect = document.getElementById("pair-video-select");
const pairAudioSelect = document.getElementById("pair-audio-select");
const pairPlayBtn = document.getElementById("pair-play-btn");

// Room UI elements
const roomStatusBadge = document.getElementById("room-status-badge");
const rttBadge = document.getElementById("rtt-badge");
const nicknameInput = document.getElementById("nickname-input");
const roomCodeInput = document.getElementById("room-code-input");
const joinRoomBtn = document.getElementById("join-room-btn");
const createRoomBtn = document.getElementById("create-room-btn");
const inviteRoomBtn = document.getElementById("invite-room-btn");
const toggleSidebarBtn = document.getElementById("toggle-sidebar-btn");
const leaveRoomBtn = document.getElementById("leave-room-btn");
const webGuideBtn = document.getElementById("web-guide-btn");
const webGuidePanel = document.getElementById("web-guide-panel");
const webGuideClose = document.getElementById("web-guide-close");
let userCollapsedSidebar = false;

const roomSidebar = document.getElementById("room-sidebar");
const sidebarRoomCode = document.getElementById("sidebar-room-code");
const memberCount = document.getElementById("member-count");
const memberList = document.getElementById("member-list");
const controlModeLabel = document.getElementById("control-mode-label");
const toggleControlModeBtn = document.getElementById("toggle-control-mode-btn");
const chatMessages = document.getElementById("chat-messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");

// Detect Native Android Media3 ExoPlayer Bridge & Electron Desktop Proxy
const hasNativeAndroidPlayer = Boolean(
  window.AndroidNativePlayer &&
    typeof window.AndroidNativePlayer.isAvailable === "function" &&
    window.AndroidNativePlayer.isAvailable()
);
const hasDesktopProxy = Boolean(
  window.StreamSyncDesktop &&
    typeof window.StreamSyncDesktop.registerStreamHeaders === "function"
);
const myClientType = hasNativeAndroidPlayer
  ? "native_android"
  : hasDesktopProxy
    ? "native_desktop"
    : "web_browser";
const webrtcShareBtn = document.getElementById("webrtc-share-btn");

if (hasNativeAndroidPlayer) {
  // Native ExoPlayer renders above roomWebView; never show a duplicate HTML5 player card below it!
  playerSection.classList.add("hidden");
  videoEl.classList.add("hidden");
}

let hlsVideoInstance = null;
let dashVideoInstance = null;
let hlsAudioInstance = null;
let dashAudioInstance = null;

let dualSyncActive = false;
let canonicalPlaybackRate = 1.0;
let videoBuffering = false;
let audioBuffering = false;
let hasReachedReadyForMedia = false;
let pausedByBarrier = false;
let currentData = null;
let lastLoadedPlayback = null;
let lastLoadedTitle = "";
let lastLoadedSourceUrl = "";
let lastLoadedStreamHint = null;
let lastKnownRoomSync = null;
let hasAttemptedGuestExtraction = false;
let pendingMediaBroadcast = null;
let currentProxyFallbackTried = false;
let pendingInitialSync = null;
let videoMetadataReady = false;
let audioMetadataReady = false;
let audioReadyFallbackTimer = null;
let lastAudioSeekCorrectionPerf = 0;

// Room WebSocket & Clock Sync state
let ws = null;
let currentRoomId = null;
let intendedRoomId = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let myClientId = null;
let roomHostId = null;
let roomControlMode = "everyone";
let lastAppliedSyncSeq = -1;
let suppressRoomSync = false;
let suppressTimer = null;

let serverClockOffsetSec = 0;
let hasClockSample = false;
let rttMs = 0;
let pingIntervalId = null;
let heartbeatIntervalId = null;
let localDriftIntervalId = null;

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

nicknameInput.value = localStorage.getItem("streamsync_nick") || "";
nicknameInput.addEventListener("change", () => {
  localStorage.setItem("streamsync_nick", nicknameInput.value.trim());
});

function setStatus(message, isError = false) {
  statusBox.textContent = message;
  statusBox.classList.remove("hidden", "error");
  if (isError) statusBox.classList.add("error");
}

function clearStatus() {
  statusBox.classList.add("hidden");
  statusBox.textContent = "";
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "";
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function formatBytes(bytes) {
  if (!bytes) return "";
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function estimatedServerNowSec() {
  return Date.now() / 1000 + serverClockOffsetSec;
}

function projectPosition(position, isPlaying, playbackRate, serverTs) {
  const basePos = typeof position === "number" ? Math.max(0, position) : 0;
  if (!isPlaying || !serverTs) return basePos;
  const transit = Math.max(0, Math.min(5.0, estimatedServerNowSec() - serverTs));
  return basePos + transit * (playbackRate || 1.0);
}

function getActivePlaybackState() {
  if (hasNativeAndroidPlayer && window.__nativePlayerState) {
    const st = window.__nativePlayerState;
    return {
      isPlaying: Boolean(st.is_playing),
      position: Number(st.position || 0),
      playbackRate: Number(st.playback_rate || canonicalPlaybackRate || 1.0),
      buffering: Boolean(st.buffering),
    };
  }
  return {
    isPlaying: !videoEl.paused && !pausedByBarrier,
    position: Number(videoEl.currentTime || 0),
    playbackRate: Number(canonicalPlaybackRate || videoEl.playbackRate || 1.0),
    buffering: videoBuffering || (dualSyncActive && audioBuffering),
  };
}

// ---------- Unified Player (Native ExoPlayer Bridge + Upgraded Web Dual-HLS/DASH Player) ----------

function resetWebPlayers() {
  dualSyncActive = false;
  videoBuffering = false;
  audioBuffering = false;
  hasReachedReadyForMedia = false;
  pausedByBarrier = false;
  canonicalPlaybackRate = 1.0;
  videoMetadataReady = false;
  audioMetadataReady = false;
  pendingInitialSync = null;
  clearTimeout(audioReadyFallbackTimer);

  if (autoplayOverlay) autoplayOverlay.classList.add("hidden");
  syncIndicator.classList.add("hidden");
  manifestAudioBar.classList.add("hidden");
  manifestAudioSelect.innerHTML = "";
  if (localDriftIntervalId) {
    clearInterval(localDriftIntervalId);
    localDriftIntervalId = null;
  }

  if (hlsVideoInstance) {
    hlsVideoInstance.destroy();
    hlsVideoInstance = null;
  }
  if (dashVideoInstance) {
    dashVideoInstance.reset();
    dashVideoInstance = null;
  }
  if (hlsAudioInstance) {
    hlsAudioInstance.destroy();
    hlsAudioInstance = null;
  }
  if (dashAudioInstance) {
    dashAudioInstance.reset();
    dashAudioInstance = null;
  }

  withSuppressedRoomSync(() => {
    videoEl.pause();
    audioEl.pause();
    videoEl.muted = false;
    videoEl.removeAttribute("src");
    audioEl.removeAttribute("src");
    videoEl.load();
    audioEl.load();
  });
}

function flushPendingInitialSync() {
  if (!pendingInitialSync) return;
  if (!hasNativeAndroidPlayer) {
    if (!videoMetadataReady) return;
    if (dualSyncActive && !audioMetadataReady) return;
  }
  const sync = pendingInitialSync;
  pendingInitialSync = null;
  clearTimeout(audioReadyFallbackTimer);

  if (sync.buffering_active) {
    handleBufferBarrier({
      active: true,
      waiting_for: sync.waiting_for,
      position: sync.position,
      playback_rate: sync.playback_rate,
      sync_seq: sync.sync_seq,
    });
  } else {
    applyRemoteSync(sync.is_playing, sync.position, sync.playback_rate, {
      serverTs: sync.server_ts,
      syncSeq: sync.sync_seq,
      logText: sync.logText || "Synced with room",
    });
  }
}

if (autoplayOverlay) {
  autoplayOverlay.addEventListener("click", () => {
    autoplayOverlay.classList.add("hidden");
    const target = lastKnownRoomSync
      ? projectPosition(
          lastKnownRoomSync.position,
          lastKnownRoomSync.is_playing,
          lastKnownRoomSync.playback_rate,
          lastKnownRoomSync.server_ts
        )
      : videoEl.currentTime || 0;
    withSuppressedRoomSync(() => {
      if (videoEl.readyState >= 1 && Number.isFinite(target)) {
        videoEl.currentTime = target;
        if (dualSyncActive && audioEl.readyState >= 1) {
          audioEl.currentTime = target;
        }
      }
      videoEl.play().catch(() => {});
      if (dualSyncActive) audioEl.play().catch(() => {});
    }, 450);
  });
}

function populateManifestAudioTracks(tracks, activeIndex, onSelect) {
  if (!tracks || tracks.length <= 1) {
    manifestAudioBar.classList.add("hidden");
    return;
  }
  manifestAudioBar.classList.remove("hidden");
  manifestAudioSelect.innerHTML = tracks
    .map((t, i) => `<option value="${i}" ${i === activeIndex ? "selected" : ""}>${t.label}</option>`)
    .join("");
  manifestAudioSelect.onchange = () => onSelect(Number(manifestAudioSelect.value));
}

function isUrlHls(url, flag) {
  if (flag) return true;
  return /\.m3u8(\?|#|$)/i.test(url || "") || /mpegurl/i.test(url || "");
}

function isUrlDash(url, flag) {
  if (flag) return true;
  return /\.mpd(\?|#|$)/i.test(url || "") || /dash\+xml/i.test(url || "");
}

function buildWebProxyUrl(rawUrl, headers = {}) {
  if (!rawUrl || rawUrl.startsWith("/api/proxy")) return rawUrl;
  const params = new URLSearchParams();
  params.set("url", rawUrl);
  for (const [k, v] of Object.entries(headers || {})) {
    if (!v) continue;
    const low = k.toLowerCase();
    if (low === "referer") params.set("referer", v);
    else if (low === "origin") params.set("origin", v);
    else if (low === "user-agent") params.set("ua", v);
  }
  return `/api/proxy?${params.toString()}`;
}

function shouldAutoProxyOnWeb(playback) {
  if (hasNativeAndroidPlayer || hasDesktopProxy) return false;
  const hdrs = playback && playback.headers;
  if (!hdrs) return false;
  return Object.keys(hdrs).some((k) => {
    const low = k.toLowerCase();
    return (low === "referer" || low === "origin") && Boolean(hdrs[k]);
  });
}

function attachVideoSource(url, isHls, isDash, showInternalAudioSelector = true, onFatalLoadError = null) {
  if (isUrlDash(url, isDash) && window.dashjs) {
    dashVideoInstance = dashjs.MediaPlayer().create();
    dashVideoInstance.initialize(videoEl, url, false);
    if (onFatalLoadError) {
      dashVideoInstance.on(dashjs.MediaPlayer.events.ERROR, (e) => onFatalLoadError(e && e.error ? e.error.message : "DASH error"));
    }
    hlsVideoInstance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (videoEl.readyState >= 1) {
        videoMetadataReady = true;
        flushPendingInitialSync();
      }
    });
    if (showInternalAudioSelector) {
      dashVideoInstance.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
        if (videoEl.readyState >= 1) {
          videoMetadataReady = true;
          flushPendingInitialSync();
        }
        const audioTracks = dashVideoInstance.getTracksFor("audio") || [];
        const current = dashVideoInstance.getCurrentTrackFor("audio");
        const activeIdx = Math.max(0, audioTracks.indexOf(current));
        populateManifestAudioTracks(
          audioTracks.map((t, i) => ({
            label: `${t.lang || "Audio " + (i + 1)}${t.roles && t.roles.length ? " (" + t.roles.join(",") + ")" : ""}`,
          })),
          activeIdx,
          (idx) => {
            if (audioTracks[idx]) dashVideoInstance.setCurrentTrack(audioTracks[idx]);
          }
        );
      });
    }
  } else if (isUrlHls(url, isHls) && window.Hls && Hls.isSupported()) {
    hlsVideoInstance = new Hls({ enableWorker: true, lowLatencyMode: false });
    hlsVideoInstance.loadSource(url);
    hlsVideoInstance.attachMedia(videoEl);
    if (onFatalLoadError) {
      hlsVideoInstance.on(Hls.Events.ERROR, (_evt, data) => {
        if (data && data.fatal) {
          const code = data.response && data.response.code ? `HTTP ${data.response.code}` : (data.details || data.type);
          onFatalLoadError(code);
        }
      });
    }
    hlsVideoInstance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (videoEl.readyState >= 1) {
        videoMetadataReady = true;
        flushPendingInitialSync();
      }
    });
    if (showInternalAudioSelector) {
      hlsVideoInstance.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        const tracks = hlsVideoInstance.audioTracks || [];
        populateManifestAudioTracks(
          tracks.map((t, i) => ({ label: t.name || t.lang || `Audio ${i + 1}` })),
          hlsVideoInstance.audioTrack,
          (idx) => {
            hlsVideoInstance.audioTrack = idx;
          }
        );
      });
    }
  } else {
    videoEl.src = url;
  }
}

function attachAudioSource(audioUrl, onFatalLoadError = null) {
  if (isUrlDash(audioUrl, false) && window.dashjs) {
    dashAudioInstance = dashjs.MediaPlayer().create();
    dashAudioInstance.initialize(audioEl, audioUrl, false);
  } else if (isUrlHls(audioUrl, false) && window.Hls && Hls.isSupported()) {
    hlsAudioInstance = new Hls();
    hlsAudioInstance.loadSource(audioUrl);
    hlsAudioInstance.attachMedia(audioEl);
    if (onFatalLoadError) {
      hlsAudioInstance.on(Hls.Events.ERROR, (_evt, data) => {
        if (data && data.fatal && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          onFatalLoadError();
        }
      });
    }
  } else {
    audioEl.src = audioUrl;
  }
}

function startLocalDualTrackPhaseLock() {
  if (localDriftIntervalId) clearInterval(localDriftIntervalId);
  localDriftIntervalId = setInterval(() => {
    if (!dualSyncActive || videoEl.paused || pausedByBarrier || videoBuffering || audioBuffering) {
      return;
    }
    const vTime = videoEl.currentTime || 0;
    const aTime = audioEl.currentTime || 0;
    const diff = vTime - aTime;
    const absDiff = Math.abs(diff);
    const baseRate = videoEl.playbackRate || canonicalPlaybackRate || 1.0;

    if (absDiff > 0.28) {
      const nowPerf = performance.now();
      if (!audioEl.seeking && audioEl.readyState >= 2 && nowPerf - lastAudioSeekCorrectionPerf > 1500) {
        lastAudioSeekCorrectionPerf = nowPerf;
        audioEl.currentTime = vTime;
      }
      audioEl.playbackRate = baseRate;
    } else if (absDiff > 0.045) {
      // Smooth proportional micro-rate adjustment without audible clicks
      const nudge = Math.max(-0.04, Math.min(0.04, diff * 0.25));
      audioEl.playbackRate = Math.max(0.25, Math.min(4.0, baseRate + nudge));
    } else if (Math.abs(audioEl.playbackRate - baseRate) > 0.005) {
      audioEl.playbackRate = baseRate;
    }
  }, 250);
}

async function loadUnifiedPlayback(playback, title = null, broadcast = false, options = {}) {
  if (!playback || !playback.video_url) return;
  const autoPlay = Boolean(options.autoPlay);
  const alreadyLoadedNative = Boolean(options.alreadyLoadedNative);
  const forceProxy = Boolean(options.forceProxy);
  const sourceUrl = options.sourceUrl || (currentData ? currentData.source_url : "") || lastLoadedSourceUrl || "";
  const streamHint = options.streamHint !== undefined ? options.streamHint : lastLoadedStreamHint;

  lastLoadedPlayback = playback;
  lastLoadedTitle = title || mediaTitle.textContent || "Untitled Stream";
  if (sourceUrl) lastLoadedSourceUrl = sourceUrl;
  if (options.streamHint !== undefined) lastLoadedStreamHint = options.streamHint;
  if (!options.isGuestReExtracted) {
    hasAttemptedGuestExtraction = false;
  }
  if (!forceProxy) {
    currentProxyFallbackTried = false;
  }

  // Broadcast immediately so peers receive media_changed without waiting for local proxy registration
  if (broadcast) {
    const mediaMsg = {
      type: "load_media",
      auto_play: autoPlay,
      media: {
        title: title || mediaTitle.textContent || "Untitled Stream",
        source_url: sourceUrl,
        stream_hint: streamHint || null,
        playback,
      },
    };
    if (ws && ws.readyState === WebSocket.OPEN) {
      pendingMediaBroadcast = null;
      ws.send(JSON.stringify(mediaMsg));
    } else if (intendedRoomId || currentRoomId) {
      const targetCode = intendedRoomId || currentRoomId;
      pendingMediaBroadcast = mediaMsg;
      // HTTP fallback guarantees room state updates on the server immediately even if WS is reconnecting
      fetch(`/api/rooms/${encodeURIComponent(targetCode)}/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...mediaMsg,
          by: (nicknameInput.value || "").trim() || "Admin",
        }),
      }).catch(() => {});
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        connectToRoom(targetCode);
      }
    }
  }

  // Wait for Electron main-process session header proxy BEFORE hls.js/dash.js fires requests
  if (hasDesktopProxy && playback.headers) {
    const urls = [playback.video_url, playback.audio_url].filter(Boolean);
    try {
      await window.StreamSyncDesktop.registerStreamHeaders(urls, playback.headers);
    } catch (_) {}
  }

  resetWebPlayers();
  if (options.initialSync) {
    pendingInitialSync = options.initialSync;
  }
  updateStatusStripVisibility();
  if (waitingHostBanner) waitingHostBanner.classList.add("hidden");
  if (title) mediaTitle.textContent = title;

  const isPaired = playback.mode === "paired" && Boolean(playback.audio_url);
  if (isPaired) {
    syncIndicator.classList.remove("hidden");
    nowPlayingEl.textContent = playback.label || "Unified Video + Audio";
    audioReadyFallbackTimer = setTimeout(() => {
      if (!audioMetadataReady) {
        audioMetadataReady = true;
        flushPendingInitialSync();
      }
    }, 2200);
  } else {
    nowPlayingEl.textContent = playback.label || "Playing stream";
  }

  if (hasNativeAndroidPlayer) {
    playerSection.classList.add("hidden");
    if (!alreadyLoadedNative) {
      window.AndroidNativePlayer.loadMedia(
        JSON.stringify({
          video_url: playback.video_url,
          audio_url: playback.audio_url || "",
          is_hls: Boolean(playback.is_hls),
          is_dash: Boolean(playback.is_dash),
          title: title || mediaTitle.textContent || "Untitled Stream",
          label: playback.label || "",
          headers: playback.headers || {},
          auto_play: autoPlay,
        })
      );
    } else if (pendingInitialSync) {
      flushPendingInitialSync();
    }
    return;
  }

  playerSection.classList.remove("hidden");

  // Always try DIRECT playback from the viewer's own IP first (avoids datacenter IP blocks on IP-signed tokens);
  // automatically fall back to /api/proxy ONLY if direct playback hits CORS/Referer network error!
  const useProxy = forceProxy;
  const effectiveVideoUrl = useProxy
    ? buildWebProxyUrl(playback.video_url, playback.headers)
    : playback.video_url;
  const effectiveAudioUrl = isPaired
    ? useProxy
      ? buildWebProxyUrl(playback.audio_url, playback.headers)
      : playback.audio_url
    : null;

  const triggerProxyFallback = (errReason = "") => {
    // On Electron Desktop Guest: if direct URL fails (IP-locked token), auto-extract fresh token from source_url locally!
    if (hasDesktopProxy) {
      tryGuestLocalExtraction(errReason);
      return;
    }
    if (hasNativeAndroidPlayer) return;
    currentProxyFallbackTried = true;
    if (myClientType === "web_browser" && myClientId && myClientId !== roomHostId) {
      requestWebRtcFromHost("Stream protetto su browser — richiesta WebRTC all'Admin...");
      return;
    }
    roomSyncLog.textContent = `Stream blocked by CDN (${errReason || "403 / CORS"}). Direct playback via StreamSync Desktop (.exe) or Android App is required.`;
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
  };

  if (isPaired) {
    dualSyncActive = true;
    videoEl.muted = true;
    audioEl.muted = false;
    audioEl.volume = videoEl.volume;
    attachVideoSource(effectiveVideoUrl, playback.is_hls, playback.is_dash, false, triggerProxyFallback);
    attachAudioSource(effectiveAudioUrl, triggerProxyFallback);
    startLocalDualTrackPhaseLock();
    if (autoPlay) {
      videoEl.play().catch(() => {});
    }
  } else {
    attachVideoSource(effectiveVideoUrl, playback.is_hls, playback.is_dash, true, triggerProxyFallback);
    if (autoPlay) {
      videoEl.play().catch(() => {});
    }
  }
}

// ---------- Web HTML5 Dual-Track & Buffering Listeners ----------

let bufferReportTimer = null;
let lastReportedBuffering = false;

function reportBufferStateToRoom(isBuffering) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const want = Boolean(isBuffering);
  if (want) {
    if (lastReportedBuffering || bufferReportTimer) return;
    // Debounce transient micro-stalls (seek / ABR switch) so they never freeze other viewers
    bufferReportTimer = setTimeout(() => {
      bufferReportTimer = null;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const st = getActivePlaybackState();
      if (!st.buffering && !videoBuffering && !(dualSyncActive && audioBuffering)) return;
      lastReportedBuffering = true;
      ws.send(
        JSON.stringify({
          type: "buffer_state",
          buffering: true,
          position: Number((st.position || 0).toFixed(3)),
        })
      );
    }, 900);
  } else {
    if (bufferReportTimer) {
      clearTimeout(bufferReportTimer);
      bufferReportTimer = null;
    }
    if (!lastReportedBuffering) return;
    lastReportedBuffering = false;
    const st = getActivePlaybackState();
    ws.send(
      JSON.stringify({
        type: "buffer_state",
        buffering: false,
        position: Number((st.position || 0).toFixed(3)),
      })
    );
  }
}

function updateStatusStripVisibility() {
  if (!roomStatusStrip) return;
  const hasBanner = !bufferBarrierBanner.classList.contains("hidden");
  const hasLog = !roomSyncLog.classList.contains("hidden");
  roomStatusStrip.classList.toggle("hidden", !hasBanner && !hasLog);
}

function updateWebCombinedBuffering() {
  const anyBuffering = videoBuffering || (dualSyncActive && audioBuffering);
  if (dualSyncActive) {
    if (audioBuffering && !videoEl.paused) {
      withSuppressedRoomSync(() => videoEl.pause());
    } else if (!anyBuffering && !pausedByBarrier && videoEl.paused && audioEl.readyState >= 2 && shouldResumeAfterLocalStall) {
      shouldResumeAfterLocalStall = false;
      withSuppressedRoomSync(() => {
        audioEl.currentTime = videoEl.currentTime;
        videoEl.play().catch(() => {});
        audioEl.play().catch(() => {});
      });
    }
  }
  // Never pause the whole room while a newly-joined client is still loading its first frame
  if (anyBuffering && !hasReachedReadyForMedia) return;
  reportBufferStateToRoom(anyBuffering);
}

let shouldResumeAfterLocalStall = false;

if (!hasNativeAndroidPlayer) {
  videoEl.addEventListener("loadedmetadata", () => {
    videoMetadataReady = true;
    flushPendingInitialSync();
  });

  audioEl.addEventListener("loadedmetadata", () => {
    audioMetadataReady = true;
    if (dualSyncActive && videoEl.readyState >= 1) {
      const diff = Math.abs((audioEl.currentTime || 0) - (videoEl.currentTime || 0));
      if (diff > 0.3) audioEl.currentTime = videoEl.currentTime || 0;
    }
    flushPendingInitialSync();
  });

  videoEl.addEventListener("error", () => {
    videoBuffering = false;
    reportBufferStateToRoom(false);
    if (!hasAttemptedGuestExtraction && lastLoadedSourceUrl && myClientId && myClientId !== roomHostId) {
      hasAttemptedGuestExtraction = true;
      if (hasDesktopProxy || hasNativeAndroidPlayer) {
        tryGuestLocalExtraction("media error");
      } else if (myClientType === "web_browser") {
        requestWebRtcFromHost("Stream bloccato — richiesta WebRTC all'Admin...");
      } else {
        extractGuestFromServerApi(lastLoadedSourceUrl);
      }
    }
  });

  videoEl.addEventListener("play", () => {
    if (autoplayOverlay) autoplayOverlay.classList.add("hidden");
    if (dualSyncActive) {
      audioEl.currentTime = videoEl.currentTime;
      audioEl.playbackRate = videoEl.playbackRate;
      audioEl.play().catch(() => {});
    }
    emitRoomSync("play");
  });

  videoEl.addEventListener("pause", () => {
    if (dualSyncActive) audioEl.pause();
    if (videoEl.ended || videoEl.readyState === 0) return;
    if (!videoBuffering && !audioBuffering && !pausedByBarrier) {
      emitRoomSync("pause");
    }
  });

  videoEl.addEventListener("seeking", () => {
    if (dualSyncActive) audioEl.currentTime = videoEl.currentTime;
  });

  videoEl.addEventListener("seeked", () => {
    if (dualSyncActive) audioEl.currentTime = videoEl.currentTime;
    emitRoomSync("seek");
  });

  videoEl.addEventListener("waiting", () => {
    videoBuffering = true;
    if (dualSyncActive) audioEl.pause();
    updateWebCombinedBuffering();
  });

  videoEl.addEventListener("playing", () => {
    hasReachedReadyForMedia = true;
    videoBuffering = false;
    if (dualSyncActive && !audioBuffering && !pausedByBarrier) {
      audioEl.currentTime = videoEl.currentTime;
      audioEl.play().catch(() => {});
    }
    updateWebCombinedBuffering();
  });

  videoEl.addEventListener("canplay", () => {
    hasReachedReadyForMedia = true;
    if (videoBuffering) {
      videoBuffering = false;
      updateWebCombinedBuffering();
    }
  });

  audioEl.addEventListener("waiting", () => {
    if (!dualSyncActive) return;
    if (!videoEl.paused) shouldResumeAfterLocalStall = true;
    audioBuffering = true;
    updateWebCombinedBuffering();
  });

  audioEl.addEventListener("canplay", () => {
    if (!dualSyncActive) return;
    if (audioBuffering) {
      audioBuffering = false;
      updateWebCombinedBuffering();
    }
  });

  videoEl.addEventListener("ratechange", () => {
    if (!suppressRoomSync) {
      canonicalPlaybackRate = videoEl.playbackRate || 1.0;
    }
    if (dualSyncActive) audioEl.playbackRate = videoEl.playbackRate;
    emitRoomSync("ratechange");
  });

  videoEl.addEventListener("volumechange", () => {
    if (dualSyncActive) {
      // Keep <video> muted while forwarding volume changes to external <audio>
      audioEl.volume = videoEl.volume;
      if (!videoEl.muted) {
        videoEl.muted = true;
      }
    }
  });
}

async function extractGuestFromServerApi(sourceUrl) {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return;
  try {
    roomSyncLog.textContent = "Re-extracting stream from source URL...";
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
    const res = await fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: sourceUrl }),
    });
    const data = await res.json();
    if (!res.ok || !data.default_stream) {
      throw new Error(data.detail || "No stream returned");
    }
    let chosen = data.default_stream;
    if (
      lastLoadedPlayback &&
      lastLoadedPlayback.mode === "paired" &&
      data.video_only_formats &&
      data.video_only_formats.length &&
      data.audio_only_formats &&
      data.audio_only_formats.length
    ) {
      const v = data.video_only_formats[0];
      const a = data.audio_only_formats[0];
      chosen = {
        mode: "paired",
        video_url: v.url,
        audio_url: a.url,
        is_hls: v.is_hls,
        is_dash: v.is_dash,
        label: `${v.resolution || v.ext} (Unified Video + Audio)`,
      };
    }
    loadUnifiedPlayback(chosen, data.title || lastLoadedTitle, false, {
      autoPlay: lastKnownRoomSync ? Boolean(lastKnownRoomSync.is_playing) : true,
      sourceUrl: data.source_url || sourceUrl,
      isGuestReExtracted: true,
      initialSync: lastKnownRoomSync,
    });
  } catch (err) {
    roomSyncLog.textContent = `Could not load stream (${err.message}).`;
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
  }
}

function tryGuestLocalExtraction(reason = "", fallbackPlayback = null, streamHint = undefined) {
  if (hasAttemptedGuestExtraction || !lastLoadedSourceUrl) return false;
  if (!lastLoadedSourceUrl.startsWith("http://") && !lastLoadedSourceUrl.startsWith("https://")) return false;
  hasAttemptedGuestExtraction = true;
  lastGuestExtractFailureReason = "";
  const effectiveHint = streamHint !== undefined ? streamHint : lastLoadedStreamHint;

  const wantPaired = Boolean((fallbackPlayback || lastLoadedPlayback) && (fallbackPlayback || lastLoadedPlayback).mode === "paired");
  roomSyncLog.textContent = `Loading stream via your IP (${reason || "local browser"})...`;
  roomSyncLog.classList.remove("hidden");
  updateStatusStripVisibility();

  if (hasNativeAndroidPlayer && typeof window.AndroidNativePlayer.extractFromPageUrl === "function") {
    try {
      window.AndroidNativePlayer.extractFromPageUrl(
        lastLoadedSourceUrl,
        wantPaired,
        effectiveHint ? JSON.stringify(effectiveHint) : ""
      );
    } catch (_) {
      window.AndroidNativePlayer.extractFromPageUrl(lastLoadedSourceUrl, wantPaired);
    }
    return true;
  }
  if (hasDesktopProxy && typeof window.StreamSyncDesktop.extractFromSourceUrl === "function") {
    window.StreamSyncDesktop.extractFromSourceUrl(lastLoadedSourceUrl, wantPaired, effectiveHint || null)
      .then((freshPlayback) => {
        if (freshPlayback && freshPlayback.video_url) {
          loadUnifiedPlayback(freshPlayback, lastLoadedTitle, false, {
            autoPlay: lastKnownRoomSync ? Boolean(lastKnownRoomSync.is_playing) : true,
            sourceUrl: lastLoadedSourceUrl,
            isGuestReExtracted: true,
            initialSync: lastKnownRoomSync
              ? { ...lastKnownRoomSync, logText: "Synced with room (fresh local IP stream)" }
              : null,
          });
        } else if (fallbackPlayback && fallbackPlayback.video_url) {
          roomSyncLog.textContent = "Local extraction timed out — falling back to copied room stream...";
          roomSyncLog.classList.remove("hidden");
          updateStatusStripVisibility();
          loadUnifiedPlayback(fallbackPlayback, lastLoadedTitle, false, {
            autoPlay: lastKnownRoomSync ? Boolean(lastKnownRoomSync.is_playing) : true,
            sourceUrl: lastLoadedSourceUrl,
            isGuestReExtracted: true,
            initialSync: lastKnownRoomSync
              ? { ...lastKnownRoomSync, logText: "Synced with copied room stream" }
              : null,
          });
        }
      })
      .catch(() => {
        if (fallbackPlayback && fallbackPlayback.video_url) {
          loadUnifiedPlayback(fallbackPlayback, lastLoadedTitle, false, {
            autoPlay: lastKnownRoomSync ? Boolean(lastKnownRoomSync.is_playing) : true,
            sourceUrl: lastLoadedSourceUrl,
            isGuestReExtracted: true,
            initialSync: lastKnownRoomSync,
          });
        }
      });
    return true;
  }
  return false;
}

let lastGuestExtractFailureReason = "";

window.onGuestNativeExtractFailed = (reason = "") => {
  lastGuestExtractFailureReason = reason || "timeout";
  if (reason === "cancelled") {
    roomSyncLog.textContent = "Estrazione annullata. Puoi rientrare nella stanza o aprire il Browser per premere Play.";
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
    return;
  }
  if (lastLoadedPlayback && lastLoadedPlayback.video_url) {
    roomSyncLog.textContent = `Local extract ${reason || "timed out"} — loading copied room stream...`;
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
    loadUnifiedPlayback(lastLoadedPlayback, lastLoadedTitle, false, {
      autoPlay: lastKnownRoomSync ? Boolean(lastKnownRoomSync.is_playing) : true,
      sourceUrl: lastLoadedSourceUrl,
      isGuestReExtracted: true,
      initialSync: lastKnownRoomSync
        ? { ...lastKnownRoomSync, logText: "Synced with copied room stream" }
        : null,
    });
  } else {
    roomSyncLog.textContent = `Stream extraction failed (${reason || "timeout"}).`;
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
  }
};

window.onGuestNativeReExtracted = (payload) => {
  if (!payload || !payload.video_url) {
    window.onGuestNativeExtractFailed("empty stream");
    return;
  }
  const media = buildExtensionPlayback(
    payload.video_url,
    payload.audio_url || "",
    lastLoadedTitle || payload.title || "Synced Stream",
    {
      is_hls: payload.is_hls,
      is_dash: payload.is_dash,
      label: payload.label,
      headers: payload.headers,
    }
  );
  loadUnifiedPlayback(media.playback, media.title, false, {
    autoPlay: lastKnownRoomSync ? Boolean(lastKnownRoomSync.is_playing) : true,
    alreadyLoadedNative: Boolean(payload.already_loaded_native),
    sourceUrl: lastLoadedSourceUrl,
    isGuestReExtracted: true,
    initialSync: lastKnownRoomSync
      ? { ...lastKnownRoomSync, logText: "Stream refreshed for your IP & synced" }
      : null,
  });
};

// ---------- Native Android ExoPlayer Event Callback ----------

window.onNativePlayerEvent = (payload) => {
  if (!payload || !payload.event) return;
  window.__nativePlayerState = payload;

  if (payload.event === "ready") {
    flushPendingInitialSync();
    return;
  }
  if (payload.event === "playback_error") {
    reportBufferStateToRoom(false);
    if (!tryGuestLocalExtraction("ExoPlayer 403/IP token")) {
      roomSyncLog.textContent = lastGuestExtractFailureReason
        ? `Local extract (${lastGuestExtractFailureReason}) & ExoPlayer failed — open page in Browser tab and tap Play.`
        : "ExoPlayer could not play this stream (expired/IP-locked).";
      roomSyncLog.classList.remove("hidden");
      updateStatusStripVisibility();
    }
    return;
  }
  if (payload.event === "buffering_start") {
    reportBufferStateToRoom(true);
    return;
  }
  if (payload.event === "buffering_end") {
    reportBufferStateToRoom(false);
    return;
  }
  if (suppressRoomSync) return;

  if (
    payload.event === "play" ||
    payload.event === "pause" ||
    payload.event === "seek" ||
    payload.event === "ratechange"
  ) {
    canonicalPlaybackRate = Number(payload.playback_rate || 1.0);
    emitRoomSync(payload.event);
  }
};

// ---------- Room Synchronization (Host Mode, RTT Clock Sync & Buffering Barrier) ----------

function withSuppressedRoomSync(fn, holdMs = 120) {
  suppressRoomSync = true;
  if (suppressTimer) clearTimeout(suppressTimer);
  try {
    fn();
  } finally {
    suppressTimer = setTimeout(() => {
      suppressRoomSync = false;
    }, holdMs);
  }
}

function canLocalControlRoom() {
  if (!currentRoomId) return true;
  if (roomControlMode === "everyone") return true;
  return Boolean(myClientId && myClientId === roomHostId);
}

function emitRoomSync(action) {
  if (suppressRoomSync || !ws || ws.readyState !== WebSocket.OPEN) return;
  if (action === "play" || action === "seek") {
    pausedByBarrier = false;
    bufferBarrierBanner.classList.add("hidden");
    updateStatusStripVisibility();
  }
  const st = getActivePlaybackState();
  ws.send(
    JSON.stringify({
      type: "sync",
      action,
      is_playing: st.isPlaying,
      position: Number((st.position || 0).toFixed(3)),
      playback_rate: st.playbackRate || 1.0,
    })
  );
}

function applyRemoteSync(isPlaying, rawPosition, playbackRate, options = {}) {
  const { serverTs = null, syncSeq = null, logText = "", isHeartbeat = false } = options;

  if (typeof syncSeq === "number" && syncSeq < lastAppliedSyncSeq) {
    return;
  }
  if (typeof syncSeq === "number") {
    lastAppliedSyncSeq = syncSeq;
  }
  lastKnownRoomSync = {
    is_playing: Boolean(isPlaying),
    position: Number(rawPosition || 0),
    playback_rate: Number(playbackRate || 1.0),
    server_ts: serverTs || Date.now() / 1000,
    sync_seq: typeof syncSeq === "number" ? syncSeq : lastAppliedSyncSeq,
  };

  pausedByBarrier = false;
  bufferBarrierBanner.classList.add("hidden");

  const baseRate = playbackRate && playbackRate > 0 ? playbackRate : 1.0;
  canonicalPlaybackRate = baseRate;
  const targetPos = projectPosition(rawPosition, isPlaying, baseRate, serverTs);
  const st = getActivePlaybackState();
  const drift = targetPos - st.position;
  const absDrift = Math.abs(drift);

  // Tight sync thresholds: 0.5s on explicit play/pause/seek, 1.2s on heartbeat with gentle micro-rate correction
  let effectiveRate = baseRate;
  const seekThreshold = isHeartbeat ? 1.2 : 0.5;
  if (isPlaying && isHeartbeat && absDrift > 0.35 && absDrift <= seekThreshold) {
    const nudge = Math.max(-0.04, Math.min(0.04, drift * 0.08));
    effectiveRate = Math.max(0.25, Math.min(4.0, baseRate + nudge));
  }

  if (hasNativeAndroidPlayer) {
    window.AndroidNativePlayer.applySync(
      Boolean(isPlaying),
      Number(targetPos),
      Number(baseRate),
      Number(effectiveRate),
      Number(seekThreshold)
    );
  } else {
    if (videoEl.readyState < 1) {
      pendingInitialSync = {
        ...lastKnownRoomSync,
        logText: logText || (pendingInitialSync ? pendingInitialSync.logText : ""),
      };
      return;
    }
    const needRateChange = Math.abs(videoEl.playbackRate - effectiveRate) > 0.008;
    const needSeek = absDrift > seekThreshold;
    const needPlay = Boolean(isPlaying) && videoEl.paused;
    const needPause = !isPlaying && !videoEl.paused;

    if (needRateChange || needSeek || needPlay || needPause) {
      withSuppressedRoomSync(() => {
        if (needRateChange) {
          videoEl.playbackRate = effectiveRate;
          if (dualSyncActive) audioEl.playbackRate = effectiveRate;
        }
        if (needSeek) {
          videoEl.currentTime = targetPos;
          if (dualSyncActive && audioEl.readyState >= 1) audioEl.currentTime = targetPos;
        }
        if (needPlay) {
          videoEl.play().then(() => {
            if (autoplayOverlay) autoplayOverlay.classList.add("hidden");
          }).catch((err) => {
            if (err && err.name === "NotAllowedError") {
              if (autoplayOverlay) autoplayOverlay.classList.remove("hidden");
              roomSyncLog.textContent = "Browser blocked autoplay — tap the button on video to sync!";
              roomSyncLog.classList.remove("hidden");
              updateStatusStripVisibility();
            }
          });
          if (dualSyncActive) audioEl.play().catch(() => {});
        } else if (needPause) {
          videoEl.pause();
          if (dualSyncActive) audioEl.pause();
        }
      });
    }
  }

  if (logText) {
    roomSyncLog.textContent = logText;
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
  }
}

function handleBufferBarrier(msg) {
  if (typeof msg.sync_seq === "number") {
    lastAppliedSyncSeq = Math.max(lastAppliedSyncSeq, msg.sync_seq);
  }
  if (msg.active) {
    pausedByBarrier = true;
    const names = (msg.waiting_for || []).join(", ") || "room member";
    bufferBarrierBanner.textContent = `Waiting for ${names} to buffer... (Room paused in sync)`;
    bufferBarrierBanner.classList.remove("hidden");
    updateStatusStripVisibility();

    if (hasNativeAndroidPlayer) {
      window.AndroidNativePlayer.setBufferingBarrier(true, Number(msg.position || 0), Number(msg.playback_rate || 1));
    } else {
      withSuppressedRoomSync(() => {
        videoEl.pause();
        if (dualSyncActive) audioEl.pause();
      });
    }
  } else {
    pausedByBarrier = false;
    bufferBarrierBanner.classList.add("hidden");
    updateStatusStripVisibility();
    const targetPos = projectPosition(msg.position, msg.is_playing, msg.playback_rate, msg.server_ts);
    if (hasNativeAndroidPlayer) {
      window.AndroidNativePlayer.setBufferingBarrier(false, Number(targetPos), Number(msg.playback_rate || 1));
    } else {
      applyRemoteSync(Boolean(msg.is_playing), targetPos, msg.playback_rate || 1, {
        logText: "All viewers buffered — playback resumed",
      });
    }
  }
}

function updateRoomPermissionsUI() {
  const inRoom = Boolean(currentRoomId);
  const isHost = Boolean(myClientId && myClientId === roomHostId);
  const isGuest = inRoom && Boolean(myClientId) && !isHost;

  // Hide the URL extractor bar when joining another Host's room; always show the streaming window on Web/PC!
  if (extractCard) {
    extractCard.classList.toggle("hidden", isGuest);
  }
  if (isGuest) {
    tracksSection.classList.add("hidden");
    if (!hasNativeAndroidPlayer) {
      playerSection.classList.remove("hidden");
    } else {
      playerSection.classList.add("hidden");
    }
    if (waitingHostBanner) {
      waitingHostBanner.classList.toggle("hidden", Boolean(lastLoadedPlayback));
    }
  } else if (waitingHostBanner && !inRoom) {
    waitingHostBanner.classList.add("hidden");
  }

  const modeText = roomControlMode === "host_only" ? "🔒 Controls: Admin Only" : "🔓 Controls: Everyone";
  controlModeLabel.textContent = modeText;
  toggleControlModeBtn.classList.toggle("hidden", !isHost);
  if (isHost) {
    toggleControlModeBtn.textContent =
      roomControlMode === "host_only" ? "Unlock for All" : "Lock to Admin Only";
  }
  updateWebRtcShareButtonUI();
}

toggleControlModeBtn.addEventListener("click", () => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const nextMode = roomControlMode === "host_only" ? "everyone" : "host_only";
  ws.send(JSON.stringify({ type: "set_control_mode", control_mode: nextMode }));
});

function appendChat(nickname, text, isSystem = false, role = null) {
  const el = document.createElement("div");
  if (isSystem) {
    el.className = "chat-sys";
    el.textContent = text;
  } else {
    el.className = "chat-msg";
    const strong = document.createElement("strong");
    const roleTag = role === "admin" ? " (Admin)" : role === "guest" ? " (Guest)" : "";
    strong.textContent = `${nickname}${roleTag}: `;
    el.append(strong, document.createTextNode(text));
  }
  chatMessages.appendChild(el);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function renderMembers(members) {
  memberCount.textContent = `${members.length} online`;
  memberList.innerHTML = "";
  members.forEach((m) => {
    const pill = document.createElement("span");
    const isAdminMember = m.role === "admin" || m.is_host;
    pill.className = isAdminMember ? "pill pill-accent" : "pill";
    const suffix = isAdminMember ? " (Admin)" : " (Guest)";
    const bufTag = m.is_buffering ? " ⏳" : "";
    pill.textContent = `${m.nickname}${suffix}${bufTag}`;
    memberList.appendChild(pill);
  });
}

function stopRoomTimers() {
  if (pingIntervalId) {
    clearInterval(pingIntervalId);
    pingIntervalId = null;
  }
  if (heartbeatIntervalId) {
    clearInterval(heartbeatIntervalId);
    heartbeatIntervalId = null;
  }
}

function startRoomTimers() {
  stopRoomTimers();
  const sendPing = () => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "ping",
          client_ts: performance.now(),
          wall_ts: Date.now() / 1000,
        })
      );
    }
  };
  sendPing();
  pingIntervalId = setInterval(sendPing, 5000);

  heartbeatIntervalId = setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!myClientId || myClientId !== roomHostId || pausedByBarrier) return;
    const st = getActivePlaybackState();
    if (st.buffering) return;
    ws.send(
      JSON.stringify({
        type: "heartbeat",
        is_playing: Boolean(st.isPlaying),
        position: Number((st.position || 0).toFixed(3)),
        playback_rate: st.playbackRate || 1.0,
      })
    );
  }, 3000);
}

function setRoomUI(roomId) {
  const inRoom = Boolean(roomId);
  currentRoomId = roomId;
  if (!inRoom) userCollapsedSidebar = false;
  roomSidebar.classList.toggle("hidden", !inRoom || userCollapsedSidebar);
  if (nicknameInput) nicknameInput.classList.toggle("hidden", inRoom);
  if (roomCodeInput) roomCodeInput.classList.toggle("hidden", inRoom);
  if (joinRoomBtn) joinRoomBtn.classList.toggle("hidden", inRoom);
  if (createRoomBtn) createRoomBtn.classList.toggle("hidden", inRoom);
  if (toggleSidebarBtn) {
    toggleSidebarBtn.classList.toggle("hidden", !inRoom);
    toggleSidebarBtn.textContent = userCollapsedSidebar ? "Mostra Chat" : "Nascondi Chat";
  }
  inviteRoomBtn.classList.toggle("hidden", !inRoom);
  leaveRoomBtn.classList.toggle("hidden", !inRoom);
  rttBadge.classList.toggle("hidden", !inRoom);
  roomStatusBadge.textContent = inRoom ? `Room ${roomId}` : "Solo Mode";
  roomStatusBadge.classList.toggle("badge-muted", !inRoom);
  sidebarRoomCode.textContent = roomId || "";

  if (!inRoom) {
    stopAllWebRtc();
    stopRoomTimers();
    myClientId = null;
    roomHostId = null;
    lastAppliedSyncSeq = -1;
    bufferBarrierBanner.classList.add("hidden");
    updateStatusStripVisibility();
    if (extractCard) extractCard.classList.remove("hidden");
    if (waitingHostBanner) waitingHostBanner.classList.add("hidden");
  }

  const url = new URL(window.location.href);
  if (inRoom) {
    url.searchParams.set("room", roomId);
  } else {
    url.searchParams.delete("room");
  }
  window.history.replaceState({}, "", url);
}

function connectToRoom(roomId) {
  const code = roomId.trim().toUpperCase();
  if (!code) return;
  intendedRoomId = code;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    try {
      ws.onclose = null;
      ws.close();
    } catch (_) {}
  }

  const rawNick = nicknameInput.value.trim();
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  const params = new URLSearchParams();
  if (rawNick) params.set("nickname", rawNick);
  params.set("client_type", myClientType);
  const socket = new WebSocket(`${proto}://${window.location.host}/ws/rooms/${code}?${params.toString()}`);
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    reconnectAttempts = 0;
    setRoomUI(code);
    chatMessages.innerHTML = "";
    appendChat("", `Connected to room ${code}.`, true);
    startRoomTimers();
  };

  socket.onmessage = (event) => {
    if (ws !== socket) return;
    const msg = JSON.parse(event.data);

    if (msg.type === "pong") {
      const nowPerf = performance.now();
      const nowWallSec = Date.now() / 1000;
      if (typeof msg.client_ts === "number" && typeof msg.server_ts === "number") {
        rttMs = Math.max(1, Math.round(nowPerf - msg.client_ts));
        const rttSec = rttMs / 1000;
        const sampleOffset = msg.server_ts - (nowWallSec - rttSec / 2);
        serverClockOffsetSec = hasClockSample
          ? serverClockOffsetSec * 0.7 + sampleOffset * 0.3
          : sampleOffset;
        hasClockSample = true;
        rttBadge.textContent = `RTT ${rttMs}ms`;
      }
      return;
    }

    if (msg.type === "room_state") {
      myClientId = msg.client_id || null;
      roomHostId = msg.host_id || null;
      roomControlMode = msg.control_mode || "everyone";
      lastAppliedSyncSeq = typeof msg.sync_seq === "number" ? msg.sync_seq : 0;
      if (typeof msg.server_ts === "number" && !hasClockSample) {
        serverClockOffsetSec = msg.server_ts - Date.now() / 1000;
      }

      renderMembers(msg.members || []);
      syncWebBrowserPeerList(msg.members || []);
      (msg.chat_history || []).forEach((c) => appendChat(c.nickname, c.text, false, c.role));

      if (pendingMediaBroadcast) {
        const queued = pendingMediaBroadcast;
        pendingMediaBroadcast = null;
        socket.send(JSON.stringify(queued));
      } else if (msg.media && msg.media.playback) {
        const isGuestWithApp = Boolean(myClientId && myClientId !== roomHostId && (hasNativeAndroidPlayer || hasDesktopProxy));
        const hasDistinctSourceUrl = Boolean(
          msg.media.source_url &&
            /^https?:\/\//i.test(msg.media.source_url) &&
            msg.media.source_url !== msg.media.playback.video_url
        );
        lastKnownRoomSync = {
          is_playing: Boolean(msg.is_playing),
          position: Number(msg.position || 0),
          playback_rate: Number(msg.playback_rate || 1.0),
          server_ts: msg.server_ts || Date.now() / 1000,
          buffering_active: Boolean(msg.buffering_active),
          waiting_for: msg.waiting_for || [],
          sync_seq: msg.sync_seq,
        };
        if (isGuestWithApp && hasDistinctSourceUrl) {
          // Always extract a fresh IP-bound stream locally in Guest's embedded browser first (with guaranteed fallback to copied stream!)
          lastLoadedSourceUrl = msg.media.source_url;
          lastLoadedTitle = msg.media.title || "Synced Stream";
          lastLoadedPlayback = msg.media.playback;
          lastLoadedStreamHint = msg.media.stream_hint || null;
          hasAttemptedGuestExtraction = false;
          if (!hasNativeAndroidPlayer) {
            playerSection.classList.remove("hidden");
            if (waitingHostBanner) waitingHostBanner.classList.add("hidden");
          }
          mediaTitle.textContent = lastLoadedTitle;
          nowPlayingEl.textContent = "Extracting fresh stream for your IP...";
          tryGuestLocalExtraction("syncing stream for your IP", msg.media.playback, lastLoadedStreamHint);
        } else {
          loadUnifiedPlayback(msg.media.playback, msg.media.title, false, {
            autoPlay: Boolean(msg.is_playing),
            sourceUrl: msg.media.source_url || "",
            streamHint: msg.media.stream_hint || null,
            initialSync: {
              ...lastKnownRoomSync,
              logText: "Synced with room",
            },
          });
        }
      } else if (myClientId && myClientId === roomHostId && lastLoadedPlayback) {
        // Admin already loaded a stream before creating/reconnecting to the room -> broadcast it immediately!
        const st = getActivePlaybackState();
        socket.send(
          JSON.stringify({
            type: "load_media",
            auto_play: st.isPlaying,
            media: {
              title: lastLoadedTitle || "Untitled Stream",
              source_url: lastLoadedSourceUrl || (currentData ? currentData.source_url : ""),
              stream_hint: lastLoadedStreamHint || null,
              playback: lastLoadedPlayback,
            },
          })
        );
        if (st.position > 0.5) {
          setTimeout(() => emitRoomSync(st.isPlaying ? "play" : "pause"), 150);
        }
      }
      updateRoomPermissionsUI();
      return;
    }

    if (msg.type === "members_updated") {
      if (msg.host_id) roomHostId = msg.host_id;
      if (msg.control_mode) roomControlMode = msg.control_mode;
      updateRoomPermissionsUI();
      renderMembers(msg.members || []);
      syncWebBrowserPeerList(msg.members || []);
      if (msg.system_message) appendChat("", msg.system_message, true);
      return;
    }

    if (msg.type === "control_mode_changed") {
      roomControlMode = msg.control_mode || "host_only";
      updateRoomPermissionsUI();
      if (msg.system_message) appendChat("", msg.system_message, true);
      return;
    }

    if (msg.type === "media_changed") {
      if (msg.media && msg.media.playback) {
        const loadedByMeOnNative = hasNativeAndroidPlayer && msg.sender_id && msg.sender_id === myClientId;
        const isGuestWithApp = Boolean(myClientId && myClientId !== roomHostId && (hasNativeAndroidPlayer || hasDesktopProxy));
        const hasDistinctSourceUrl = Boolean(
          msg.media.source_url &&
            /^https?:\/\//i.test(msg.media.source_url) &&
            msg.media.source_url !== msg.media.playback.video_url
        );
        lastKnownRoomSync = {
          is_playing: Boolean(msg.is_playing),
          position: Number(msg.position || 0),
          playback_rate: Number(msg.playback_rate || 1.0),
          server_ts: msg.server_ts || Date.now() / 1000,
          sync_seq: msg.sync_seq,
        };
        if (!loadedByMeOnNative) {
          if (isGuestWithApp && hasDistinctSourceUrl) {
            lastLoadedSourceUrl = msg.media.source_url;
            lastLoadedTitle = msg.media.title || "Synced Stream";
            lastLoadedPlayback = msg.media.playback;
            lastLoadedStreamHint = msg.media.stream_hint || null;
            hasAttemptedGuestExtraction = false;
            if (!hasNativeAndroidPlayer) {
              playerSection.classList.remove("hidden");
              if (waitingHostBanner) waitingHostBanner.classList.add("hidden");
            }
            mediaTitle.textContent = lastLoadedTitle;
            nowPlayingEl.textContent = "Extracting fresh stream for your IP...";
            tryGuestLocalExtraction("syncing stream for your IP", msg.media.playback, lastLoadedStreamHint);
          } else {
            loadUnifiedPlayback(msg.media.playback, msg.media.title, false, {
              autoPlay: Boolean(msg.is_playing),
              sourceUrl: msg.media.source_url || "",
              streamHint: msg.media.stream_hint || null,
              initialSync: {
                ...lastKnownRoomSync,
                logText: `${msg.by} loaded: ${msg.media.title}`,
              },
            });
          }
        } else if (typeof msg.sync_seq === "number") {
          lastAppliedSyncSeq = msg.sync_seq;
        }
        const roleTag = msg.by_role === "admin" ? " (Admin)" : msg.by_role === "guest" ? " (Guest)" : "";
        appendChat("", `${msg.by}${roleTag} loaded "${msg.media.title}"`, true);
      }
      return;
    }

    if (msg.type === "sync_ack") {
      if (typeof msg.sync_seq === "number") {
        lastAppliedSyncSeq = Math.max(lastAppliedSyncSeq, msg.sync_seq);
      }
      lastKnownRoomSync = {
        is_playing: Boolean(msg.is_playing),
        position: Number(msg.position || 0),
        playback_rate: Number(msg.playback_rate || 1.0),
        server_ts: msg.server_ts || Date.now() / 1000,
        sync_seq: msg.sync_seq,
      };
      return;
    }

    if (msg.type === "sync") {
      if (pendingInitialSync) {
        pendingInitialSync = {
          ...pendingInitialSync,
          is_playing: Boolean(msg.is_playing),
          position: Number(msg.position || 0),
          playback_rate: Number(msg.playback_rate || 1.0),
          server_ts: msg.server_ts || Date.now() / 1000,
          sync_seq: msg.sync_seq,
        };
      }
      const roleTag = msg.by_role === "admin" ? " (Admin)" : msg.by_role === "guest" ? " (Guest)" : "";
      applyRemoteSync(msg.is_playing, msg.position, msg.playback_rate, {
        serverTs: msg.server_ts,
        syncSeq: msg.sync_seq,
        logText: `${msg.by}${roleTag}: ${msg.action} @ ${formatDuration(msg.position)}`,
      });
      return;
    }

    if (msg.type === "heartbeat") {
      if (pendingInitialSync) {
        pendingInitialSync = {
          ...pendingInitialSync,
          is_playing: Boolean(msg.is_playing),
          position: Number(msg.position || 0),
          playback_rate: Number(msg.playback_rate || 1.0),
          server_ts: msg.server_ts || Date.now() / 1000,
          sync_seq: msg.sync_seq,
        };
      }
      applyRemoteSync(msg.is_playing, msg.position, msg.playback_rate, {
        serverTs: msg.server_ts,
        syncSeq: msg.sync_seq,
        isHeartbeat: true,
      });
      return;
    }

    if (msg.type === "buffer_barrier") {
      handleBufferBarrier(msg);
      return;
    }

    if (msg.type === "sync_denied") {
      applyRemoteSync(msg.is_playing, msg.position, msg.playback_rate, {
        serverTs: msg.server_ts,
        syncSeq: msg.sync_seq,
        logText: msg.reason || "Admin-only control active",
      });
      return;
    }

    if (msg.type === "webrtc_request" && msg.from_id) {
      if (myClientId && myClientId === roomHostId) {
        handleIncomingWebRtcRequest(msg.from_id, msg.nickname || "Guest");
      }
      return;
    }

    if (msg.type === "webrtc_offer" && msg.from_id && msg.sdp) {
      handleIncomingWebRtcOffer(msg.from_id, msg.sdp);
      return;
    }

    if (msg.type === "webrtc_answer" && msg.from_id && msg.sdp) {
      handleIncomingWebRtcAnswer(msg.from_id, msg.sdp);
      return;
    }

    if (msg.type === "webrtc_ice" && msg.from_id && msg.candidate) {
      handleIncomingWebRtcIce(msg.from_id, msg.candidate);
      return;
    }

    if (msg.type === "webrtc_stop") {
      stopAllWebRtc();
      return;
    }

    if (msg.type === "chat" && msg.message) {
      appendChat(msg.message.nickname, msg.message.text, false, msg.message.role);
    }
  };

  socket.onclose = () => {
    if (ws !== socket) return;
    stopRoomTimers();
    if (intendedRoomId === code) {
      const delayMs = Math.min(8000, 1000 * Math.pow(2, reconnectAttempts));
      reconnectAttempts += 1;
      appendChat("", `Connection lost — reconnecting to ${code}...`, true);
      reconnectTimer = setTimeout(() => {
        if (intendedRoomId === code) connectToRoom(code);
      }, delayMs);
    } else if (currentRoomId === code) {
      setRoomUI(null);
      roomSyncLog.classList.add("hidden");
    }
  };
}

let overlayHideTimer = null;

function updateOverlayPlayIcon() {
  if (!btnOverlayPlay) return;
  btnOverlayPlay.innerHTML = videoEl.paused ? "&#9654;" : "&#10074;&#10074;";
  btnOverlayPlay.title = videoEl.paused ? "Play" : "Pausa";
}

function showPlayerOverlayBriefly() {
  if (!playerStage) return;
  playerStage.classList.add("controls-visible");
  clearTimeout(overlayHideTimer);
  if (!videoEl.paused) {
    overlayHideTimer = setTimeout(() => {
      if (!videoEl.paused) {
        playerStage.classList.remove("controls-visible");
      }
    }, 2400);
  }
}

function seekBySeconds(deltaSec) {
  if (hasNativeAndroidPlayer || videoEl.readyState < 1) return;
  const dur = Number.isFinite(videoEl.duration) ? videoEl.duration : Infinity;
  const next = Math.max(0, Math.min(dur, (videoEl.currentTime || 0) + deltaSec));
  videoEl.currentTime = next;
  if (dualSyncActive && audioEl.readyState >= 1) {
    audioEl.currentTime = next;
  }
  showPlayerOverlayBriefly();
}

if (btnSeekBack10) {
  btnSeekBack10.addEventListener("click", (e) => {
    e.stopPropagation();
    seekBySeconds(-10);
  });
}
if (btnSeekFwd10) {
  btnSeekFwd10.addEventListener("click", (e) => {
    e.stopPropagation();
    seekBySeconds(10);
  });
}
if (btnOverlayPlay) {
  btnOverlayPlay.addEventListener("click", (e) => {
    e.stopPropagation();
    if (hasNativeAndroidPlayer) return;
    if (videoEl.paused) {
      videoEl.play().catch(() => {});
    } else {
      videoEl.pause();
    }
    updateOverlayPlayIcon();
    showPlayerOverlayBriefly();
  });
}
if (playerStage) {
  playerStage.addEventListener("mousemove", showPlayerOverlayBriefly);
  playerStage.addEventListener("touchstart", showPlayerOverlayBriefly, { passive: true });
}
videoEl.addEventListener("play", () => {
  updateOverlayPlayIcon();
  showPlayerOverlayBriefly();
});
videoEl.addEventListener("pause", () => {
  updateOverlayPlayIcon();
  clearTimeout(overlayHideTimer);
  if (playerStage) playerStage.classList.add("controls-visible");
});
updateOverlayPlayIcon();

document.addEventListener("keydown", (e) => {
  if (hasNativeAndroidPlayer) return;
  const tag = (document.activeElement && document.activeElement.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    seekBySeconds(-10);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    seekBySeconds(10);
  }
});

document.addEventListener("visibilitychange", () => {
  if (
    document.visibilityState === "visible" &&
    intendedRoomId &&
    (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)
  ) {
    reconnectAttempts = 0;
    connectToRoom(intendedRoomId);
  }
});

createRoomBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    const data = await res.json();
    roomCodeInput.value = data.room_id;
    connectToRoom(data.room_id);
  } catch {
    setStatus("Could not create room.", true);
  }
});

joinRoomBtn.addEventListener("click", () => {
  const code = roomCodeInput.value.trim().toUpperCase();
  if (code) connectToRoom(code);
});

leaveRoomBtn.addEventListener("click", () => {
  intendedRoomId = null;
  pendingMediaBroadcast = null;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
  ws = null;
  setRoomUI(null);
});

inviteRoomBtn.addEventListener("click", async () => {
  if (!currentRoomId) return;
  const inviteUrl = `${window.location.origin}/?room=${currentRoomId}`;
  await navigator.clipboard.writeText(inviteUrl);
  inviteRoomBtn.textContent = "Invite Copied!";
  setTimeout(() => (inviteRoomBtn.textContent = "Copy Invite"), 1500);
});

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "chat", text }));
  chatInput.value = "";
});

function buildExtensionPlayback(videoUrl, audioUrl, title, extra = {}) {
  const lowerVideo = (videoUrl || "").toLowerCase();
  const isHls = Boolean(extra.is_hls) || lowerVideo.includes(".m3u8");
  const isDash = Boolean(extra.is_dash) || lowerVideo.includes(".mpd");
  return {
    title: title || "Detected Stream",
    playback: {
      mode: audioUrl ? "paired" : "single",
      video_url: videoUrl,
      audio_url: audioUrl || null,
      is_hls: isHls,
      is_dash: isDash,
      headers: extra.headers || undefined,
      label:
        extra.label ||
        (audioUrl
          ? "Unified Video + Audio"
          : isHls
            ? "HLS Stream"
            : isDash
              ? "DASH Stream"
              : "Video Stream"),
    },
  };
}

// Rich bridge for upgraded Android Native ExoPlayer app
window.loadFromNativePayload = (payload) => {
  if (!payload || !payload.video_url) return;
  const media = buildExtensionPlayback(
    payload.video_url,
    payload.audio_url || "",
    payload.title || "Detected Stream",
    {
      is_hls: payload.is_hls,
      is_dash: payload.is_dash,
      label: payload.label,
      headers: payload.headers,
    }
  );
  loadUnifiedPlayback(media.playback, media.title, true, {
    autoPlay: true,
    alreadyLoadedNative: Boolean(payload.already_loaded_native),
    sourceUrl: payload.source_url || "",
    streamHint: payload.stream_hint || null,
  });
};

// Backward-compatible bridge for legacy callers / Browser Extension
window.loadFromNativeApp = (videoUrl, audioUrl, title) => {
  if (!videoUrl) return;
  const media = buildExtensionPlayback(videoUrl, audioUrl || "", title || "Detected Stream");
  loadUnifiedPlayback(media.playback, media.title, true, { autoPlay: true });
};

const startupParams = new URLSearchParams(window.location.search);
const initialRoom = startupParams.get("room");
const initialVideo = startupParams.get("video");
const initialAudio = startupParams.get("audio");
const initialTitle = startupParams.get("title") || "Detected Stream";

let pendingExtensionMedia = initialVideo
  ? buildExtensionPlayback(initialVideo, initialAudio || "", initialTitle)
  : null;

if (initialRoom) {
  roomCodeInput.value = initialRoom.toUpperCase();
  connectToRoom(initialRoom);
  if (pendingExtensionMedia && ws) {
    const mediaToSend = pendingExtensionMedia;
    ws.addEventListener("open", () => {
      loadUnifiedPlayback(mediaToSend.playback, mediaToSend.title, true);
    });
  }
} else if (pendingExtensionMedia) {
  loadUnifiedPlayback(pendingExtensionMedia.playback, pendingExtensionMedia.title, false);
}

// ---------- Track Inspection & Manual Video + Audio Pairing UI ----------

function describeFormat(fmt) {
  const parts = [fmt.ext.toUpperCase()];
  if (fmt.resolution) parts.push(fmt.resolution);
  if (fmt.fps) parts.push(`${fmt.fps}fps`);
  if (fmt.abr) parts.push(`${Math.round(fmt.abr)}kbps`);
  else if (fmt.tbr) parts.push(`${Math.round(fmt.tbr)}kbps`);
  if (fmt.filesize) parts.push(formatBytes(fmt.filesize));
  if (fmt.format_note) parts.push(fmt.format_note);
  return parts.join(" • ");
}

function renderFormatList(containerId, formats, emptyText, isVideoOnlyTab = false) {
  const container = document.getElementById(containerId);
  container.innerHTML = "";
  if (!formats.length) {
    container.innerHTML = `<p class="subtitle">${emptyText}</p>`;
    return;
  }

  const list = document.createElement("div");
  list.className = "format-list";

  formats.forEach((fmt, idx) => {
    const row = document.createElement("div");
    row.className = "format-row";

    const info = document.createElement("div");
    info.className = "format-info";
    const title = document.createElement("div");
    title.className = "format-title";
    title.textContent = describeFormat(fmt);

    const sub = document.createElement("div");
    sub.className = "format-sub";
    sub.textContent =
      [fmt.vcodec ? `video: ${fmt.vcodec}` : null, fmt.acodec ? `audio: ${fmt.acodec}` : null]
        .filter(Boolean)
        .join(" | ") || `id: ${fmt.format_id}`;

    info.append(title, sub);

    const actions = document.createElement("div");
    actions.className = "format-actions";

    if (isVideoOnlyTab && currentData && currentData.audio_only_formats.length > 0) {
      const pairSelectBtn = document.createElement("button");
      pairSelectBtn.type = "button";
      pairSelectBtn.className = "btn-sm";
      pairSelectBtn.textContent = "Pair with Selected Audio";
      pairSelectBtn.addEventListener("click", () => {
        pairVideoSelect.value = String(idx);
        pairPlayBtn.click();
      });
      actions.appendChild(pairSelectBtn);
    }

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = isVideoOnlyTab ? "btn-sm btn-secondary" : "btn-sm";
    playBtn.textContent = isVideoOnlyTab ? "Play Muted" : "Play";
    playBtn.addEventListener("click", () => {
      loadUnifiedPlayback(
        {
          mode: "single",
          video_url: fmt.url,
          is_hls: fmt.is_hls,
          is_dash: fmt.is_dash,
          label: describeFormat(fmt),
        },
        currentData ? currentData.title : null,
        true,
        { autoPlay: true }
      );
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn-sm btn-secondary";
    copyBtn.textContent = "Copy URL";
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(fmt.url);
      copyBtn.textContent = "Copied!";
      setTimeout(() => (copyBtn.textContent = "Copy URL"), 1500);
    });

    actions.append(playBtn, copyBtn);
    row.append(info, actions);
    list.appendChild(row);
  });

  container.appendChild(list);
}

function renderSubtitles(subs) {
  const container = document.getElementById("tab-subs");
  container.innerHTML = "";
  if (!subs.length) {
    container.innerHTML = `<p class="subtitle">No subtitles found.</p>`;
    return;
  }
  const list = document.createElement("div");
  list.className = "format-list";
  subs.forEach((sub) => {
    const row = document.createElement("div");
    row.className = "format-row";
    const info = document.createElement("div");
    info.className = "format-info";
    const tDiv = document.createElement("div");
    tDiv.className = "format-title";
    tDiv.textContent = `${sub.lang.toUpperCase()} (${sub.ext})`;
    const sDiv = document.createElement("div");
    sDiv.className = "format-sub";
    sDiv.textContent = sub.name || "";
    info.append(tDiv, sDiv);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn-sm btn-secondary";
    copyBtn.textContent = "Copy URL";
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(sub.url);
      copyBtn.textContent = "Copied!";
      setTimeout(() => (copyBtn.textContent = "Copy URL"), 1500);
    });
    row.append(info, copyBtn);
    list.appendChild(row);
  });
  container.appendChild(list);
}

let pairableVideoPool = [];

function renderResult(data) {
  currentData = data;
  tracksSection.classList.remove("hidden");

  mediaExtractor.textContent = data.extractor;
  mediaExtractor.classList.remove("hidden");

  const dur = formatDuration(data.duration);
  if (dur) {
    mediaDuration.textContent = dur;
    mediaDuration.classList.remove("hidden");
  } else {
    mediaDuration.classList.add("hidden");
  }

  mediaLive.classList.toggle("hidden", !data.is_live);

  document.getElementById("count-combined").textContent = data.combined_formats.length;
  document.getElementById("count-video").textContent = data.video_only_formats.length;
  document.getElementById("count-audio").textContent = data.audio_only_formats.length;
  document.getElementById("count-subs").textContent = data.subtitles.length;

  renderFormatList("tab-combined", data.combined_formats, "No combined video+audio streams found.", false);
  renderFormatList("tab-video", data.video_only_formats, "No video-only streams found.", true);
  renderFormatList("tab-audio", data.audio_only_formats, "No audio-only streams found.", false);
  renderSubtitles(data.subtitles);

  pairableVideoPool = [...data.video_only_formats, ...data.combined_formats];
  if (pairableVideoPool.length && data.audio_only_formats.length) {
    pairControls.classList.remove("hidden");
    pairVideoSelect.innerHTML = pairableVideoPool
      .map((f, i) => {
        const tag = i < data.video_only_formats.length ? "[Video-Only]" : "[Muxed]";
        return `<option value="${i}">${tag} ${describeFormat(f)}</option>`;
      })
      .join("");
    pairAudioSelect.innerHTML = data.audio_only_formats
      .map((f, i) => `<option value="${i}">${describeFormat(f)}</option>`)
      .join("");
  } else {
    pairControls.classList.add("hidden");
  }

  if (data.default_stream) {
    loadUnifiedPlayback(data.default_stream, data.title, true, {
      autoPlay: true,
      sourceUrl: data.source_url || "",
    });
  }
}

pairPlayBtn.addEventListener("click", () => {
  if (!currentData) return;
  const v = pairableVideoPool[Number(pairVideoSelect.value)];
  const a = currentData.audio_only_formats[Number(pairAudioSelect.value)];
  if (v && a) {
    loadUnifiedPlayback(
      {
        mode: "paired",
        video_url: v.url,
        audio_url: a.url,
        is_hls: v.is_hls,
        is_dash: v.is_dash,
        label: `${v.resolution || v.ext} + ${a.format_note || a.ext} (Synced)`,
      },
      currentData.title,
      true,
      { autoPlay: true }
    );
  }
});

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    tab.classList.add("active");
    document.getElementById(`tab-${tab.dataset.tab}`).classList.remove("hidden");
  });
});

if (directPlayBtn) {
  directPlayBtn.addEventListener("click", () => {
    const vUrl = (directVideoInput.value || "").trim();
    const aUrl = (directAudioInput.value || "").trim();
    if (!vUrl) {
      setStatus("Please paste at least a Video URL.", true);
      return;
    }
    clearStatus();
    const media = buildExtensionPlayback(vUrl, aUrl, aUrl ? "Direct Video + Audio" : "Direct Stream");
    loadUnifiedPlayback(media.playback, media.title, true, { autoPlay: true });
  });
}

if (webGuideBtn && webGuidePanel) {
  webGuideBtn.addEventListener("click", () => {
    webGuidePanel.classList.toggle("hidden");
  });
}
if (webGuideClose && webGuidePanel) {
  webGuideClose.addEventListener("click", () => {
    webGuidePanel.classList.add("hidden");
  });
}
if (toggleSidebarBtn && roomSidebar) {
  toggleSidebarBtn.addEventListener("click", () => {
    userCollapsedSidebar = !userCollapsedSidebar;
    roomSidebar.classList.toggle("hidden", !currentRoomId || userCollapsedSidebar);
    toggleSidebarBtn.textContent = userCollapsedSidebar ? "Mostra Chat" : "Nascondi Chat";
  });
}

// ---------- Hybrid WebRTC Bridge (H.264 24fps + Opus 96kbps — ONLY for web_browser Guests) ----------
let cachedIceServers = null;
let localWebRtcStream = null;
let isWebRtcReceiverActive = false;
let androidBridgeVideoEl = null;
let androidBridgeHls = null;
let androidBridgeAudioCtx = null;
let androidBridgeSyncTimer = null;
let androidBridgeUrlKey = "";
const webRtcPeers = new Map(); // peerId -> RTCPeerConnection
const browserGuestIds = new Set();

async function getIceServersConfig() {
  if (cachedIceServers) return cachedIceServers;
  try {
    const res = await fetch("/api/ice-config");
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.iceServers) && data.iceServers.length) {
        cachedIceServers = data.iceServers;
        return cachedIceServers;
      }
    }
  } catch (_) {}
  cachedIceServers = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  return cachedIceServers;
}

function updateWebRtcShareButtonUI() {
  if (!webrtcShareBtn) return;
  const isHost = Boolean(currentRoomId && myClientId && myClientId === roomHostId);
  webrtcShareBtn.classList.toggle("hidden", !isHost);
  if (!isHost) return;
  const count = webRtcPeers.size;
  if (count > 0 || localWebRtcStream) {
    webrtcShareBtn.textContent = `WebRTC iOS/Web: ON (${count})`;
    webrtcShareBtn.classList.remove("btn-secondary");
  } else {
    webrtcShareBtn.textContent =
      browserGuestIds.size > 0
        ? `Trasmetti WebRTC (${browserGuestIds.size} Web)`
        : "WebRTC Web/iOS: OFF";
    webrtcShareBtn.classList.add("btn-secondary");
  }
}

function syncWebBrowserPeerList(members) {
  browserGuestIds.clear();
  for (const m of members || []) {
    if (m.client_id && m.client_id !== myClientId && m.client_type === "web_browser") {
      browserGuestIds.add(m.client_id);
    }
  }
  for (const pid of Array.from(webRtcPeers.keys())) {
    if (!browserGuestIds.has(pid) && myClientId === roomHostId) {
      closeWebRtcPeer(pid);
    }
  }
  updateWebRtcShareButtonUI();
}

function closeWebRtcPeer(peerId) {
  const pc = webRtcPeers.get(peerId);
  if (pc) {
    try { pc.close(); } catch (_) {}
    webRtcPeers.delete(peerId);
  }
  updateWebRtcShareButtonUI();
}

function cleanupAndroidWebRtcBridge() {
  if (androidBridgeSyncTimer) {
    clearInterval(androidBridgeSyncTimer);
    androidBridgeSyncTimer = null;
  }
  if (androidBridgeHls) {
    try { androidBridgeHls.destroy(); } catch (_) {}
    androidBridgeHls = null;
  }
  if (androidBridgeAudioCtx) {
    try { androidBridgeAudioCtx.close(); } catch (_) {}
    androidBridgeAudioCtx = null;
  }
  if (androidBridgeVideoEl) {
    try {
      androidBridgeVideoEl.pause();
      androidBridgeVideoEl.removeAttribute("src");
      androidBridgeVideoEl.load();
    } catch (_) {}
  }
  androidBridgeUrlKey = "";
}

function stopAllWebRtc() {
  for (const pid of Array.from(webRtcPeers.keys())) {
    closeWebRtcPeer(pid);
  }
  if (localWebRtcStream) {
    try {
      localWebRtcStream.getTracks().forEach((t) => t.stop());
    } catch (_) {}
    localWebRtcStream = null;
  }
  cleanupAndroidWebRtcBridge();
  if (hasNativeAndroidPlayer && typeof window.AndroidNativePlayer.stopWebRtcBroadcast === "function") {
    try { window.AndroidNativePlayer.stopWebRtcBroadcast(); } catch (_) {}
  }
  if (isWebRtcReceiverActive) {
    isWebRtcReceiverActive = false;
    try { videoEl.srcObject = null; } catch (_) {}
  }
  updateWebRtcShareButtonUI();
}

function tuneWebRtcTransceiversAndSenders(pc) {
  try {
    if (typeof RTCRtpSender !== "undefined" && typeof RTCRtpSender.getCapabilities === "function") {
      const caps = RTCRtpSender.getCapabilities("video");
      if (caps && Array.isArray(caps.codecs)) {
        const h264 = caps.codecs.filter((c) => /h264/i.test(c.mimeType));
        const others = caps.codecs.filter((c) => !/h264/i.test(c.mimeType));
        const ordered = [...h264, ...others];
        if (ordered.length) {
          pc.getTransceivers().forEach((tr) => {
            if (tr.sender && tr.sender.track && tr.sender.track.kind === "video" && typeof tr.setCodecPreferences === "function") {
              try { tr.setCodecPreferences(ordered); } catch (_) {}
            }
          });
        }
      }
    }
  } catch (_) {}

  const targetVideoBps = hasNativeAndroidPlayer ? 900000 : 1500000; // 900 kbps mobile/MVNO saver, 1.5 Mbps desktop
  const targetAudioBps = hasNativeAndroidPlayer ? 64000 : 96000;

  pc.getSenders().forEach((sender) => {
    if (!sender.track) return;
    try {
      const params = sender.getParameters() || {};
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      if (sender.track.kind === "video") {
        params.degradationPreference = "maintain-framerate";
        params.encodings[0].maxBitrate = targetVideoBps;
        params.encodings[0].maxFramerate = 24;
      } else if (sender.track.kind === "audio") {
        params.encodings[0].maxBitrate = targetAudioBps;
      }
      sender.setParameters(params).catch(() => {});
    } catch (_) {}
  });
}

async function ensureAndroidLoopbackWebRtcStream() {
  if (!hasNativeAndroidPlayer || typeof window.AndroidNativePlayer.getLocalProxyStreamInfo !== "function") {
    return null;
  }
  let info = null;
  try {
    info = JSON.parse(window.AndroidNativePlayer.getLocalProxyStreamInfo() || "{}");
  } catch (_) {
    return null;
  }
  const proxiedVideoUrl = info && info.video_url ? String(info.video_url) : "";
  if (!proxiedVideoUrl) return null;

  if (
    androidBridgeUrlKey === proxiedVideoUrl &&
    localWebRtcStream &&
    localWebRtcStream.getTracks().some((t) => t.readyState === "live")
  ) {
    return localWebRtcStream;
  }

  cleanupAndroidWebRtcBridge();
  androidBridgeUrlKey = proxiedVideoUrl;

  if (!androidBridgeVideoEl) {
    androidBridgeVideoEl = document.createElement("video");
    androidBridgeVideoEl.id = "android-webrtc-source";
    androidBridgeVideoEl.playsInline = true;
    androidBridgeVideoEl.crossOrigin = "anonymous";
    androidBridgeVideoEl.muted = false;
    androidBridgeVideoEl.preload = "auto";
    androidBridgeVideoEl.style.cssText = "position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:-9999px;top:0;";
    document.body.appendChild(androidBridgeVideoEl);
  }

  const isHls = Boolean(info.is_hls) || /\.m3u8/i.test(proxiedVideoUrl);
  if (isHls && window.Hls && window.Hls.isSupported()) {
    androidBridgeHls = new window.Hls({
      enableWorker: true,
      lowLatencyMode: false,
      maxBufferLength: 18,
    });
    androidBridgeHls.loadSource(proxiedVideoUrl);
    androidBridgeHls.attachMedia(androidBridgeVideoEl);
  } else {
    androidBridgeVideoEl.src = proxiedVideoUrl;
  }

  // Wait for first decoded frame before calling captureStream()
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    androidBridgeVideoEl.addEventListener("canplay", finish, { once: true });
    androidBridgeVideoEl.addEventListener("loadeddata", finish, { once: true });
    setTimeout(finish, 6000);
    const nativeSt = window.__nativePlayerState || {};
    if (nativeSt.position > 0.5) {
      try { androidBridgeVideoEl.currentTime = nativeSt.position; } catch (_) {}
    }
    androidBridgeVideoEl.play().catch(() => {});
  });

  const capFn = androidBridgeVideoEl.captureStream || androidBridgeVideoEl.mozCaptureStream;
  if (typeof capFn !== "function") return null;

  const captured = capFn.call(androidBridgeVideoEl, 24);
  const videoTracks = captured.getVideoTracks();
  let audioTracks = captured.getAudioTracks();

  // Route audio through AudioContext so speakers on Admin phone stay silent (no echo/double audio)
  // while WebRTC sends clean full-volume Opus audio to the iPhone Guest.
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      androidBridgeAudioCtx = new AudioCtx();
      if (androidBridgeAudioCtx.state === "suspended") {
        androidBridgeAudioCtx.resume().catch(() => {});
      }
      const sourceNode = androidBridgeAudioCtx.createMediaElementSource(androidBridgeVideoEl);
      const destNode = androidBridgeAudioCtx.createMediaStreamDestination();
      const silentGain = androidBridgeAudioCtx.createGain();
      silentGain.gain.value = 0;
      sourceNode.connect(destNode);
      sourceNode.connect(silentGain);
      silentGain.connect(androidBridgeAudioCtx.destination);
      if (destNode.stream.getAudioTracks().length > 0) {
        audioTracks = destNode.stream.getAudioTracks();
      }
    }
  } catch (_) {
    // Fallback to captured audio track directly
  }

  const tracks = [...videoTracks, ...audioTracks];
  if (!tracks.length) return null;
  localWebRtcStream = new MediaStream(tracks);

  // Keep the hidden WebRTC bridge video aligned with ExoPlayer state on Admin's phone
  androidBridgeSyncTimer = setInterval(() => {
    if (!androidBridgeVideoEl || !window.__nativePlayerState) return;
    const st = window.__nativePlayerState;
    if (!st.active) return;
    if (st.is_playing && androidBridgeVideoEl.paused) {
      androidBridgeVideoEl.play().catch(() => {});
    } else if (!st.is_playing && !androidBridgeVideoEl.paused) {
      androidBridgeVideoEl.pause();
    }
    const target = Number(st.position || 0);
    if (androidBridgeVideoEl.readyState >= 1 && Math.abs((androidBridgeVideoEl.currentTime || 0) - target) > 1.5) {
      try { androidBridgeVideoEl.currentTime = target; } catch (_) {}
    }
  }, 1500);

  return localWebRtcStream;
}

async function ensureLocalWebRtcStream() {
  if (hasNativeAndroidPlayer) {
    return ensureAndroidLoopbackWebRtcStream();
  }
  if (localWebRtcStream && localWebRtcStream.getTracks().some((t) => t.readyState === "live")) {
    return localWebRtcStream;
  }

  // 1. Try direct zero-popup capture from native <video> (keeps Admin watching natively!)
  try {
    const capFn = videoEl.captureStream || videoEl.mozCaptureStream;
    if (typeof capFn === "function" && videoEl.readyState >= 2) {
      const captured = capFn.call(videoEl, 24);
      const tracks = [...captured.getVideoTracks()];
      if (dualSyncActive && audioEl && typeof (audioEl.captureStream || audioEl.mozCaptureStream) === "function") {
        const aCap = (audioEl.captureStream || audioEl.mozCaptureStream).call(audioEl);
        tracks.push(...aCap.getAudioTracks());
      } else {
        tracks.push(...captured.getAudioTracks());
      }
      if (tracks.length > 0) {
        localWebRtcStream = new MediaStream(tracks);
        return localWebRtcStream;
      }
    }
  } catch (_) {
    // Cross-origin video tainted -> fallback to getDisplayMedia
  }

  // 2. Fallback: tab/window capture at 720p 24fps + audio
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function") {
    const disp = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 24, max: 24 },
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
      },
      audio: true,
    });
    localWebRtcStream = disp;
    disp.getVideoTracks().forEach((t) => {
      t.addEventListener("ended", () => {
        stopAllWebRtc();
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "webrtc_stop" }));
        }
      });
    });
    return localWebRtcStream;
  }
  return null;
}

async function startWebRtcOfferForPeer(peerId) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !peerId) return;
  if (hasNativeAndroidPlayer && typeof window.AndroidNativePlayer.startWebRtcForPeer === "function") {
    const iceServers = await getIceServersConfig();
    window.AndroidNativePlayer.startWebRtcForPeer(peerId, JSON.stringify({ iceServers }));
    return;
  }

  const stream = await ensureLocalWebRtcStream();
  if (!stream) return;

  closeWebRtcPeer(peerId);
  const iceServers = await getIceServersConfig();
  const pc = new RTCPeerConnection({ iceServers });
  webRtcPeers.set(peerId, pc);
  updateWebRtcShareButtonUI();

  stream.getTracks().forEach((track) => pc.addTrack(track, stream));
  tuneWebRtcTransceiversAndSenders(pc);

  pc.onicecandidate = (ev) => {
    if (ev.candidate && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "webrtc_ice", target_id: peerId, candidate: ev.candidate }));
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      closeWebRtcPeer(peerId);
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  ws.send(JSON.stringify({ type: "webrtc_offer", target_id: peerId, sdp: pc.localDescription }));
}

async function handleIncomingWebRtcRequest(fromId, nickname) {
  try {
    await startWebRtcOfferForPeer(fromId);
    appendChat(
      "",
      hasNativeAndroidPlayer
        ? `WebRTC automatico attivo per ${nickname} (900 kbps H.264 24fps + Opus).`
        : `WebRTC attivo per ${nickname} (H.264 24fps + Opus).`,
      true
    );
  } catch (err) {
    roomSyncLog.textContent = hasNativeAndroidPlayer
      ? `Impossibile avviare il ponte WebRTC locale per ${nickname} (${err?.message || "stream non pronto"}).`
      : `Premi "Trasmetti WebRTC" per condividere con ${nickname} (${err?.message || "richiesta autorizzazione"}).`;
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();
  }
}

async function handleIncomingWebRtcOffer(fromId, sdp) {
  if (hasNativeAndroidPlayer || hasDesktopProxy) return; // Native APK/EXE apps never replace native stream with WebRTC
  closeWebRtcPeer(fromId);
  const iceServers = await getIceServersConfig();
  const pc = new RTCPeerConnection({ iceServers });
  webRtcPeers.set(fromId, pc);

  pc.onicecandidate = (ev) => {
    if (ev.candidate && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "webrtc_ice", target_id: fromId, candidate: ev.candidate }));
    }
  };

  pc.ontrack = (ev) => {
    const remoteStream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
    resetWebPlayers();
    isWebRtcReceiverActive = true;
    playerSection.classList.remove("hidden");
    if (waitingHostBanner) waitingHostBanner.classList.add("hidden");
    videoEl.srcObject = remoteStream;
    nowPlayingEl.textContent = "WebRTC Live (H.264 24fps • da Admin)";
    roomSyncLog.textContent = "Connesso in WebRTC diretto con Admin.";
    roomSyncLog.classList.remove("hidden");
    updateStatusStripVisibility();

    videoEl.play().catch((err) => {
      if (err && err.name === "NotAllowedError" && autoplayOverlay) {
        autoplayOverlay.classList.remove("hidden");
      }
    });
  };

  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "webrtc_answer", target_id: fromId, sdp: pc.localDescription }));
  }
}

async function handleIncomingWebRtcAnswer(fromId, sdp) {
  if (hasNativeAndroidPlayer && typeof window.AndroidNativePlayer.onWebRtcAnswer === "function") {
    window.AndroidNativePlayer.onWebRtcAnswer(fromId, JSON.stringify(sdp));
    return;
  }
  const pc = webRtcPeers.get(fromId);
  if (pc) {
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  }
}

async function handleIncomingWebRtcIce(fromId, candidate) {
  if (hasNativeAndroidPlayer && typeof window.AndroidNativePlayer.onWebRtcIce === "function") {
    window.AndroidNativePlayer.onWebRtcIce(fromId, JSON.stringify(candidate));
    return;
  }
  const pc = webRtcPeers.get(fromId);
  if (pc && candidate) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (_) {}
  }
}

function requestWebRtcFromHost(statusMsg) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !myClientId || myClientId === roomHostId) return;
  ws.send(JSON.stringify({ type: "webrtc_request" }));
  roomSyncLog.textContent = statusMsg || "Richiesta stream WebRTC all'Admin...";
  roomSyncLog.classList.remove("hidden");
  updateStatusStripVisibility();
}

// Native Android WebRTC bridge callbacks (used when Android Admin broadcasts via MediaProjection)
window.onAndroidWebRtcSignal = (type, targetId, payloadJson) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    const parsed = JSON.parse(payloadJson);
    const msg = { type, target_id: targetId };
    if (type === "webrtc_offer" || type === "webrtc_answer") msg.sdp = parsed;
    if (type === "webrtc_ice") msg.candidate = parsed;
    ws.send(JSON.stringify(msg));
  } catch (_) {}
};

if (webrtcShareBtn) {
  webrtcShareBtn.addEventListener("click", async () => {
    if (webRtcPeers.size > 0 || localWebRtcStream) {
      stopAllWebRtc();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "webrtc_stop" }));
      }
      return;
    }
    if (browserGuestIds.size === 0) {
      roomSyncLog.textContent = "Nessun Guest su browser/iPhone connesso al momento.";
      roomSyncLog.classList.remove("hidden");
      updateStatusStripVisibility();
      return;
    }
    for (const pid of browserGuestIds) {
      await startWebRtcOfferForPeer(pid).catch(() => {});
    }
  });
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;

  extractBtn.disabled = true;
  extractBtn.textContent = "Loading...";
  setStatus("Extracting public media sources...");

  try {
    const res = await fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.detail || "Extraction failed.");
    }
    clearStatus();
    renderResult(body);
  } catch (err) {
    setStatus(err.message || "Could not extract media.", true);
  } finally {
    extractBtn.disabled = false;
    extractBtn.textContent = "Load Stream";
  }
});
