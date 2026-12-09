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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
      username 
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
 * Download a previously generated file by name
 * GET /api/cetak-bpb/download/:fileName
 */
export const downloadFile = async (req, res) => {
    try {
        const { fileName } = req.params;
        const filePath = path.join(__dirname, "../../output/bpb", fileName);

        if (!fs.existsSync(filePath)) {
            return apiResponse.notFound(res, "File not found");
        }

        return res.download(filePath, fileName);
    } catch (error) {
        logger.error(`Error in downloadFile: ${error.message}`);
        return apiResponse.error(res, error.message);
    }
};
