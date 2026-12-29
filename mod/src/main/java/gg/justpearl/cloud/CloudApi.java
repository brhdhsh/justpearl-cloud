package gg.justpearl.cloud;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;

/** HTTP calls to the JustPearl Cloud backend. Only the pairing redeem call is needed by the mod. */
public final class CloudApi {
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
        JsonObject body = new JsonObject();
        body.addProperty("code", code);
        body.addProperty("deviceName", deviceName);
        body.addProperty("modVersion", modVersion);
        body.addProperty("minecraftVersion", minecraftVersion);
        body.addProperty("loader", "fabric");

        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(URI.create(baseUrl + "/api/pairing/redeem"))
                    .timeout(Duration.ofSeconds(20))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .header("User-Agent", "JustPearlCloudController/" + modVersion)
                    .POST(HttpRequest.BodyPublishers.ofString(GSON.toJson(body), StandardCharsets.UTF_8))
                    .build();
        } catch (IllegalArgumentException e) {
            return CompletableFuture.failedFuture(new ApiException(0, "BAD_SERVER_URL",
                    "The JustPearl Cloud server URL is not valid: " + baseUrl));
        }

        return http.sendAsync(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .thenApply(response -> parseRedeem(response.statusCode(), response.body()));
    }

    private static RedeemResult parseRedeem(int status, String responseBody) {
        JsonObject json = null;
        try {
            JsonElement element = JsonParser.parseString(responseBody == null ? "" : responseBody);
            if (element != null && element.isJsonObject()) {
                json = element.getAsJsonObject();
            }
        } catch (Exception ignored) {
            // Non-JSON response (for example a proxy error page). Use the generic message below.
        }

        if (status == 201 && json != null) {
            String deviceId = string(json, "deviceId");
            String deviceToken = string(json, "deviceToken");
            if (deviceId != null && !deviceId.isBlank() && deviceToken != null && !deviceToken.isBlank()) {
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
            throw new ApiException(status, "BAD_RESPONSE",
                    "The server returned an incomplete pairing response. Pairing was not saved.");
        }

        String code = "HTTP_" + status;
        String message = "The server rejected the pairing request (HTTP " + status + ").";
        if (json != null && json.has("error") && json.get("error").isJsonObject()) {
            JsonObject error = json.getAsJsonObject("error");
            String c = string(error, "code");
            String m = string(error, "message");
            if (c != null && !c.isBlank()) {
                code = c;
            }
            if (m != null && !m.isBlank()) {
                message = m;
            }
        }
        throw new ApiException(status, code, message);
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
