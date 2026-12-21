// Distribox: recebe as imagens do programa do PC e grava no bucket "catalogo".
const TOKEN_SHA256 = "42edb013e606dd5a62cd3d74c84eb57489e389f08e8e620ceb1f2cfb93a0b0d6";
const BUCKET = "catalogo";
const URL_BASE = Deno.env.get("SUPABASE_URL")!;

function serviceKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    try { const k = JSON.parse(keys); if (k.default) return k.default; } catch (_) { /* ignore */ }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const validPath = (p: string) => /^(img|th)\/[a-f0-9]{16,64}\.webp$/.test(p) || p === "manifest.json";

Deno.serve(async (req) => {
  const token = req.headers.get("x-sync-token") ?? "";
  if (!token || (await sha256(token)) !== TOKEN_SHA256) return json({ error: "nao autorizado" }, 401);

  const key = serviceKey();
  const auth = { Authorization: `Bearer ${key}`, apikey: key };
  const url = new URL(req.url);
  const action = url.searchParams.get("action");

  try {
    if (action === "list") {
      const names: string[] = [];
      const sizes: Record<string, number> = {};
      for (const prefix of ["img", "th"]) {
        let offset = 0;
        while (true) {
          const r = await fetch(`${URL_BASE}/storage/v1/object/list/${BUCKET}`, {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }),
          });
          if (!r.ok) return json({ error: await r.text() }, 500);
          const items = (await r.json()) as { name: string; id: string | null; metadata?: { size?: number } }[];
          for (const it of items) {
            if (!it.id) continue;
            names.push(`${prefix}/${it.name}`);
            sizes[`${prefix}/${it.name}`] = it.metadata?.size ?? 0;
          }
          if (items.length < 1000) break;
          offset += 1000;
        }
      }
      return json({ names, sizes });
    }

    if (action === "put") {
      const path = url.searchParams.get("path") ?? "";
      if (!validPath(path)) return json({ error: "caminho invalido" }, 400);
      const isManifest = path === "manifest.json";
      const body = new Uint8Array(await req.arrayBuffer());
      const r = await fetch(`${URL_BASE}/storage/v1/object/${BUCKET}/${path}`, {
        method: "POST",
        headers: {
          ...auth,
          "Content-Type": isManifest ? "application/json" : "image/webp",
          "cache-control": isManifest ? "max-age=0" : "max-age=31536000",
          "x-upsert": "true",
        },
        body,
      });
      if (!r.ok) return json({ error: await r.text() }, 500);
      return json({ ok: true, path });
    }

    if (action === "delete") {
      const { paths } = (await req.json()) as { paths: string[] };
      const ok = (paths ?? []).filter((p) => validPath(p) && p !== "manifest.json");
      for (let i = 0; i < ok.length; i += 500) {
        const r = await fetch(`${URL_BASE}/storage/v1/object/${BUCKET}`, {
          method: "DELETE",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ prefixes: ok.slice(i, i + 500) }),
        });
        if (!r.ok) return json({ error: await r.text() }, 500);
      }
      return json({ ok: true, deleted: ok.length });
    }

    return json({ error: "acao desconhecida" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
