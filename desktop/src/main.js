"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { app, BrowserWindow, WebContentsView, ipcMain, session, clipboard, dialog, net, shell, desktopCapturer } = require("electron");
const { DesktopAdBlockManager, registrableDomain, extractHost } = require("./adblockManager");
const { DesktopStreamSniffer } = require("./streamSniffer");

const DEFAULT_SERVER_URL = "https://streamsync-pj98.onrender.com/";
const DEFAULT_BROWSER_URL = "https://www.google.com";
const TOPBAR_HEIGHT = 64;
const DRAWER_WIDTH = 440;

class JsonConfigStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = {};
    try {
      if (fs.existsSync(filePath)) {
        this.data = JSON.parse(fs.readFileSync(filePath, "utf8"));
      }
    } catch {
      this.data = {};
    }
  }

  get(key, fallback) {
    return this.data[key] !== undefined ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), "utf8");
    } catch {
      // Ignore disk write failure on read-only paths
    }
  }
}

let mainWindow = null;
let roomView = null;
let browserView = null;
let configStore = null;
let adBlockManager = null;
let streamSniffer = null;

let activeTab = "room"; // "room" | "browser"
let drawerOpen = false;
let guideOpen = false;
let bookmarksOpen = false;
let hasUnviewedStreams = false;
let lastKnownStreamCount = 0;
let updateBarVisible = false;
let updateCheckInFlight = false;
let updatePromptShowing = false;
let lastUpdateCheckMs = 0;
let lastSuccessfulUpdateCheckMs = 0;
let isHtmlFullscreen = false;
let wasFullScreenBeforeHtml = false;
let currentBrowserUrl = DEFAULT_BROWSER_URL;
let entryBrowserUrl = "";
let recentUserClicks = [];
let isGuestExtracting = false;
let guestAssistActive = false;
let activeGuestCancelFn = null;
let currentRoomUrl = DEFAULT_SERVER_URL;
let lastBrowserNavSig = "";

// Host -> { Referer, Origin, User-Agent, Cookie } injected into roomSession for protected streams
const roomStreamHeadersByHost = new Map();

function registerRoomStreamHeaders(urls, headers) {
  if (!headers || typeof headers !== "object") return;
  const clean = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!v) continue;
    const low = k.toLowerCase();
    if (low === "referer" || low === "origin" || low === "user-agent" || low === "cookie") {
      clean[k] = String(v);
    }
  }
  if (Object.keys(clean).length === 0) return;
  for (const u of urls || []) {
    if (!u) continue;
    const host = extractHost(u);
    if (host) {
      roomStreamHeadersByHost.set(host, clean);
      roomStreamHeadersByHost.set(registrableDomain(host), clean);
    }
  }
}

function configureRoomHeaderAndCorsProxy(roomSession) {
  const serverOriginHost = () => extractHost(currentRoomUrl);

  roomSession.webRequest.onBeforeSendHeaders({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    const reqHost = extractHost(details.url);
    const sHost = serverOriginHost();
    if (reqHost && reqHost !== sHost) {
      const custom = roomStreamHeadersByHost.get(reqHost) || roomStreamHeadersByHost.get(registrableDomain(reqHost));
      if (custom) {
        const updated = { ...details.requestHeaders };
        for (const [k, v] of Object.entries(custom)) {
          // Remove case-insensitive duplicates before setting
          for (const existingKey of Object.keys(updated)) {
            if (existingKey.toLowerCase() === k.toLowerCase()) {
              delete updated[existingKey];
            }
          }
          updated[k] = v;
        }
        callback({ requestHeaders: updated });
        return;
      }
    }
    callback({ cancel: false });
  });

  // Relax CORS on cross-origin media responses loaded by hls.js / dash.js inside roomView
  roomSession.webRequest.onHeadersReceived({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    const reqHost = extractHost(details.url);
    const sHost = serverOriginHost();
    if (reqHost && reqHost !== sHost) {
      const hasCustomRule =
        roomStreamHeadersByHost.has(reqHost) || roomStreamHeadersByHost.has(registrableDomain(reqHost));
      const ct = Object.entries(details.responseHeaders || {}).find(([k]) => k.toLowerCase() === "content-type");
      const ctVal = ct ? (Array.isArray(ct[1]) ? ct[1][0] : ct[1]) : "";
      const looksMedia =
        hasCustomRule ||
        /(mpegurl|dash\+xml|^video\/|^audio\/|mp2t|octet-stream)/i.test(String(ctVal)) ||
        /\.(m3u8|mpd|ts|m4s|mp4|webm|m4a|aac|mp3|opus)(\?|$)/i.test(details.url);

      if (looksMedia) {
        const respHeaders = { ...(details.responseHeaders || {}) };
        for (const key of Object.keys(respHeaders)) {
          const low = key.toLowerCase();
          if (
            low === "access-control-allow-origin" ||
            low === "access-control-allow-headers" ||
            low === "access-control-allow-methods" ||
            low === "access-control-allow-credentials"
          ) {
            delete respHeaders[key];
          }
        }
        let originHeader = "*";
        try {
          originHeader = new URL(currentRoomUrl).origin;
        } catch {
          originHeader = "*";
        }
        respHeaders["Access-Control-Allow-Origin"] = [originHeader];
        respHeaders["Access-Control-Allow-Credentials"] = ["true"];
        respHeaders["Access-Control-Allow-Methods"] = ["GET, HEAD, OPTIONS"];
        respHeaders["Access-Control-Allow-Headers"] = ["*"];
        callback({ responseHeaders: respHeaders });
        return;
      }
    }
    callback({ cancel: false });
  });
}

function getBookmarks() {
  const raw = configStore ? configStore.get("bookmarks", []) : [];
  if (!Array.isArray(raw)) return [];
  return raw.filter((b) => b && typeof b.url === "string" && /^https?:\/\//i.test(b.url));
}

function saveBookmarks(list) {
  if (configStore) {
    configStore.set("bookmarks", list.slice(0, 100));
  }
}

function isUrlBookmarked(url) {
  const target = String(url || "").trim().toLowerCase();
  if (!target) return false;
  return getBookmarks().some((b) => b.url.trim().toLowerCase() === target);
}

function normalizeUserInputToUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!trimmed.includes(" ") && trimmed.includes(".")) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function computeTopOffset() {
  const streamCount = streamSniffer ? streamSniffer.getSortedStreams().length : 0;
  const roomStreamsBarVisible = activeTab === "room" && streamCount > 0;
  return TOPBAR_HEIGHT + (updateBarVisible ? 36 : 0) + (guestAssistActive ? 38 : 0) + (roomStreamsBarVisible ? 38 : 0);
}

