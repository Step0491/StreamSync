"use strict";

const btnTabBrowser = document.getElementById("btn-tab-browser");
const btnTabRoom = document.getElementById("btn-tab-room");
const labelRoom = document.getElementById("label-room");
const btnBack = document.getElementById("btn-back");
const btnForward = document.getElementById("btn-forward");
const btnReload = document.getElementById("btn-reload");
const btnHome = document.getElementById("btn-home");
const btnShield = document.getElementById("btn-shield");
const urlForm = document.getElementById("url-form");
const urlInput = document.getElementById("url-input");
const btnStar = document.getElementById("btn-star");
const btnBookmarks = document.getElementById("btn-bookmarks");
const btnGuide = document.getElementById("btn-guide");
const guideDrawer = document.getElementById("guide-drawer");
const btnCloseGuide = document.getElementById("btn-close-guide");
const bookmarksDrawer = document.getElementById("bookmarks-drawer");
const bookmarksContent = document.getElementById("bookmarks-content");
const btnAddBookmark = document.getElementById("btn-add-bookmark");
const btnCloseBookmarks = document.getElementById("btn-close-bookmarks");
const roomStreamsBar = document.getElementById("room-streams-bar");
const roomStreamsText = document.getElementById("room-streams-text");
const btnOpenRoomStreams = document.getElementById("btn-open-room-streams");
const btnClearRoomStreamsBar = document.getElementById("btn-clear-room-streams-bar");
const updateBar = document.getElementById("update-bar");
const updateBarText = document.getElementById("update-bar-text");
const updateFill = document.getElementById("update-fill");
const guestAssistBar = document.getElementById("guest-assist-bar");
const btnCancelGuestAssist = document.getElementById("btn-cancel-guest-assist");

const drawer = document.getElementById("streams-drawer");
const drawerTitle = document.getElementById("drawer-title");
const pairHint = document.getElementById("pair-hint");
const drawerContent = document.getElementById("drawer-content");
const btnExtractPage = document.getElementById("btn-extract-page");
const btnClearStreams = document.getElementById("btn-clear-streams");
const btnCloseDrawer = document.getElementById("btn-close-drawer");

let latestStreams = [];
let activeDrawerTab = "combined";
let preselectedVideoUrl = null;
let preselectedAudioUrl = null;

btnTabRoom.addEventListener("click", () => window.StreamSyncShell.switchTab("room"));
btnTabBrowser.addEventListener("click", () => window.StreamSyncShell.switchTab("browser"));
btnBack.addEventListener("click", () => window.StreamSyncShell.navAction("back"));
btnForward.addEventListener("click", () => window.StreamSyncShell.navAction("forward"));
btnReload.addEventListener("click", () => window.StreamSyncShell.navAction("reload"));
if (btnHome) btnHome.addEventListener("click", () => window.StreamSyncShell.goHome());
btnShield.addEventListener("click", () => window.StreamSyncShell.toggleShield());
if (btnStar) btnStar.addEventListener("click", () => window.StreamSyncShell.toggleBookmark());
if (btnBookmarks) btnBookmarks.addEventListener("click", () => window.StreamSyncShell.toggleBookmarks());
if (btnCloseBookmarks) btnCloseBookmarks.addEventListener("click", () => window.StreamSyncShell.toggleBookmarks(false));
if (btnAddBookmark) btnAddBookmark.addEventListener("click", () => window.StreamSyncShell.toggleBookmark());
if (btnOpenRoomStreams) btnOpenRoomStreams.addEventListener("click", () => window.StreamSyncShell.toggleDrawer(true));
if (btnClearRoomStreamsBar) btnClearRoomStreamsBar.addEventListener("click", () => window.StreamSyncShell.clearStreams());
if (btnGuide) btnGuide.addEventListener("click", () => window.StreamSyncShell.toggleGuide());
if (btnCloseGuide) btnCloseGuide.addEventListener("click", () => window.StreamSyncShell.toggleGuide(false));

