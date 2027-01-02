package com.streamsync.app.player

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lightweight HTTP loopback proxy bound strictly to 127.0.0.1.
 * Purpose:
 * 1. Injects Referer / Origin / User-Agent / Cookie headers for IP-locked CDNs.
 * 2. Adds permissive CORS headers so roomWebView (System Chromium WebView) can load
 *    the stream and call video.captureStream(24) for automatic WebRTC to iOS/Web Guests.
 * 3. Rewrites HLS (.m3u8) playlist URLs and caches small segments in RAM (LRU, 12 MB cap)
 *    to avoid downloading the same segment twice on mobile/MVNO connections.
 */
class LocalStreamProxy(private val defaultUserAgent: String) {
    private val token: String = UUID.randomUUID().toString()
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private val executor = Executors.newCachedThreadPool { r ->
        Thread(r, "StreamSync-LocalProxy").apply { isDaemon = true }
    }

    @Volatile
    private var port: Int = -1

    @Volatile
    private var activeHeaders: Map<String, String> = emptyMap()

    @Volatile
    private var activeVideoUrl: String = ""

    @Volatile
    private var activeAudioUrl: String? = null

    @Volatile
    private var activeIsHls: Boolean = false

    @Volatile
    private var activeIsDash: Boolean = false

    private data class CachedEntry(val bytes: ByteArray, val contentType: String)

    private val maxCacheBytes = 12 * 1024 * 1024
    private val maxSingleEntryBytes = 2 * 1024 * 1024 + 512 * 1024
    private var currentCacheBytes = 0
    private val segmentCache = object : LinkedHashMap<String, CachedEntry>(32, 0.75f, true) {}

    fun start(): Int {
        if (running.get() && port > 0) return port
        return try {
            val socket = ServerSocket(0, 24, InetAddress.getByName("127.0.0.1"))
            serverSocket = socket
            port = socket.localPort
            running.set(true)
            executor.execute { acceptLoop(socket) }
            port
        } catch (_: Exception) {
            port = -1
            -1
        }
    }

    fun registerStream(
        videoUrl: String,
        audioUrl: String?,
        isHls: Boolean,
        isDash: Boolean,
        headers: Map<String, String>
    ) {
        if (videoUrl != activeVideoUrl) {
            clearCache()
        }
        activeVideoUrl = videoUrl
        activeAudioUrl = audioUrl?.takeIf { it.isNotBlank() }
        activeIsHls = isHls
        activeIsDash = isDash
        activeHeaders = headers.filterKeys { it.isNotBlank() }.toMap()
        if (port <= 0) start()
    }

    fun buildProxiedUrl(targetUrl: String): String {
        val p = if (port > 0) port else start()
        if (p <= 0 || targetUrl.isBlank()) return targetUrl
        val encoded = URLEncoder.encode(targetUrl, "UTF-8")
        return "http://127.0.0.1:$p/stream?token=$token&url=$encoded"
    }

    fun getProxiedVideoUrl(): String = if (activeVideoUrl.isNotBlank()) buildProxiedUrl(activeVideoUrl) else ""

    fun getProxiedAudioUrl(): String = activeAudioUrl?.let { buildProxiedUrl(it) } ?: ""

    fun isActiveHls(): Boolean = activeIsHls

    fun isActiveDash(): Boolean = activeIsDash

    fun getPort(): Int = port

    fun stop() {
        running.set(false)
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        port = -1
        clearCache()
        executor.shutdownNow()
    }

    private fun clearCache() {
        synchronized(segmentCache) {
            segmentCache.clear()
            currentCacheBytes = 0
        }
    }

    private fun putCache(url: String, bytes: ByteArray, contentType: String) {
        if (bytes.isEmpty() || bytes.size > maxSingleEntryBytes) return
        synchronized(segmentCache) {
            val prev = segmentCache.remove(url)
            if (prev != null) currentCacheBytes -= prev.bytes.size
            while (currentCacheBytes + bytes.size > maxCacheBytes && segmentCache.isNotEmpty()) {
                val iter = segmentCache.entries.iterator()
                if (!iter.hasNext()) break
                val eldest = iter.next()
                currentCacheBytes -= eldest.value.bytes.size
                iter.remove()
            }
            segmentCache[url] = CachedEntry(bytes, contentType)
            currentCacheBytes += bytes.size
        }
    }

    private fun getCache(url: String): CachedEntry? {
        synchronized(segmentCache) {
            return segmentCache[url]
        }
    }

