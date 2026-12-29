package gg.justpearl.cloud.command;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import gg.justpearl.cloud.CloudController;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandManager;
import net.fabricmc.fabric.api.client.command.v2.FabricClientCommandSource;
import net.minecraft.ChatFormatting;
import net.minecraft.network.chat.Component;

/**
 * Client-side commands:
 * /justpearl pair &lt;code&gt; | link &lt;code&gt; | status | reconnect | disconnect | help
 * Alias: /jp ...
 */
public final class JustPearlCommand {
    private JustPearlCommand() {
    }

    public static void register(CommandDispatcher<FabricClientCommandSource> dispatcher, CloudController controller) {
        dispatcher.register(withSubcommands(ClientCommandManager.literal("justpearl"), controller));
        dispatcher.register(withSubcommands(ClientCommandManager.literal("jp"), controller));
    }

    private static LiteralArgumentBuilder<FabricClientCommandSource> withSubcommands(
            LiteralArgumentBuilder<FabricClientCommandSource> root, CloudController controller) {
        return root
                .then(ClientCommandManager.literal("pair")
                        .then(ClientCommandManager.argument("code", StringArgumentType.word())
                                .executes(ctx -> {
                                    controller.pairAsync(StringArgumentType.getString(ctx, "code"));
                                    return 1;
                                })))
                .then(ClientCommandManager.literal("link")
                        .then(ClientCommandManager.argument("code", StringArgumentType.word())
                                .executes(ctx -> {
                                    controller.pairAsync(StringArgumentType.getString(ctx, "code"));
                                    return 1;
                                })))
                .then(ClientCommandManager.literal("status")
                        .executes(ctx -> {
                            for (Component line : controller.statusText()) {
                                ctx.getSource().sendFeedback(line);
                            }
                            return 1;
                        }))
                .then(ClientCommandManager.literal("reconnect")
                        .executes(ctx -> {
                            controller.reconnectNow(true);
                            return 1;
                        }))
                .then(ClientCommandManager.literal("disconnect")
                        .executes(ctx -> {
                            controller.disconnect();
                            return 1;
                        }))
                .then(ClientCommandManager.literal("help")
                        .executes(ctx -> {
                            for (Component line : helpText()) {
                                ctx.getSource().sendFeedback(line);
                            }
                            return 1;
                        }));
    }

    private static Component[] helpText() {
        return new Component[]{
                Component.literal("JustPearl Cloud Controller").withStyle(ChatFormatting.AQUA, ChatFormatting.BOLD),
                Component.literal("/justpearl pair <code>").withStyle(ChatFormatting.WHITE)
                        .append(Component.literal(" - pair this device with a code from the website").withStyle(ChatFormatting.GRAY)),
                Component.literal("/justpearl status").withStyle(ChatFormatting.WHITE)
                        .append(Component.literal(" - show connection state, session expiry and last error").withStyle(ChatFormatting.GRAY)),
                Component.literal("/justpearl reconnect").withStyle(ChatFormatting.WHITE)
                        .append(Component.literal(" - reconnect now with the stored device token").withStyle(ChatFormatting.GRAY)),
                Component.literal("/justpearl disconnect").withStyle(ChatFormatting.WHITE)
                        .append(Component.literal(" - close the connection and remove the stored token").withStyle(ChatFormatting.GRAY)),
                Component.literal("/jp ...").withStyle(ChatFormatting.WHITE)
                        .append(Component.literal(" - short alias for /justpearl").withStyle(ChatFormatting.GRAY))
        };
    }
}
