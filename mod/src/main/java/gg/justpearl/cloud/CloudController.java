package gg.justpearl.cloud;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.ChatFormatting;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.MutableComponent;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * Connection state machine for JustPearl Cloud Controller.
 *
 * <p>The controller pairs with a one-time code, keeps one WebSocket control session per device and
 * reconnects with exponential backoff. It reports status only. It does not touch gameplay, send
 * player input or automate any action.</p>
 */
public final class CloudController {
    public enum State {
        NOT_PAIRED, CONNECTING, CONNECTED, RECONNECTING, ERROR
    }

    private static final long AUTH_TIMEOUT_MS = 15_000L;
    private static final long MIN_HEARTBEAT_MS = 5_000L;
    private static final long MAX_HEARTBEAT_MS = 120_000L;
    private static final long BASE_BACKOFF_MS = 2_000L;
    private static final long MAX_BACKOFF_MS = 60_000L;
    private static final int MAX_FRAME_CHARS = 65_536;

    private final ModConfig config;
    private final CloudApi api;
    private final HttpClient http;
    private final ScheduledExecutorService scheduler;
    private final String modVersion;
    private final String minecraftVersion;

    private final Object lock = new Object();
    private final Object sendLock = new Object();

    private volatile WebSocket socket;
    private CompletableFuture<?> lastSend = CompletableFuture.completedFuture(null);

    /** Incremented on every attempt, failure, disconnect or reconnect. Stale callbacks are ignored. */
    private long generation;
    private int reconnectAttempt;
    private ScheduledFuture<?> reconnectFuture;
    private ScheduledFuture<?> heartbeatFuture;
    private ScheduledFuture<?> authTimeoutFuture;

    private volatile State state = State.NOT_PAIRED;
    private volatile String lastError;
    private volatile long lastHeartbeatAt;
    private volatile long connectedAt;
    private volatile String sessionExpiresAt;
    private volatile long heartbeatIntervalMs = 25_000L;
    private volatile boolean inGame;
    private volatile String playerName = "";

