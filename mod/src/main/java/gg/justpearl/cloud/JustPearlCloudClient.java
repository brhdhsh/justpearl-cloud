package gg.justpearl.cloud;

import gg.justpearl.cloud.command.JustPearlCommand;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandRegistrationCallback;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;

/**
 * Client entry point for JustPearl Cloud Controller.
 *
 * <p>This mod is client-side only. It pairs the game client with JustPearl Cloud and reports the
 * connection state. It adds no HUD elements, no screens and no gameplay automation.</p>
 */
public final class JustPearlCloudClient implements ClientModInitializer {
    public static final String MOD_ID = "justpearlcloud";
    private static CloudController controller;

    @Override
    public void onInitializeClient() {
        ModConfig config = ModConfig.load();
        controller = new CloudController(config);
        ClientCommandRegistrationCallback.EVENT.register((dispatcher, registryAccess) ->
                JustPearlCommand.register(dispatcher, controller));
        ClientTickEvents.END_CLIENT_TICK.register(client -> {
            boolean inGame = client.player != null && client.level != null;
            String name = client.player != null ? client.player.getName().getString() : "";
            controller.updatePresence(inGame, name);
        });
        controller.start();
    }

    public static CloudController controller() {
        return controller;
    }
}
