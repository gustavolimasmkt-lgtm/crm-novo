/**
 * Voz para texto em qualquer API compatível com a da OpenAI (/audio/transcriptions):
 * OpenAI (whisper-1) ou Groq (whisper-large-v3-turbo).
 */
export interface Transcriber {
  transcribe(data: Buffer, mime: string, fileName: string): Promise<string>;
}

export class TranscribeError extends Error {
  override name = "TranscribeError";
}

/** Extensões que a API aceita. */
const ACCEPTED = ["flac", "mp3", "mp4", "mpeg", "mpga", "m4a", "ogg", "opus", "wav", "webm"];

/**
 * Nome e tipo do arquivo para a API: ela decide o formato pela extensão, e o WhatsApp manda
 * nomes como ".oga", ".enc" ou sem extensão. Usa a extensão do nome só se for aceita; senão,
 * deduz pelo tipo (mime) e cai em ogg, que é o formato dos áudios de voz do WhatsApp.
 */
export function audioFile(mime: string, fileName: string) {
  const base = (mime.split(";")[0] || "").trim().toLowerCase();
  const fromName = /\.(\w+)$/.exec(fileName)?.[1]?.toLowerCase();
  let ext = fromName && ACCEPTED.includes(fromName) ? fromName : undefined;
  if (!ext) {
    if (/mpeg|mp3/.test(base)) ext = "mp3";
    else if (/mp4|m4a|aac/.test(base)) ext = "m4a";
    else if (/webm/.test(base)) ext = "webm";
    else if (/wav/.test(base)) ext = "wav";
    else if (/flac/.test(base)) ext = "flac";
    else ext = "ogg";
  }
  const type =
    { mp3: "audio/mpeg", mpeg: "audio/mpeg", mpga: "audio/mpeg", m4a: "audio/mp4", mp4: "audio/mp4" }[ext] ??
    `audio/${ext}`;
  const stem = fileName.replace(/\.\w+$/, "").replace(/[^\w-]/g, "") || "audio";
  return { type, name: `${stem}.${ext}` };
}

export function createTranscriber(opts: { apiKey: string; baseUrl?: string; model?: string }): Transcriber {
  const base = (opts.baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = opts.model || "whisper-1";
  return {
    async transcribe(data, mime, fileName) {
      if (data.length > 24 * 1024 * 1024) throw new TranscribeError("Áudio grande demais para transcrever.");
      const fd = new FormData();
      const { type, name } = audioFile(mime, fileName);
      fd.set("file", new Blob([new Uint8Array(data)], { type }), name);
      fd.set("model", model);
      fd.set("language", "pt");
      fd.set("response_format", "json");
      const r = await fetch(`${base}/audio/transcriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}` },
        body: fd,
        signal: AbortSignal.timeout(60_000),
      });
      const j = (await r.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
      if (!r.ok) throw new TranscribeError(`Transcrição falhou (${r.status}): ${j.error?.message ?? "erro"}`);
      return String(j.text ?? "");
    },
  };
}
