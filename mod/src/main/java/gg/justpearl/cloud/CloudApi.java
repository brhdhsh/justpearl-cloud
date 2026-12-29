package gg.justpearl.cloud;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import javax.net.ssl.SSLException;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.PortUnreachableException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.channels.ClosedChannelException;
import java.nio.channels.UnresolvedAddressException;
import java.nio.charset.StandardCharsets;
import java.security.cert.CertificateException;
import java.time.Duration;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeoutException;

/** HTTP calls to the JustPearl Cloud backend. Only the pairing redeem call is needed by the mod. */
public final class CloudApi {
    /** Time allowed to open the TCP/TLS connection to the backend. */
    public static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(10);
    /** Time allowed for a whole pairing request, including the server's answer. */
    public static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(20);

    private static final Gson GSON = new Gson();

    private final HttpClient http;
    private final String modVersion;

    public CloudApi(HttpClient http, String modVersion) {
        this.http = http;
        this.modVersion = modVersion;
    }

    public record RedeemResult(String deviceId, String deviceToken, String sessionExpiresAt, String wsUrl,
                               int heartbeatIntervalSeconds, String displayName) {
    }

    /** Error returned by the backend in the shape {@code {"error":{"code":"...","message":"..."}}}. */
    public static final class ApiException extends RuntimeException {
        private final int status;
        private final String code;

        public ApiException(int status, String code, String message) {
            super(message);
            this.status = status;
            this.code = code;
        }

        public int status() {
            return status;
        }

        public String code() {
            return code;
        }
    }

    public CompletableFuture<RedeemResult> redeem(String baseUrl, String code, String deviceName,
                                                  String minecraftVersion) {
        String base = ModConfig.normalizeBaseUrl(baseUrl);
        URI uri;
        try {
            uri = URI.create(base + "/api/pairing/redeem");
        } catch (IllegalArgumentException e) {
            return CompletableFuture.failedFuture(badServerUrl(base));
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!(scheme.equals("https") || scheme.equals("http")) || uri.getHost() == null || uri.getHost().isBlank()) {
            return CompletableFuture.failedFuture(badServerUrl(base));
        }

        JsonObject body = new JsonObject();
        body.addProperty("code", code);
        body.addProperty("deviceName", deviceName);
        body.addProperty("modVersion", modVersion);
        body.addProperty("minecraftVersion", minecraftVersion);
        body.addProperty("loader", "fabric");

        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(uri)
                    .timeout(REQUEST_TIMEOUT)
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .header("User-Agent", "JustPearlCloudController/" + modVersion)
                    .POST(HttpRequest.BodyPublishers.ofString(GSON.toJson(body), StandardCharsets.UTF_8))
                    .build();
        } catch (IllegalArgumentException e) {
            return CompletableFuture.failedFuture(badServerUrl(base));
        }

        return http.sendAsync(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .thenApply(response -> parseRedeem(response.statusCode(), response.body()));
    }

    private static ApiException badServerUrl(String base) {
        return new ApiException(0, "BAD_SERVER_URL",
                "The JustPearl Cloud server URL is not valid: " + base + ". Use " + ModConfig.PRODUCTION_SERVER_URL);
    }

    private static RedeemResult parseRedeem(int status, String responseBody) {
        JsonObject json = parseObject(responseBody);

        if (status == 201) {
            if (json == null) {
                throw new ApiException(status, "BAD_RESPONSE",
                        "The server sent an unexpected reply (HTTP 201) that is not a pairing result. Check that the Server URL points to JustPearl Cloud. Pairing was not saved.");
            }
            String deviceId = string(json, "deviceId");
            String deviceToken = string(json, "deviceToken");
            if (deviceId == null || deviceId.isBlank() || deviceToken == null || deviceToken.isBlank()) {
                throw new ApiException(status, "BAD_RESPONSE",
                        "The server returned an incomplete pairing response. Pairing was not saved.");
            }
            int heartbeat = 25;
            if (json.has("heartbeatIntervalSeconds") && json.get("heartbeatIntervalSeconds").isJsonPrimitive()) {
                try {
                    heartbeat = json.get("heartbeatIntervalSeconds").getAsInt();
                } catch (Exception ignored) {
                    heartbeat = 25;
                }
            }
            String displayName = null;
            if (json.has("account") && json.get("account").isJsonObject()) {
                displayName = string(json.getAsJsonObject("account"), "displayName");
            }
            return new RedeemResult(deviceId, deviceToken, string(json, "sessionExpiresAt"),
                    string(json, "wsUrl"), heartbeat, displayName);
        }

        JsonObject error = json != null && json.has("error") && json.get("error").isJsonObject()
                ? json.getAsJsonObject("error") : null;
        String serverCode = string(error, "code");
        String serverMessage = string(error, "message");

        if (status >= 500) {
            String message = "The JustPearl Cloud server had an error (HTTP " + status + "). Try again in a moment.";
            if (serverMessage != null && !serverMessage.isBlank()) {
                message += " Server message: " + serverMessage;
            }
            throw new ApiException(status, serverCode != null && !serverCode.isBlank() ? serverCode : "SERVER_ERROR", message);
        }
        if (error == null) {
            throw new ApiException(status, "HTTP_" + status,
                    "The server did not return a JustPearl Cloud response (HTTP " + status + "). Check the Server URL; "
                            + ModConfig.PRODUCTION_SERVER_URL + " is the public server.");
        }
        String code = serverCode != null && !serverCode.isBlank() ? serverCode : "HTTP_" + status;
        String message = serverMessage != null && !serverMessage.isBlank()
                ? serverMessage
                : "The server rejected the pairing request (HTTP " + status + ").";
        throw new ApiException(status, code, message);
    }

