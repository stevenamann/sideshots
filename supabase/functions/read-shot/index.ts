// Reads game screenshots with Claude and returns the side quests found in them.
// Secrets: ANTHROPIC_API_KEY (required), DAILY_SHOT_LIMIT (optional, default 30),
// GUEST_SHOT_LIMIT (per network per day for players without an account, default 6),
// GUEST_DAILY_TOTAL (all guests together per day, default 300).
// Deployed with verify_jwt off so guests can call it; signed-in players are checked here.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MEDIA = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function prompt(game: string) {
  return `You read screenshots of social media posts about video game spots and turn them into side quests for a player's personal board.
Default game: ${game}, unless the screenshots clearly show another game.
Read everything in the screenshots: captions, comments, on-screen text in the video frame, lists, tables, map labels, visible codes and item names.
A post often covers SEVERAL spots (for example 8 safes or chests, each with its own name, code and loot). Make ONE quest per distinct location. Never merge them, and keep each spot's own code and loot with it. If there is only one spot, return one quest.
Rules: never invent a safe, door or vault code; leave "code" empty unless it is visible. Mark loot legendary only if it's described as legendary, rare, unique, exotic, gold, one of a kind or similar. Keep steps short and practical. Leave unknown fields empty. Write names plainly, in the game's own terms.
Return JSON only, no other text:
{"postTitle":"short punchy name for the whole post, max 5 words","quests":[{"title":"quest name, max 6 words","game":"","area":"in-game area, landmark or building","summary":"one sentence","steps":["..."],"loot":[{"name":"","legendary":false}],"code":""}],"link":"the post's URL only if it is fully visible in a screenshot, else empty"}`;
}

function parseJson(text: string) {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try { return JSON.parse(text.slice(s, e + 1)); } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const user = token.split(".").length === 3 ? (await sb.auth.getUser(token)).data.user : null;

  let body: { images?: { media_type: string; data: string }[]; game?: string };
  try { body = await req.json(); } catch { return json({ error: "bad_request" }, 400); }
  const images = (body.images ?? []).filter((i) => i && MEDIA.has(i.media_type) && typeof i.data === "string").slice(0, 6);
  if (!images.length) return json({ error: "no_images" }, 400);

  if (user) {
    const limit = Number(Deno.env.get("DAILY_SHOT_LIMIT") ?? "30");
    const { data: used, error: usageErr } = await sb.rpc("bump_ai_usage_v2", { p_shots: images.length, p_limit: limit });
    if (usageErr) return json({ error: "usage_check_failed" }, 500);
    if (used === -1) return json({ error: "daily_limit", limit }, 429);
  } else {
    // Guest: count by a hash of the caller's network address (never stored raw), plus a cap for all guests.
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
    const day = new Date().toISOString().slice(0, 10);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("sideshots:" + day + ":" + ip));
    const key = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
    const { data: ok, error: gErr } = await admin.rpc("bump_guest_usage", {
      p_key: key, p_shots: images.length,
      p_limit: Number(Deno.env.get("GUEST_SHOT_LIMIT") ?? "6"),
      p_total: Number(Deno.env.get("GUEST_DAILY_TOTAL") ?? "300"),
    });
    if (gErr) return json({ error: "usage_check_failed" }, 500);
    if (ok !== true) return json({ error: "guest_limit" }, 429);
  }

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ error: "ai_not_configured" }, 503);
  const client = new Anthropic({ apiKey });
  const game = String(body.game || "whatever game the screenshots show").slice(0, 60);

  try {
    // deno-lint-ignore no-explicit-any
    const params: any = {
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{
        role: "user",
        content: [
          ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } })),
          { type: "text", text: prompt(game) },
        ],
      }],
    };
    const res = await client.beta.messages.create(params);
    if (res.stop_reason === "refusal") return json({ error: "refused" }, 422);
    const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    const parsed = parseJson(text);
    if (!parsed) return json({ error: "unreadable" }, 422);
    return json(parsed);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return json({ error: "rate_limited" }, 429);
    if (err instanceof Anthropic.APIError) return json({ error: "ai_error", status: err.status }, 502);
    return json({ error: "ai_error" }, 502);
  }
});