    public CloudController(ModConfig config) {
        this.config = config;
        this.modVersion = FabricLoader.getInstance().getModContainer(JustPearlCloudClient.MOD_ID)
                .map(container -> container.getMetadata().getVersion().getFriendlyString()).orElse("1.0.0");
        this.minecraftVersion = FabricLoader.getInstance().getModContainer("minecraft")
                .map(container -> container.getMetadata().getVersion().getFriendlyString()).orElse("1.21.8");
        this.http = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .followRedirects(HttpClient.Redirect.NEVER)
                .build();
        this.api = new CloudApi(http, modVersion);
        this.scheduler = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "JustPearlCloud-Net");
            thread.setDaemon(true);
            return thread;
        });
    }

    // ------------------------------------------------------------------ lifecycle

    public void start() {
        synchronized (lock) {
            if (hasTokenLocked()) {
                reconnectAttempt = 0;
                long gen = ++generation;
                setState(State.CONNECTING, null);
                scheduleConnectLocked(gen, 0L);
            } else {
                setState(State.NOT_PAIRED, null);
            }
        }
        String loadError = config.loadError();
        if (loadError != null) {
            feedback(prefix().append(Component.literal(loadError).withStyle(ChatFormatting.YELLOW)));
        }
    }

    public void updatePresence(boolean inGame, String playerName) {
        this.inGame = inGame;
        this.playerName = playerName == null ? "" : playerName;
    }

    public void shutdown() {
        synchronized (lock) {
            ++generation;
            cancelTimersLocked();
            closeSocketLocked();
        }
        scheduler.shutdownNow();
    }

    // ------------------------------------------------------------------ user actions

    /** Redeem a pairing code and connect. Called on the client thread. */
    public void pairAsync(String rawCode) {
        String code = normalizeCode(rawCode);
        if (code == null) {
            feedback(prefix().append(Component.literal("Invalid code. Codes look like ABCD-EFGH. Create one on the JustPearl Cloud website under Pairing.").withStyle(ChatFormatting.YELLOW)));
            return;
        }
        String deviceName = resolveDeviceName();
        String baseUrl = config.baseUrl();
        feedback(prefix().append(Component.literal("Redeeming pairing code...").withStyle(ChatFormatting.GRAY)));

        api.redeem(baseUrl, code, deviceName, minecraftVersion).whenComplete((result, error) -> {
            if (error != null) {
                String message = describeApiError(error);
                feedback(prefix().append(Component.literal("Pairing failed: " + message).withStyle(ChatFormatting.RED)));
                return;
            }
            synchronized (lock) {
                config.deviceToken = result.deviceToken();
                config.deviceId = result.deviceId();
                config.deviceName = deviceName;
                config.wsUrl = result.wsUrl();
                config.sessionExpiresAt = result.sessionExpiresAt();
                try {
                    config.save();
                } catch (IOException e) {
                    config.clearDevice();
                    feedback(prefix().append(Component.literal("Pairing succeeded but the device token could not be saved to config/justpearl-cloud.json.").withStyle(ChatFormatting.RED)));
                    return;
                }
                reconnectAttempt = 0;
                long gen = ++generation;
                cancelTimersLocked();
                closeSocketLocked();
                lastError = null;
                setState(State.CONNECTING, null);
                scheduleConnectLocked(gen, 0L);
            }
            feedback(prefix().append(Component.literal("Paired as \"" + deviceName + "\". Connecting...").withStyle(ChatFormatting.GREEN)));
        });
    }

    /** Manual reconnect with the stored token. */
    public void reconnectNow(boolean announce) {
        boolean notPaired = false;
        synchronized (lock) {
            if (!hasTokenLocked()) {
                ++generation;
                cancelTimersLocked();
                closeSocketLocked();
                setState(State.NOT_PAIRED, null);
                notPaired = true;
            } else {
                reconnectAttempt = 0;
                lastError = null;
                long gen = ++generation;
                cancelTimersLocked();
                closeSocketLocked();
                setState(State.CONNECTING, null);
                scheduleConnectLocked(gen, 0L);
            }
        }
        if (notPaired) {
            feedback(prefix().append(Component.literal("This device is not paired. Create a pairing code on the website and run /justpearl pair <code>.").withStyle(ChatFormatting.YELLOW)));
        } else if (announce) {
            feedback(prefix().append(Component.literal("Connecting to JustPearl Cloud...").withStyle(ChatFormatting.AQUA)));
        }
    }

    /** Local disconnect: tells the server, closes the socket and removes the stored device token. */
    public void disconnect() {
        WebSocket oldSocket;
        synchronized (lock) {
            ++generation;
            cancelTimersLocked();
            oldSocket = socket;
            socket = null;
            reconnectAttempt = 0;
            lastError = null;
            lastHeartbeatAt = 0L;
            connectedAt = 0L;
            sessionExpiresAt = null;
            setState(State.NOT_PAIRED, null);
            config.clearDevice();
            try {
                config.save();
            } catch (IOException ignored) {
                // In-memory state is already cleared. The old token remains on disk only if the file is read-only.
            }
        }
        if (oldSocket != null) {
            JsonObject bye = new JsonObject();
            bye.addProperty("type", "disconnect");
            bye.addProperty("reason", "user_disconnect");
            final String text = bye.toString();
            synchronized (sendLock) {
                lastSend = lastSend.handle((r, t) -> null).thenCompose(v -> oldSocket.sendText(text, true));
            }
            scheduler.schedule(() -> abortQuietly(oldSocket), 500L, TimeUnit.MILLISECONDS);
        }
        feedback(prefix().append(Component.literal("Disconnected. The device token was removed from this computer.").withStyle(ChatFormatting.GREEN)));
    }

    // ------------------------------------------------------------------ status

    public State state() {
        return state;
    }

    public String stateLabel() {
        return switch (state) {
            case NOT_PAIRED -> "NOT_PAIRED";
            case CONNECTING -> "CONNECTING";
            case CONNECTED -> "CONNECTED";
            case RECONNECTING -> "RECONNECTING";
            case ERROR -> "ERROR";
        };
    }

    public List<Component> statusText() {
        List<Component> lines = new ArrayList<>();
        State current = state;
        ChatFormatting color = switch (current) {
            case CONNECTED -> ChatFormatting.GREEN;
            case CONNECTING, RECONNECTING -> ChatFormatting.YELLOW;
            case ERROR -> ChatFormatting.RED;
            case NOT_PAIRED -> ChatFormatting.GRAY;
        };
        lines.add(prefix().append(Component.literal("Status: " + stateLabel()).withStyle(color)));
        String deviceName = config.deviceName != null && !config.deviceName.isBlank() ? config.deviceName : "(not named)";
        String deviceId = config.deviceId != null && !config.deviceId.isBlank() ? config.deviceId : "(none)";
        lines.add(line("Device", deviceName + " [" + deviceId + "]"));
        lines.add(line("Server", config.baseUrl()));
        long now = System.currentTimeMillis();
        if (current == State.CONNECTED && connectedAt > 0L) {
            lines.add(line("Connected for", formatDuration(now - connectedAt)));
        }
        lines.add(line("Session expires", sessionExpiresAt != null && !sessionExpiresAt.isBlank() ? sessionExpiresAt : "unknown"));
        String heartbeat = lastHeartbeatAt > 0L ? formatDuration(Math.max(0L, now - lastHeartbeatAt)) + " ago" : "never";
        lines.add(line("Last heartbeat", heartbeat));
        lines.add(line("Last error", lastError != null && !lastError.isBlank() ? lastError : "none"));
        lines.add(line("Controller", "v" + modVersion + " (Minecraft " + minecraftVersion + ")"));
        return lines;
    }

    private static Component line(String key, String value) {
        return Component.literal("  " + key + ": ").withStyle(ChatFormatting.GRAY)
                .append(Component.literal(value).withStyle(ChatFormatting.WHITE));
    }

    // ------------------------------------------------------------------ connection

    private void scheduleConnectLocked(long gen, long delayMs) {
        cancel(reconnectFuture);
        reconnectFuture = scheduler.schedule(() -> connect(gen), delayMs, TimeUnit.MILLISECONDS);
    }

    private void connect(long gen) {
        String token;
        synchronized (lock) {
            if (gen != generation) {
                return;
            }
            token = config.deviceToken;
        }
        if (token == null || token.isBlank()) {
            synchronized (lock) {
                if (gen == generation) {
                    ++generation;
                    cancelTimersLocked();
                    setState(State.NOT_PAIRED, null);
                }
            }
            return;
        }

        URI uri;
        try {
            uri = URI.create(config.resolveWsUrl());
        } catch (RuntimeException e) {
            fail(gen, "The server URL is not valid: " + config.baseUrl(), false);
            return;
        }

        final String authToken = token;
        http.newWebSocketBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .buildAsync(uri, new Listener(gen))
                .whenComplete((ws, error) -> {
                    if (error != null) {
                        fail(gen, "Cannot reach the server (" + rootMessage(error) + ").", false);
                        return;
                    }
                    synchronized (lock) {
                        if (gen != generation) {
                            abortQuietly(ws);
                            return;
                        }
                        socket = ws;
                        cancel(authTimeoutFuture);
                        authTimeoutFuture = scheduler.schedule(() -> {
                            boolean timedOut;
                            synchronized (lock) {
                                timedOut = gen == generation && state != State.CONNECTED;
                            }
                            if (timedOut) {
                                fail(gen, "Timed out waiting for the server welcome message.", false);
                            }
                        }, AUTH_TIMEOUT_MS, TimeUnit.MILLISECONDS);
                    }
                    JsonObject auth = new JsonObject();
                    auth.addProperty("type", "auth");
                    auth.addProperty("deviceToken", authToken);
                    auth.addProperty("modVersion", modVersion);
                    auth.addProperty("minecraftVersion", minecraftVersion);
                    auth.addProperty("loader", "fabric");
                    sendText(gen, auth.toString());
                });
    }

    private void handleMessage(long gen, String raw) {
        JsonObject message;
        try {
            JsonElement element = JsonParser.parseString(raw);
            if (element == null || !element.isJsonObject()) {
                return;
            }
            message = element.getAsJsonObject();
        } catch (Exception e) {
            return;
        }
        String type = string(message, "type");
        if (type == null) {
            return;
        }
        switch (type) {
            case "welcome" -> {
                long interval = 25L;
                if (message.has("heartbeatIntervalSeconds") && message.get("heartbeatIntervalSeconds").isJsonPrimitive()) {
                    try {
                        interval = message.get("heartbeatIntervalSeconds").getAsLong();
                    } catch (Exception ignored) {
                        interval = 25L;
                    }
                }
                synchronized (lock) {
                    if (gen != generation) {
                        return;
                    }
                    cancel(authTimeoutFuture);
                    reconnectAttempt = 0;
                    heartbeatIntervalMs = Math.max(MIN_HEARTBEAT_MS, Math.min(MAX_HEARTBEAT_MS, interval * 1000L));
                    lastHeartbeatAt = System.currentTimeMillis();
                    connectedAt = lastHeartbeatAt;
                    String expiry = string(message, "sessionExpiresAt");
                    if (expiry != null && !expiry.isBlank()) {
                        sessionExpiresAt = expiry;
                    }
                    setState(State.CONNECTED, null);
                    scheduleHeartbeatLocked(gen);
                }
                String name = config.deviceName != null && !config.deviceName.isBlank() ? config.deviceName : "this device";
                feedback(prefix().append(Component.literal("Connected. " + name + " is now online.").withStyle(ChatFormatting.GREEN)));
            }
            case "heartbeat_ack" -> {
                lastHeartbeatAt = System.currentTimeMillis();
                String expiry = string(message, "sessionExpiresAt");
                if (expiry != null && !expiry.isBlank()) {
                    sessionExpiresAt = expiry;
                }
            }
            case "error" -> {
                String code = string(message, "code");
                String text = string(message, "message");
                boolean terminal = "UNAUTHORIZED".equals(code) || "REVOKED".equals(code) || "SESSION_EXPIRED".equals(code);
                String shown = (text != null && !text.isBlank()) ? text : "Server error " + (code == null ? "" : "(" + code + ")");
                fail(gen, shown, terminal);
            }
            case "disconnect" -> {
                String reason = string(message, "reason");
                String r = reason == null ? "" : reason.toLowerCase(Locale.ROOT);
                switch (r) {
                    case "revoked" -> fail(gen, "This device was revoked from the website. Pair it again to reconnect.", true);
                    case "session_expired" -> fail(gen, "This device session expired. Pair this device again.", true);
                    case "replaced" -> fail(gen, "Another session took over this device. Run /justpearl reconnect to take over again.", true);
                    case "heartbeat_timeout" -> fail(gen, "The server closed the connection after a heartbeat timeout.", false);
                    default -> fail(gen, "The server closed the connection (" + (reason == null ? "no reason" : reason) + ").", false);
                }
            }
            default -> {
                // Forward-compatible: unknown message types are ignored.
            }
        }
    }

    private void onSocketClosed(long gen, int statusCode, String reason) {
        if (statusCode == 4401) {
            fail(gen, "Device authorization failed (UNAUTHORIZED). Pair this device again.", true);
        } else if (statusCode == 4403) {
            fail(gen, "This device session was revoked or expired. Pair this device again.", true);
        } else if (statusCode == 4001) {
            fail(gen, "Another session took over this device. Run /justpearl reconnect to take over again.", true);
        } else if (statusCode == 4002) {
            fail(gen, "The server closed the connection after a heartbeat timeout.", false);
        } else if (statusCode == 4000) {
            fail(gen, "The server closed the connection.", false);
        } else {
            String detail = reason == null || reason.isBlank() ? "" : " " + reason.trim();
            fail(gen, "Connection closed (code " + statusCode + ")." + detail, false);
        }
    }

    /**
     * Central failure path. In terminal mode the controller stops reconnecting and stays in ERROR.
     * Otherwise it closes the socket and schedules a reconnect with exponential backoff.
     */
    private void fail(long gen, String message, boolean terminal) {
        String chatMessage = null;
        ChatFormatting chatColor = ChatFormatting.RED;
        synchronized (lock) {
            if (gen != generation) {
                return;
            }
            cancelTimersLocked();
            closeSocketLocked();
            lastError = message;
            if (terminal) {
                ++generation;
                setState(State.ERROR, message);
                chatMessage = "Connection stopped: " + message;
            } else if (!hasTokenLocked()) {
                ++generation;
                setState(State.NOT_PAIRED, null);
            } else {
                boolean wasConnected = state == State.CONNECTED;
                reconnectAttempt++;
                long delay = backoffMs(reconnectAttempt);
                setState(State.RECONNECTING, message);
                long nextGen = ++generation;
                scheduleConnectLocked(nextGen, delay);
                if (wasConnected) {
                    chatMessage = "Connection lost: " + message + " Reconnecting in " + (delay / 1000L) + "s.";
                    chatColor = ChatFormatting.YELLOW;
                } else if (reconnectAttempt == 1) {
                    chatMessage = "Cannot reach JustPearl Cloud: " + message + " Retrying in " + (delay / 1000L) + "s.";
                    chatColor = ChatFormatting.YELLOW;
                }
            }
        }
        if (chatMessage != null) {
            feedback(prefix().append(Component.literal(chatMessage).withStyle(chatColor)));
        }
    }

    private void scheduleHeartbeatLocked(long gen) {
        cancel(heartbeatFuture);
        heartbeatFuture = scheduler.schedule(() -> sendHeartbeat(gen), heartbeatIntervalMs, TimeUnit.MILLISECONDS);
    }

    private void sendHeartbeat(long gen) {
        synchronized (lock) {
            if (gen != generation || state != State.CONNECTED) {
                return;
            }
        }
        JsonObject status = new JsonObject();
        status.addProperty("inGame", inGame);
        status.addProperty("player", playerName);
        JsonObject heartbeat = new JsonObject();
        heartbeat.addProperty("type", "heartbeat");
        heartbeat.add("status", status);
        sendText(gen, heartbeat.toString());
        synchronized (lock) {
            if (gen == generation && state == State.CONNECTED) {
                scheduleHeartbeatLocked(gen);
            }
        }
    }

    private void sendText(long gen, String text) {
        WebSocket ws;
        synchronized (lock) {
            if (gen != generation) {
                return;
            }
            ws = socket;
        }
        if (ws == null) {
            return;
        }
        synchronized (sendLock) {
            lastSend = lastSend.handle((r, t) -> null).thenCompose(v -> ws.sendText(text, true));
            lastSend.whenComplete((r, t) -> {
                if (t != null) {
                    fail(gen, "Failed to send data to the server.", false);
                }
            });
        }
    }

    // ------------------------------------------------------------------ helpers

    private boolean hasTokenLocked() {
        return config.hasToken();
    }

    private void setState(State next, String error) {
        this.state = next;
        this.lastError = error;
    }

    private void cancelTimersLocked() {
        cancel(reconnectFuture);
        cancel(heartbeatFuture);
        cancel(authTimeoutFuture);
        reconnectFuture = null;
        heartbeatFuture = null;
        authTimeoutFuture = null;
    }

    private void closeSocketLocked() {
        WebSocket ws = socket;
        socket = null;
        if (ws != null) {
            abortQuietly(ws);
        }
    }

    private static void cancel(ScheduledFuture<?> future) {
        if (future != null) {
            future.cancel(false);
        }
    }

    private static void abortQuietly(WebSocket ws) {
        try {
            ws.abort();
        } catch (Exception ignored) {
            // The socket may already be closed.
        }
    }

    private static long backoffMs(int attempt) {
        int exponent = Math.min(Math.max(attempt - 1, 0), 5);
        return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * (1L << exponent));
    }

    private String resolveDeviceName() {
        String configured = config.deviceName;
        if (configured != null && !configured.isBlank()) {
            return truncate(configured.trim(), 48);
        }
        String name = playerName != null && !playerName.isBlank() ? playerName + "-PC" : "Minecraft-Client";
        return truncate(name, 48);
    }

    private static String truncate(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max);
    }

    /** Uppercase the code and keep only letters and digits. Returns null if it is not 8 characters. */
    static String normalizeCode(String raw) {
        if (raw == null) {
            return null;
        }
        String cleaned = raw.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
        if (cleaned.length() != 8) {
            return null;
        }
        return cleaned.substring(0, 4) + "-" + cleaned.substring(4);
    }

    private static String describeApiError(Throwable error) {
        Throwable cause = error;
        while ((cause instanceof CompletionException || cause instanceof ExecutionException) && cause.getCause() != null) {
            cause = cause.getCause();
        }
        if (cause instanceof CloudApi.ApiException apiError) {
            String message = apiError.getMessage();
            return message == null || message.isBlank() ? "request failed (" + apiError.code() + ")" : message;
        }
        String message = cause.getMessage();
        if (message == null || message.isBlank()) {
            return "cannot reach " + "the server (" + cause.getClass().getSimpleName() + ")";
        }
        return "cannot reach the server (" + message + ")";
    }

    private static String rootMessage(Throwable error) {
        Throwable cause = error;
        while ((cause instanceof CompletionException || cause instanceof ExecutionException) && cause.getCause() != null) {
            cause = cause.getCause();
        }
        String message = cause.getMessage();
        return message == null || message.isBlank() ? cause.getClass().getSimpleName() : message;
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

    private static String formatDuration(long millis) {
        long seconds = Math.max(0L, millis / 1000L);
        if (seconds < 60L) {
            return seconds + "s";
        }
        long minutes = seconds / 60L;
        long restSeconds = seconds % 60L;
        if (minutes < 60L) {
            return minutes + "m " + restSeconds + "s";
        }
        long hours = minutes / 60L;
        long restMinutes = minutes % 60L;
        return hours + "h " + restMinutes + "m";
    }

    private static MutableComponent prefix() {
        return Component.literal("[JustPearl] ").withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD);
    }

    private static void feedback(Component text) {
        Minecraft client = Minecraft.getInstance();
        client.execute(() -> {
            if (client.gui != null) {
                client.gui.getChat().addMessage(text);
            }
        });
    }

    // ------------------------------------------------------------------ WebSocket listener

    private final class Listener implements WebSocket.Listener {
        private final long gen;
        private final StringBuilder buffer = new StringBuilder();

        private Listener(long gen) {
            this.gen = gen;
        }

        @Override
        public void onOpen(WebSocket webSocket) {
            webSocket.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            buffer.append(data);
            if (buffer.length() > MAX_FRAME_CHARS) {
                buffer.setLength(0);
                fail(gen, "The server sent an oversized message.", false);
                abortQuietly(webSocket);
                return null;
            }
            if (last) {
                String message = buffer.toString();
                buffer.setLength(0);
                handleMessage(gen, message);
            }
            webSocket.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            onSocketClosed(gen, statusCode, reason);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            fail(gen, "Connection error (" + rootMessage(error) + ").", false);
        }
    }
}
