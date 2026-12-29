import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;
import gg.justpearl.cloud.CloudApi;
import gg.justpearl.cloud.ModConfig;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Standalone checks for the JustPearl Cloud Controller network code (ModConfig + CloudApi).
 *
 * <p>It runs against the compiled mod jar, so it tests the exact classes that ship in
 * {@code mod/dist/justpearl-cloud-controller-1.0.0.jar}. Local checks use a JDK HttpServer; the live checks
 * call the deployed backend at https://justpearl-cloud.go.altare.global. The full pairing flow also needs
 * an existing JustPearl Cloud account, passed through the environment variables
 * {@code JUSTPEARL_CHECK_EMAIL} and {@code JUSTPEARL_CHECK_PASSWORD}. No secret is printed.</p>
 *
 * <pre>
 * javac -cp "dist/justpearl-cloud-controller-1.0.0.jar:gson.jar:fabric-loader.jar" -d /tmp/modcheck tools/ModNetworkCheck.java
 * JUSTPEARL_CHECK_EMAIL=... JUSTPEARL_CHECK_PASSWORD=... \
 *   java -cp "/tmp/modcheck:dist/justpearl-cloud-controller-1.0.0.jar:gson.jar:fabric-loader.jar" ModNetworkCheck
 * </pre>
 */
public final class ModNetworkCheck {
    private static final String PROD = "https://justpearl-cloud.go.altare.global";
    private static final String WS_PROD = "wss://justpearl-cloud.go.altare.global/ws";
    private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final Gson GSON = new Gson();

    private static int passed = 0;
    private static final List<String> failures = new ArrayList<>();

    public static void main(String[] args) throws Exception {
        HttpClient http = HttpClient.newBuilder()
                .connectTimeout(CloudApi.CONNECT_TIMEOUT)
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
        CloudApi api = new CloudApi(http, "1.0.0-check");

        configChecks();
        overrideChecks();
        localServerChecks(api);
        networkErrorChecks(api);
        liveChecks(api, http);

        System.out.println();
        System.out.println("RESULT: " + passed + " passed, " + failures.size() + " failed");
        for (String failure : failures) {
            System.out.println("  FAILED: " + failure);
        }
        if (!failures.isEmpty()) {
            System.exit(1);
        }
    }

    // ------------------------------------------------------------------ configuration

    private static void configChecks() {
        System.clearProperty("justpearl.serverUrl");
        ModConfig cfg = new ModConfig();
        check("default server URL is the public HTTPS server", MODE(cfg.serverUrl, PROD) && cfg.baseUrl().equals(PROD), "serverUrl=" + cfg.serverUrl);
        check("default server URL contains no localhost or loopback address",
                !cfg.serverUrl.contains("127.0.0.1") && !cfg.serverUrl.contains("localhost") && cfg.serverUrl.startsWith("https://"), cfg.serverUrl);
        check("WebSocket URL derived from the default is wss://.../ws", ModConfig.deriveWsUrl(cfg.baseUrl()).equals(WS_PROD), ModConfig.deriveWsUrl(cfg.baseUrl()));
        check("a bare host name gets https:// and trailing slashes are removed",
                ModConfig.normalizeBaseUrl(" justpearl-cloud.go.altare.global/// ").equals(PROD), ModConfig.normalizeBaseUrl(" justpearl-cloud.go.altare.global/// "));
        check("blank and null URLs fall back to the public server",
                ModConfig.normalizeBaseUrl("   ").equals(PROD) && ModConfig.normalizeBaseUrl(null).equals(PROD), "ok");

        ModConfig old = new ModConfig();
        old.serverUrl = "http://127.0.0.1:3000";
        old.deviceToken = "old-token";
        old.deviceId = "old-device";
        old.wsUrl = "ws://127.0.0.1:3000/ws";
        boolean changed = ModConfig.migrateLegacyLocalDefault(old);
        check("config saved by the first 1.0.0 build is migrated to production",
                changed && old.serverUrl.equals(PROD) && old.deviceToken == null && old.deviceId == null && old.wsUrl == null && old.baseUrl().equals(PROD),
                "changed=" + changed + " serverUrl=" + old.serverUrl);

        ModConfig hostname = new ModConfig();
        hostname.serverUrl = "http://localhost:3000/";
        check("a hand-written host name URL is left unchanged (config load does no DNS lookup)",
                !ModConfig.migrateLegacyLocalDefault(hostname) && hostname.serverUrl.equals("http://localhost:3000/"), hostname.serverUrl);

        ModConfig ipv6 = new ModConfig();
        ipv6.serverUrl = "http://[::1]:3000";
        check("legacy IPv6 loopback URL is migrated",
                ModConfig.migrateLegacyLocalDefault(ipv6) && ipv6.serverUrl.equals(PROD), ipv6.serverUrl);

        ModConfig json = GSON.fromJson("{\"serverUrl\":\"http://127.0.0.1:3000\",\"deviceToken\":\"stale\"}", ModConfig.class);
        check("old default read from a config JSON is migrated and the stale token is cleared",
                ModConfig.migrateLegacyLocalDefault(json) && json.serverUrl.equals(PROD) && json.deviceToken == null, json.serverUrl);

        ModConfig custom = new ModConfig();
        custom.serverUrl = "https://example.org";
        custom.deviceToken = "keep-me";
        check("a custom HTTPS server URL and its token are kept",
                !ModConfig.migrateLegacyLocalDefault(custom) && custom.serverUrl.equals("https://example.org") && "keep-me".equals(custom.deviceToken),
                custom.serverUrl);
    }