window.StreamSyncShell.onUpdateProgress((info) => {
  if (!info) return;
  if (info.done) {
    updateBar.classList.add("hidden");
    updateFill.style.width = "0%";
  } else if (typeof info.pct === "number" && info.pct >= 0) {
    updateBar.classList.remove("hidden");
    updateFill.style.width = `${info.pct}%`;
    updateBarText.textContent = info.text || `Aggiornamento... ${info.pct}%`;
  } else {
    updateBar.classList.remove("hidden");
    updateBarText.textContent = info.text || "Download aggiornamento...";
  }
});
btnCloseDrawer.addEventListener("click", () => window.StreamSyncShell.toggleDrawer(false));
btnExtractPage.addEventListener("click", () => window.StreamSyncShell.extractCurrentPage());
btnClearStreams.addEventListener("click", () => window.StreamSyncShell.clearStreams());
if (btnCancelGuestAssist) {
  btnCancelGuestAssist.addEventListener("click", () => window.StreamSyncShell.cancelGuestAssist());
}

urlForm.addEventListener("submit", (e) => {
  e.preventDefault();
  urlInput.blur();
  window.StreamSyncShell.navigate(urlInput.value);
});

document.querySelectorAll(".dtab").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeDrawerTab = btn.dataset.tab;
    renderDrawer();
  });
});

function renderBookmarks(list) {
  if (!bookmarksContent) return;
  bookmarksContent.innerHTML = "";
  const items = Array.isArray(list) ? list : [];
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty-msg";
    empty.textContent = "Nessun preferito salvato. Clicca la stellina ☆ nella barra indirizzi per salvare un sito.";
    bookmarksContent.appendChild(empty);
    return;
  }
  items.forEach((b) => {
    const row = document.createElement("div");
    row.className = "bookmark-row";
    const info = document.createElement("div");
    info.className = "bookmark-info";
    info.addEventListener("click", () => window.StreamSyncShell.openBookmark(b.url));
    const t = document.createElement("div");
    t.className = "bookmark-title";
    t.textContent = `★ ${b.title || shortUrl(b.url)}`;
    const u = document.createElement("div");
    u.className = "bookmark-url";
    u.textContent = b.url;
    info.append(t, u);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-sm btn-warn";
    del.textContent = "✕";
    del.title = "Elimina preferito";
    del.addEventListener("click", () => window.StreamSyncShell.removeBookmark(b.url));
    row.append(info, del);
    bookmarksContent.appendChild(row);
  });
}

window.StreamSyncShell.onShellState((state) => {
  const isRoom = state.activeTab === "room";
  if (typeof state.topOffset === "number") {
    document.documentElement.style.setProperty("--drawer-top", `${state.topOffset}px`);
  }
  btnTabRoom.classList.toggle("active", isRoom);
  btnTabBrowser.classList.toggle("active", !isRoom);
  btnTabRoom.classList.toggle("has-streams", !isRoom && Boolean(state.hasUnviewedStreams));

  const sCount = typeof state.streamCount === "number" ? state.streamCount : latestStreams.length;
  if (labelRoom) {
    labelRoom.textContent = sCount > 0 ? `Room (${sCount})` : "Room";
  }

  document.querySelectorAll(".browser-only").forEach((el) => {
    el.classList.toggle("hidden", isRoom);
  });

  if (roomStreamsBar) {
    roomStreamsBar.classList.toggle("hidden", !state.roomStreamsBarVisible);
  }
  if (roomStreamsText) {
    roomStreamsText.textContent = `Flussi rilevati (${sCount}) — scegli lo stream da trasmettere in Room`;
  }

  btnBack.disabled = !state.canGoBack;
  btnForward.disabled = !state.canGoForward;

  if (document.activeElement !== urlInput) {
    urlInput.value = state.url || "";
  }

  if (btnStar) {
    btnStar.textContent = state.isBookmarked ? "★" : "☆";
    btnStar.classList.toggle("saved", Boolean(state.isBookmarked));
  }

  if (state.shield) {
    btnShield.classList.toggle("off", !state.shield.enabled);
    btnShield.textContent = state.shield.enabled
      ? state.shield.blockedCount > 0
        ? `Shield (${state.shield.blockedCount})`
        : "Shield: ON"
      : "Shield: OFF";
  }

  if (guestAssistBar) {
    guestAssistBar.classList.toggle("hidden", !state.guestAssistActive);
  }
  if (guideDrawer) {
    guideDrawer.classList.toggle("hidden", !state.guideOpen);
  }
  if (bookmarksDrawer) {
    bookmarksDrawer.classList.toggle("hidden", !state.bookmarksOpen);
    if (state.bookmarksOpen) {
      renderBookmarks(state.bookmarks || []);
    }
  }
  if (btnGuide) {
    btnGuide.classList.toggle("active", Boolean(state.guideOpen));
  }
  drawer.classList.toggle("hidden", !state.drawerOpen);
  if (state.drawerOpen) {
    renderDrawer();
  }
});

