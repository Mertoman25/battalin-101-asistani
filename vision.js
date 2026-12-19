// Gemini Vision tile scanner for Battal'ın 101 Asistanı
// Uses the stable Interactions API (v1/interactions) with strict JSON Schema structured output
// and iOS Safari PWA camera-return resilience (smaller payload + retry + clean key sanitization).

export const GEMINI_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Ücretsiz · ~20-25 tarama/gün)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Ücretsiz · Yüksek kota)' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (Ücretsiz · Yedek / En hızlı)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Ücretli API gerekir)' },
];

const FREE_FALLBACK_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
];

const API_ENDPOINT = 'https://generativelanguage.googleapis.com/v1/interactions';

function cleanApiKey(raw) {
  return String(raw || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function compressImageToBase64(file, maxDim = 1280, quality = 0.78) {
  // Use ObjectURL instead of huge DataURL to avoid iPhone Safari memory spikes on 12-48MP photos
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Görsel açılamadı (HEIC/format hatası olabilir).'));
      el.src = objectUrl;
    });

    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.round(width * ratio);
      height = Math.round(height * ratio);
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = dataUrl.split(',')[1];
    if (!base64) throw new Error('Görsel sıkıştırılamadı.');
    return {
      base64,
      mimeType: 'image/jpeg',
      sizeKB: Math.round((base64.length * 0.75) / 1024),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function extractOutputText(json) {
  if (Array.isArray(json.steps)) {
    const modelSteps = json.steps.filter((s) => s.type === 'model_output' && Array.isArray(s.content));
    const texts = [];
    for (let i = modelSteps.length - 1; i >= 0; i--) {
      const stepTexts = modelSteps[i].content
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text);
      if (stepTexts.length > 0) {
        texts.unshift(...stepTexts);
        break;
      }
    }
    if (texts.length > 0) return texts.join('\n').trim();
  }
  if (typeof json.output_text === 'string') return json.output_text.trim();
  throw new Error('Model yanıtında metin çıktısı bulunamadı.');
}

async function postInteractionWithRetry(body, apiKey) {
  const key = cleanApiKey(apiKey);
  if (!key) {
    throw new Error('Kamera tarama için Ayarlar sekmesinden Gemini API anahtarını girmen gerekiyor.');
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(API_ENDPOINT, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        let errText = '';
        try {
          const errJson = await res.json();
          const errObj = Array.isArray(errJson) ? errJson[0]?.error : errJson?.error;
          errText = errObj?.message || JSON.stringify(errJson);
        } catch {
          errText = await res.text();
        }
        const e = new Error(`Gemini API hatası (${res.status}): ${errText.slice(0, 220)}`);
        e.status = res.status;
        throw e;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || '');
      const isNetworkGlitch =
        err?.name === 'TypeError' && /load failed|failed to fetch|network/i.test(msg);
      // iOS Safari PWA often fails the first fetch right after returning from the Camera app
      if (isNetworkGlitch && attempt === 0) {
        await sleep(750);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function getFallbackCandidates(chosen) {
  const list = [chosen];
  if (chosen !== 'gemini-4-neon') {
    for (const m of FREE_FALLBACK_CHAIN) {
      if (!list.includes(m)) list.push(m);
    }
  }
  return list;
}

async function runAcrossFallbackChain(buildBody, apiKey, chosen, onProgress) {
  const candidates = getFallbackCandidates(chosen);
  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    if (i > 0 && onProgress) {
      onProgress(`Yoğunluk (503/429) — yedek model deneniyor: ${model}...`);
    }
    try {
      const data = await postInteractionWithRetry(buildBody(model), apiKey);
      return { data, usedModel: model, fellBack: i > 0 };
    } catch (err) {
      lastErr = err;
      const retryable = err?.status === 503 || err?.status === 429 || err?.status === 500;
      if (retryable && i < candidates.length - 1) {
        await sleep(600);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function testGeminiConnection(apiKey, modelId = 'gemini-4-hydrogen', onProgress = null) {
  const chosen = modelId || 'gemini-4-hydrogen';
  const buildBody = (m) => ({
    model: m,
    store: false,
    input: [{ type: 'text', text: 'Sadece "tamam" yaz.' }],
  });
  const { data, usedModel, fellBack } = await runAcrossFallbackChain(buildBody, apiKey, chosen, onProgress);
  const text = extractOutputText(data);
  return { ok: true, usedModel, fellBack, reply: text.slice(0, 40) };
}

const TILE_SCHEMA = {
  type: 'object',
  properties: {
    tiles: {
      type: 'array',
      description: 'Istakada görünen tüm 101 Okey taşlarının soldan sağa, üst sıradan alt sıraya listesi.',
      items: {
        type: 'object',
        properties: {
          color: {
            type: 'string',
            enum: ['R', 'B', 'Y', 'K', 'F'],
            description: 'R=Kırmızı, B=Mavi, Y=Sarı (turuncu/amber görünebilir), K=Siyah (koyu lacivert/gri görünebilir), F=Sahte Okey (yıldız/yonca/joker figürlü boş taş).',
          },
          number: {
            type: 'integer',
            minimum: 0,
            maximum: 13,
            description: '1-13 arası rakam. Sahte Okey (F) için 0.',
          },
          confidence: {
            type: 'string',
            enum: ['high', 'low'],
            description: 'Renk veya sayı ışık/bulanıklık yüzünden belirsizse low.',
          },
        },
        required: ['color', 'number', 'confidence'],
      },
    },
    notes: {
      type: 'string',
      description: 'Kısa Türkçe uyarı (ör. parlayan veya kesilmiş taş varsa belirt).',
    },
  },
  required: ['tiles'],
};

export async function scanRackWithGemini(base64, mimeType, apiKey, modelId = 'gemini-4-hydrogen', onProgress = null) {
  const prompt = [
    'Bu fotoğraftaki Türk 101 Okey ıstakasında duran TÜM taşları dikkatlice oku.',
    'Kurallar:',
    '- Üst rafı soldan sağa, sonra alt rafı soldan sağa tara.',
    '- Aynı taştan 2 tane yan yanaysa İKİSİNİ DE ayrı ayrı ekle.',
    '- Renk kodları: R = Kırmızı, B = Mavi, Y = Sarı (loş ışıkta turuncu/hardal gibi görünebilir, kırmızıyla karıştırma!), K = Siyah.',
    '- Üzerinde sayı olmayan yıldız/yonca/kral/figürlü Sahte Okey taşı varsa color: "F", number: 0 yaz.',
    '- Istakanın dışındaki masa taşlarını veya bulanık arka planı ekleme.',
    '- Emin olmadığın herhangi bir taşta confidence: "low" işaretle.',
    '- Sadece verilen JSON şemasına uy.',
  ].join('\n');

  const chosen = modelId || 'gemini-4-hydrogen';
  const buildBody = (m) => ({
    model: m,
    store: false,
    input: [
      { type: 'text', text: prompt },
      { type: 'image', data: base64, mime_type: mimeType },
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: TILE_SCHEMA,
    },
  });

  const { data, usedModel, fellBack } = await runAcrossFallbackChain(buildBody, apiKey, chosen, onProgress);
  const rawText = extractOutputText(data);
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned);

  const tiles = (Array.isArray(parsed.tiles) ? parsed.tiles : [])
    .map((item) => {
      if (item.color === 'F' || item.number === 0) {
        return { color: null, number: 0, isFakeOkey: true, lowConf: item.confidence === 'low' };
      }
      if (!['R', 'B', 'Y', 'K'].includes(item.color)) return null;
      const n = Number(item.number);
      if (!Number.isInteger(n) || n < 1 || n > 13) return null;
      return { color: item.color, number: n, isFakeOkey: false, lowConf: item.confidence === 'low' };
    })
    .filter(Boolean);

  const notesArr = [];
  if (fellBack) notesArr.push(`Yedek model kullanıldı: ${usedModel}`);
  if (parsed.notes) notesArr.push(parsed.notes);

  return {
    tiles,
    usedModel,
    notes: notesArr.join(' · '),
  };
}