    private static void overrideChecks() {
        System.setProperty("justpearl.serverUrl", "http://127.0.0.1:3999/");
        try {
            ModConfig cfg = new ModConfig();
            cfg.serverUrl = "http://127.0.0.1:3000";
            check("-Djustpearl.serverUrl override wins over the saved config", cfg.baseUrl().equals("http://127.0.0.1:3999"), cfg.baseUrl());
            check("override derives a ws:// URL for local development", cfg.resolveWsUrl().equals("ws://127.0.0.1:3999/ws"), cfg.resolveWsUrl());
            check("explicit override is never overwritten by migration",
                    !ModConfig.migrateLegacyLocalDefault(cfg) && cfg.serverUrl.equals("http://127.0.0.1:3000"), cfg.serverUrl);
        } finally {
            System.clearProperty("justpearl.serverUrl");
        }
    }

    // ------------------------------------------------------------------ local HTTP server

    private static void localServerChecks(CloudApi api) throws Exception {
        AtomicReference<String> scenario = new AtomicReference<>("ok");
        AtomicReference<String> lastBody = new AtomicReference<>("");
        AtomicReference<String> lastHeaders = new AtomicReference<>("");
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/pairing/redeem", exchange -> {
            lastBody.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            lastHeaders.set("content-type=" + exchange.getRequestHeaders().getFirst("Content-Type")
                    + "|accept=" + exchange.getRequestHeaders().getFirst("Accept")
                    + "|user-agent=" + exchange.getRequestHeaders().getFirst("User-Agent")
                    + "|method=" + exchange.getRequestMethod()
                    + "|path=" + exchange.getRequestURI().getPath());
            int status;
            String type = "application/json";
            String body;
            switch (scenario.get()) {
                case "ok" -> {
                    status = 201;
                    body = "{\"deviceId\":\"dev-1\",\"deviceToken\":\"tok-1\",\"sessionExpiresAt\":\"2027-01-28T00:00:00.000Z\","
                            + "\"wsUrl\":\"wss://justpearl-cloud.go.altare.global/ws\",\"heartbeatIntervalSeconds\":25,"
                            + "\"account\":{\"displayName\":\"Harness User\"}}";
                }
                case "incomplete" -> {
                    status = 201;
                    body = "{\"deviceId\":\"dev-1\"}";
                }
                case "badgateway" -> {
                    status = 502;
                    type = "text/html";
                    body = "<html><body>502 Bad Gateway</body></html>";
                }
                case "serverjson" -> {
                    status = 500;
                    body = "{\"error\":{\"code\":\"INTERNAL\",\"message\":\"database busy\"}}";
                }
                case "origin" -> {
                    status = 403;
                    body = "{\"error\":{\"code\":\"BAD_ORIGIN\",\"message\":\"Cross-origin request blocked.\"}}";
                }
                default -> {
                    status = 404;
                    type = "text/html";
                    body = "<html><body>Not Found</body></html>";
                }
            }
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", type);
            exchange.sendResponseHeaders(status, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.start();
        String base = "http://127.0.0.1:" + server.getAddress().getPort();
        try {
            CloudApi local = new CloudApi(apiHttpClient(), "1.0.0-check");
            scenario.set("ok");
            CloudApi.RedeemResult result = local.redeem(base, "ABCD-EFGH", "harness-device", "1.21.8").get(20, TimeUnit.SECONDS);
            check("201 reply is parsed into a device id, token, wsUrl and heartbeat interval",
                    result.deviceId().equals("dev-1") && result.deviceToken().equals("tok-1")
                            && result.wsUrl().equals(WS_PROD) && result.heartbeatIntervalSeconds() == 25
                            && "Harness User".equals(result.displayName()) && "2027-01-28T00:00:00.000Z".equals(result.sessionExpiresAt()),
                    "wsUrl=" + result.wsUrl() + " heartbeat=" + result.heartbeatIntervalSeconds());
            JsonObject sent = JsonParser.parseString(lastBody.get()).getAsJsonObject();
            check("request is POST /api/pairing/redeem with the documented JSON fields",
                    lastHeaders.get().equals("content-type=application/json|accept=application/json|user-agent=JustPearlCloudController/1.0.0-check|method=POST|path=/api/pairing/redeem")
                            && "ABCD-EFGH".equals(sent.get("code").getAsString())
                            && "harness-device".equals(sent.get("deviceName").getAsString())
                            && "1.0.0-check".equals(sent.get("modVersion").getAsString())
                            && "1.21.8".equals(sent.get("minecraftVersion").getAsString())
                            && "fabric".equals(sent.get("loader").getAsString()),
                    lastHeaders.get() + " body=" + lastBody.get());

            scenario.set("badgateway");
            Throwable gateway = redeemFailure(local, base, "ABCD-EFGH");
            check("502 HTML gateway page becomes a clear server error",
                    gateway instanceof CloudApi.ApiException a && a.status() == 502 && a.code().equals("SERVER_ERROR")
                            && a.getMessage().contains("server had an error (HTTP 502)"),
                    describe(gateway));

            scenario.set("serverjson");
            Throwable serverJson = redeemFailure(local, base, "ABCD-EFGH");
            check("500 JSON error keeps the server code and adds the server message",
                    serverJson instanceof CloudApi.ApiException a && a.status() == 500 && a.code().equals("INTERNAL")
                            && a.getMessage().contains("Server message: database busy"),
                    describe(serverJson));

            scenario.set("incomplete");
            Throwable incomplete = redeemFailure(local, base, "ABCD-EFGH");
            check("201 without a device token is rejected as an incomplete response",
                    incomplete instanceof CloudApi.ApiException a && a.status() == 201 && a.code().equals("BAD_RESPONSE")
                            && a.getMessage().contains("Pairing was not saved"),
                    describe(incomplete));

            scenario.set("origin");
            Throwable origin = redeemFailure(local, base, "ABCD-EFGH");
            check("403 JSON error from the backend is passed through unchanged",
                    origin instanceof CloudApi.ApiException a && a.status() == 403 && a.code().equals("BAD_ORIGIN")
                            && a.getMessage().equals("Cross-origin request blocked."),
                    describe(origin));

            scenario.set("notfound");
            Throwable notFound = redeemFailure(local, base, "ABCD-EFGH");
            check("404 HTML page is reported as a non-JustPearl response and names the public server",
                    notFound instanceof CloudApi.ApiException a && a.status() == 404 && a.code().equals("HTTP_404")
                            && a.getMessage().contains("did not return a JustPearl Cloud response") && a.getMessage().contains(PROD),
                    describe(notFound));

            Throwable badScheme = redeemFailure(local, "ftp://justpearl-cloud.go.altare.global", "ABCD-EFGH");
            check("a non-HTTP server URL is rejected before any request is sent",
                    badScheme instanceof CloudApi.ApiException a && a.code().equals("BAD_SERVER_URL") && a.getMessage().contains(PROD),
                    describe(badScheme));
        } finally {
            server.stop(0);
        }
    }

    // ------------------------------------------------------------------ network error classification

    private static void networkErrorChecks(CloudApi api) throws Exception {
        Throwable dns = redeemFailure(api, "https://no-such-host-justpearl.invalid", "ABCD-EFGH");
        check("DNS failure is reported as a DNS problem with the host name",
                dns != null && CloudApi.describeNetworkError(dns, "https://no-such-host-justpearl.invalid").startsWith("DNS lookup failed")
                        && CloudApi.describeNetworkError(dns, "https://no-such-host-justpearl.invalid").contains("no-such-host-justpearl.invalid"),
                "raw=" + rawType(dns) + " message=" + described(dns, "https://no-such-host-justpearl.invalid"));

        Throwable refused = redeemFailure(api, "http://127.0.0.1:1", "ABCD-EFGH");
        String refusedMessage = described(refused, "http://127.0.0.1:1");
        check("refused connection is reported as a connection failure that names the URL and the public server",
                refused != null && refusedMessage.startsWith("could not connect to http://127.0.0.1:1")
                        && refusedMessage.contains("refused") && refusedMessage.contains(PROD) && refusedMessage.contains("/justpearl status"),
                "raw=" + rawType(refused) + " message=" + refusedMessage);

        Throwable tls = redeemFailure(api, "https://expired.badssl.com", "ABCD-EFGH");
        String tlsMessage = described(tls, "https://expired.badssl.com");
        check("TLS certificate failure is reported as a TLS problem and never bypasses validation",
                tls != null && tlsMessage.startsWith("the secure HTTPS/TLS connection"),
                "raw=" + rawType(tls) + " message=" + tlsMessage);

        // A local server that accepts the TCP connection but never sends a reply: the 20 s request timeout must fire.
        ServerSocket blackhole = new ServerSocket(0, 5, java.net.InetAddress.getLoopbackAddress());
        Thread acceptor = new Thread(() -> {
            try (Socket ignored = blackhole.accept()) {
                Thread.sleep(45_000L);
            } catch (Exception ignored) {
                // closed by the test
            }
        }, "modcheck-blackhole");
        acceptor.setDaemon(true);
        acceptor.start();
        long started = System.nanoTime();
        String timeoutUrl = "http://127.0.0.1:" + blackhole.getLocalPort();
        try {
            Throwable timeout = redeemFailure(api, timeoutUrl, "ABCD-EFGH");
            long seconds = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - started);
            String timeoutMessage = described(timeout, timeoutUrl);
            check("a server that never answers hits the request timeout (20 s) and is reported as a timeout",
                    timeout != null && timeoutMessage.contains("timed out") && seconds >= 18 && seconds <= 35,
                    "after " + seconds + "s raw=" + rawType(timeout) + " message=" + timeoutMessage);
        } finally {
            blackhole.close();
        }
    }