    private fun acceptLoop(server: ServerSocket) {
        while (running.get() && !server.isClosed) {
            try {
                val client = server.accept()
                executor.execute { handleClient(client) }
            } catch (_: Exception) {
                if (!running.get()) break
            }
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { client ->
            try {
                client.soTimeout = 20_000
                val input = BufferedInputStream(client.getInputStream())
                val output = client.getOutputStream()

                val requestLine = readLineAscii(input) ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val method = parts[0].uppercase(Locale.ROOT)
                val fullPath = parts[1]

                var rangeHeader: String? = null
                while (true) {
                    val line = readLineAscii(input) ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        val name = line.substring(0, colon).trim()
                        val value = line.substring(colon + 1).trim()
                        if (name.equals("Range", ignoreCase = true)) {
                            rangeHeader = value
                        }
                    }
                }

                if (method == "OPTIONS") {
                    writeCorsPreflight(output)
                    return
                }
                if (method != "GET" && method != "HEAD") {
                    writeSimpleError(output, 405, "Method Not Allowed")
                    return
                }

                val qIdx = fullPath.indexOf('?')
                if (qIdx < 0) {
                    writeSimpleError(output, 400, "Missing query")
                    return
                }
                val params = parseQuery(fullPath.substring(qIdx + 1))
                if (params["token"] != token) {
                    writeSimpleError(output, 403, "Invalid token")
                    return
                }
                val targetUrl = params["url"]?.trim() ?: ""
                if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
                    writeSimpleError(output, 400, "Invalid URL")
                    return
                }

                proxyUpstream(
                    targetUrl = targetUrl,
                    method = method,
                    rangeHeader = rangeHeader,
                    output = output
                )
            } catch (_: Exception) {
            }
        }
    }

    private fun proxyUpstream(
        targetUrl: String,
        method: String,
        rangeHeader: String?,
        output: OutputStream
    ) {
        val lowerUrl = targetUrl.lowercase(Locale.ROOT)
        val isManifestUrl = lowerUrl.contains(".m3u8")
        val canUseCache = method == "GET" && rangeHeader.isNullOrBlank() && !isManifestUrl

        if (canUseCache) {
            val cached = getCache(targetUrl)
            if (cached != null) {
                writeHeaders(
                    output = output,
                    status = 200,
                    statusText = "OK",
                    contentType = cached.contentType,
                    contentLength = cached.bytes.size.toLong(),
                    contentRange = null,
                    acceptRanges = true
                )
                output.write(cached.bytes)
                output.flush()
                return
            }
        }

        val conn = (URL(targetUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            instanceFollowRedirects = true
            connectTimeout = 12_000
            readTimeout = 20_000
            setRequestProperty("User-Agent", defaultUserAgent)
            for ((k, v) in activeHeaders) {
                if (k.isNotBlank() && v.isNotBlank()) {
                    setRequestProperty(k, v)
                }
            }
            if (!rangeHeader.isNullOrBlank()) {
                setRequestProperty("Range", rangeHeader)
            }
        }

        try {
            val code = conn.responseCode
            val contentType = conn.contentType ?: "application/octet-stream"
            val lowerCt = contentType.lowercase(Locale.ROOT)
            val isHlsManifest = isManifestUrl ||
                lowerCt.contains("mpegurl") ||
                lowerCt.contains("x-mpegurl")

            val stream = if (code in 200..399) conn.inputStream else conn.errorStream
            if (stream == null) {
                writeSimpleError(output, code, conn.responseMessage ?: "Upstream error")
                return
            }

            if (isHlsManifest && code in 200..299 && method == "GET") {
                val rawText = stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val rewritten = rewriteHlsManifest(rawText, conn.url?.toString() ?: targetUrl)
                val outBytes = rewritten.toByteArray(Charsets.UTF_8)
                writeHeaders(
                    output = output,
                    status = 200,
                    statusText = "OK",
                    contentType = "application/vnd.apple.mpegurl; charset=utf-8",
                    contentLength = outBytes.size.toLong(),
                    contentRange = null,
                    acceptRanges = false
                )
                output.write(outBytes)
                output.flush()
                return
            }

            val contentLength = conn.contentLengthLong
            val contentRange = conn.getHeaderField("Content-Range")
            val statusText = conn.responseMessage ?: if (code == 206) "Partial Content" else "OK"

            writeHeaders(
                output = output,
                status = code,
                statusText = statusText,
                contentType = contentType,
                contentLength = if (contentLength >= 0) contentLength else -1L,
                contentRange = contentRange,
                acceptRanges = true
            )

            if (method == "HEAD") {
                output.flush()
                return
            }

            val buffer = ByteArray(16 * 1024)
            val cacheBuf = if (canUseCache && code == 200 && (contentLength in 1..maxSingleEntryBytes.toLong())) {
                ByteArrayOutputStream(contentLength.toInt())
            } else {
                null
            }
            var cacheOverflow = false

            stream.use { input ->
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    output.write(buffer, 0, read)
                    if (cacheBuf != null && !cacheOverflow) {
                        if (cacheBuf.size() + read <= maxSingleEntryBytes) {
                            cacheBuf.write(buffer, 0, read)
                        } else {
                            cacheOverflow = true
                        }
                    }
                }
            }
            output.flush()

            if (cacheBuf != null && !cacheOverflow && cacheBuf.size() > 0) {
                putCache(targetUrl, cacheBuf.toByteArray(), contentType)
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun rewriteHlsManifest(manifest: String, baseUrl: String): String {
        val baseUri = try {
            URI(baseUrl)
        } catch (_: Exception) {
            null
        }
        val uriAttrRegex = Regex("""URI="([^"]+)"""")
        val sb = StringBuilder(manifest.length + 512)
        for (rawLine in manifest.lineSequence()) {
            val line = rawLine.trimEnd('\r')
            val trimmed = line.trim()
            if (trimmed.isEmpty()) {
                sb.append('\n')
                continue
            }
            if (trimmed.startsWith("#")) {
                val replaced = uriAttrRegex.replace(line) { m ->
                    val resolved = resolveUrl(baseUri, m.groupValues[1])
                    if (resolved.startsWith("http://") || resolved.startsWith("https://")) {
                        """URI="${buildProxiedUrl(resolved)}""""
                    } else {
                        m.value
                    }
                }
                sb.append(replaced).append('\n')
            } else {
                val resolved = resolveUrl(baseUri, trimmed)
                if (resolved.startsWith("http://") || resolved.startsWith("https://")) {
                    sb.append(buildProxiedUrl(resolved)).append('\n')
                } else {
                    sb.append(line).append('\n')
                }
            }
        }
        return sb.toString()
    }

    private fun resolveUrl(baseUri: URI?, candidate: String): String {
        if (candidate.startsWith("http://") || candidate.startsWith("https://")) return candidate
        if (baseUri == null) return candidate
        return try {
            baseUri.resolve(candidate).toString()
        } catch (_: Exception) {
            candidate
        }
    }

    private fun writeCorsPreflight(output: OutputStream) {
        val resp = buildString {
            append("HTTP/1.1 204 No Content\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
            append("Access-Control-Allow-Headers: Range, Content-Type, Accept, Origin\r\n")
            append("Access-Control-Max-Age: 86400\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(resp.toByteArray(Charsets.US_ASCII))
        output.flush()
    }

    private fun writeHeaders(
        output: OutputStream,
        status: Int,
        statusText: String,
        contentType: String,
        contentLength: Long,
        contentRange: String?,
        acceptRanges: Boolean
    ) {
        val resp = buildString {
            append("HTTP/1.1 ").append(status).append(' ').append(statusText).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            if (contentLength >= 0) {
                append("Content-Length: ").append(contentLength).append("\r\n")
            }
            if (!contentRange.isNullOrBlank()) {
                append("Content-Range: ").append(contentRange).append("\r\n")
            }
            if (acceptRanges) {
                append("Accept-Ranges: bytes\r\n")
            }
            append("Access-Control-Allow-Origin: *\r\n")
            append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n")
            append("Access-Control-Allow-Headers: Range, Content-Type, Accept, Origin\r\n")
            append("Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, Content-Type\r\n")
            append("Cache-Control: no-store\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(resp.toByteArray(Charsets.US_ASCII))
    }

    private fun writeSimpleError(output: OutputStream, status: Int, msg: String) {
        val body = msg.toByteArray(Charsets.UTF_8)
        writeHeaders(
            output = output,
            status = status,
            statusText = msg,
            contentType = "text/plain; charset=utf-8",
            contentLength = body.size.toLong(),
            contentRange = null,
            acceptRanges = false
        )
        output.write(body)
        output.flush()
    }

    private fun parseQuery(query: String): Map<String, String> {
        val out = HashMap<String, String>()
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            if (eq <= 0) continue
            val key = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
            val value = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
            out[key] = value
        }
        return out
    }

    private fun readLineAscii(input: BufferedInputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) break
            if (b != '\r'.code) sb.append(b.toChar())
            if (sb.length > 8192) break
        }
        return sb.toString()
    }
}
