import crypto from "node:crypto";

// ====== ИНСТРУКЦИЯ ДЛЯ БОТА — меняйте этот текст под себя ======
const SYSTEM_PROMPT = `Ты отвечаешь на сообщения в директе Instagram от имени владельца аккаунта.
Пиши дружелюбно, коротко (1–3 предложения, не больше 300 символов), на том языке, на котором написал человек.
Не выдумывай факты, цены и сроки. Если не знаешь ответ или вопрос серьёзный (оплата, жалоба, договорённости),
скажи, что передашь сообщение владельцу и он ответит позже.
Не используй markdown и списки, только обычный текст.`;
// ================================================================

const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-5-5";

// Meta вызывает GET один раз, чтобы проверить ваш вебхук
export async function GET(request) {
  const url = new URL(request.url);
  const ok =
    url.searchParams.get("hub.mode") === "subscribe" &&
    url.searchParams.get("hub.verify_token") === process.env.VERIFY_TOKEN;
  if (ok) return new Response(url.searchParams.get("hub.challenge"), { status: 200 });
  return new Response("Forbidden", { status: 403 });
}

// Проверка, что запрос действительно пришёл от Meta
function validSignature(raw, header) {
  if (!header || !process.env.APP_SECRET) return false;
  const expected =
    "sha256=" +
    crypto.createHmac("sha256", process.env.APP_SECRET).update(raw).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function askClaude(text) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 300,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: text }],
    }),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

// Instagram ограничивает сообщение 1000 байтами
function trimToBytes(text, max = 950) {
  let t = text;
  while (Buffer.byteLength(t, "utf8") > max) t = t.slice(0, -1);
  return t;
}

async function sendDM(recipientId, text) {
  const res = await fetch("https://graph.instagram.com/v21.0/me/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: `Bearer ${process.env.IG_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: { text: trimToBytes(text) },
    }),
  });
  if (!res.ok) throw new Error(`Instagram API ${res.status}: ${await res.text()}`);
}

// Сюда Meta присылает новые сообщения
export async function POST(request) {
  const raw = await request.text();
  if (!validSignature(raw, request.headers.get("x-hub-signature-256"))) {
    return new Response("Bad signature", { status: 403 });
  }

  const body = JSON.parse(raw);
  for (const entry of body.entry ?? []) {
    for (const event of entry.messaging ?? []) {
      const text = event.message?.text;
      if (!text) continue; // не текст (стикер, фото и т.д.)
      if (event.message?.is_echo) continue; // это наше же сообщение
      if (event.sender?.id === entry.id) continue; // сообщение от самого аккаунта

      try {
        const reply = await askClaude(text);
        if (reply) await sendDM(event.sender.id, reply);
      } catch (err) {
        console.error(err);
      }
    }
  }
  return new Response("OK", { status: 200 });
}