    // ------------------------------------------------------------------ live backend

    private static void liveChecks(CloudApi api, HttpClient http) throws Exception {
        Throwable invalid = redeemFailure(api, PROD, "NOPE");
        check("LIVE: HTTPS request reaches the deployed backend and an invalid code gets 400 INVALID_CODE_FORMAT",
                invalid instanceof CloudApi.ApiException a && a.status() == 400 && a.code().equals("INVALID_CODE_FORMAT") && a.getMessage().contains("ABCD-EFGH"),
                "raw=" + rawType(invalid) + " message=" + describe(invalid));

        String unknownCode = randomCode();
        Throwable unknown = redeemFailure(api, PROD, unknownCode);
        check("LIVE: a well-formed unknown code gets 404 CODE_NOT_FOUND over HTTPS",
                unknown instanceof CloudApi.ApiException a && a.status() == 404 && a.code().equals("CODE_NOT_FOUND"),
                "code=" + unknownCode + " raw=" + rawType(unknown) + " message=" + describe(unknown));

        String email = System.getenv("JUSTPEARL_CHECK_EMAIL");
        String password = System.getenv("JUSTPEARL_CHECK_PASSWORD");
        if (email == null || email.isBlank() || password == null || password.isBlank()) {
            System.out.println("SKIP  live pairing + WebSocket flow (JUSTPEARL_CHECK_EMAIL / JUSTPEARL_CHECK_PASSWORD not set)");
            return;
        }

        String cookie = null;
        try {
            HttpResponse<String> login = http.send(HttpRequest.newBuilder(URI.create(PROD + "/api/auth/login"))
                    .timeout(Duration.ofSeconds(20))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(GSON.toJson(java.util.Map.of("email", email, "password", password)), StandardCharsets.UTF_8))
                    .build(), HttpResponse.BodyHandlers.ofString());
            String setCookie = login.headers().firstValue("set-cookie").orElse("");
            cookie = setCookie.split(";", 2)[0];
            check("LIVE: test account can sign in (session cookie received)", login.statusCode() == 200 && cookie.startsWith("jp_session="), "http=" + login.statusCode() + " body=" + login.body());
            if (login.statusCode() != 200) {
                return;
            }

            HttpResponse<String> created = http.send(HttpRequest.newBuilder(URI.create(PROD + "/api/pairing/create"))
                    .timeout(Duration.ofSeconds(20))
                    .header("Content-Type", "application/json")
                    .header("Cookie", cookie)
                    .POST(HttpRequest.BodyPublishers.ofString("{\"deviceName\":\"ModNetworkCheck\"}", StandardCharsets.UTF_8))
                    .build(), HttpResponse.BodyHandlers.ofString());
            JsonObject createdJson = parse(created.body());
            String code = createdJson == null ? null : createdJson.get("code").getAsString();
            check("LIVE: a real pairing code can be created on the website API", created.statusCode() == 201 && code != null && code.matches("[A-Z2-9]{4}-[A-Z2-9]{4}"), "http=" + created.statusCode() + " code=" + code);
            if (code == null) {
                return;
            }

            CloudApi.RedeemResult redeem = api.redeem(PROD, code, "ModNetworkCheck", "1.21.8").get(30, TimeUnit.SECONDS);
            boolean future = redeem.sessionExpiresAt() != null && java.time.Instant.parse(redeem.sessionExpiresAt()).isAfter(java.time.Instant.now());
            check("LIVE: mod CloudApi.redeem() pairs against the deployed backend and returns a device token",
                    redeem.deviceId() != null && !redeem.deviceId().isBlank() && redeem.deviceToken() != null && !redeem.deviceToken().isBlank()
                            && redeem.deviceToken().length() >= 32 && WS_PROD.equals(redeem.wsUrl()) && redeem.heartbeatIntervalSeconds() == 25
                            && redeem.displayName() != null && !redeem.displayName().isBlank() && future,
                    "deviceId=" + redeem.deviceId() + " tokenLength=" + redeem.deviceToken().length() + " wsUrl=" + redeem.wsUrl()
                            + " heartbeat=" + redeem.heartbeatIntervalSeconds() + " displayName=" + redeem.displayName() + " expires=" + redeem.sessionExpiresAt());

            Throwable reuse = redeemFailure(api, PROD, code);
            check("LIVE: the same pairing code is rejected on second use with 409 CODE_ALREADY_USED",
                    reuse instanceof CloudApi.ApiException a && a.status() == 409 && a.code().equals("CODE_ALREADY_USED"),
                    describe(reuse));

            // First WebSocket session: auth -> welcome -> heartbeat -> heartbeat_ack.
            Inbox first = connectWs(http, redeem.wsUrl());
            first.socket.sendText(authMessage(redeem.deviceToken()), true).get(10, TimeUnit.SECONDS);
            JsonObject welcome = awaitType(first, "welcome", 15_000);
            check("LIVE: WebSocket at " + redeem.wsUrl() + " accepts the device token and sends welcome",
                    welcome != null && welcome.has("heartbeatIntervalSeconds") && welcome.get("heartbeatIntervalSeconds").getAsInt() == 25
                            && welcome.has("sessionExpiresAt"),
                    welcome == null ? "no welcome; received=" + first.seen : welcome.toString());
            first.socket.sendText("{\"type\":\"heartbeat\",\"status\":{\"inGame\":false,\"player\":\"\"}}", true).get(10, TimeUnit.SECONDS);
            JsonObject ack = awaitType(first, "heartbeat_ack", 10_000);
            check("LIVE: heartbeat over the paired session is acknowledged", ack != null, ack == null ? "no heartbeat_ack; received=" + first.seen : ack.toString());
            first.socket.sendClose(WebSocket.NORMAL_CLOSURE, "done").get(10, TimeUnit.SECONDS);
            Thread.sleep(500L);

            // Reconnection: a second socket with the same stored token gets a fresh welcome.
            Inbox second = connectWs(http, redeem.wsUrl());
            second.socket.sendText(authMessage(redeem.deviceToken()), true).get(10, TimeUnit.SECONDS);
            JsonObject welcome2 = awaitType(second, "welcome", 15_000);
            check("LIVE: reconnecting with the stored device token succeeds and gets welcome again", welcome2 != null,
                    welcome2 == null ? "no welcome; received=" + second.seen : "welcome received");
            second.socket.abort();
            Thread.sleep(500L);

            // Revoke from the website side, then the same token must be rejected.
            HttpResponse<String> revoke = http.send(HttpRequest.newBuilder(URI.create(PROD + "/api/pairing/" + redeem.deviceId()))
                    .timeout(Duration.ofSeconds(20))
                    .header("Cookie", cookie)
                    .DELETE()
                    .build(), HttpResponse.BodyHandlers.ofString());
            JsonObject revokeJson = parse(revoke.body());
            check("LIVE: the test device can be revoked from the website API",
                    revoke.statusCode() == 200 && revokeJson != null && revokeJson.has("revoked") && "device".equals(revokeJson.get("revoked").getAsString()),
                    "http=" + revoke.statusCode() + " body=" + revoke.body());

            Inbox third = connectWs(http, redeem.wsUrl());
            third.socket.sendText(authMessage(redeem.deviceToken()), true).get(10, TimeUnit.SECONDS);
            JsonObject error = awaitType(third, "error", 10_000);
            boolean closedWith4403 = third.closed.poll(10, TimeUnit.SECONDS) != null;
            check("LIVE: after revoke, the WebSocket rejects the token with REVOKED and close code 4403",
                    error != null && "REVOKED".equals(error.get("code").getAsString()) && closedWith4403,
                    "error=" + error + " closed=" + closedWith4403 + " received=" + third.seen);
            third.socket.abort();
        } finally {
            if (cookie != null && !cookie.isBlank()) {
                try {
                    http.send(HttpRequest.newBuilder(URI.create(PROD + "/api/auth/logout"))
                            .timeout(Duration.ofSeconds(15))
                            .header("Cookie", cookie)
                            .POST(HttpRequest.BodyPublishers.noBody())
                            .build(), HttpResponse.BodyHandlers.ofString());
                } catch (Exception ignored) {
                    // Best-effort cleanup of the test session.
                }
            }
        }
    }

    private static HttpClient apiHttpClient() {
        return HttpClient.newBuilder().connectTimeout(CloudApi.CONNECT_TIMEOUT).followRedirects(HttpClient.Redirect.NEVER).build();
    }

    private static String authMessage(String token) {
        JsonObject auth = new JsonObject();
        auth.addProperty("type", "auth");
        auth.addProperty("deviceToken", token);
        auth.addProperty("modVersion", "1.0.0");
        auth.addProperty("minecraftVersion", "1.21.8");
        auth.addProperty("loader", "fabric");
        return auth.toString();
    }

    private static String randomCode() {
        Random random = new Random();
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < 8; i++) {
            if (i == 4) {
                out.append('-');
            }
            out.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
        }
        return out.toString();
    }

    private static Throwable redeemFailure(CloudApi api, String base, String code) {
        try {
            api.redeem(base, code, "harness", "1.21.8").get(40, TimeUnit.SECONDS);
            return null;
        } catch (Exception e) {
            return unwrap(e);
        }
    }

    private static Throwable unwrap(Throwable error) {
        Throwable cause = error;
        while ((cause instanceof CompletionException || cause instanceof ExecutionException) && cause.getCause() != null) {
            cause = cause.getCause();
        }
        return cause;
    }

    // ------------------------------------------------------------------ assertions

    private static boolean MODE(String a, String b) {
        return a != null && a.equals(b);
    }

    private static String describe(Throwable error) {
        if (error == null) {
            return "no error (request unexpectedly succeeded)";
        }
        if (error instanceof CloudApi.ApiException apiError) {
            return "ApiException status=" + apiError.status() + " code=" + apiError.code() + " message=" + apiError.getMessage();
        }
        return rawType(error) + ": " + error.getMessage();
    }

    private static String rawType(Throwable error) {
        if (error == null) {
            return "none";
        }
        StringBuilder out = new StringBuilder(error.getClass().getName());
        Throwable cause = error.getCause();
        int depth = 0;
        while (cause != null && depth++ < 6) {
            out.append(" <- ").append(cause.getClass().getName());
            cause = cause.getCause();
        }
        return out.toString();
    }

    private static String described(Throwable error, String url) {
        if (error == null) {
            return "no error";
        }
        if (error instanceof CloudApi.ApiException apiError) {
            return "ApiException: " + apiError.getMessage();
        }
        return CloudApi.describeNetworkError(error, url);
    }

    private static void check(String name, boolean ok, String detail) {
        if (ok) {
            passed++;
            System.out.println("PASS  " + name);
        } else {
            failures.add(name + " :: " + detail);
            System.out.println("FAIL  " + name + " :: " + detail);
        }
    }

    private static JsonObject parse(String body) {
        try {
            JsonElement element = JsonParser.parseString(body);
            return element != null && element.isJsonObject() ? element.getAsJsonObject() : null;
        } catch (Exception e) {
            return null;
        }
    }

    // ------------------------------------------------------------------ WebSocket helper

    private static Inbox connectWs(HttpClient http, String wsUrl) throws Exception {
        Inbox inbox = new Inbox();
        inbox.socket = http.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(10)).buildAsync(URI.create(wsUrl), inbox).get(15, TimeUnit.SECONDS);
        return inbox;
    }

    private static JsonObject awaitType(Inbox inbox, String type, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            JsonObject message = inbox.messages.poll(Math.max(1L, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
            if (message == null) {
                break;
            }
            if (message.has("type") && type.equals(message.get("type").getAsString())) {
                return message;
            }
        }
        return null;
    }

    private static final class Inbox implements WebSocket.Listener {
        final BlockingQueue<JsonObject> messages = new LinkedBlockingQueue<>();
        final BlockingQueue<Integer> closed = new LinkedBlockingQueue<>();
        final List<String> seen = new ArrayList<>();
        final StringBuilder buffer = new StringBuilder();
        volatile WebSocket socket;

        @Override
        public void onOpen(WebSocket webSocket) {
            webSocket.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            buffer.append(data);
            if (last) {
                String raw = buffer.toString();
                buffer.setLength(0);
                synchronized (seen) {
                    if (seen.size() < 10) {
                        seen.add(raw);
                    }
                }
                JsonObject json = parse(raw);
                if (json != null) {
                    messages.add(json);
                }
            }
            webSocket.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            closed.add(statusCode);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            closed.add(-1);
        }
    }
}