window.StreamSyncShell.onStreamsUpdated((streams) => {
  latestStreams = Array.isArray(streams) ? streams : [];
  if (labelRoom) {
    labelRoom.textContent = latestStreams.length > 0 ? `Room (${latestStreams.length})` : "Room";
  }
  if (roomStreamsText) {
    roomStreamsText.textContent = `Flussi rilevati (${latestStreams.length}) — scegli lo stream da trasmettere in Room`;
  }
  if (!drawer.classList.contains("hidden")) {
    renderDrawer();
  }
});

function shortUrl(url) {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return url;
  }
}

function renderDrawer() {
  const combined = latestStreams.filter((s) => s.kind === "COMBINED");
  const videoOnly = latestStreams.filter((s) => s.kind === "VIDEO_ONLY");
  const audioOnly = latestStreams.filter((s) => s.kind === "AUDIO_ONLY");
  const pairableVideos = [...videoOnly, ...combined];

  drawerTitle.textContent = `Detected Streams (${latestStreams.length})`;
  document.getElementById("cnt-combined").textContent = String(combined.length);
  document.getElementById("cnt-video").textContent = String(videoOnly.length);
  document.getElementById("cnt-audio").textContent = String(audioOnly.length);

  if (videoOnly.length > 0 && audioOnly.length > 0) {
    pairHint.textContent = `Separated Video (${videoOnly.length}) & Audio (${audioOnly.length}) detected — use "Pair V + A" to sync any Video + Audio language.`;
    pairHint.classList.remove("hidden");
  } else {
    pairHint.classList.add("hidden");
  }

  document.querySelectorAll(".dtab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === activeDrawerTab);
  });

  drawerContent.innerHTML = "";

  if (activeDrawerTab === "pair") {
    renderPairTab(pairableVideos, audioOnly);
    return;
  }

  if (activeDrawerTab === "manual") {
    renderManualTab();
    return;
  }

  const list =
    activeDrawerTab === "combined"
      ? combined
      : activeDrawerTab === "video"
        ? videoOnly
        : audioOnly;

  if (!list.length) {
    const msg = document.createElement("div");
    msg.className = "empty-msg";
    msg.textContent =
      latestStreams.length === 0
        ? "No media streams detected yet. Open a video page in the Browser tab and press Play."
        : "No streams in this category. Check the other tabs or 'Pair V + A'.";
    drawerContent.appendChild(msg);
    return;
  }

  for (const s of list) {
    const card = document.createElement("div");
    card.className = "stream-card";

    const title = document.createElement("div");
    title.className = s.isDrmProtected ? "stream-title drm" : "stream-title";
    title.textContent = s.label;

    const meta = document.createElement("div");
    meta.className = "stream-meta";
    meta.textContent = s.subtitle || "";

    const urlDiv = document.createElement("div");
    urlDiv.className = "stream-url";
    urlDiv.title = s.url;
    urlDiv.textContent = shortUrl(s.url);

    const actions = document.createElement("div");
    actions.className = "stream-actions";

    if (s.isDrmProtected) {
      const drmSpan = document.createElement("span");
      drmSpan.className = "stream-title drm";
      drmSpan.style.fontSize = "11.5px";
      drmSpan.textContent = "DRM Encrypted (Widevine/PlayReady — not supported)";
      actions.appendChild(drmSpan);
    } else {
      if (s.kind === "COMBINED") {
        const playBtn = document.createElement("button");
        playBtn.className = "btn-sm btn-primary";
        playBtn.textContent = "Play in Room";
        playBtn.addEventListener("click", () => window.StreamSyncShell.playInRoom(s, null));
        actions.appendChild(playBtn);

        if (audioOnly.length > 0) {
          const pairAlt = document.createElement("button");
          pairAlt.className = "btn-sm";
          pairAlt.textContent = "Pair External Audio";
          pairAlt.addEventListener("click", () => {
            preselectedVideoUrl = s.normalizedUrl;
            activeDrawerTab = "pair";
            renderDrawer();
          });
          actions.appendChild(pairAlt);
        }
      } else if (s.kind === "VIDEO_ONLY") {
        if (audioOnly.length > 0) {
          const pairBtn = document.createElement("button");
          pairBtn.className = "btn-sm btn-primary";
          pairBtn.textContent = "Pair with Audio...";
          pairBtn.addEventListener("click", () => {
            preselectedVideoUrl = s.normalizedUrl;
            activeDrawerTab = "pair";
            renderDrawer();
          });
          actions.appendChild(pairBtn);
        }
        const mutedBtn = document.createElement("button");
        mutedBtn.className = "btn-sm btn-warn";
        mutedBtn.textContent = "Play Muted";
        mutedBtn.addEventListener("click", () => window.StreamSyncShell.playInRoom(s, null));
        actions.appendChild(mutedBtn);
      } else {
        if (pairableVideos.length > 0) {
          const pairBtn = document.createElement("button");
          pairBtn.className = "btn-sm btn-primary";
          pairBtn.textContent = "Pair with Video...";
          pairBtn.addEventListener("click", () => {
            preselectedAudioUrl = s.normalizedUrl;
            activeDrawerTab = "pair";
            renderDrawer();
          });
          actions.appendChild(pairBtn);
        }
        const playAudio = document.createElement("button");
        playAudio.className = "btn-sm";
        playAudio.textContent = "Play Audio";
        playAudio.addEventListener("click", () => window.StreamSyncShell.playInRoom(s, null));
        actions.appendChild(playAudio);
      }

      const copyBtn = document.createElement("button");
      copyBtn.className = "btn-sm";
      copyBtn.textContent = "Copy URL";
      copyBtn.addEventListener("click", () => {
        window.StreamSyncShell.copyText(s.url);
        copyBtn.textContent = "Copied!";
        setTimeout(() => (copyBtn.textContent = "Copy URL"), 1200);
      });
      actions.appendChild(copyBtn);
    }

    card.append(title, meta, urlDiv, actions);
    drawerContent.appendChild(card);
  }
}

