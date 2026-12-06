package spike;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.teavm.jso.JSExport;

/**
 * Spike: what a signalling Durable Object does per "subscribe" message.
 * Input  : {"t":"sub","tokens":["<hex>", ... up to 200]}
 * Reply  : "ok <accepted> <online>"  (online = tokens that another connection already holds)
 *          "error rate" when the connection's token bucket is empty
 *          "error parse" on malformed input
 * Token bucket per connection: capacity 20, refill 5 per second, one message costs one token.
 */
public final class Signal {
    private static final int MAX_TOKENS = 200;
    private static final double CAPACITY = 20;
    private static final double REFILL_PER_MS = 5.0 / 1000.0;

    private static final Map<String, String> OWNER = new HashMap<>();          // token -> connection id
    private static final Map<String, List<String>> HELD = new HashMap<>();     // connection id -> its tokens
    private static final Map<String, double[]> BUCKET = new HashMap<>();       // connection id -> {tokens, lastMs}

    private Signal() {
    }

    public static void main(String[] args) {
    }

    @JSExport
    public static String handle(String conn, String json, double nowMs) {
        try {
            double[] b = BUCKET.computeIfAbsent(conn, k -> new double[] {CAPACITY, nowMs});
            b[0] = Math.min(CAPACITY, b[0] + (nowMs - b[1]) * REFILL_PER_MS);
            b[1] = nowMs;
            if (b[0] < 1) {
                return "error rate";
            }
            b[0] -= 1;
            List<String> tokens = parse(json);
            List<String> old = HELD.put(conn, tokens);
            if (old != null) {
                for (String t : old) {
                    OWNER.remove(t, conn);
                }
            }
            int online = 0;
            for (String t : tokens) {
                String other = OWNER.get(t);
                if (other != null && !other.equals(conn)) {
                    online++;
                }
                OWNER.put(t, conn);
            }
            return "ok " + tokens.size() + " " + online;
        } catch (IllegalArgumentException e) {
            return "error parse";
        }
    }

    @JSExport
    public static void disconnect(String conn) {
        List<String> old = HELD.remove(conn);
        if (old != null) {
            for (String t : old) {
                OWNER.remove(t, conn);
            }
        }
        BUCKET.remove(conn);
    }

    /** Minimal parser for exactly the shape above; no general JSON. */
    static List<String> parse(String s) {
        int i = s.indexOf("\"tokens\"");
        if (i < 0 || !s.contains("\"sub\"")) {
            throw new IllegalArgumentException("shape");
        }
        i = s.indexOf('[', i);
        if (i < 0) {
            throw new IllegalArgumentException("array");
        }
        List<String> out = new ArrayList<>();
        i++;
        while (true) {
            while (i < s.length() && (s.charAt(i) == ',' || s.charAt(i) == ' ')) {
                i++;
            }
            if (i >= s.length()) {
                throw new IllegalArgumentException("unterminated");
            }
            char c = s.charAt(i);
            if (c == ']') {
                return out;
            }
            if (c != '"') {
                throw new IllegalArgumentException("string");
            }
            int e = s.indexOf('"', i + 1);
            if (e < 0) {
                throw new IllegalArgumentException("string end");
            }
            int len = e - i - 1;
            if (len != 32 && len != 64) {
                throw new IllegalArgumentException("token length");
            }
            if (out.size() >= MAX_TOKENS) {
                throw new IllegalArgumentException("too many");
            }
            out.add(s.substring(i + 1, e));
            i = e + 1;
        }
    }
}