function layoutViews() {
  if (!mainWindow || !roomView || !browserView) return;
  const [winW, winH] = mainWindow.getContentSize();
  const canSetVisible =
    typeof roomView.setVisible === "function" && typeof browserView.setVisible === "function";
  const hiddenBounds = { x: 0, y: TOPBAR_HEIGHT, width: 1, height: 1 };

  if (isHtmlFullscreen) {
    const fullBounds = { x: 0, y: 0, width: winW, height: winH };
    if (activeTab === "room") {
      if (canSetVisible) {
        browserView.setVisible(false);
        roomView.setVisible(true);
      }
      roomView.setBounds(fullBounds);
      if (!canSetVisible) browserView.setBounds(hiddenBounds);
    } else {
      if (canSetVisible) {
        roomView.setVisible(false);
        browserView.setVisible(true);
      }
      browserView.setBounds(fullBounds);
      if (!canSetVisible) roomView.setBounds(hiddenBounds);
    }
    return;
  }

  const topOffset = computeTopOffset();
  const contentH = Math.max(0, winH - topOffset);
  const contentW = (drawerOpen || guideOpen || bookmarksOpen) ? Math.max(320, winW - DRAWER_WIDTH) : winW;

  const activeBounds = { x: 0, y: topOffset, width: contentW, height: contentH };

  if (activeTab === "room") {
    if (canSetVisible) {
      browserView.setVisible(false);
      roomView.setVisible(true);
    }
    roomView.setBounds(activeBounds);
    if (!canSetVisible) browserView.setBounds(hiddenBounds);
  } else {
    if (canSetVisible) {
      roomView.setVisible(false);
      browserView.setVisible(true);
    }
    browserView.setBounds(activeBounds);
    if (!canSetVisible) roomView.setBounds(hiddenBounds);
  }
}

function sendShellState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const streamCount = streamSniffer ? streamSniffer.getSortedStreams().length : 0;
  const roomStreamsBarVisible = activeTab === "room" && streamCount > 0;
  const topOffset = computeTopOffset();
  mainWindow.webContents.send("shell:state", {
    activeTab,
    drawerOpen,
    guideOpen,
    bookmarksOpen,
    guestAssistActive,
    streamCount,
    hasUnviewedStreams,
    roomStreamsBarVisible,
    topOffset,
    isBookmarked: isUrlBookmarked(currentBrowserUrl),
    bookmarks: getBookmarks(),
    url: activeTab === "room" ? currentRoomUrl : currentBrowserUrl,
    canGoBack: activeTab === "room" ? roomView.webContents.canGoBack() : browserView.webContents.canGoBack(),
    canGoForward: activeTab === "room" ? roomView.webContents.canGoForward() : browserView.webContents.canGoForward(),
    shield: {
      enabled: adBlockManager ? adBlockManager.isShieldEnabledForUrl(currentBrowserUrl) : true,
      blockedCount: adBlockManager ? adBlockManager.blockedOnPage : 0,
    },
  });
}

