package com.streamsync.app

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.ui.PlayerView
import com.streamsync.app.adblock.AdBlockEngine
import com.streamsync.app.adblock.FilterRuleEngine
import com.streamsync.app.browser.GeckoBrowserController
import com.streamsync.app.extractor.DetectedStream
import com.streamsync.app.extractor.StreamSniffer
import com.streamsync.app.player.NativeRoomPlayerController
import com.streamsync.app.ui.StreamSelectorSheet
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.GeckoView
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var topModeBar: LinearLayout
    private lateinit var addressBar: LinearLayout
    private lateinit var roomPane: LinearLayout
    private lateinit var nativePlayerContainer: LinearLayout
    private lateinit var nativePlayerHeader: LinearLayout
    private lateinit var nativePlayerFrame: android.widget.FrameLayout
    private lateinit var nativePlayerView: PlayerView
    private lateinit var tvSeekBackOverlay: TextView
    private lateinit var tvSeekFwdOverlay: TextView
    private lateinit var tvNativePlayerTitle: TextView
    private lateinit var tvNativePlayerBadge: TextView

    private lateinit var roomWebView: WebView
    private lateinit var browserGeckoView: GeckoView
    private lateinit var etUrl: EditText
    private lateinit var btnShield: Button
    private lateinit var btnTabRoom: LinearLayout
    private lateinit var btnTabBrowser: LinearLayout
    private lateinit var tvRoomLabel: TextView
    private lateinit var btnGuide: Button
    private lateinit var btnStar: Button
    private lateinit var btnBookmarks: Button
    private lateinit var btnHome: Button
    private lateinit var roomStreamsPanel: LinearLayout
    private lateinit var tvRoomStreamsTitle: TextView
    private lateinit var btnOpenRoomStreams: Button
    private lateinit var btnClearRoomStreams: Button
    private lateinit var guestAssistBanner: LinearLayout
    private lateinit var btnCancelGuestAssist: Button

    private lateinit var adBlockEngine: AdBlockEngine
    private lateinit var streamSniffer: StreamSniffer
    private lateinit var geckoBrowser: GeckoBrowserController
    private lateinit var nativePlayerController: NativeRoomPlayerController

    private val guestExtractHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var activeGuestExtractPoller: Runnable? = null

    @Volatile
    private var latestStreams: List<DetectedStream> = emptyList()
    @Volatile
    private var hasUnviewedStreams = false
    @Volatile
    private var updateCheckInFlight = false
    @Volatile
    private var updatePromptShowing = false
    @Volatile
    private var lastUpdateCheckMs = 0L
    @Volatile
    private var lastSuccessfulUpdateCheckMs = 0L
    private var showingRoom = true
    private var currentBrowserUrl = "https://www.google.com"
    private var lastBrowserDomain = ""
    private val networkExecutor = Executors.newSingleThreadExecutor()

    private val prefs by lazy { getSharedPreferences("streamsync_prefs", MODE_PRIVATE) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        topModeBar = findViewById(R.id.topModeBar)
        addressBar = findViewById(R.id.addressBar)
        roomPane = findViewById(R.id.roomPane)
        nativePlayerContainer = findViewById(R.id.nativePlayerContainer)
        nativePlayerHeader = findViewById(R.id.nativePlayerHeader)
        nativePlayerFrame = findViewById(R.id.nativePlayerFrame)
        nativePlayerView = findViewById(R.id.nativePlayerView)
        tvSeekBackOverlay = findViewById(R.id.tvSeekBackOverlay)
        tvSeekFwdOverlay = findViewById(R.id.tvSeekFwdOverlay)
        tvNativePlayerTitle = findViewById(R.id.tvNativePlayerTitle)
        tvNativePlayerBadge = findViewById(R.id.tvNativePlayerBadge)

        roomWebView = findViewById(R.id.roomWebView)
        browserGeckoView = findViewById(R.id.browserGeckoView)
        etUrl = findViewById(R.id.etUrl)
        btnShield = findViewById(R.id.btnShield)
        btnTabRoom = findViewById(R.id.btnTabRoom)
        btnTabBrowser = findViewById(R.id.btnTabBrowser)
        tvRoomLabel = findViewById(R.id.tvRoomLabel)
        btnGuide = findViewById(R.id.btnGuide)
        btnStar = findViewById(R.id.btnStar)
        btnBookmarks = findViewById(R.id.btnBookmarks)
        btnHome = findViewById(R.id.btnHome)
        roomStreamsPanel = findViewById(R.id.roomStreamsPanel)
        tvRoomStreamsTitle = findViewById(R.id.tvRoomStreamsTitle)
        btnOpenRoomStreams = findViewById(R.id.btnOpenRoomStreams)
        btnClearRoomStreams = findViewById(R.id.btnClearRoomStreams)
        guestAssistBanner = findViewById(R.id.guestAssistBanner)
        btnCancelGuestAssist = findViewById(R.id.btnCancelGuestAssist)
        val btnGo: Button = findViewById(R.id.btnGo)

        btnCancelGuestAssist.setOnClickListener {
            cancelActiveGuestExtraction(notifyWeb = true, reason = "cancelled")
        }

        val defaultServer = "https://streamsync-pj98.onrender.com/"
        var savedServer = prefs.getString("server_url", defaultServer) ?: defaultServer
        if (savedServer == "https://streamsync.onrender.com" || savedServer == "https://streamsync.onrender.com/") {
            savedServer = defaultServer
            prefs.edit().putString("server_url", defaultServer).apply()
        }

        // Initialize AdBlock Engine (per-site state & popup/redirect shield)
        adBlockEngine = AdBlockEngine(applicationContext, prefs)

        val defaultUa = WebSettings.getDefaultUserAgent(this)

        // Initialize VDH-grade Stream Sniffer fed directly by GeckoView WebExtension (filterResponseData)
        streamSniffer = StreamSniffer(
            defaultUserAgent = defaultUa,
            onStreamsUpdated = { sorted ->
                val prevSize = latestStreams.size
                latestStreams = sorted
                if (sorted.isNotEmpty() && sorted.size > prevSize) {
                    hasUnviewedStreams = true
                } else if (sorted.isEmpty()) {
                    hasUnviewedStreams = false
                }
                runOnUiThread { updateStreamsButton() }
            },
            onPopupBlockedByJs = {
                adBlockEngine.recordJsBlockedPopup()
                runOnUiThread { updateShieldButton() }
            }
        )

        // Initialize Native Media3 ExoPlayer Controller bridged to roomWebView
        nativePlayerController = NativeRoomPlayerController(
            context = this,
            playerContainer = nativePlayerContainer,
            playerView = nativePlayerView,
            tvPlayerTitle = tvNativePlayerTitle,
            tvPlayerBadge = tvNativePlayerBadge,
            roomWebView = roomWebView,
            defaultUserAgent = defaultUa,
            onFullscreenToggle = { fullscreen -> applyFullscreenMode(fullscreen) },
            onExtractSourceUrlRequested = { srcUrl, wantPaired, streamHintJson ->
                extractStreamSilentlyForGuest(srcUrl, wantPaired, streamHintJson)
            },
            seekBackOverlay = tvSeekBackOverlay,
            seekFwdOverlay = tvSeekFwdOverlay
        )

        // Initialize Mozilla GeckoView (Firefox Engine) + Built-In WebExtension Sniffer & Shield
        geckoBrowser = GeckoBrowserController(
            context = this,
            geckoView = browserGeckoView,
            adBlockEngine = adBlockEngine,
            streamSniffer = streamSniffer,
            onLocationChanged = { url ->
                currentBrowserUrl = url
                val dom = FilterRuleEngine.parseUriSafe(url)?.host?.let { FilterRuleEngine.registrableDomain(it) }.orEmpty()
                if (dom.isNotEmpty() && dom != lastBrowserDomain) {
                    lastBrowserDomain = dom
                    adBlockEngine.resetPageCounter()
                }
                runOnUiThread {
                    if (!showingRoom && !etUrl.hasFocus()) {
                        etUrl.setText(url)
                    }
                    updateShieldButton()
                    updateStarButton()
                }
            },
            onTitleChanged = { _ -> },
            onShieldStatsChanged = {
                runOnUiThread { updateShieldButton() }
            }
        )

        CookieManager.getInstance().setAcceptCookie(true)
        configureRoomWebView()

        etUrl.setText(savedServer)
        roomWebView.loadUrl(savedServer)
        geckoBrowser.loadUrl(currentBrowserUrl)

        btnTabRoom.setOnClickListener {
            switchTab(showRoom = true)
            checkMandatoryUpdateOnLaunch(force = false)
        }
        btnTabBrowser.setOnClickListener {
            switchTab(showRoom = false)
            checkMandatoryUpdateOnLaunch(force = false)
        }
        btnOpenRoomStreams.setOnClickListener {
            openStreamSelector()
            checkMandatoryUpdateOnLaunch(force = false)
        }
        btnClearRoomStreams.setOnClickListener {
            hasUnviewedStreams = false
            latestStreams = emptyList()
            streamSniffer.clearForNewTopLevelPage(currentBrowserUrl)
            updateStreamsButton()
        }
        btnStar.setOnClickListener { toggleCurrentBookmark() }
        btnBookmarks.setOnClickListener { showBookmarksDialog() }
        btnGuide.setOnClickListener {
            showQuickGuideDialog()
            checkMandatoryUpdateOnLaunch(force = false)
        }
        btnHome.setOnClickListener {
            goHomeToRenderServer()
            checkMandatoryUpdateOnLaunch(force = false)
        }

        btnShield.setOnClickListener {
            val enabledNow = adBlockEngine.toggleShieldForUrl(currentBrowserUrl)
            geckoBrowser.syncShieldStateToExtension(currentBrowserUrl)
            val host = adBlockEngine.extractHost(currentBrowserUrl) ?: "this site"
            Toast.makeText(
                this,
                if (enabledNow) "Gecko Ad/Popup Shield enabled for $host" else "Shield paused for $host",
                Toast.LENGTH_SHORT
            ).show()
            updateShieldButton()
            geckoBrowser.reload()
        }

        btnGo.setOnClickListener { navigateCurrentTab() }
        etUrl.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) {
                navigateCurrentTab()
                true
            } else {
                false
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (nativePlayerController.exitFullscreenIfNeeded()) {
                    return
                }
                if (showingRoom) {
                    if (roomWebView.canGoBack()) {
                        roomWebView.goBack()
                    } else {
                        finish()
                    }
                } else {
                    if (geckoBrowser.canGoBack) {
                        geckoBrowser.goBack()
                    } else {
                        switchTab(showRoom = true)
                    }
                }
            }
        })

        updateTabStyles()
        updateShieldButton()
        updateStarButton()
        updateStreamsButton()
        addressBar.visibility = if (showingRoom) View.GONE else View.VISIBLE
        checkMandatoryUpdateOnLaunch(force = true)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureRoomWebView() {
        roomWebView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        roomWebView.addJavascriptInterface(nativePlayerController.jsBridge, "AndroidNativePlayer")
        roomWebView.clearCache(true)
        roomWebView.webChromeClient = WebChromeClient()
        roomWebView.webViewClient = WebViewClient()
    }

    private fun updateStreamsButton() {
        val count = latestStreams.size
        tvRoomLabel.text = if (count > 0) "Room ($count)" else "Room"
        tvRoomStreamsTitle.text = "Flussi rilevati ($count)"
        roomStreamsPanel.visibility = if (showingRoom && count > 0) View.VISIBLE else View.GONE
        updateTabStyles()
    }

    private fun updateShieldButton() {
        btnShield.visibility = if (showingRoom) View.GONE else View.VISIBLE
        val enabled = adBlockEngine.isShieldEnabledForUrl(currentBrowserUrl)
        val count = adBlockEngine.blockedOnCurrentPage
        if (enabled) {
            btnShield.text = if (count > 0) "Shield ($count)" else "Shield"
            btnShield.setTextColor(Color.parseColor("#6EE7B7"))
        } else {
            btnShield.text = "Shield OFF"
            btnShield.setTextColor(Color.parseColor("#FCA5A5"))
        }
    }

    private fun switchTab(showRoom: Boolean) {
        val hadUnviewed = hasUnviewedStreams && latestStreams.isNotEmpty()
        showingRoom = showRoom
        roomPane.visibility = if (showRoom) View.VISIBLE else View.GONE
        browserGeckoView.visibility = if (showRoom) View.GONE else View.VISIBLE
        addressBar.visibility = if (showRoom) View.GONE else View.VISIBLE
        nativePlayerController.setRoomTabVisibility(showRoom)
        if (!showRoom) {
            etUrl.setText(geckoBrowser.currentUrl)
            updateStarButton()
        } else {
            hideKeyboard()
        }
        updateTabStyles()
        updateShieldButton()
        updateStreamsButton()
        checkMandatoryUpdateOnLaunch(force = false)
        if (showRoom && hadUnviewed) {
            hasUnviewedStreams = false
            updateTabStyles()
            openStreamSelector()
        }
    }

    private fun updateTabStyles() {
        btnTabBrowser.isSelected = !showingRoom
        // Illuminate Room tile when active OR when unviewed streams were captured in Browser!
        btnTabRoom.isSelected = showingRoom || (hasUnviewedStreams && latestStreams.isNotEmpty())
    }

    private fun hideKeyboard() {
        val imm = getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(etUrl.windowToken, 0)
        etUrl.clearFocus()
    }

    private fun loadBookmarks(): MutableList<Pair<String, String>> {
        val out = ArrayList<Pair<String, String>>()
        val raw = prefs.getString("browser_bookmarks", "[]") ?: "[]"
        runCatching {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val u = obj.optString("url", "").trim()
                val t = obj.optString("title", u).trim().ifBlank { u }
                if (u.startsWith("http")) out.add(t to u)
            }
        }
        return out
    }

    private fun saveBookmarks(list: List<Pair<String, String>>) {
        val arr = JSONArray()
        for ((t, u) in list) {
            arr.put(JSONObject().apply {
                put("title", t.take(80))
                put("url", u)
            })
        }
        prefs.edit().putString("browser_bookmarks", arr.toString()).apply()
    }

    private fun updateStarButton() {
        val cur = geckoBrowser.currentUrl.ifBlank { currentBrowserUrl }.trim()
        val saved = loadBookmarks().any { it.second.equals(cur, ignoreCase = true) }
        btnStar.text = if (saved) "★" else "☆"
        btnStar.setTextColor(Color.parseColor(if (saved) "#FBBF24" else "#E6EDF7"))
    }

    private fun toggleCurrentBookmark() {
        val cur = geckoBrowser.currentUrl.ifBlank { currentBrowserUrl }.trim()
        if (!cur.startsWith("http://") && !cur.startsWith("https://")) {
            Toast.makeText(this, "Apri prima un sito valido nel Browser.", Toast.LENGTH_SHORT).show()
            return
        }
        val list = loadBookmarks()
        val idx = list.indexOfFirst { it.second.equals(cur, ignoreCase = true) }
        if (idx >= 0) {
            list.removeAt(idx)
            saveBookmarks(list)
            Toast.makeText(this, "Rimosso dai preferiti", Toast.LENGTH_SHORT).show()
        } else {
            val host = runCatching { Uri.parse(cur).host ?: cur }.getOrDefault(cur)
            val title = geckoBrowser.currentTitle.ifBlank { host }
            list.add(0, title to cur)
            saveBookmarks(list)
            Toast.makeText(this, "Salvato nei preferiti", Toast.LENGTH_SHORT).show()
        }
        updateStarButton()
    }

    private fun showBookmarksDialog() {
        val list = loadBookmarks()
        val items = ArrayList<String>()
        items.add("+ Aggiungi pagina attuale")
        for ((t, u) in list) {
            val host = runCatching { Uri.parse(u).host ?: u }.getOrDefault(u)
            items.add("★ $t ($host)")
        }
        AlertDialog.Builder(this)
            .setTitle("Preferiti Browser (${list.size})")
            .setItems(items.toTypedArray()) { _, which ->
                if (which == 0) {
                    toggleCurrentBookmark()
                } else {
                    val (t, u) = list[which - 1]
                    AlertDialog.Builder(this)
                        .setTitle(t)
                        .setMessage(u)
                        .setPositiveButton("Apri") { _, _ ->
                            currentBrowserUrl = u
                            etUrl.setText(u)
                            hideKeyboard()
                            streamSniffer.clearForNewTopLevelPage(u)
                            adBlockEngine.resetPageCounter()
                            geckoBrowser.loadUrl(u, resetClickTrail = true)
                            updateStarButton()
                        }
                        .setNegativeButton("Elimina") { _, _ ->
                            list.removeAt(which - 1)
                            saveBookmarks(list)
                            updateStarButton()
                            Toast.makeText(this, "Preferito eliminato", Toast.LENGTH_SHORT).show()
                        }
                        .setNeutralButton("Annulla", null)
                        .show()
                }
            }
            .setNegativeButton("Chiudi", null)
            .show()
    }

    private fun applyFullscreenMode(fullscreen: Boolean) {
        val density = resources.displayMetrics.density
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (fullscreen) {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            topModeBar.visibility = View.GONE
            addressBar.visibility = View.GONE
            nativePlayerHeader.visibility = View.GONE
            roomWebView.visibility = View.GONE
            nativePlayerContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            nativePlayerFrame.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            topModeBar.visibility = View.VISIBLE
            addressBar.visibility = if (showingRoom) View.GONE else View.VISIBLE
            nativePlayerHeader.visibility = View.VISIBLE
            roomWebView.visibility = View.VISIBLE
            nativePlayerContainer.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
            nativePlayerFrame.layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (225 * density).toInt()
            )
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun goHomeToRenderServer() {
        val homeUrl = "https://streamsync-pj98.onrender.com/"
        prefs.edit().putString("server_url", homeUrl).apply()
        switchTab(showRoom = true)
        etUrl.setText(homeUrl)
        roomWebView.loadUrl(homeUrl)
        Toast.makeText(this, "Home Room caricata", Toast.LENGTH_SHORT).show()
    }

    private fun showQuickGuideDialog() {
        val guideMsg = """
            COS'È STREAMSYNC
            Browser con AdBlock + stanze sincronizzate: ogni partecipante riproduce lo stream dal proprio IP in sincronia (Play/Pausa/Seek).

            1. SE SEI ADMIN (crei la stanza)
            • Nella scheda Room tocca "Create Room".
            • Apri Browser (1ª scheda), cerca un sito o usa i Preferiti (☆/☰) e avvia il video.
            • La scheda Room si illumina: toccala e scegli lo stream dal pannello dedicato (o Video + Audio).

            2. SE SEI GUEST (entri con codice)
            • Inserisci nome e codice stanza e premi Join.
            • L'app estrae automaticamente il flusso per il tuo IP.
            • Se il sito richiede 1 tocco fisico/verifica, verrai portato su Browser: tocca Play una volta e tornerai in Room sincronizzato!

            3. TASTI RAPIDI
            • ⌂ Home: riporta subito alla Home delle stanze su Render.
            • Shield: blocca pubblicità e popup nel Browser.
        """.trimIndent()

        AlertDialog.Builder(this)
            .setTitle("Guida Rapida StreamSync")
            .setMessage(guideMsg)
            .setPositiveButton("Capito", null)
            .show()
    }

    private fun normalizeUserInputToUrl(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
            return trimmed
        }
        val looksLikeDomain = !trimmed.contains(" ") && trimmed.contains(".")
        return if (looksLikeDomain) {
            "https://$trimmed"
        } else {
            "https://www.google.com/search?q=" + Uri.encode(trimmed)
        }
    }

    private fun navigateCurrentTab() {
        val url = normalizeUserInputToUrl(etUrl.text.toString())
        if (url.isEmpty()) return
        etUrl.setText(url)
        hideKeyboard()
        if (showingRoom) {
            prefs.edit().putString("server_url", url).apply()
            roomWebView.loadUrl(url)
        } else {
            currentBrowserUrl = url
            streamSniffer.clearForNewTopLevelPage(url)
            adBlockEngine.resetPageCounter()
            geckoBrowser.loadUrl(url, resetClickTrail = true)
            updateStarButton()
        }
    }

    private fun openStreamSelector() {
        hasUnviewedStreams = false
        updateStreamsButton()
        StreamSelectorSheet.show(
            context = this,
            streams = latestStreams,
            onSelectPlayback = { videoStream, audioStream ->
                sendStreamSelectionToRoom(videoStream, audioStream)
            },
            onClearStreams = {
                hasUnviewedStreams = false
                updateStreamsButton()
                streamSniffer.clearForNewTopLevelPage(currentBrowserUrl)
            },
            onExtractCurrentPage = {
                extractCurrentBrowserPageInRoom()
            }
        )
    }

    private fun extractCurrentBrowserPageInRoom() {
        val targetUrl = geckoBrowser.currentUrl.ifBlank { currentBrowserUrl }
        if (targetUrl.isBlank() || !targetUrl.startsWith("http")) {
            Toast.makeText(this, "Open a video page in Browser first.", Toast.LENGTH_SHORT).show()
            return
        }
        switchTab(showRoom = true)
        val quotedUrl = JSONObject.quote(targetUrl)
        roomWebView.evaluateJavascript(
            """
            (function() {
              const inp = document.getElementById('url-input');
              const form = document.getElementById('extract-form');
              if (inp && form) {
                inp.value = $quotedUrl;
                form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
              }
            })();
            """.trimIndent(),
            null
        )
        Toast.makeText(this, "Extracting page via StreamSync Server...", Toast.LENGTH_SHORT).show()
    }

    private fun sendStreamSelectionToRoom(videoStream: DetectedStream, audioStream: DetectedStream?) {
        hasUnviewedStreams = false
        updateStreamsButton()
        val pageTitle = (geckoBrowser.currentTitle.ifBlank { videoStream.pageTitle ?: "Detected Stream" }).take(140)
        val mergedHeaders = LinkedHashMap<String, String>(videoStream.requestHeaders)
        if (audioStream != null) {
            for ((k, v) in audioStream.requestHeaders) {
                if (v.isNotBlank() && !mergedHeaders.containsKey(k)) {
                    mergedHeaders[k] = v
                }
            }
        }

        val combinedLabel = if (audioStream != null) {
            "${videoStream.resolutionBadge() ?: videoStream.container.uppercase()} + ${audioStream.language ?: audioStream.container.uppercase()} (Synced)"
        } else {
            videoStream.label
        }

        switchTab(showRoom = true)

        nativePlayerController.loadNativePlayback(
            videoUrl = videoStream.url,
            audioUrl = audioStream?.url,
            isHls = videoStream.isHls,
            isDash = videoStream.isDash,
            title = pageTitle,
            label = combinedLabel,
            headers = mergedHeaders,
            autoPlay = true
        )

        val headersJson = JSONObject()
        for ((k, v) in mergedHeaders) {
            if (!k.equals("Cookie", ignoreCase = true)) {
                headersJson.put(k, v)
            }
        }

        val sourcePage = geckoBrowser.currentUrl.ifBlank { currentBrowserUrl }
        val streamHint = JSONObject().apply {
            put("mode", if (audioStream != null) "paired" else "single")
            put("referer_url", mergedHeaders["Referer"] ?: mergedHeaders["referer"] ?: "")
            put("entry_url", geckoBrowser.entryPageUrl.ifBlank { sourcePage })
            put("video", buildTrackHintJson(videoStream))
            if (audioStream != null) {
                put("audio", buildTrackHintJson(audioStream))
            }
            put("click_trail", geckoBrowser.getRecentUserClicksSnapshot())
        }

        val jsPayload = JSONObject().apply {
            put("video_url", videoStream.url)
            put("audio_url", audioStream?.url ?: "")
            put("is_hls", videoStream.isHls)
            put("is_dash", videoStream.isDash)
            put("title", pageTitle)
            put("label", combinedLabel)
            put("headers", headersJson)
            put("source_url", sourcePage)
            put("stream_hint", streamHint)
            put("already_loaded_native", true)
        }

        val jsVideo = JSONObject.quote(videoStream.url)
        val jsAudio = JSONObject.quote(audioStream?.url ?: "")
        val jsTitle = JSONObject.quote(pageTitle)
        val jsPayloadQuoted = JSONObject.quote(jsPayload.toString())

        roomWebView.onResume()
        roomWebView.evaluateJavascript(
            """
            (function() {
              var p = JSON.parse($jsPayloadQuoted);
              if (window.loadFromNativePayload) {
                window.loadFromNativePayload(p);
                return true;
              }
              if (window.loadFromNativeApp) {
                window.loadFromNativeApp($jsVideo, $jsAudio, $jsTitle);
                return true;
              }
              return false;
            })();
            """.trimIndent()
        ) { result ->
            if (result != "true") {
                val base = (roomWebView.url ?: prefs.getString("server_url", "https://streamsync-pj98.onrender.com/"))!!
                val uri = Uri.parse(base).buildUpon()
                    .appendQueryParameter("video", videoStream.url)
                    .appendQueryParameter("title", pageTitle)
                if (audioStream != null) {
                    uri.appendQueryParameter("audio", audioStream.url)
                }
                roomWebView.loadUrl(uri.build().toString())
            }
        }

        Toast.makeText(
            this,
            if (audioStream != null) "Paired Video + Audio loaded in ExoPlayer & Room" else "Stream loaded in ExoPlayer & Room",
            Toast.LENGTH_SHORT
        ).show()
    }

    private fun buildTrackHintJson(stream: DetectedStream): JSONObject {
        val parsed = runCatching { Uri.parse(stream.url) }.getOrNull()
        return JSONObject().apply {
            put("kind", stream.kind.name)
            put("is_hls", stream.isHls)
            put("is_dash", stream.isDash)
            put("container", stream.container)
            put("host", parsed?.host?.lowercase() ?: "")
            put("path_prefix", (parsed?.path ?: "").take(200))
            put("height", stream.height ?: 0)
            put("language", stream.language ?: "")
            put("label", stream.label.take(120))
        }
    }

    private fun scoreStreamCandidate(stream: DetectedStream, hint: JSONObject?): Int {
        if (hint == null) return 0
        var score = 0
        val parsed = runCatching { Uri.parse(stream.url) }.getOrNull()
        val sHost = parsed?.host?.lowercase() ?: ""
        val sPath = parsed?.path ?: ""
        val hHost = hint.optString("host", "").lowercase()
        val hPath = hint.optString("path_prefix", "")
        if (hHost.isNotEmpty() && sHost == hHost) score += 40
        if (hPath.length > 3 && sPath.startsWith(hPath.substringBeforeLast('/'))) score += 30
        if (hPath.length > 3 && sPath == hPath) score += 25
        if (hint.optString("kind") == stream.kind.name) score += 30
        if (hint.optBoolean("is_hls", false) == stream.isHls && stream.isHls) score += 25
        if (hint.optBoolean("is_dash", false) == stream.isDash && stream.isDash) score += 25
        val hHeight = hint.optInt("height", 0)
        if (hHeight > 0 && stream.height == hHeight) score += 20
        val hLang = hint.optString("language", "").lowercase()
        val sLang = (stream.language ?: "").lowercase()
        if (hLang.isNotEmpty() && sLang.isNotEmpty() && (sLang == hLang || sLang.contains(hLang))) score += 25
        if (hint.optString("container", "").equals(stream.container, ignoreCase = true)) score += 10
        return score
    }

    private fun cancelActiveGuestExtraction(notifyWeb: Boolean, reason: String = "cancelled") {
        activeGuestExtractPoller?.let { guestExtractHandler.removeCallbacks(it) }
        activeGuestExtractPoller = null
        geckoBrowser.setGuestReplayConfig(false, JSONArray())
        geckoBrowser.loadUrl("about:blank")
        guestAssistBanner.visibility = View.GONE
        if (!showingRoom) {
            switchTab(showRoom = true)
        } else {
            browserGeckoView.visibility = View.GONE
        }
        if (notifyWeb) {
            val quotedReason = JSONObject.quote(reason)
            roomWebView.evaluateJavascript(
                "if (window.onGuestNativeExtractFailed) { window.onGuestNativeExtractFailed($quotedReason); }",
                null
            )
        }
    }

    private fun extractStreamSilentlyForGuest(sourceUrl: String, wantPaired: Boolean, streamHintJson: String = "") {
        activeGuestExtractPoller?.let { guestExtractHandler.removeCallbacks(it) }
        activeGuestExtractPoller = null

        val hintObj = runCatching {
            if (streamHintJson.isNotBlank()) JSONObject(streamHintJson) else null
        }.getOrNull()
        val hintVideo = hintObj?.optJSONObject("video")
        val hintAudio = hintObj?.optJSONObject("audio")
        val clickTrail = hintObj?.optJSONArray("click_trail") ?: JSONArray()

        currentBrowserUrl = sourceUrl
        latestStreams = emptyList()
        streamSniffer.clearForNewTopLevelPage(sourceUrl)
        adBlockEngine.resetPageCounter()
        guestAssistBanner.visibility = View.GONE
        // Phase A (0..8s): Silent background attempt with GeckoView VISIBLE behind opaque roomPane
        if (showingRoom) {
            browserGeckoView.visibility = View.VISIBLE
        }
        geckoBrowser.setGuestReplayConfig(true, clickTrail)
        geckoBrowser.loadUrl(sourceUrl)

        val startMs = System.currentTimeMillis()
        var firstCandidateMs = 0L
        var switchedToAssistedTap = false

        val poller = object : Runnable {
            override fun run() {
                val list = latestStreams.filter { !it.isDrmProtected }
                val combined = list.filter { it.kind == com.streamsync.app.extractor.StreamKind.COMBINED }
                val videoOnly = list.filter { it.kind == com.streamsync.app.extractor.StreamKind.VIDEO_ONLY }
                val audioOnly = list.filter { it.kind == com.streamsync.app.extractor.StreamKind.AUDIO_ONLY }

                val bestVideoOnly = videoOnly.maxByOrNull { scoreStreamCandidate(it, hintVideo) }
                val bestAudioOnly = audioOnly.maxByOrNull { scoreStreamCandidate(it, hintAudio) }
                val bestCombined = combined.maxByOrNull { scoreStreamCandidate(it, hintVideo) }
                val bestVideoScore = maxOf(
                    bestVideoOnly?.let { scoreStreamCandidate(it, hintVideo) } ?: -1,
                    bestCombined?.let { scoreStreamCandidate(it, hintVideo) } ?: -1
                )

                var chosenVideo: DetectedStream? = null
                var chosenAudio: DetectedStream? = null

                if (wantPaired && bestVideoOnly != null && bestAudioOnly != null) {
                    if (firstCandidateMs == 0L) firstCandidateMs = System.currentTimeMillis()
                    if (bestVideoScore >= 90 || System.currentTimeMillis() - firstCandidateMs >= 1400L) {
                        chosenVideo = bestVideoOnly
                        chosenAudio = bestAudioOnly
                    }
                } else if (bestCombined != null || (bestVideoOnly != null && bestAudioOnly != null)) {
                    if (firstCandidateMs == 0L) firstCandidateMs = System.currentTimeMillis()
                    val exactMatch = bestVideoScore >= 90 && (!wantPaired || bestAudioOnly != null)
                    if (exactMatch || System.currentTimeMillis() - firstCandidateMs >= 1500L) {
                        if (wantPaired && bestVideoOnly != null && bestAudioOnly != null) {
                            chosenVideo = bestVideoOnly
                            chosenAudio = bestAudioOnly
                        } else if (!wantPaired && bestCombined != null && bestVideoOnly != null) {
                            val cScore = scoreStreamCandidate(bestCombined, hintVideo)
                            val vScore = scoreStreamCandidate(bestVideoOnly, hintVideo)
                            if (vScore > cScore && bestAudioOnly != null) {
                                chosenVideo = bestVideoOnly
                                chosenAudio = bestAudioOnly
                            } else {
                                chosenVideo = bestCombined
                            }
                        } else if (bestVideoOnly != null && bestAudioOnly != null) {
                            chosenVideo = bestVideoOnly
                            chosenAudio = bestAudioOnly
                        } else if (bestCombined != null) {
                            chosenVideo = bestCombined
                        }
                    }
                }

                if (chosenVideo != null) {
                    activeGuestExtractPoller = null
                    // Immediately stop the browser video & hide banner -> zero double audio!
                    geckoBrowser.setGuestReplayConfig(false, JSONArray())
                    geckoBrowser.loadUrl("about:blank")
                    guestAssistBanner.visibility = View.GONE
                    // Automatically bring Guest back to Room with the fresh IP-valid stream!
                    switchTab(showRoom = true)

                    val mergedHeaders = LinkedHashMap<String, String>(chosenVideo.requestHeaders)
                    if (chosenAudio != null) {
                        for ((k, v) in chosenAudio.requestHeaders) {
                            if (v.isNotBlank() && !mergedHeaders.containsKey(k)) mergedHeaders[k] = v
                        }
                    }
                    val label = if (chosenAudio != null) {
                        "Refreshed Video + Audio (Synced)"
                    } else {
                        chosenVideo.label
                    }
                    nativePlayerController.loadNativePlayback(
                        videoUrl = chosenVideo.url,
                        audioUrl = chosenAudio?.url,
                        isHls = chosenVideo.isHls,
                        isDash = chosenVideo.isDash,
                        title = geckoBrowser.currentTitle.ifBlank { "Synced Stream" },
                        label = label,
                        headers = mergedHeaders,
                        autoPlay = true
                    )
                    val payload = JSONObject().apply {
                        put("video_url", chosenVideo.url)
                        put("audio_url", chosenAudio?.url ?: "")
                        put("is_hls", chosenVideo.isHls)
                        put("is_dash", chosenVideo.isDash)
                        put("label", label)
                        put("already_loaded_native", true)
                    }
                    val quoted = JSONObject.quote(payload.toString())
                    roomWebView.evaluateJavascript(
                        "if (window.onGuestNativeReExtracted) { window.onGuestNativeReExtracted(JSON.parse($quoted)); }",
                        null
                    )
                    return
                }

                val elapsed = System.currentTimeMillis() - startMs
                // Phase B (after 8s): Switch Guest to Browser tab already on sourceUrl for 1 real trusted tap!
                if (!switchedToAssistedTap && elapsed >= 8_000L && list.isEmpty()) {
                    switchedToAssistedTap = true
                    geckoBrowser.setGuestReplayConfig(false, JSONArray())
                    guestAssistBanner.visibility = View.VISIBLE
                    switchTab(showRoom = false)
                }

                if (!switchedToAssistedTap) {
                    geckoBrowser.setGuestReplayConfig(true, clickTrail)
                }

                if (elapsed < 90_000L) {
                    guestExtractHandler.postDelayed(this, 400L)
                } else {
                    cancelActiveGuestExtraction(notifyWeb = true, reason = "timeout")
                }
            }
        }
        activeGuestExtractPoller = poller
        guestExtractHandler.postDelayed(poller, 1000L)
    }

    private fun checkMandatoryUpdateOnLaunch(force: Boolean = false) {
        val now = System.currentTimeMillis()
        if (updateCheckInFlight || updatePromptShowing) return
        if (!force && lastSuccessfulUpdateCheckMs > 0L && (now - lastUpdateCheckMs) < 120_000L) return

        updateCheckInFlight = true
        lastUpdateCheckMs = now
        val currentBuild = BuildConfig.VERSION_CODE
        val currentVersion = BuildConfig.VERSION_NAME

        networkExecutor.execute {
            try {
                val conn = (URL("https://api.github.com/repos/Step0491/StreamSync/releases?per_page=15")
                    .openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 8_000
                    readTimeout = 8_000
                    setRequestProperty("Accept", "application/vnd.github+json")
                    setRequestProperty("User-Agent", "StreamSync-Android/$currentVersion")
                }

                if (conn.responseCode != 200) return@execute
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val releases = JSONArray(body)
                var bestBuild = -1
                var apkUrl: String? = null

                for (rIdx in 0 until releases.length()) {
                    val rel = releases.getJSONObject(rIdx)
                    val tagName = rel.optString("tag_name", "")
                    if (!tagName.startsWith("android-build-", ignoreCase = true)) continue
                    val buildNum = Regex("""(\d+)$""").find(tagName)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: continue
                    val assets = rel.optJSONArray("assets") ?: continue
                    var foundApk: String? = null
                    for (i in 0 until assets.length()) {
                        val asset = assets.getJSONObject(i)
                        if (asset.optString("name").endsWith(".apk")) {
                            foundApk = asset.optString("browser_download_url")
                            break
                        }
                    }
                    if (foundApk != null && buildNum > bestBuild) {
                        bestBuild = buildNum
                        apkUrl = foundApk
                    }
                }

                lastSuccessfulUpdateCheckMs = System.currentTimeMillis()

                if (bestBuild > currentBuild && apkUrl != null && !isFinishing) {
                    val targetUrl = apkUrl
                    val targetBuild = bestBuild
                    updatePromptShowing = true
                    runOnUiThread {
                        if (isFinishing) {
                            updatePromptShowing = false
                            return@runOnUiThread
                        }
                        AlertDialog.Builder(this)
                            .setTitle("Versione Obsoleta")
                            .setMessage("È disponibile un aggiornamento obbligatorio (build $targetBuild).\nVersione attuale: v$currentVersion (build $currentBuild).\n\nAggiorna subito per continuare.")
                            .setCancelable(false)
                            .setPositiveButton("Aggiorna Ora") { _, _ ->
                                downloadAndInstallApk(targetUrl, targetBuild)
                            }
                            .show()
                    }
                }
            } catch (_: Exception) {
                // Fail-open when offline; retries on next Room/Browser/Stream/Guide tap
            } finally {
                updateCheckInFlight = false
            }
        }
    }

    private fun downloadAndInstallApk(apkUrl: String, remoteBuild: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            AlertDialog.Builder(this)
                .setTitle("Permesso Installazione Richiesto")
                .setMessage("Abilita 'Installa app sconosciute' per StreamSync, poi premi Riprova.")
                .setCancelable(false)
                .setPositiveButton("Apri Impostazioni") { _, _ ->
                    startActivity(
                        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                            data = Uri.parse("package:$packageName")
                        }
                    )
                    downloadAndInstallApkRetryPrompt(apkUrl, remoteBuild)
                }
                .show()
            return
        }

        val progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = false
            max = 100
            progress = 0
        }
        val progressText = TextView(this).apply {
            text = "0% (0.0 MB)"
            setPadding(0, 0, 0, 12)
        }
        val dialogLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 32, 48, 24)
            addView(progressText)
            addView(progressBar)
        }
        val progressDialog = AlertDialog.Builder(this)
            .setTitle("Aggiornamento build $remoteBuild")
            .setView(dialogLayout)
            .setCancelable(false)
            .show()

        networkExecutor.execute {
            try {
                val updatesDir = File(cacheDir, "updates").apply { mkdirs() }
                val apkFile = File(updatesDir, "streamsync-build-$remoteBuild.apk")

                val conn = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 15_000
                    readTimeout = 30_000
                }
                val totalBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    conn.contentLengthLong
                } else {
                    conn.contentLength.toLong()
                }

                conn.inputStream.use { input ->
                    apkFile.outputStream().use { output ->
                        val buffer = ByteArray(8192)
                        var downloaded = 0L
                        var lastPct = -1
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            output.write(buffer, 0, read)
                            downloaded += read

                            val pct = if (totalBytes > 0) ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100) else -1
                            if (pct != lastPct) {
                                lastPct = pct
                                val mbDone = downloaded / (1024f * 1024f)
                                val mbTotal = if (totalBytes > 0) totalBytes / (1024f * 1024f) else 0f
                                runOnUiThread {
                                    if (pct >= 0) {
                                        progressBar.isIndeterminate = false
                                        progressBar.progress = pct
                                        progressText.text = String.format("%d%% (%.1f / %.1f MB)", pct, mbDone, mbTotal)
                                    } else {
                                        progressBar.isIndeterminate = true
                                        progressText.text = String.format("Downloading... %.1f MB", mbDone)
                                    }
                                }
                            }
                        }
                    }
                }

                runOnUiThread {
                    progressDialog.dismiss()
                    installApkFile(apkFile)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    progressDialog.dismiss()
                    AlertDialog.Builder(this)
                        .setTitle("Aggiornamento Fallito")
                        .setMessage("Errore durante il download: ${e.message}")
                        .setCancelable(false)
                        .setPositiveButton("Riprova") { _, _ ->
                            downloadAndInstallApk(apkUrl, remoteBuild)
                        }
                        .show()
                }
            }
        }
    }

    private fun downloadAndInstallApkRetryPrompt(apkUrl: String, remoteBuild: Int) {
        AlertDialog.Builder(this)
            .setTitle("Aggiornamento Obbligatorio")
            .setMessage("Dopo aver abilitato l'installazione, premi Riprova per scaricare build $remoteBuild.")
            .setCancelable(false)
            .setPositiveButton("Riprova") { _, _ ->
                downloadAndInstallApk(apkUrl, remoteBuild)
            }
            .show()
    }

    private fun installApkFile(apkFile: File) {
        val apkUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(intent)
    }

    override fun onDestroy() {
        super.onDestroy()
        geckoBrowser.close()
        streamSniffer.shutdown()
        nativePlayerController.release()
        networkExecutor.shutdownNow()
    }
}
