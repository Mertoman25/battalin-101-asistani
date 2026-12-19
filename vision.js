// Gemini Vision tile scanner for 101 Okey Assistant
// Uses the current Interactions API (v1beta/interactions) with strict JSON Schema structured output.

export const GEMINI_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Ücretsiz · ~20-25 tarama/gün)' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Ücretsiz · Yüksek kota)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Ücretli API gerekir)' },
];

export async function compressImageToBase64(file, maxDim = 1600, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Görsel okunamadı.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Görsel yüklenemedi.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.split(',')[1];
        resolve({ base64, mimeType: 'image/jpeg', previewUrl: dataUrl });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function extractOutputText(json) {
  // Handle Interactions API REST response: steps[].type === 'model_output' -> content[].text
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

export async function scanRackWithGemini(base64, mimeType, apiKey, modelId = 'gemini-4-hydrogen') {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Kamera tarama için Ayarlar sekmesinden Gemini API anahtarını girmen gerekiyor.');
  }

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

  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions';
  const body = {
    model: modelId || 'gemini-4-hydrogen',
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
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey.trim(),
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let errText = '';
    try {
      const errJson = await res.json();
      errText = errJson?.error?.message || JSON.stringify(errJson);
    } catch {
      errText = await res.text();
    }
    throw new Error(`Gemini API hatası (${res.status}): ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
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

  return {
    tiles,
    notes: parsed.notes || '',
  };
}