function renderPairTab(videos, audios) {
  const playableV = videos.filter((s) => !s.isDrmProtected);
  const playableA = audios.filter((s) => !s.isDrmProtected);

  if (!playableV.length || !playableA.length) {
    const empty = document.createElement("div");
    empty.className = "empty-msg";
    empty.textContent =
      "Manual pairing requires at least 1 Video stream and 1 Audio-Only track. Play the video in the Browser tab so both tracks are captured.";
    drawerContent.appendChild(empty);
    return;
  }

  const box = document.createElement("div");
  box.className = "pair-box";

  const vLabel = document.createElement("label");
  vLabel.textContent = `1. Video Stream (${playableV.length})`;
  const vSelect = document.createElement("select");
  playableV.forEach((v, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx);
    opt.textContent = `[${v.kind === "VIDEO_ONLY" ? "Video-Only" : "Muxed"}] ${v.label} — ${v.subtitle || ""}`;
    if (preselectedVideoUrl && v.normalizedUrl === preselectedVideoUrl) opt.selected = true;
    vSelect.appendChild(opt);
  });
  vLabel.appendChild(vSelect);

  const aLabel = document.createElement("label");
  aLabel.textContent = `2. Audio Track (${playableA.length})`;
  const aSelect = document.createElement("select");
  playableA.forEach((a, idx) => {
    const opt = document.createElement("option");
    opt.value = String(idx);
    opt.textContent = `${a.label} — ${a.subtitle || ""}`;
    if (preselectedAudioUrl && a.normalizedUrl === preselectedAudioUrl) opt.selected = true;
    aSelect.appendChild(opt);
  });
  aLabel.appendChild(aSelect);

  const playBtn = document.createElement("button");
  playBtn.className = "btn-primary";
  playBtn.textContent = "Play Selected Video + Audio in Sync";
  playBtn.addEventListener("click", () => {
    const v = playableV[Number(vSelect.value)];
    const a = playableA[Number(aSelect.value)];
    if (v && a) {
      window.StreamSyncShell.playInRoom(v, a);
    }
  });

  box.append(vLabel, aLabel, playBtn);
  drawerContent.appendChild(box);
}

