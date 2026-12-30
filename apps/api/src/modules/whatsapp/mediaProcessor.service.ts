import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

const execFileAsync = promisify(execFile);

export interface ProcessedMediaResult {
  kind: 'audio' | 'image' | 'pdf' | 'document';
  transcript: string | null;
  extractedText: string | null;
  summary: string;
  structured?: {
    documentType?: string | null;
    partyName?: string | null;
    invoiceNumber?: string | null;
    amount?: number | null;
    items?: { name: string; quantity?: number; rate?: number; unit?: string }[];
  } | null;
}

export type MediaProcessorTestExecutor = (params: {
  buffer: Buffer;
  mimeType: string;
  filename?: string | null;
  caption?: string | null;
}) => Promise<ProcessedMediaResult>;

let customMediaExecutor: MediaProcessorTestExecutor | null = null;

export function setMediaProcessorExecutorForTests(executor: MediaProcessorTestExecutor | null): void {
  customMediaExecutor = executor;
}

function cleanMimeType(mimeType: string): string {
  return (mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
}

export class WhatsAppMediaProcessorService {
  static async processMedia(params: {
    buffer: Buffer;
    mimeType: string;
    filename?: string | null;
    caption?: string | null;
  }): Promise<ProcessedMediaResult> {
    if (customMediaExecutor) {
      return customMediaExecutor(params);
    }

    const mime = cleanMimeType(params.mimeType);
    if (mime.startsWith('audio/')) {
      return this.processAudio(params.buffer, mime);
    }
    if (mime.startsWith('image/')) {
      return this.processImage(params.buffer, mime, params.caption);
    }
    if (mime === 'application/pdf') {
      return this.processPdf(params.buffer, params.filename, params.caption);
    }
    return this.processTextDocument(params.buffer, mime, params.filename);
  }

  private static async processAudio(buffer: Buffer, mimeType: string): Promise<ProcessedMediaResult> {
    const provider = env.AI_PROVIDER;
    const apiKey = (env.AI_API_KEY || '').trim();
    if (provider === 'none' || !apiKey) {
      return {
        kind: 'audio',
        transcript: null,
        extractedText: null,
        summary: 'Voice note received, but AI speech transcription is not configured on the server.',
      };
    }

    try {
      if (provider === 'gemini') {
        const base = (env.AI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const url = `${base}/v1beta/models/${encodeURIComponent(env.AI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: 'Transcribe this voice message accurately in its original language (English, Hindi, or Hinglish). Return strictly JSON: { "transcript": string, "summary": string }.',
                  },
                  {
                    inlineData: {
                      mimeType,
                      data: buffer.toString('base64'),
                    },
                  },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
          }),
        });
        if (!res.ok) throw new Error(`Gemini audio transcription HTTP ${res.status}`);
        const json = (await res.json()) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        };
        const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
        const parsed = JSON.parse(rawText) as { transcript?: string; summary?: string };
        return {
          kind: 'audio',
          transcript: parsed.transcript?.trim() || null,
          extractedText: parsed.transcript?.trim() || null,
          summary: parsed.summary?.trim() || parsed.transcript?.trim() || 'Transcribed voice note.',
        };
      }

      // OpenAI / Groq Whisper transcription
      const defaultBase = provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1';
      const base = (env.AI_BASE_URL || defaultBase).replace(/\/+$/, '');
      const url = `${base.replace(/\/chat\/completions$/, '')}/audio/transcriptions`;
      const form = new FormData();
      const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : 'mp3';
      form.append('file', new Blob([buffer], { type: mimeType }), `voice.${ext}`);
      form.append('model', provider === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1');

      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });
      if (!res.ok) throw new Error(`${provider} Whisper HTTP ${res.status}`);
      const data = (await res.json()) as { text?: string };
      const transcript = data.text?.trim() || null;
      return {
        kind: 'audio',
        transcript,
        extractedText: transcript,
        summary: transcript || 'Voice note transcribed.',
      };
    } catch (err: unknown) {
      logger.warn({ err, mimeType }, 'Audio transcription failed');
      return {
        kind: 'audio',
        transcript: null,
        extractedText: null,
        summary: `Voice note received (${Math.round(buffer.length / 1024)} KB), could not transcribe automatically.`,
      };
    }
  }

  private static async processImage(
    buffer: Buffer,
    mimeType: string,
    caption?: string | null
  ): Promise<ProcessedMediaResult> {
    const provider = env.AI_PROVIDER;
    const apiKey = (env.AI_API_KEY || '').trim();
    if (provider === 'none' || !apiKey) {
      return {
        kind: 'image',
        transcript: null,
        extractedText: caption || null,
        summary: caption
          ? `Image received with caption: "${caption}". Configure AI_PROVIDER for automatic OCR extraction.`
          : 'Image received. Configure AI_PROVIDER for automatic bill/receipt OCR extraction.',
      };
    }

    const prompt = `Extract business information from this image (invoice, bill, payment receipt, UPI screenshot, or product list).
Return strictly JSON:
{
  "summary": string,
  "extractedText": string,
  "documentType": "invoice" | "payment_receipt" | "purchase_bill" | "product_sheet" | "other",
  "partyName": string | null,
  "invoiceNumber": string | null,
  "amount": number | null,
  "items": [{"name": string, "quantity": number, "rate": number, "unit": string}]
}`;

    try {
      let rawJsonStr = '{}';
      if (provider === 'gemini') {
        const base = (env.AI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const url = `${base}/v1beta/models/${encodeURIComponent(env.AI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: caption ? `${prompt}\nCaption: ${caption}` : prompt },
                  { inlineData: { mimeType, data: buffer.toString('base64') } },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
          }),
        });
        if (!res.ok) throw new Error(`Gemini vision HTTP ${res.status}`);
        const json = (await res.json()) as {
          candidates?: { content?: { parts?: { text?: string }[] } }[];
        };
        rawJsonStr = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
      } else {
        const defaultBase = provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://api.openai.com/v1';
        const base = (env.AI_BASE_URL || defaultBase).replace(/\/+$/, '');
        const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: env.AI_MODEL,
            temperature: 0.1,
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: caption ? `${prompt}\nCaption: ${caption}` : prompt },
                  { type: 'image_url', image_url: { url: `data:${mimeType};base64,${buffer.toString('base64')}` } },
                ],
              },
            ],
          }),
        });
        if (!res.ok) throw new Error(`Vision API HTTP ${res.status}`);
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        rawJsonStr = data.choices?.[0]?.message?.content ?? '{}';
      }

      const parsed = JSON.parse(rawJsonStr.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()) as {
        summary?: string;
        extractedText?: string;
        documentType?: string;
        partyName?: string | null;
        invoiceNumber?: string | null;
        amount?: number | null;
        items?: { name: string; quantity?: number; rate?: number; unit?: string }[];
      };

      return {
        kind: 'image',
        transcript: null,
        extractedText: parsed.extractedText ?? parsed.summary ?? null,
        summary: parsed.summary || 'Image analyzed.',
        structured: {
          documentType: parsed.documentType ?? null,
          partyName: parsed.partyName ?? null,
          invoiceNumber: parsed.invoiceNumber ?? null,
          amount: typeof parsed.amount === 'number' ? parsed.amount : null,
          items: Array.isArray(parsed.items) ? parsed.items : undefined,
        },
      };
    } catch (err: unknown) {
      logger.warn({ err, mimeType }, 'Image analysis failed');
      return {
        kind: 'image',
        transcript: null,
        extractedText: caption || null,
        summary: 'Image attachment stored. Automatic extraction could not complete.',
      };
    }
  }

  private static async extractPdfTextViaPoppler(buffer: Buffer): Promise<string | null> {
    const tmpFile = path.join(os.tmpdir(), `insightloop-pdf-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- reason: tmpFile is generated strictly inside os.tmpdir() with a random temp filename
      await fs.writeFile(tmpFile, buffer);
      const { stdout } = await execFileAsync('pdftotext', ['-layout', tmpFile, '-'], {
        maxBuffer: 2 * 1024 * 1024,
        timeout: 10000,
      });
      return stdout.trim() || null;
    } catch {
      // SILENT-FALLBACK-REASON: pdftotext may be absent or fail on scanned PDFs; falls back cleanly
      return null;
    } finally {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- reason: cleaning up temporary file created inside os.tmpdir()
      await fs.unlink(tmpFile).catch(() => {
        // SILENT-FALLBACK-REASON: Best-effort temp file cleanup
      });
    }
  }

  private static async processPdf(
    buffer: Buffer,
    filename?: string | null,
    caption?: string | null
  ): Promise<ProcessedMediaResult> {
    const rawPdfText = await this.extractPdfTextViaPoppler(buffer);
    const provider = env.AI_PROVIDER;
    const apiKey = (env.AI_API_KEY || '').trim();

    if (provider === 'gemini' && apiKey) {
      try {
        const base = (env.AI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
        const url = `${base}/v1beta/models/${encodeURIComponent(env.AI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `Extract business details from this PDF document (${filename || 'document.pdf'}). Return strictly JSON: { "summary": string, "documentType": string, "partyName": string|null, "invoiceNumber": string|null, "amount": number|null, "items": [{"name": string, "quantity": number, "rate": number, "unit": string}] }.${caption ? `\nUser note: ${caption}` : ''}`,
                  },
                  { inlineData: { mimeType: 'application/pdf', data: buffer.toString('base64') } },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
          }),
        });
        if (res.ok) {
          const json = (await res.json()) as {
            candidates?: { content?: { parts?: { text?: string }[] } }[];
          };
          const parsed = JSON.parse(json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}') as {
            summary?: string;
            documentType?: string;
            partyName?: string | null;
            invoiceNumber?: string | null;
            amount?: number | null;
            items?: { name: string; quantity?: number; rate?: number; unit?: string }[];
          };
          return {
            kind: 'pdf',
            transcript: null,
            extractedText: rawPdfText || parsed.summary || null,
            summary: parsed.summary || `Extracted PDF (${filename || 'document.pdf'})`,
            structured: {
              documentType: parsed.documentType ?? null,
              partyName: parsed.partyName ?? null,
              invoiceNumber: parsed.invoiceNumber ?? null,
              amount: typeof parsed.amount === 'number' ? parsed.amount : null,
              items: Array.isArray(parsed.items) ? parsed.items : undefined,
            },
          };
        }
      } catch (err: unknown) {
        logger.warn({ err, filename }, 'Gemini PDF extraction failed; falling back to text extraction');
      }
    }

    const preview = rawPdfText ? rawPdfText.slice(0, 1200) : null;
    const amountMatch = rawPdfText ? /(?:grand\s*total|total|amount|₹|rs\.?)\s*[:-]?\s*(\d[\d,]*\.?\d{0,2})/i.exec(rawPdfText) : null;
    const invoiceMatch = rawPdfText ? /\b(INV[-/]\d{4}[-/]\d+|BILL[-/]\d+)\b/i.exec(rawPdfText) : null;

    return {
      kind: 'pdf',
      transcript: null,
      extractedText: preview,
      summary: preview
        ? `PDF "${filename || 'document.pdf'}" extracted (${rawPdfText!.length} chars).`
        : `PDF "${filename || 'document.pdf'}" stored (${Math.round(buffer.length / 1024)} KB).`,
      structured: {
        documentType: 'pdf_document',
        invoiceNumber: invoiceMatch?.[1] ?? null,
        amount: amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : null,
      },
    };
  }

  private static processTextDocument(
    buffer: Buffer,
    mimeType: string,
    filename?: string | null
  ): ProcessedMediaResult {
    if (mimeType === 'text/plain' || mimeType === 'text/csv') {
      const text = buffer.toString('utf8').slice(0, 4000).trim();
      const lines = text.split(/\r?\n/).filter(Boolean);
      return {
        kind: 'document',
        transcript: null,
        extractedText: text,
        summary: `Document "${filename || 'file'}" (${lines.length} lines) loaded for review.`,
      };
    }
    return {
      kind: 'document',
      transcript: null,
      extractedText: null,
      summary: `Document "${filename || 'file'}" (${mimeType}, ${Math.round(buffer.length / 1024)} KB) stored.`,
    };
  }
}
