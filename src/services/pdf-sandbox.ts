import { Daytona } from '@daytona/sdk';

const MAX_EXTRACTED_CHARS = 18000;

export interface PdfExtractionResult {
  pages: number;
  text: string;
  truncated: boolean;
}

function getDaytonaClient(): Daytona {
  const apiKey = process.env.DAYTONA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('DAYTONA_API_KEY is missing');
  }
  return new Daytona({ apiKey });
}

function parseLastJsonLine(raw: string): { pages?: number; text?: string; error?: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]) as { pages?: number; text?: string; error?: string };
    } catch {
      // keep scanning backwards for the JSON payload
    }
  }

  throw new Error(`Invalid JSON from PDF extractor: ${raw.slice(0, 300)}`);
}

export async function extractPdfTextInDaytona(
  pdfBuffer: Buffer,
  fileName = 'document.pdf'
): Promise<PdfExtractionResult> {
  const daytona = getDaytonaClient();
  const sandbox = await daytona.v0.create({ language: 'python' });

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'document.pdf';
  const remotePdfPath = `/tmp/${safeName}`;
  const remoteScriptPath = '/tmp/extract_pdf.py';

  const pythonScript = `
import json, subprocess, sys

path = sys.argv[1]
text = ""
pages = 0
errors = []

try:
    import pypdf
    reader = pypdf.PdfReader(path)
    pages = len(reader.pages)
    text = "\\n\\n".join((p.extract_text() or "") for p in reader.pages)
except Exception as e:
    errors.append(f"pypdf: {e}")

if not text.strip():
    try:
        res = subprocess.run(["pdftotext", path, "-"], capture_output=True, text=True, timeout=30)
        if res.returncode == 0 and res.stdout.strip():
            text = res.stdout
        elif res.stderr.strip():
            errors.append(f"pdftotext: {res.stderr.strip()}")
    except Exception as e:
        errors.append(f"pdftotext_exec: {e}")

payload = {"pages": pages, "text": text.strip()}
if not text.strip() and errors:
    payload["error"] = "; ".join(errors)

print(json.dumps(payload))
`.trim();

  try {
    await sandbox.fs.uploadFile(pdfBuffer, remotePdfPath);
    await sandbox.fs.uploadFile(Buffer.from(pythonScript, 'utf8'), remoteScriptPath);

    const execRes = await sandbox.process.executeCommand(
      `python3 "${remoteScriptPath}" "${remotePdfPath}"`
    );
    const raw = String(execRes?.result ?? '').trim();
    const parsed = parseLastJsonLine(raw);

    const fullText = (parsed.text ?? '').trim();
    const truncated = fullText.length > MAX_EXTRACTED_CHARS;

    return {
      pages: Number(parsed.pages ?? 0),
      text: truncated ? `${fullText.slice(0, MAX_EXTRACTED_CHARS)}\n\n[Truncated]` : fullText,
      truncated,
    };
  } finally {
    try {
      await sandbox.delete();
    } catch (cleanupErr) {
      console.warn('Daytona sandbox cleanup failed:', cleanupErr);
    }
  }
}
