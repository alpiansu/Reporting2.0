import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import logger from "../../config/logger.js";
import { apiResponse } from "../../utils/index.js";
import cetakNrbService from "./cetak_nrb.service.js";
import { batchCsvTemplate } from "../../utils/batch-print.helper.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_DIR = path.join(__dirname, "../../output/nrb");

export const processCetakNrb = async (req, res) => {
  try {
    const { cabang, store, bukti_no, source = "wrc", tanggal } = req.body;
    const username = req.user?.username || "system";

    if (!bukti_no) return apiResponse.badRequest(res, "Bukti No is required");
    if (!store) return apiResponse.badRequest(res, "Store selection is required");
    if (!cabang) return apiResponse.badRequest(res, "Cabang is required");
    if (!source || !["wrc", "store"].includes(source)) {
      return apiResponse.badRequest(res, "Source must be 'wrc' or 'store'");
    }
    // Cetak langsung ke DB toko hanya boleh dilakukan superadmin.
    if (source === "store" && req.user?.role !== "superadmin") {
      return apiResponse.error(res, "Direct store access is limited to superadmin", 403);
    }
    if (source === "wrc" && !tanggal) {
      return apiResponse.badRequest(res, "Tanggal is required for WRC source");
    }

    logger.info(`[cetak_nrb] Request: bukti_no=${bukti_no}, store=${store}, source=${source}, user=${username}`);

    const result = await cetakNrbService.processCetakNrb({
      cabang,
      store,
      bukti_no,
      source,
      tanggal,
      username,
    });

    if (result.success && result.filePath) {
      return res.download(result.filePath, result.fileName, (err) => {
        if (err) {
          logger.error(`[cetak_nrb] Download error: ${err.message}`);
          if (!res.headersSent) {
            return apiResponse.error(res, "Error downloading generated file");
          }
        }
      });
    } else {
      return apiResponse.error(res, result.message || "Failed to generate NRB document");
    }
  } catch (error) {
    logger.error(`[cetak_nrb] Error: ${error.message}`);
    return apiResponse.error(res, error.message);
  }
};

export const processBatchCetakNrb = async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return apiResponse.badRequest(res, "CSV file is required");
    }
    const source = ["store", "wrc"].includes(req.body.source) ? req.body.source : "wrc";
    const username = req.user?.username || "system";

    if (source === "store" && req.user?.role !== "superadmin") {
      return apiResponse.error(res, "Direct store access is limited to superadmin", 403);
    }

    logger.info(`[cetak_nrb] Batch: source=${source}, user=${username}, bytes=${req.file.size}`);

    const result = await cetakNrbService.processBatchCetakNrb(req.file.buffer, { source, username });
    return apiResponse.success(res, result);
  } catch (error) {
    // Kesalahan validasi file (cap baris, duplikat, field kosong, tanggal) → 400.
    const status = /Maksimal|Duplikat|kosong|tidak memiliki|format YYYY-MM-DD/i.test(error.message) ? 400 : 500;
    logger.error(`[cetak_nrb] Batch error: ${error.message}`);
    return apiResponse.error(res, error.message, status);
  }
};

export const downloadTemplate = async (req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="template_cetak_nrb.csv"');
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  return res.send(batchCsvTemplate());
};

export const downloadFile = async (req, res) => {
  try {
    const fileName = path.basename(req.params.fileName || "");
    // Kunci: hanya file di output/nrb dengan prefix NRB_ — cegah path traversal.
    if (!fileName.startsWith("NRB_")) {
      return apiResponse.notFound(res, "File not found");
    }
    const filePath = path.join(OUTPUT_DIR, fileName);
    if (!fs.existsSync(filePath)) {
      return apiResponse.notFound(res, "File not found");
    }
    return res.download(filePath, fileName);
  } catch (error) {
    logger.error(`[cetak_nrb] Download error: ${error.message}`);
    return apiResponse.error(res, error.message);
  }
};