    /**
     * Turn a failed HTTP request into a message for chat. The message names the kind of failure (DNS, TLS,
     * timeout, refused connection, HTTP error) and includes the URL that was used, so a wrong Server URL
     * is easy to spot. Certificate validation is never bypassed.
     */
    public static String describeNetworkError(Throwable error, String serverUrl) {
        Throwable cause = unwind(error);
        String url = serverUrl == null || serverUrl.isBlank() ? ModConfig.PRODUCTION_SERVER_URL : serverUrl;
        if (cause instanceof ApiException apiError) {
            String message = apiError.getMessage();
            return message == null || message.isBlank() ? "the request failed (" + apiError.code() + ")" : message;
        }
        String host = hostOf(url);
        if (hasCause(cause, UnknownHostException.class) || hasCause(cause, UnresolvedAddressException.class)) {
            return "DNS lookup failed: cannot find the host " + host + ". Check your internet connection and the Server URL (" + url + ").";
        }
        if (hasCause(cause, HttpTimeoutException.class) || hasCause(cause, SocketTimeoutException.class) || hasCause(cause, TimeoutException.class)) {
            return "timed out while connecting to " + url + ". The server did not answer in time. Check your internet connection and try again.";
        }
        if (hasCause(cause, SSLException.class) || hasCause(cause, CertificateException.class)) {
            return "the secure HTTPS/TLS connection to " + url + " failed (" + detail(cause) + "). Java could not verify the server certificate. Check the date and time on this computer, your proxy or VPN, and your Java trust store.";
        }
        if (hasCause(cause, ConnectException.class)) {
            String text = detail(cause);
            if (text.toLowerCase(Locale.ROOT).contains("refused")) {
                return "the connection to " + url + " was refused. Nothing is listening at that address. The public server is " + ModConfig.PRODUCTION_SERVER_URL + "; check the Server URL with /justpearl status.";
            }
            if (hasCause(cause, ClosedChannelException.class)) {
                // Java's HttpClient hides the operating system reason (for example "Connection refused") behind a
                // ConnectException caused by ClosedChannelException, so report both likely causes and the URL.
                return "could not connect to " + url + ": the connection was refused or the host is not reachable. The public server is " + ModConfig.PRODUCTION_SERVER_URL + "; check the Server URL with /justpearl status, your internet connection, firewall or VPN.";
            }
            return "could not connect to " + url + " (" + text + "). Check your internet connection, firewall or VPN and the Server URL.";
        }
        if (hasCause(cause, NoRouteToHostException.class) || hasCause(cause, PortUnreachableException.class)) {
            return "no network route to " + url + ". Check your internet connection.";
        }
        return "cannot reach the server " + url + " (" + detail(cause) + "). Check your internet connection and the Server URL.";
    }

    private static Throwable unwind(Throwable error) {
        Throwable cause = error;
        int depth = 0;
        while ((cause instanceof CompletionException || cause instanceof ExecutionException) && cause.getCause() != null && depth++ < 16) {
            cause = cause.getCause();
        }
        return cause == null ? new IllegalStateException("unknown error") : cause;
    }

    private static boolean hasCause(Throwable error, Class<? extends Throwable> type) {
        Throwable current = error;
        int depth = 0;
        while (current != null && depth++ < 16) {
            if (type.isInstance(current)) {
                return true;
            }
            current = current.getCause();
        }
        return false;
    }

    /** Short human-readable detail: the deepest useful exception message, or the exception class name. */
    private static String detail(Throwable error) {
        String message = null;
        Throwable current = error;
        int depth = 0;
        while (current != null && depth++ < 16) {
            String m = current.getMessage();
            if (m != null && !m.isBlank()) {
                message = m.trim();
            }
            current = current.getCause();
        }
        if (message == null) {
            Throwable root = error;
            int hops = 0;
            while (root.getCause() != null && hops++ < 16) {
                root = root.getCause();
            }
            return root.getClass().getSimpleName();
        }
        return message;
    }

    private static String hostOf(String url) {
        try {
            String host = URI.create(url).getHost();
            if (host != null && !host.isBlank()) {
                return host;
            }
        } catch (RuntimeException ignored) {
            // Fall through to the raw URL.
        }
        return url;
    }

    private static JsonObject parseObject(String responseBody) {
        try {
            JsonElement element = JsonParser.parseString(responseBody == null ? "" : responseBody);
            if (element != null && element.isJsonObject()) {
                return element.getAsJsonObject();
            }
        } catch (Exception ignored) {
            // Non-JSON response (for example a proxy error page). The caller uses the generic message.
        }
        return null;
    }

    private static String string(JsonObject object, String key) {
        if (object == null || !object.has(key) || !object.get(key).isJsonPrimitive()) {
            return null;
        }
        try {
            return object.get(key).getAsString();
        } catch (Exception e) {
            return null;
        }
    }
}