function renderManualTab() {
  const box = document.createElement("div");
  box.className = "pair-box";

  const info = document.createElement("div");
  info.className = "empty-msg";
  info.style.padding = "0";
  info.textContent = "Paste 1 Video URL + optional 1 Audio URL directly (bypasses yt-dlp / Cloudflare).";

  const vLabel = document.createElement("label");
  vLabel.textContent = "Video URL (Combined or Video-Only)";
  const vInput = document.createElement("input");
  vInput.type = "url";
  vInput.placeholder = "https://.../video.mp4 or .m3u8";
  vInput.style.cssText = "width:100%;padding:7px 9px;border-radius:7px;background:#0b0f17;color:#e6edf7;border:1px solid #283348;font-size:12px;";
  vLabel.appendChild(vInput);

  const aLabel = document.createElement("label");
  aLabel.textContent = "Audio URL (Optional)";
  const aInput = document.createElement("input");
  aInput.type = "url";
  aInput.placeholder = "https://.../audio.m4a or .m3u8";
  aInput.style.cssText = "width:100%;padding:7px 9px;border-radius:7px;background:#0b0f17;color:#e6edf7;border:1px solid #283348;font-size:12px;";
  aLabel.appendChild(aInput);

  const playBtn = document.createElement("button");
  playBtn.className = "btn-primary";
  playBtn.textContent = "Play Direct URL(s) in Room";
  playBtn.addEventListener("click", () => {
    const vUrl = vInput.value.trim();
    const aUrl = aInput.value.trim();
    if (!/^https?:\/\//i.test(vUrl)) return;
    const vLow = vUrl.toLowerCase();
    const vStream = {
      url: vUrl,
      normalizedUrl: vUrl,
      kind: aUrl ? "VIDEO_ONLY" : "COMBINED",
      container: vLow.includes(".m3u8") ? "m3u8" : vLow.includes(".mpd") ? "mpd" : "mp4",
      label: aUrl ? "Manual Video + Audio" : "Manual Direct Stream",
      isHls: vLow.includes(".m3u8"),
      isDash: vLow.includes(".mpd"),
      requestHeaders: {},
    };
    const aStream = /^https?:\/\//i.test(aUrl)
      ? {
          url: aUrl,
          normalizedUrl: aUrl,
          kind: "AUDIO_ONLY",
          container: aUrl.toLowerCase().includes(".m3u8") ? "m3u8" : "m4a",
          label: "Manual Audio Track",
          isHls: aUrl.toLowerCase().includes(".m3u8"),
          isDash: aUrl.toLowerCase().includes(".mpd"),
          requestHeaders: {},
        }
      : null;
    window.StreamSyncShell.playInRoom(vStream, aStream);
  });

  box.append(info, vLabel, aLabel, playBtn);
  drawerContent.appendChild(box);
}