function computeNavSignature(url) {
  try {
    const u = new URL(url);
    return `${registrableDomain(u.hostname)}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

function installWebRequestMultiplexer(targetSession) {
  const wr = targetSession.webRequest;
  const origBeforeReq = wr.onBeforeRequest.bind(wr);
  const origBeforeSend = wr.onBeforeSendHeaders.bind(wr);
  const origHeadersRecv = wr.onHeadersReceived.bind(wr);

  const beforeReqHandlers = [];
  const beforeSendHandlers = [];
  const headersRecvHandlers = [];

  // Register each underlying Electron webRequest listener EXACTLY ONCE.
  // Calling origBeforeReq/origBeforeSend/origHeadersRecv repeatedly replaces/duplicates
  // listeners and can stall requests (leaving blank white pages).
  let beforeReqAttached = false;
  let beforeSendAttached = false;
  let headersRecvAttached = false;

  const makeSafeCb = (cb) => {
    let done = false;
    return (result) => {
      if (done) return;
      done = true;
      cb(result || {});
    };
  };

  wr.onBeforeRequest = (filterOrListener, maybeListener) => {
    const fn = typeof filterOrListener === "function" ? filterOrListener : maybeListener;
    if (typeof fn === "function" && !beforeReqHandlers.includes(fn)) {
      beforeReqHandlers.push(fn);
    }
    if (!beforeReqAttached) {
      beforeReqAttached = true;
      origBeforeReq({ urls: ["<all_urls>"] }, (details, rawCb) => {
        const cb = makeSafeCb(rawCb);
        let idx = 0;
        const next = (res) => {
          if (res && (res.cancel || res.redirectURL)) return cb(res);
          if (idx >= beforeReqHandlers.length) return cb({});
          const h = beforeReqHandlers[idx++];
          try {
            h(details, next);
          } catch {
            next({});
          }
        };
        next({});
      });
    }
  };

  wr.onBeforeSendHeaders = (filterOrListener, maybeListener) => {
    const fn = typeof filterOrListener === "function" ? filterOrListener : maybeListener;
    if (typeof fn === "function" && !beforeSendHandlers.includes(fn)) {
      beforeSendHandlers.push(fn);
    }
    if (!beforeSendAttached) {
      beforeSendAttached = true;
      origBeforeSend({ urls: ["<all_urls>"] }, (details, rawCb) => {
        const cb = makeSafeCb(rawCb);
        let currentHeaders = details.requestHeaders;
        let idx = 0;
        const next = (res) => {
          if (res && res.cancel) return cb(res);
          if (res && res.requestHeaders) currentHeaders = res.requestHeaders;
          if (idx >= beforeSendHandlers.length) {
            return cb(currentHeaders !== details.requestHeaders ? { requestHeaders: currentHeaders } : {});
          }
          const h = beforeSendHandlers[idx++];
          try {
            h({ ...details, requestHeaders: currentHeaders }, next);
          } catch {
            next({});
          }
        };
        next({});
      });
    }
  };

  wr.onHeadersReceived = (filterOrListener, maybeListener) => {
    const fn = typeof filterOrListener === "function" ? filterOrListener : maybeListener;
    if (typeof fn === "function" && !headersRecvHandlers.includes(fn)) {
      headersRecvHandlers.push(fn);
    }
    if (!headersRecvAttached) {
      headersRecvAttached = true;
      origHeadersRecv({ urls: ["<all_urls>"] }, (details, rawCb) => {
        const cb = makeSafeCb(rawCb);
        let currentRespHeaders = details.responseHeaders;
        let idx = 0;
        const next = (res) => {
          if (res && res.cancel) return cb(res);
          if (res && res.responseHeaders) currentRespHeaders = res.responseHeaders;
          if (idx >= headersRecvHandlers.length) {
            return cb(currentRespHeaders !== details.responseHeaders ? { responseHeaders: currentRespHeaders } : {});
          }
          const h = headersRecvHandlers[idx++];
          try {
            h({ ...details, responseHeaders: currentRespHeaders }, next);
          } catch {
            next({});
          }
        };
        next({});
      });
    }
  };
}

function attachRecoveryHandlers(view, label, fallbackUrl) {
  if (!view || !view.webContents) return;
  const wc = view.webContents;

  const renderDarkErrorPage = (failedUrl, reason) => {
    if (wc.isDestroyed()) return;
    const safeUrl = String(failedUrl || fallbackUrl || "").replace(/["'<>]/g, "");
    const safeReason = String(reason || "Errore di caricamento").replace(/[<>]/g, "");
    const html = `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><style>
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0B0F17;color:#E6EDF7;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
      .box{max-width:520px;padding:28px;border-radius:14px;background:#131A26;border:1px solid #263248;text-align:center}
      h2{margin:0 0 10px;font-size:19px}p{margin:0 0 16px;color:#93A4BD;font-size:13px;word-break:break-all}
      button{padding:10px 20px;border:none;border-radius:8px;background:#6366F1;color:#fff;font-weight:700;cursor:pointer}
    </style></head><body><div class="box">
      <h2>Impossibile caricare ${label}</h2>
      <p>${safeReason}</p>
      <p>${safeUrl}</p>
      <button onclick="location.href='${safeUrl || fallbackUrl}'">Riprova</button>
    </div></body></html>`;
    wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
  };

  wc.on("did-fail-load", (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    // Ignore ERR_ABORTED (-3) caused by normal redirects or user navigating away
    if (!isMainFrame || errorCode === -3) return;
    if (validatedURL && validatedURL.startsWith("data:")) return;
    renderDarkErrorPage(validatedURL, `${errorDescription || "Connessione interrotta"} (${errorCode})`);
  });

  wc.on("render-process-gone", (_e, details) => {
    if (wc.isDestroyed()) return;
    const reason = (details && details.reason) || "crash";
    const lastUrl = wc.getURL() || fallbackUrl;
    setTimeout(() => {
      if (wc.isDestroyed()) return;
      if (lastUrl && /^https?:\/\//i.test(lastUrl)) {
        wc.loadURL(lastUrl).catch(() => renderDarkErrorPage(lastUrl, `Processo renderer terminato (${reason})`));
      } else {
        renderDarkErrorPage(fallbackUrl, `Processo renderer terminato (${reason})`);
      }
    }, 350);
  });
}

async function createMainWindow() {
  configStore = new JsonConfigStore(path.join(app.getPath("userData"), "streamsync-desktop-config.json"));
  currentRoomUrl = configStore.get("serverUrl", DEFAULT_SERVER_URL);

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: "#0B0F17",
    title: "StreamSync Desktop",
    icon: path.join(__dirname, "..", "assets", process.platform === "win32" ? "icon.ico" : "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await mainWindow.loadFile(path.join(__dirname, "index.html"));

  const roomSession = session.fromPartition("persist:streamsync-room");
  const browserSession = session.fromPartition("persist:streamsync-browser");

  roomSession.clearCache().catch(() => {});
  roomSession.setDisplayMediaRequestHandler((_request, callback) => {
    desktopCapturer.getSources({ types: ["window", "screen"] })
      .then((sources) => {
        const own = sources.find((s) => s.name && s.name.includes("StreamSync")) || sources[0];
        if (own) {
          callback({ video: own, audio: "loopback" });
        } else {
          callback({});
        }
      })
      .catch(() => callback({}));
  });
  configureRoomHeaderAndCorsProxy(roomSession);
  installWebRequestMultiplexer(browserSession);

  // Initialize uBlock / EasyList AdBlock Engine on browserSession
  adBlockManager = new DesktopAdBlockManager(app.getPath("userData"), configStore, () => {
    sendShellState();
  });
  await adBlockManager.init(browserSession);

  // Initialize VDH-grade Stream Sniffer (webRequest multiplexer + CDP + subframe preload JS hooks)
  streamSniffer = new DesktopStreamSniffer((sortedStreams) => {
    const prevCount = lastKnownStreamCount;
    lastKnownStreamCount = sortedStreams.length;
    if (sortedStreams.length > prevCount && sortedStreams.length > 0 && !drawerOpen) {
      hasUnviewedStreams = true;
    } else if (sortedStreams.length === 0) {
      hasUnviewedStreams = false;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("streams:updated", sortedStreams);
      layoutViews();
      sendShellState();
    }
  });
  streamSniffer.attachToSession(browserSession);

  roomView = new WebContentsView({
    webPreferences: {
      session: roomSession,
      preload: path.join(__dirname, "roomPreload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (typeof roomView.setBackgroundColor === "function") {
    roomView.setBackgroundColor("#0B0F17");
  }

  browserView = new WebContentsView({
    webPreferences: {
      session: browserSession,
      preload: path.join(__dirname, "browserPreload.js"),
      nodeIntegrationInSubFrames: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  if (typeof browserView.setBackgroundColor === "function") {
    browserView.setBackgroundColor("#0B0F17");
  }

  attachRecoveryHandlers(roomView, "la Room", DEFAULT_SERVER_URL);
  attachRecoveryHandlers(browserView, "la pagina", DEFAULT_BROWSER_URL);

  streamSniffer.attachToWebContents(browserView.webContents);

  mainWindow.contentView.addChildView(roomView);
  mainWindow.contentView.addChildView(browserView);

  const attachFullscreenHandlers = (wc) => {
    wc.on("enter-html-full-screen", () => {
      isHtmlFullscreen = true;
      wasFullScreenBeforeHtml = mainWindow.isFullScreen();
      if (!wasFullScreenBeforeHtml) {
        mainWindow.setFullScreen(true);
      }
      layoutViews();
      setTimeout(layoutViews, 80);
    });
    wc.on("leave-html-full-screen", () => {
      isHtmlFullscreen = false;
      if (!wasFullScreenBeforeHtml && mainWindow.isFullScreen()) {
        mainWindow.setFullScreen(false);
      }
      layoutViews();
      setTimeout(layoutViews, 80);
    });
    wc.on("did-navigate", () => {
      if (isHtmlFullscreen) {
        isHtmlFullscreen = false;
        if (!wasFullScreenBeforeHtml && mainWindow.isFullScreen()) {
          mainWindow.setFullScreen(false);
        }
        layoutViews();
      }
    });
  };
  attachFullscreenHandlers(roomView.webContents);
  attachFullscreenHandlers(browserView.webContents);

  // Popup & Ad Redirect Shield on browserView
  browserView.webContents.setWindowOpenHandler(({ url }) => {
    if (adBlockManager.shouldBlockPopup(url, currentBrowserUrl)) {
      return { action: "deny" };
    }
    if (url && /^https?:\/\//i.test(url)) {
      browserView.webContents.loadURL(url);
    }
    return { action: "deny" };
  });

  browserView.webContents.on("did-start-navigation", (_e, url, _isInPlace, isMainFrame) => {
    if (!isMainFrame || !url) return;
    currentBrowserUrl = url;
    const domainSig = extractHost(url) ? registrableDomain(extractHost(url)) : "";
    if (domainSig && domainSig !== lastBrowserNavSig) {
      lastBrowserNavSig = domainSig;
      adBlockManager.syncForNavigation(url, true);
    } else {
      adBlockManager.syncForNavigation(url, false);
    }
    sendShellState();
  });

  const scanPagePlayerStreams = async () => {
    if (!browserView || browserView.webContents.isDestroyed()) return;
    try {
      const pageUrl = browserView.webContents.getURL();
      const pageTitle = browserView.webContents.getTitle();
      const found = await browserView.webContents.executeJavaScript(`
        (function() {
          const out = [];
          try {
            // 1. YouTube playerResponse streamingData (works even when YouTube uses SABR/UMP!)
            const mp = document.getElementById('movie_player');
            const pr = (mp && typeof mp.getPlayerResponse === 'function' ? mp.getPlayerResponse() : null) || window.ytInitialPlayerResponse;
            const sd = pr && pr.streamingData;
            if (sd) {
              const all = [...(sd.formats || []), ...(sd.adaptiveFormats || [])];
              for (const f of all) {
                if (!f || !f.url) continue;
                const mime = String(f.mimeType || '');
                const isVideo = mime.startsWith('video/');
                const isAudio = mime.startsWith('audio/');
                const hasBoth = Boolean(f.audioQuality) && Boolean(f.width || f.height);
                const kind = hasBoth ? 'COMBINED' : (isVideo ? 'VIDEO_ONLY' : (isAudio ? 'AUDIO_ONLY' : 'COMBINED'));
                const codecsMatch = mime.match(/codecs="([^"]+)"/i);
                const codecs = codecsMatch ? codecsMatch[1] : '';
                const ext = mime.includes('webm') ? 'webm' : (isAudio ? 'm4a' : 'mp4');
                const res = f.qualityLabel || (f.height ? f.height + 'p' : '');
                const label = kind === 'AUDIO_ONLY'
                  ? ('Audio ' + (f.audioTrack && f.audioTrack.displayName ? f.audioTrack.displayName + ' ' : '') + '(' + ext.toUpperCase() + ')')
                  : ((res || 'Video') + ' • ' + (kind === 'VIDEO_ONLY' ? 'Video-Only' : 'Combined') + ' (' + ext.toUpperCase() + ')');
                out.push({
                  url: f.url,
                  kind,
                  container: ext,
                  label,
                  width: f.width || null,
                  height: f.height || null,
                  fps: f.fps || null,
                  vcodec: isVideo ? codecs.split(',')[0].trim() : null,
                  acodec: isAudio ? codecs.split(',')[0].trim() : (hasBoth && codecs.includes(',') ? codecs.split(',')[1].trim() : null),
                  bitrateKbps: f.bitrate ? Math.round(f.bitrate / 1000) : null,
                  contentLength: f.contentLength ? Number(f.contentLength) : null,
                  language: (f.audioTrack && f.audioTrack.displayName) || null,
                  mimeType: mime
                });
              }
              if (sd.hlsManifestUrl) {
                out.push({ url: sd.hlsManifestUrl, kind: 'COMBINED', container: 'm3u8', label: 'HLS Master (YouTube)', isHls: true, isMasterPlaylist: true });
              }
              if (sd.dashManifestUrl) {
                out.push({ url: sd.dashManifestUrl, kind: 'COMBINED', container: 'mpd', label: 'DASH Master (YouTube)', isDash: true, isMasterPlaylist: true });
              }
            }
          } catch (_) {}
          // 2. Direct <video> / <audio> / <source> DOM elements
          try {
            document.querySelectorAll('video, audio, source').forEach((el) => {
              const src = el.currentSrc || el.src || el.getAttribute('src');
              if (src && /^https?:\\/\\//i.test(src)) {
                out.push({
                  url: src,
                  kind: el.tagName === 'AUDIO' ? 'AUDIO_ONLY' : 'COMBINED',
                  label: el.tagName === 'AUDIO' ? 'Page Audio Element' : 'Page Video Element',
                  mimeType: el.getAttribute('type') || ''
                });
              }
            });
          } catch (_) {}
          return out;
        })();
      `);
      if (Array.isArray(found) && found.length > 0) {
        streamSniffer.ingestStructuredStreams(found, pageUrl, pageTitle);
      }
    } catch {
      // Ignore transient navigation execution errors
    }
  };

  browserView.webContents.on("did-finish-load", () => {
    setTimeout(scanPagePlayerStreams, 1200);
  });
  browserView.webContents.on("did-navigate-in-page", (_e, url, isMainFrame) => {
    if (!isMainFrame || !url) return;
    currentBrowserUrl = url;
    sendShellState();
    setTimeout(scanPagePlayerStreams, 1200);
  });

  browserView.webContents.on("page-title-updated", (_e, title) => {
    streamSniffer.setPageTitle(title);
  });

  roomView.webContents.on("did-navigate", (_e, url) => {
    if (url && /^https?:\/\//i.test(url)) {
      currentRoomUrl = url;
      sendShellState();
    }
  });

  roomView.webContents.setWindowOpenHandler(({ url }) => {
    if (url && /^https?:\/\//i.test(url)) {
      browserView.webContents.loadURL(url);
      activeTab = "browser";
      layoutViews();
      sendShellState();
    }
    return { action: "deny" };
  });

  mainWindow.on("resize", layoutViews);
  mainWindow.on("maximize", () => {
    if (!mainWindow.isFullScreen()) isHtmlFullscreen = false;
    layoutViews();
  });
  mainWindow.on("unmaximize", () => {
    if (!mainWindow.isFullScreen()) isHtmlFullscreen = false;
    layoutViews();
  });
  mainWindow.on("enter-full-screen", () => {
    layoutViews();
    setTimeout(layoutViews, 80);
  });
  mainWindow.on("leave-full-screen", () => {
    isHtmlFullscreen = false;
    layoutViews();
    setTimeout(layoutViews, 80);
  });

  layoutViews();
  roomView.webContents.loadURL(currentRoomUrl);
  browserView.webContents.loadURL(currentBrowserUrl);
  sendShellState();

  setTimeout(() => {
    checkMandatoryUpdateOnLaunch(true).catch(() => {});
  }, 1500);
}

// ---------- IPC Handlers ----------

ipcMain.handle("shell:switch-tab", (_e, tab) => {
  if (isHtmlFullscreen) {
    isHtmlFullscreen = false;
    if (mainWindow && !wasFullScreenBeforeHtml && mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
    }
  }
  activeTab = tab === "browser" ? "browser" : "room";
  if (activeTab === "room") {
    bookmarksOpen = false;
    const count = streamSniffer ? streamSniffer.getSortedStreams().length : 0;
    if (hasUnviewedStreams && count > 0) {
      hasUnviewedStreams = false;
      drawerOpen = true;
      guideOpen = false;
    }
  } else {
    drawerOpen = false;
  }
  layoutViews();
  sendShellState();
  checkMandatoryUpdateOnLaunch(false).catch(() => {});
});

ipcMain.handle("shell:go-home", () => {
  if (isHtmlFullscreen) {
    isHtmlFullscreen = false;
    if (mainWindow && !wasFullScreenBeforeHtml && mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
    }
  }
  activeTab = "room";
  drawerOpen = false;
  guideOpen = false;
  bookmarksOpen = false;
  currentRoomUrl = DEFAULT_SERVER_URL;
  if (configStore) configStore.set("serverUrl", DEFAULT_SERVER_URL);
  if (roomView && !roomView.webContents.isDestroyed()) {
    roomView.webContents.loadURL(DEFAULT_SERVER_URL);
  }
  layoutViews();
  sendShellState();
  checkMandatoryUpdateOnLaunch(false).catch(() => {});
});

ipcMain.handle("shell:toggle-drawer", (_e, open) => {
  drawerOpen = typeof open === "boolean" ? open : !drawerOpen;
  if (drawerOpen) {
    guideOpen = false;
    bookmarksOpen = false;
    hasUnviewedStreams = false;
  }
  layoutViews();
  sendShellState();
  checkMandatoryUpdateOnLaunch(false).catch(() => {});
  return drawerOpen;
});

ipcMain.handle("shell:toggle-guide", (_e, open) => {
  guideOpen = typeof open === "boolean" ? open : !guideOpen;
  if (guideOpen) {
    drawerOpen = false;
    bookmarksOpen = false;
  }
  layoutViews();
  sendShellState();
  checkMandatoryUpdateOnLaunch(false).catch(() => {});
  return guideOpen;
});

ipcMain.handle("shell:toggle-bookmarks", (_e, open) => {
  bookmarksOpen = typeof open === "boolean" ? open : !bookmarksOpen;
  if (bookmarksOpen) {
    drawerOpen = false;
    guideOpen = false;
  }
  layoutViews();
  sendShellState();
  return bookmarksOpen;
});

ipcMain.handle("bookmarks:list", () => getBookmarks());

ipcMain.handle("bookmarks:toggle", () => {
  const cur = String(currentBrowserUrl || "").trim();
  if (!/^https?:\/\//i.test(cur)) return getBookmarks();
  const list = getBookmarks();
  const idx = list.findIndex((b) => b.url.trim().toLowerCase() === cur.toLowerCase());
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    let host = cur;
    try { host = new URL(cur).hostname; } catch {}
    const title = (browserView && !browserView.webContents.isDestroyed() ? browserView.webContents.getTitle() : "") || host;
    list.unshift({ title: String(title).slice(0, 80), url: cur });
  }
  saveBookmarks(list);
  sendShellState();
  return list;
});

ipcMain.handle("bookmarks:remove", (_e, url) => {
  const target = String(url || "").trim().toLowerCase();
  const list = getBookmarks().filter((b) => b.url.trim().toLowerCase() !== target);
  saveBookmarks(list);
  sendShellState();
  return list;
});

ipcMain.handle("bookmarks:open", (_e, url) => {
  const target = normalizeUserInputToUrl(url);
  if (!target) return;
  activeTab = "browser";
  bookmarksOpen = false;
  currentBrowserUrl = target;
  entryBrowserUrl = target;
  recentUserClicks = [];
  streamSniffer.clearForNewPage(target);
  layoutViews();
  sendShellState();
  browserView.webContents.loadURL(target).catch(() => {});
});

ipcMain.handle("shell:navigate", (_e, rawUrl) => {
  const target = normalizeUserInputToUrl(rawUrl);
  if (!target) return;
  if (activeTab === "room") {
    currentRoomUrl = target;
    configStore.set("serverUrl", target);
    sendShellState();
    roomView.webContents.loadURL(target).catch(() => {});
  } else {
    currentBrowserUrl = target;
    entryBrowserUrl = target;
    recentUserClicks = [];
    streamSniffer.clearForNewPage(target);
    sendShellState();
    browserView.webContents.loadURL(target).catch(() => {});
  }
});

ipcMain.handle("shell:nav-action", (_e, action) => {
  const wc = activeTab === "room" ? roomView.webContents : browserView.webContents;
  if (action === "back" && wc.canGoBack()) wc.goBack();
  else if (action === "forward" && wc.canGoForward()) wc.goForward();
  else if (action === "reload") wc.reload();
  sendShellState();
});

ipcMain.handle("shell:toggle-shield", () => {
  const enabled = adBlockManager.toggleForUrl(currentBrowserUrl);
  browserView.webContents.reload();
  sendShellState();
  return enabled;
});

ipcMain.on("browser:media-signal", (_e, payload) => {
  if (!payload || !streamSniffer) return;
  if (payload.type === "candidate" && payload.url) {
    streamSniffer.submitCandidate(
      payload.url,
      payload.contentType || "",
      { Referer: payload.pageUrl || currentBrowserUrl },
      null,
      false
    );
  } else if (payload.type === "structured" && Array.isArray(payload.items)) {
    streamSniffer.ingestStructuredStreams(payload.items, payload.pageUrl, payload.pageTitle);
  } else if (payload.type === "dom_meta") {
    streamSniffer.enrichWithDomMeta(payload.durationSec, payload.width, payload.height);
  } else if (payload.type === "user_click" && payload.click && !isGuestExtracting) {
    if (!entryBrowserUrl) entryBrowserUrl = currentBrowserUrl;
    const now = Date.now();
    recentUserClicks = recentUserClicks.filter((c) => now - (c._ts || 0) <= 180000);
    if (recentUserClicks.length >= 10) recentUserClicks.shift();
    recentUserClicks.push({ ...payload.click, _ts: now });
  }
});

ipcMain.handle("streams:clear", () => {
  hasUnviewedStreams = false;
  lastKnownStreamCount = 0;
  streamSniffer.clearForNewPage(currentBrowserUrl);
  layoutViews();
  sendShellState();
});

ipcMain.handle("streams:extract-current-page", async () => {
  if (!currentBrowserUrl || !/^https?:\/\//i.test(currentBrowserUrl)) return;
  activeTab = "room";
  drawerOpen = false;
  bookmarksOpen = false;
  guideOpen = false;
  hasUnviewedStreams = false;
  layoutViews();
  sendShellState();
  const urlStr = JSON.stringify(currentBrowserUrl);
  await roomView.webContents.executeJavaScript(`
    (function() {
      const inp = document.getElementById('url-input');
      const form = document.getElementById('extract-form');
      if (inp && form) {
        inp.value = ${urlStr};
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    })();
  `);
});

ipcMain.handle("streams:copy", (_e, text) => {
  if (text) clipboard.writeText(String(text));
});

ipcMain.handle("room:register-headers", (_e, payload) => {
  if (payload && Array.isArray(payload.urls) && payload.headers) {
    registerRoomStreamHeaders(payload.urls, payload.headers);
  }
});

function buildTrackHint(stream) {
  if (!stream || !stream.url) return null;
  let host = "";
  let pathPrefix = "";
  try {
    const u = new URL(stream.url);
    host = u.hostname.toLowerCase();
    pathPrefix = u.pathname.slice(0, 200);
  } catch {}
  return {
    kind: stream.kind || "COMBINED",
    is_hls: Boolean(stream.isHls),
    is_dash: Boolean(stream.isDash),
    container: String(stream.container || ""),
    host,
    path_prefix: pathPrefix,
    height: Number(stream.height || 0),
    language: String(stream.language || ""),
    label: String(stream.label || "").slice(0, 120),
  };
}

function scoreStreamCandidate(stream, hint) {
  if (!hint || !stream) return 0;
  let score = 0;
  let sHost = "";
  let sPath = "";
  try {
    const u = new URL(stream.url);
    sHost = u.hostname.toLowerCase();
    sPath = u.pathname || "";
  } catch {}
  const hHost = String(hint.host || "").toLowerCase();
  const hPath = String(hint.path_prefix || "");
  if (hHost && sHost === hHost) score += 40;
  const hDir = hPath.includes("/") ? hPath.slice(0, hPath.lastIndexOf("/")) : "";
  if (hDir.length > 3 && sPath.startsWith(hDir)) score += 30;
  if (hPath.length > 3 && sPath === hPath) score += 25;
  if (hint.kind && hint.kind === stream.kind) score += 30;
  if (Boolean(hint.is_hls) && stream.isHls) score += 25;
  if (Boolean(hint.is_dash) && stream.isDash) score += 25;
  if (hint.height && Number(stream.height || 0) === Number(hint.height)) score += 20;
  const hLang = String(hint.language || "").toLowerCase();
  const sLang = String(stream.language || "").toLowerCase();
  if (hLang && sLang && (sLang === hLang || sLang.includes(hLang))) score += 25;
  if (hint.container && String(stream.container || "").toLowerCase() === String(hint.container).toLowerCase()) score += 10;
  return score;
}

ipcMain.handle("room:cancel-guest-assist", () => {
  if (typeof activeGuestCancelFn === "function") {
    activeGuestCancelFn();
  }
});

ipcMain.handle("room:extract-source-url", async (_e, { sourceUrl, wantPaired, streamHint }) => {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl) || !streamSniffer || !browserView) return null;

  if (typeof activeGuestCancelFn === "function") {
    activeGuestCancelFn();
  }

  const hintVideo = streamHint && streamHint.video ? streamHint.video : null;
  const hintAudio = streamHint && streamHint.audio ? streamHint.audio : null;
  const clickTrail = streamHint && Array.isArray(streamHint.click_trail) ? streamHint.click_trail : [];

  // Mute browserView so there is ZERO double audio while extracting the fresh IP-valid token
  isGuestExtracting = true;
  guestAssistActive = false;
  browserView.webContents.setAudioMuted(true);
  currentBrowserUrl = sourceUrl;
  streamSniffer.clearForNewPage(sourceUrl);
  browserView.webContents.loadURL(sourceUrl).catch(() => {});

  const clicksJson = JSON.stringify(clickTrail);
  // Trigger recorded Admin clicks + silent Play across main frame AND all cross-origin iframes (Phase A: 0..8s)
  const triggerPlayAllFrames = () => {
    if (!browserView || browserView.webContents.isDestroyed()) return;
    const js = `(function(){
      try {
        window.__ssGuestReplayLock = true;
        window.__ssReplayedKeys = window.__ssReplayedKeys || new Set();
        var clicks = ${clicksJson};
        var isTopHere = (window === window.top);
        for (var i = 0; i < clicks.length; i++) {
          var c = clicks[i];
          var key = i + '|' + (c.selector || c.href || c.text || '');
          if (window.__ssReplayedKeys.has(key)) continue;
          if (Boolean(c.is_top) !== isTopHere) continue;
          if (!isTopHere && c.frame_url) {
            try { if (new URL(c.frame_url).hostname !== location.hostname) continue; } catch(_) {}
          }
          var target = null;
          if (c.selector) { try { target = document.querySelector(c.selector); } catch(_) {} }
          if (!target && c.href) {
            try {
              var p = new URL(c.href).pathname;
              var as = document.querySelectorAll('a[href]');
              for (var j = 0; j < as.length; j++) {
                if (as[j].href === c.href || (p && p.length > 3 && (as[j].getAttribute('href') || '').includes(p))) { target = as[j]; break; }
              }
            } catch(_) {}
          }
          if (!target && c.text && c.text.length >= 2) {
            var needle = c.text.toLowerCase();
            var cand = document.querySelectorAll(c.tag || 'a,button,[role="button"],div,span');
            for (var k = 0; k < cand.length; k++) {
              var txt = (cand[k].innerText || cand[k].getAttribute('aria-label') || cand[k].getAttribute('title') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
              if (txt && (txt === needle || (needle.length >= 4 && txt.includes(needle)))) { target = cand[k]; break; }
            }
          }
          if (!target && typeof c.rel_x === 'number' && typeof c.rel_y === 'number' && c.rel_x > 0 && c.rel_y > 0) {
            target = document.elementFromPoint(Math.round(c.rel_x * (window.innerWidth || 0)), Math.round(c.rel_y * (window.innerHeight || 0)));
          }
          if (target) {
            window.__ssReplayedKeys.add(key);
            try { target.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch(_) {}
            try { target.click(); } catch(_) {}
            try { target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); } catch(_) {}
            break;
          }
        }
        var v = document.querySelector('video');
        if (v) { v.muted = true; v.volume = 0; if (v.paused) v.play().catch(function(){}); }
        var btn = document.querySelector('.vjs-big-play-button,.vjs-play-control,.plyr__control--overlaid,[data-plyr="play"],.jw-icon-display,.jw-display-icon-container,.jw-icon-playback,[aria-label*="Play" i],[title*="Play" i],.play-button,.play-btn,#play-btn,[class*="play-btn" i],[class*="playBtn" i]');
        if (btn) btn.click(); else if (v && v.paused) v.click();
      } catch(_) {}
    })();`;
    try {
      const frames = browserView.webContents.mainFrame ? browserView.webContents.mainFrame.framesInSubtree : [];
      for (const frame of frames) {
        frame.executeJavaScript(js).catch(() => {});
      }
    } catch {
      browserView.webContents.executeJavaScript(js).catch(() => {});
    }
  };
  let replayInterval = setInterval(triggerPlayAllFrames, 1100);
  setTimeout(triggerPlayAllFrames, 900);

  return await new Promise((resolve) => {
    const start = Date.now();
    let firstCandidateAt = 0;
    let switchedToAssistedTap = false;
    let settled = false;

    const cleanupAndReturnToRoom = () => {
      if (timer) clearInterval(timer);
      if (replayInterval) {
        clearInterval(replayInterval);
        replayInterval = null;
      }
      isGuestExtracting = false;
      guestAssistActive = false;
      activeGuestCancelFn = null;
      // Stop browser video immediately so there is ZERO double audio!
      if (browserView && !browserView.webContents.isDestroyed()) {
        browserView.webContents.loadURL("about:blank").catch(() => {});
        browserView.webContents.setAudioMuted(false);
      }
      activeTab = "room";
      drawerOpen = false;
      layoutViews();
      sendShellState();
    };

    activeGuestCancelFn = () => {
      if (settled) return;
      settled = true;
      cleanupAndReturnToRoom();
      resolve(null);
    };

    const timer = setInterval(() => {
      if (settled) return;
      const list = streamSniffer.getSortedStreams().filter((s) => !s.isDrmProtected);
      const combined = list.filter((s) => s.kind === "COMBINED");
      const videoOnly = list.filter((s) => s.kind === "VIDEO_ONLY");
      const audioOnly = list.filter((s) => s.kind === "AUDIO_ONLY");

      const pickBest = (arr, h) => {
        if (!arr.length) return null;
        return arr.reduce((best, cur) => (scoreStreamCandidate(cur, h) > scoreStreamCandidate(best, h) ? cur : best), arr[0]);
      };
      const bestVideoOnly = pickBest(videoOnly, hintVideo);
      const bestAudioOnly = pickBest(audioOnly, hintAudio);
      const bestCombined = pickBest(combined, hintVideo);
      const bestVideoScore = Math.max(
        bestVideoOnly ? scoreStreamCandidate(bestVideoOnly, hintVideo) : -1,
        bestCombined ? scoreStreamCandidate(bestCombined, hintVideo) : -1
      );

      let chosenVideo = null;
      let chosenAudio = null;

      if (wantPaired && bestVideoOnly && bestAudioOnly) {
        if (firstCandidateAt === 0) firstCandidateAt = Date.now();
        if (bestVideoScore >= 90 || Date.now() - firstCandidateAt >= 1400) {
          chosenVideo = bestVideoOnly;
          chosenAudio = bestAudioOnly;
        }
      } else if (bestCombined || (bestVideoOnly && bestAudioOnly)) {
        if (firstCandidateAt === 0) firstCandidateAt = Date.now();
        const exactMatch = bestVideoScore >= 90 && (!wantPaired || bestAudioOnly);
        if (exactMatch || Date.now() - firstCandidateAt >= 1500) {
          if (wantPaired && bestVideoOnly && bestAudioOnly) {
            chosenVideo = bestVideoOnly;
            chosenAudio = bestAudioOnly;
          } else if (!wantPaired && bestCombined && bestVideoOnly) {
            const cScore = scoreStreamCandidate(bestCombined, hintVideo);
            const vScore = scoreStreamCandidate(bestVideoOnly, hintVideo);
            if (vScore > cScore && bestAudioOnly) {
              chosenVideo = bestVideoOnly;
              chosenAudio = bestAudioOnly;
            } else {
              chosenVideo = bestCombined;
            }
          } else if (bestVideoOnly && bestAudioOnly) {
            chosenVideo = bestVideoOnly;
            chosenAudio = bestAudioOnly;
          } else if (bestCombined) {
            chosenVideo = bestCombined;
          }
        }
      }

      if (chosenVideo) {
        settled = true;
        cleanupAndReturnToRoom();

        const mergedHeaders = { ...(chosenVideo.requestHeaders || {}) };
        if (chosenAudio && chosenAudio.requestHeaders) {
          for (const [k, v] of Object.entries(chosenAudio.requestHeaders)) {
            if (v && !mergedHeaders[k]) mergedHeaders[k] = v;
          }
        }
        registerRoomStreamHeaders(
          [chosenVideo.url, chosenAudio ? chosenAudio.url : null].filter(Boolean),
          mergedHeaders
        );
        resolve({
          mode: chosenAudio ? "paired" : "single",
          video_url: chosenVideo.url,
          audio_url: chosenAudio ? chosenAudio.url : null,
          is_hls: Boolean(chosenVideo.isHls),
          is_dash: Boolean(chosenVideo.isDash),
          label: chosenAudio ? "Refreshed Video + Audio (Synced)" : chosenVideo.label,
          headers: mergedHeaders,
        });
        return;
      }

      const elapsed = Date.now() - start;
      // Phase B (after 8s): Switch Guest to visible Browser tab already on sourceUrl for 1 real trusted click!
      if (!switchedToAssistedTap && elapsed >= 8000 && list.length === 0) {
        switchedToAssistedTap = true;
        if (replayInterval) {
          clearInterval(replayInterval);
          replayInterval = null;
        }
        guestAssistActive = true;
        activeTab = "browser";
        drawerOpen = false;
        layoutViews();
        sendShellState();
      }

      if (elapsed > 90000) {
        settled = true;
        cleanupAndReturnToRoom();
        resolve(null);
      }
    }, 400);
  });
});

ipcMain.handle("streams:play-in-room", async (_e, { videoStream, audioStream }) => {
  if (!videoStream || !videoStream.url) return;

  const mergedHeaders = { ...(videoStream.requestHeaders || {}) };
  if (audioStream && audioStream.requestHeaders) {
    for (const [k, v] of Object.entries(audioStream.requestHeaders)) {
      if (v && !mergedHeaders[k]) mergedHeaders[k] = v;
    }
  }

  // Register full headers (including Cookie locally) with roomSession so hls.js/dash.js bypasses hotlink/CORS
  registerRoomStreamHeaders(
    [videoStream.url, audioStream ? audioStream.url : null].filter(Boolean),
    mergedHeaders
  );

  // Strip Cookie before broadcasting playback metadata to other room participants
  const publicHeaders = {};
  for (const [k, v] of Object.entries(mergedHeaders)) {
    if (k.toLowerCase() !== "cookie" && v) publicHeaders[k] = v;
  }

  const pageTitle = (browserView.webContents.getTitle() || videoStream.pageTitle || "Detected Stream").slice(0, 140);
  const label = audioStream
    ? `${videoStream.height ? `${videoStream.height}p` : videoStream.container.toUpperCase()} + ${audioStream.language || audioStream.container.toUpperCase()} (Synced)`
    : videoStream.label;

  const now = Date.now();
  const cleanClicks = recentUserClicks
    .filter((c) => now - (c._ts || 0) <= 180000)
    .slice(-8)
    .map(({ _ts, ...rest }) => rest);

  const streamHint = {
    mode: audioStream ? "paired" : "single",
    referer_url: publicHeaders.Referer || publicHeaders.referer || "",
    entry_url: entryBrowserUrl || currentBrowserUrl,
    video: buildTrackHint(videoStream),
    audio: audioStream ? buildTrackHint(audioStream) : null,
    click_trail: cleanClicks,
  };

  const payload = {
    video_url: videoStream.url,
    audio_url: audioStream ? audioStream.url : "",
    is_hls: Boolean(videoStream.isHls),
    is_dash: Boolean(videoStream.isDash),
    title: pageTitle,
    label,
    headers: publicHeaders,
    source_url: currentBrowserUrl,
    stream_hint: streamHint,
  };

  activeTab = "room";
  drawerOpen = false;
  bookmarksOpen = false;
  guideOpen = false;
  hasUnviewedStreams = false;
  layoutViews();
  sendShellState();

  const payloadStr = JSON.stringify(payload);
  const injected = await roomView.webContents.executeJavaScript(`
    (function() {
      if (window.loadFromNativePayload) {
        window.loadFromNativePayload(${payloadStr});
        return true;
      }
      if (window.loadFromNativeApp) {
        window.loadFromNativeApp(${JSON.stringify(payload.video_url)}, ${JSON.stringify(payload.audio_url)}, ${JSON.stringify(payload.title)});
        return true;
      }
      return false;
    })();
  `);

  if (!injected) {
    const u = new URL(currentRoomUrl);
    u.searchParams.set("video", payload.video_url);
    u.searchParams.set("title", payload.title);
    if (payload.audio_url) u.searchParams.set("audio", payload.audio_url);
    roomView.webContents.loadURL(u.href);
  }
});

function readBuildInfo() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, "buildInfo.json"), "utf8");
    const parsed = JSON.parse(raw);
    return {
      build: Number(parsed.build) || 1,
      version: String(parsed.version || "0.2.1"),
    };
  } catch {
    return { build: 1, version: "0.2.1" };
  }
}

function sendUpdateProgress(payload) {
  const nextVisible = !payload.done;
  if (updateBarVisible !== nextVisible) {
    updateBarVisible = nextVisible;
    layoutViews();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (payload.done) {
      mainWindow.setProgressBar(-1);
    } else if (typeof payload.pct === "number" && payload.pct >= 0) {
      mainWindow.setProgressBar(payload.pct / 100);
    }
    mainWindow.webContents.send("update:progress", payload);
  }
}

async function checkMandatoryUpdateOnLaunch(force = false) {
  const now = Date.now();
  if (updateCheckInFlight || updatePromptShowing) return;
  if (!force && lastSuccessfulUpdateCheckMs > 0 && now - lastUpdateCheckMs < 120000) return;

  updateCheckInFlight = true;
  lastUpdateCheckMs = now;
  const local = readBuildInfo();
  try {
    const resp = await net.fetch("https://api.github.com/repos/Step0491/StreamSync/releases?per_page=15", {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `StreamSync-Desktop/${local.version}`,
      },
    });
    if (!resp.ok) return;
    const releases = await resp.json();
    let bestBuild = -1;
    let exeUrl = null;
    for (const rel of releases) {
      const tag = String(rel.tag_name || "");
      if (!/^windows-build-/i.test(tag)) continue;
      const m = tag.match(/(\d+)$/);
      if (!m) continue;
      const num = Number(m[1]);
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const exeAsset = assets.find((a) => String(a.name || "").toLowerCase().endsWith(".exe"));
      if (exeAsset && num > bestBuild) {
        bestBuild = num;
        exeUrl = exeAsset.browser_download_url;
      }
    }

    lastSuccessfulUpdateCheckMs = Date.now();

    if (bestBuild <= local.build || !exeUrl || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }

    updatePromptShowing = true;
    await dialog.showMessageBox(mainWindow, {
      type: "warning",
      buttons: ["Aggiorna Ora"],
      defaultId: 0,
      noLink: true,
      title: "Versione Obsoleta",
      message: `È disponibile un aggiornamento obbligatorio (build ${bestBuild}).`,
      detail: `Versione installata: v${local.version} (build ${local.build})\nNuova versione: v0.2.${bestBuild} (build ${bestBuild})\n\nPremi Aggiorna Ora per scaricare e avviare l'ultima versione.`,
    });

    sendUpdateProgress({ pct: 0, text: `Download obbligatorio build ${bestBuild}... 0%` });
    const dlResp = await net.fetch(exeUrl);
    if (!dlResp.ok || !dlResp.body) {
      throw new Error(`Download HTTP ${dlResp.status}`);
    }

    const totalBytes = Number(dlResp.headers.get("content-length") || 0);
    const portableExe = process.env.PORTABLE_EXECUTABLE_FILE || "";
    const targetPath = portableExe
      ? `${portableExe}.new.exe`
      : path.join(app.getPath("downloads"), `StreamSync-Windows-x64-build-${bestBuild}.exe`);

    const writer = fs.createWriteStream(targetPath);
    const reader = dlResp.body.getReader();
    let downloaded = 0;
    let lastPct = -1;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      writer.write(Buffer.from(value));
      downloaded += value.byteLength;
      if (totalBytes > 0) {
        const pct = Math.min(100, Math.max(0, Math.floor((downloaded * 100) / totalBytes)));
        if (pct !== lastPct) {
          lastPct = pct;
          const mbDone = (downloaded / (1024 * 1024)).toFixed(1);
          const mbTotal = (totalBytes / (1024 * 1024)).toFixed(1);
          sendUpdateProgress({ pct, text: `Aggiornamento build ${bestBuild}: ${pct}% (${mbDone} / ${mbTotal} MB)` });
        }
      } else {
        const mbDone = (downloaded / (1024 * 1024)).toFixed(1);
        sendUpdateProgress({ pct: -1, text: `Aggiornamento build ${bestBuild}... ${mbDone} MB` });
      }
    }
    await new Promise((resolve, reject) => {
      writer.on("finish", resolve);
      writer.on("error", reject);
      writer.end();
    });
    sendUpdateProgress({ done: true });

    if (portableExe && process.platform === "win32") {
      const batPath = path.join(app.getPath("temp"), "streamsync-update.cmd");
      const script = [
        "@echo off",
        "timeout /t 2 /nobreak >nul",
        `move /Y "${targetPath}" "${portableExe}" >nul`,
        `start "" "${portableExe}"`,
        `del "%~f0"`,
      ].join("\r\n");
      fs.writeFileSync(batPath, script, "utf8");
      spawn("cmd.exe", ["/c", batPath], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      app.quit();
    } else {
      await shell.openPath(targetPath);
      app.quit();
    }
  } catch (err) {
    sendUpdateProgress({ done: true });
    if (updatePromptShowing && mainWindow && !mainWindow.isDestroyed()) {
      await dialog.showMessageBox(mainWindow, {
        type: "error",
        title: "Aggiornamento Fallito",
        message: "Impossibile completare l'aggiornamento obbligatorio.",
        detail: `${err && err.message ? err.message : err}`,
      });
    }
  } finally {
    updateCheckInFlight = false;
    updatePromptShowing = false;
  }
}

ipcMain.handle("app:check-update", async () => {
  await checkMandatoryUpdateOnLaunch(true);
});

if (process.platform === "win32") {
  app.setAppUserModelId("com.streamsync.desktop");
}

app.whenReady().then(createMainWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
