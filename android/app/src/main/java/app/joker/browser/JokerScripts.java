package app.joker.browser;

import android.content.Context;
import android.content.pm.ApplicationInfo;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * Собирает скрипт, который выполняется в каждом фрейме до скриптов сайта:
 * связь с приложением (bridge.js) + общая подмена (core.js из extension/), всё внутри одной функции.
 */
final class JokerScripts {
    private static final String HOST_MARK = "/*@host*/ null";

    private static String core = "";
    private static String bridge = "";
    private static boolean debuggable;

    private JokerScripts() {}

    static synchronized void init(Context ctx) {
        if (!core.isEmpty()) return;
        core = read(ctx, "js/core.js");
        bridge = read(ctx, "js/bridge.js");
        if (!core.contains(HOST_MARK)) throw new IllegalStateException("В core.js нет метки " + HOST_MARK);
        debuggable = (ctx.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    static String build(boolean focus, boolean fullscreen, String nonce) {
        String host = bridge.replace("__NONCE__", nonce)
                .replace("__FOCUS__", String.valueOf(focus))
                .replace("__FULLSCREEN__", String.valueOf(fullscreen))
                .replace("__DEBUG__", String.valueOf(debuggable));
        return "(function(){\n" + host + "\n" + core.replace(HOST_MARK, "jkHost") + "\n})();";
    }

    /** Сообщение для уже открытой страницы: его получает главный фрейм и пересылает во вложенные (bridge.js). */
    static String liveMessage(boolean focus, boolean fullscreen, String nonce) {
        return nonce + ":" + (focus ? "1" : "0") + (fullscreen ? "1" : "0");
    }

    private static String read(Context ctx, String path) {
        try (InputStream in = ctx.getAssets().open(path); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("Не найден asset " + path, e);
        }
    }
}
