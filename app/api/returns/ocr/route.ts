import { NextRequest, NextResponse } from "next/server";
import { createWorker } from "tesseract.js";
import path from "path";
import sharp from "sharp";
import prisma from "@/lib/prisma";
import { lookupReturnOrder } from "@/app/actions/returns";

export const runtime = "nodejs";

// Cache worker instance to eliminate cold-start lag on repeated scans
let workerPromise: Promise<any> | null = null;

async function getTesseractWorker() {
  if (!workerPromise) {
    const workerPath = path.join(
      process.cwd(),
      "node_modules",
      "tesseract.js",
      "src",
      "worker-script",
      "node",
      "index.js"
    );
    workerPromise = createWorker("eng", 1, {
      workerPath,
    }).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

function sanitizeOcrDigits(str: string): string {
  return str
    .replace(/[OoQqD]/g, "0")
    .replace(/[Il|i!]/g, "1")
    .replace(/[B]/g, "8")
    .replace(/[Ss]/g, "5")
    .replace(/[Zz]/g, "2");
}

function extractCandidates(text: string): string[] {
  if (!text) return [];
  const candidates: string[] = [];

  const addCandidate = (val: string) => {
    const clean = val.trim();
    if (clean && clean.length >= 6 && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  // 1. Amazon Order ID: 3-7-7 format (e.g. 405-6052264-6554764)
  const amazonMatches = text.matchAll(/\b([0-9OIl]{3})\s*[-–—.]\s*([0-9OIl]{7})\s*[-–—.]\s*([0-9OIl]{7})\b/g);
  for (const m of amazonMatches) {
    const p1 = sanitizeOcrDigits(m[1]);
    const p2 = sanitizeOcrDigits(m[2]);
    const p3 = sanitizeOcrDigits(m[3]);
    if (/^\d{3}$/.test(p1) && /^\d{7}$/.test(p2) && /^\d{7}$/.test(p3)) {
      addCandidate(`${p1}-${p2}-${p3}`);
    }
  }

  // 2. Flipkart Order ID: Starts with OD or 0D followed by 16-22 digits
  const flipkartMatches = text.matchAll(/\b(?:OD|0D|od)\s*([0-9OIlBSZosiz]{14,22})\b/gi);
  for (const m of flipkartMatches) {
    const digits = sanitizeOcrDigits(m[1].replace(/\s+/g, ""));
    if (/^\d{14,22}$/.test(digits)) {
      addCandidate(`OD${digits}`);
    }
  }

  // 3. Flipkart AWBs: Starts with FMPC / FMPP / FK followed by alphanumeric
  const flipkartAwbMatches = text.matchAll(/\b(FMP[CP][A-Z0-9]{8,12}|FK[A-Z0-9]{8,14})\b/gi);
  for (const m of flipkartAwbMatches) {
    addCandidate(m[1].toUpperCase());
  }

  // 4. Meesho Order ID: 16-20 digits with optional _1 suffix (with OCR character correction)
  const meeshoMatches = text.matchAll(/\b([0-9OIlBSZosiz]{16,20})(?:[_\-\. ]?(\d+))?\b/g);
  for (const m of meeshoMatches) {
    const cleanDigits = sanitizeOcrDigits(m[1]);
    if (/^\d{16,20}$/.test(cleanDigits)) {
      const suffix = m[2] ? `_${m[2]}` : "_1";
      addCandidate(`${cleanDigits}${suffix}`);
      addCandidate(cleanDigits); // base candidate without suffix
    }
  }

  // 5. Labeled Order Detection (e.g. "Order ID: ...", "Sub-Order ID: ...", "Customer Order ID: ...")
  const labeledOrderMatches = text.matchAll(/(?:(?:sub[\s\-]*order|customer\s*order|order)\s*(?:id|no|number|#)?[\s.:;=\-]+)([A-Za-z0-9\-_]{8,30})/gi);
  for (const m of labeledOrderMatches) {
    const raw = m[1].trim();
    addCandidate(raw);
    const sanitized = sanitizeOcrDigits(raw);
    if (/^\d{16,20}$/.test(sanitized)) {
      addCandidate(`${sanitized}_1`);
      addCandidate(sanitized);
    }
  }

  // 6. Courier AWB / Tracking label detection (Delhivery 14-16 digits, Amazon 12 digits, or labeled AWB)
  const awbMatches = text.matchAll(/(?:(?:tracking|awb|waybill)\s*(?:id|no|number|#)?[\s.:;=\-]+)([A-Za-z0-9]{8,24})/gi);
  for (const m of awbMatches) {
    addCandidate(m[1].trim().toUpperCase());
  }

  // Delhivery 14xxxxxxxxxxxxxx (14 to 16 digits)
  const delhiveryMatches = text.matchAll(/\b(14[0-9OIl]{12,16})\b/g);
  for (const m of delhiveryMatches) {
    const digits = sanitizeOcrDigits(m[1]);
    if (/^\d{14,18}$/.test(digits)) {
      addCandidate(digits);
    }
  }

  // Amazon 12-digit courier tracking
  const amazonAwbMatches = text.matchAll(/\b(37[0-9OIl]{10})\b/g);
  for (const m of amazonAwbMatches) {
    const digits = sanitizeOcrDigits(m[1]);
    if (/^\d{12}$/.test(digits)) {
      addCandidate(digits);
    }
  }

  return candidates;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { image } = body;

    if (!image || typeof image !== "string") {
      return NextResponse.json(
        { success: false, error: "Image data is required for OCR scanning." },
        { status: 400 }
      );
    }

    // Convert base64 data URL to buffer
    const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
    const rawBuffer = Buffer.from(base64Data, "base64");

    // Fast image preprocessing with sharp (normalize contrast & size for instant Tesseract recognition)
    let processedBuffer = rawBuffer;
    try {
      let pipeline = sharp(rawBuffer);
      const meta = await pipeline.metadata();
      const width = meta.width || 800;

      // Keep width optimal (~900px): not too small to blur, not too large to lag CPU
      if (width < 600) {
        pipeline = pipeline.resize(Math.round(width * 2));
      } else if (width > 1200) {
        pipeline = pipeline.resize(1000);
      }

      processedBuffer = await pipeline
        .grayscale()
        .normalize()
        .sharpen({ sigma: 1 })
        .toBuffer();
    } catch {
      processedBuffer = rawBuffer;
    }

    const worker = await getTesseractWorker();
    const { data } = await worker.recognize(processedBuffer);
    const rawText = data.text || "";

    const candidates = extractCandidates(rawText);

    if (candidates.length === 0) {
      return NextResponse.json({
        success: false,
        error: "Order ID text detect nahi hua. Camera ko 'Order Id: ...' text ke bilkul samne rakhein.",
        rawText: rawText.slice(0, 300),
      });
    }

    // 1. Fast match in DB for any candidate (hits PostgreSQL B-Tree index)
    for (const candidate of candidates) {
      const lookup = await lookupReturnOrder(candidate);
      if (lookup.success && lookup.order) {
        return NextResponse.json({
          success: true,
          orderId: lookup.order.orderId,
          lookup,
          rawText: rawText.slice(0, 300),
        });
      }
    }

    // 2. Fuzzy fallback: If candidate is Amazon format (e.g. 405-6082264-6551764)
    for (const candidate of candidates) {
      const parts = candidate.split("-");
      if (parts.length === 3 && parts[0].length === 3 && parts[1].length === 7) {
        const potentialOrders = await prisma.dispatchedOrder.findMany({
          where: {
            channel: "AMAZON",
            OR: [
              { orderId: { startsWith: `${parts[0]}-` } },
              { orderId: { contains: parts[1] } },
              { orderId: { contains: parts[2] } },
            ],
          },
          take: 5,
        });

        for (const po of potentialOrders) {
          const diffs = [...po.orderId].filter((ch, i) => ch !== candidate[i]).length;
          if (diffs <= 3) {
            const lookup = await lookupReturnOrder(po.orderId);
            return NextResponse.json({
              success: true,
              orderId: po.orderId,
              lookup,
              fuzzyCorrectedFrom: candidate,
              rawText: rawText.slice(0, 300),
            });
          }
        }
      }
    }

    // 3. Fallback: Return primary candidate
    const primaryCandidate = candidates[0];
    const lookup = await lookupReturnOrder(primaryCandidate);

    return NextResponse.json({
      success: true,
      orderId: primaryCandidate,
      lookup,
      rawText: rawText.slice(0, 300),
    });
  } catch (error: any) {
    console.error("Returns OCR Error:", error);
    return NextResponse.json(
      { success: false, error: error.message || "Failed to process text OCR." },
      { status: 500 }
    );
  }
}

