package gg.justpearl.cloud;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import net.fabricmc.loader.api.FabricLoader;

import java.io.IOException;
import java.net.InetAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Locale;

/**
 * Local configuration stored in {@code config/justpearl-cloud.json}.
 *
 * <p>The default backend is the public JustPearl Cloud server ({@link #PRODUCTION_SERVER_URL}). The first
 * 1.0.0 build saved a local-only default ({@code http://127.0.0.1:3000}) into the config file; {@link #load()}
 * replaces that value with the production URL, so updating the mod fixes existing installs. An explicit
 * {@code -Djustpearl.serverUrl=...} override always wins and is never written to the file.</p>
 *
 * <p>The device token is a secret. It is never written to logs and is only sent to the JustPearl Cloud
 * server over the WebSocket auth message. The file is written with owner-only permissions where the
 * file system supports it.</p>
 */
public final class ModConfig {
    /** Public JustPearl Cloud backend. */
    public static final String PRODUCTION_SERVER_URL = "https://justpearl-cloud.go.altare.global";
    /** Default server for every install. */
    public static final String DEFAULT_SERVER_URL = PRODUCTION_SERVER_URL;
    /** Port that the first 1.0.0 build used in its local-only default URL. */
    private static final int LEGACY_LOCAL_PORT = 3000;
    /** Explicit override for development, for example {@code -Djustpearl.serverUrl=http://127.0.0.1:3000}. */
    private static final String SERVER_URL_PROPERTY = "justpearl.serverUrl";
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create();

    public String serverUrl = DEFAULT_SERVER_URL;
    public String deviceToken;
    public String deviceId;
    public String deviceName;
    public String wsUrl;
    public String sessionExpiresAt;

    private transient Path path;
    private transient String loadError;

    public static ModConfig load() {
        Path file = FabricLoader.getInstance().getConfigDir().resolve("justpearl-cloud.json");
        ModConfig cfg = new ModConfig();
        cfg.path = file;
        boolean needsSave = false;
        if (Files.exists(file)) {
            try {
                ModConfig loaded = GSON.fromJson(Files.readString(file, StandardCharsets.UTF_8), ModConfig.class);
                if (loaded != null) {
                    cfg = loaded;
                    cfg.path = file;
                }
            } catch (Exception e) {
                cfg.loadError = "Could not read config/justpearl-cloud.json. Using defaults.";
            }
        } else {
            needsSave = true;
        }
        if (cfg.serverUrl == null || cfg.serverUrl.isBlank()) {
            cfg.serverUrl = DEFAULT_SERVER_URL;
            needsSave = true;
        } else if (migrateLegacyLocalDefault(cfg)) {
            needsSave = true;
        }
        if (needsSave) {
            try {
                cfg.save();
            } catch (IOException ignored) {
                // The config folder may be read-only. The mod still works with in-memory defaults.
            }
        }
        return cfg;
    }

    /**
     * Replace the local default saved by the first 1.0.0 build with the production URL. A device token or
     * WebSocket URL that was stored for the old local server is cleared because it cannot work with production.
     *
     * @return true when the config changed and should be saved
     */
    public static boolean migrateLegacyLocalDefault(ModConfig cfg) {
        if (cfg == null) {
            return false;
        }
        String override = System.getProperty(SERVER_URL_PROPERTY);
        if (override != null && !override.isBlank()) {
            return false;
        }
        if (isLegacyLocalUrl(cfg.serverUrl)) {
            cfg.serverUrl = DEFAULT_SERVER_URL;
            cfg.clearDevice();
            return true;
        }
        return false;
    }

    /**
     * True for the local-only default URL written by the first 1.0.0 build: plain HTTP on a numeric
     * loopback address and port 3000. The check matches the shape of that URL, so no development address is
     * stored in the shipped jar or used as a default, and host names are never resolved (no DNS lookup while
     * the config loads).
     */
    public static boolean isLegacyLocalUrl(String url) {
        if (url == null) {
            return false;
        }
        try {
            URI uri = URI.create(url.trim());
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            String host = uri.getHost();
            String path = uri.getPath() == null ? "" : uri.getPath();
            if (!"http".equals(scheme) || host == null || uri.getPort() != LEGACY_LOCAL_PORT) {
                return false;
            }
            if (!path.isEmpty() && !"/".equals(path)) {
                return false;
            }
            // IP literals only (digits, dots, colons, brackets): InetAddress parses them without a DNS query.
            for (int i = 0; i < host.length(); i++) {
                char c = host.charAt(i);
                boolean numeric = (c >= '0' && c <= '9') || c == '.' || c == ':' || c == '[' || c == ']';
                if (!numeric) {
                    return false;
                }
            }
            return InetAddress.getByName(host).isLoopbackAddress();
        } catch (Exception e) {
            return false;
        }
    }

    /** Trim the URL, add {@code https://} when no scheme is given and remove trailing slashes. */
    public static String normalizeBaseUrl(String raw) {
        String url = raw == null ? "" : raw.trim();
        if (url.isEmpty()) {
            return DEFAULT_SERVER_URL;
        }
        if (!url.contains("://")) {
            url = "https://" + url;
        }
        while (url.endsWith("/")) {
            url = url.substring(0, url.length() - 1);
        }
        return url;
    }

    /** Base HTTP(S) URL of the JustPearl Cloud backend, without a trailing slash. */
    public String baseUrl() {
        String override = System.getProperty(SERVER_URL_PROPERTY);
        String url = (override != null && !override.isBlank()) ? override : serverUrl;
        return normalizeBaseUrl(url);
    }

    /** WebSocket URL for the control channel. Derived from the server URL, or the wsUrl from pairing. */
    public String resolveWsUrl() {
        String override = System.getProperty(SERVER_URL_PROPERTY);
        boolean overridden = override != null && !override.isBlank();
        if (!overridden && wsUrl != null && !wsUrl.isBlank()) {
            return wsUrl.trim();
        }
        return deriveWsUrl(baseUrl());
    }

    public static String deriveWsUrl(String base) {
        String url = normalizeBaseUrl(base);
        String ws;
        if (url.startsWith("https://")) {
            ws = "wss://" + url.substring("https://".length());
        } else if (url.startsWith("http://")) {
            ws = "ws://" + url.substring("http://".length());
        } else if (url.startsWith("wss://") || url.startsWith("ws://")) {
            ws = url;
        } else {
            ws = "wss://" + url;
        }
        return ws.endsWith("/ws") ? ws : ws + "/ws";
    }

    public boolean hasToken() {
        return deviceToken != null && !deviceToken.isBlank();
    }

    public void clearDevice() {
        deviceToken = null;
        deviceId = null;
        wsUrl = null;
        sessionExpiresAt = null;
    }

    public String loadError() {
        return loadError;
    }

    /** Persist the configuration. Never call this while holding the controller lock from a network thread. */
    public synchronized void save() throws IOException {
        if (path == null) {
            return;
        }
        Files.createDirectories(path.getParent());
        Path temp = path.resolveSibling(path.getFileName() + ".tmp");
        Files.writeString(temp, GSON.toJson(this), StandardCharsets.UTF_8);
        try {
            Files.setPosixFilePermissions(temp, PosixFilePermissions.fromString("rw-------"));
        } catch (UnsupportedOperationException | IOException ignored) {
            // Not a POSIX file system (for example Windows). Continue without POSIX permissions.
        }
        try {
            Files.move(temp, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException e) {
            Files.move(temp, path, StandardCopyOption.REPLACE_EXISTING);
        }
    }
}
