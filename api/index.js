// Central das Gostosas da May — API (Vercel Serverless Function)
// A chave secreta do Supabase vive SOMENTE nas variáveis de ambiente da Vercel
// (SUPABASE_URL e SUPABASE_SECRET_KEY) e nunca chega ao navegador.

const ACTIONS = ["rotina", "movimento", "autocuidado", "checkin"];
const MAX_PHOTO_CHARS = 350000; // ~260 KB de imagem em data URL

function json(status, body) {
  return { status, body };
}

function supabaseConfig() {
  const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY || "";
  if (!url || !key) throw new Error("SUPABASE_URL/SUPABASE_SECRET_KEY não configuradas na Vercel.");
  return { url, key };
}

async function sb(path, options = {}) {
  const { url, key } = supabaseConfig();
  const res = await fetch(`${url}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(`Supabase ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const enc = encodeURIComponent;

async function getParticipant(code) {
  const rows = await sb(`participants?code=eq.${enc(code)}&select=code,name,photo_url,water_goal_ml,created_at&limit=1`);
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function requireParticipant(code) {
  if (!code || typeof code !== "string" || code.length > 64) return null;
  return getParticipant(code.trim().toUpperCase());
}

async function getState(code) {
  const participant = await requireParticipant(code);
  if (!participant) return null;
  const [actions, water] = await Promise.all([
    sb(`day_actions?code=eq.${enc(participant.code)}&select=day,action,done&order=day.asc`),
    sb(`water_logs?code=eq.${enc(participant.code)}&select=day,amount_ml&order=day.asc`),
  ]);
  return { participant, actions: actions || [], water: water || [] };
}

function validDay(day) {
  const d = Number(day);
  return Number.isInteger(d) && d >= 1 && d <= 21 ? d : null;
}

async function handle(body) {

  const action = body.action;
  const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";

  try {
    // Todas as ações exigem um código JÁ EMITIDO (existente em participants).
    // Nenhum participante é criado a partir de código inventado.
    const participant = await requireParticipant(code);
    if (!participant) {
      return json(401, { error: "Código não encontrado. Confira o código que você recebeu na compra." });
    }
    const c = participant.code;

    switch (action) {
      case "login": {
        // Se o código foi cadastrado com nome provisório, aceita o nome digitado.
        const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
        const placeholder = !participant.name || /^(aluna|compradora|teste)$/i.test(participant.name.trim());
        if (name && placeholder) {
          await sb(`participants?code=eq.${enc(c)}`, {
            method: "PATCH",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ name }),
          });
          participant.name = name;
        }
        return json(200, await getState(c));
      }

      case "getState":
        return json(200, await getState(c));

      case "toggleAction": {
        const day = validDay(body.day);
        if (!day || !ACTIONS.includes(body.mission)) return json(400, { error: "Dia ou missão inválidos." });
        await sb("day_actions?on_conflict=code,day,action", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify([{ code: c, day, action: body.mission, done: !!body.done, updated_at: new Date().toISOString() }]),
        });
        return json(200, await getState(c));
      }

      case "setWater": {
        const day = validDay(body.day);
        const amount = Math.round(Number(body.amount_ml));
        if (!day || !Number.isFinite(amount) || amount < 0 || amount > 10000) return json(400, { error: "Quantidade de água inválida." });
        await sb("water_logs?on_conflict=code,day", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify([{ code: c, day, amount_ml: amount, updated_at: new Date().toISOString() }]),
        });
        return json(200, await getState(c));
      }

      case "setWaterGoal": {
        const goal = Math.round(Number(body.water_goal_ml));
        if (!Number.isFinite(goal) || goal < 250 || goal > 5000) return json(400, { error: "Meta entre 250 ml e 5 litros." });
        await sb(`participants?code=eq.${enc(c)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ water_goal_ml: goal }),
        });
        return json(200, await getState(c));
      }

      case "setPhoto": {
        const photo = typeof body.photo_url === "string" ? body.photo_url : "";
        if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) {
          return json(400, { error: "Foto inválida. Escolha uma imagem JPG, PNG ou WebP." });
        }
        if (photo.length > MAX_PHOTO_CHARS) return json(413, { error: "Foto muito grande. Escolha uma imagem menor." });
        await sb(`participants?code=eq.${enc(c)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ photo_url: photo }),
        });
        return json(200, await getState(c));
      }

      case "removePhoto":
        await sb(`participants?code=eq.${enc(c)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ photo_url: null }),
        });
        return json(200, await getState(c));

      case "updateName": {
        const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
        if (!name) return json(400, { error: "Informe um nome." });
        await sb(`participants?code=eq.${enc(c)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ name }),
        });
        return json(200, await getState(c));
      }

      case "resetProgress":
        await sb(`day_actions?code=eq.${enc(c)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
        await sb(`water_logs?code=eq.${enc(c)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
        return json(200, await getState(c));

      default:
        return json(400, { error: "Ação desconhecida." });
    }
  } catch (err) {
    console.error("api error", err && err.status, err && err.message);
    return json(500, { error: "Algo deu errado. Tente de novo em instantes." });
  }
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Método não permitido." });
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body || "{}"); } catch { return res.status(400).json({ error: "Pedido inválido." }); }
  }
  if (!body || typeof body !== "object") body = {};
  const result = await handle(body);
  return res.status(result.status).json(result.body);
}
