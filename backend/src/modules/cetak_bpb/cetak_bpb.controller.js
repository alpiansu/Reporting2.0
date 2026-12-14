/**
 * Controller for Cetak BPB module
 */
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import logger from "../../config/logger.js";
import { apiResponse } from "../../utils/index.js";
import cetakBpbService from "./cetak_bpb.service.js";
import config from "./cetak_bpb.config.js";
import { batchCsvTemplate } from "../../utils/batch-print.helper.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.join(__dirname, "../../output/bpb");

/**
 * Process BPB printing and return file download
 * POST /api/cetak-bpb/process
 */
export const processCetakBpb = async (req, res) => {
  try {
    const { cabang, store, bukti_no, source = "wrc", tanggal } = req.body;
    const username = req.user?.username || "system";

    if (!bukti_no) {
      return apiResponse.badRequest(res, "Bukti No is required");
    }

    if (!store) {
        return apiResponse.badRequest(res, "Store selection is required");
    }
    if (!["store", "wrc"].includes(source)) {
      return apiResponse.badRequest(res, "Source must be 'store' or 'wrc'");
    }
    // Cetak langsung ke DB toko hanya boleh dilakukan superadmin.
    if (source === "store" && req.user?.role !== "superadmin") {
      return apiResponse.error(res, "Direct store access is limited to superadmin", 403);
    }
    if (source === "wrc" && !cabang) {
      return apiResponse.badRequest(res, "Cabang is required for WRC source");
    }
    if (source === "wrc" && !config.helpers.toTableDate(tanggal)) {
      return apiResponse.badRequest(res, "A valid transaction date is required for WRC source");
    }

    logger.info(`Starting BPB print process: bukti_no=${bukti_no}, store=${store}, source=${source}, user=${username}`);

    // Call service and wait for completion to send file directly
    const result = await cetakBpbService.processCetakBpb({
      cabang,
      store,
      bukti_no,
      source,
      tanggal,
      username,
    });

    if (result.success && result.pdfBytes) {
        return res.type("application/pdf").attachment(result.fileName).send(Buffer.from(result.pdfBytes));
    } else {
        return apiResponse.error(res, result.message || "No BPB documents found for the given criteria");
    }
  } catch (error) {
    logger.error(`Error in processCetakBpb: ${error.message}`);
    return apiResponse.error(res, error.message);
  }
};

/**
 * Process batch BPB printing via CSV, return summary + ZIP file name
 * POST /api/cetak-bpb/process-batch (multipart: file, source)
 */
export const processBatchCetakBpb = async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return apiResponse.badRequest(res, "CSV file is required");
    }
    const source = ["store", "wrc"].includes(req.body.source) ? req.body.source : "wrc";
    const username = req.user?.username || "system";

    // DB toko langsung hanya superadmin (rule sama dengan alur form).
    if (source === "store" && req.user?.role !== "superadmin") {
      return apiResponse.error(res, "Direct store access is limited to superadmin", 403);
    }

    logger.info(`Starting BPB batch process: source=${source}, user=${username}, bytes=${req.file.size}`);

    const result = await cetakBpbService.processBatchCetakBpb(req.file.buffer, { source, username });

    // Service return ZIP in-memory; controller persist ke output/bpb agar /download tetap usable.
    const outDir = path.join(__dirname, "../../output/bpb");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, result.fileName), result.zipBuffer);
    delete result.zipBuffer; // jangan kirim buffer ke client — download lewat /download/:fileName

    return apiResponse.success(res, result);
  } catch (error) {
    // Kesalahan validasi file (cap baris, duplikat, field kosong) → 400.
    const status = error.message.match(/Maksimal|Duplikat|kosong|tidak memiliki|format YYYY-MM-DD/i) ? 400 : 500;
    logger.error(`Error in processBatchCetakBpb: ${error.message}`);
    return apiResponse.error(res, error.message, status);
  }
};

/**
 * Download CSV template untuk batch
 * GET /api/cetak-bpb/template
 */
export const downloadTemplate = async (req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="template_cetak_bpb.csv"');
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  return res.send(batchCsvTemplate());
};

/**
 * Download a previously generated file by name
 * GET /api/cetak-bpb/download/:fileName
 */
export const downloadFile = async (req, res) => {
  try {
    const fileName = path.basename(req.params.fileName || "");
    // Kunci: hanya file di output/bpb dengan prefix BPB_ — cegah path traversal.
    if (!fileName.startsWith("BPB_")) {
      return apiResponse.notFound(res, "File not found");
    }
    const filePath = path.join(OUTPUT_DIR, fileName);

    if (!fs.existsSync(filePath)) {
      return apiResponse.notFound(res, "File not found");
    }

    return res.download(filePath, fileName);
  } catch (error) {
    logger.error(`Error in downloadFile: ${error.message}`);
    return apiResponse.error(res, error.message);
  }
};
