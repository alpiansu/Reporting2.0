/**
 * Routes for Cetak BPB module
 */
import express from "express";
import multer from "multer";
import * as cetakBpbController from "./cetak_bpb.controller.js";
import { authenticateJWT } from "../../middlewares/index.js";

const router = express.Router();

// Apply auth middleware to all routes
router.use(authenticateJWT);

// CSV upload batch (in-memory, pola sama dengan buat_rmb)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === "text/csv" || file.originalname.endsWith(".csv")) {
      cb(null, true);
    } else {
      cb(new Error("Only CSV files are allowed"));
    }
  },
});

/**
 * @route POST /api/cetak-bpb/process
 * @desc Process BPB printing (single, form) and download PDF
 * @access Private
 */
router.post("/process", cetakBpbController.processCetakBpb);

/**
 * @route POST /api/cetak-bpb/process-batch
 * @desc Process BPB batch via CSV and download ZIP (N PDF + Riwayat_Batch.csv)
 * @access Private
 */
router.post("/process-batch", upload.single("file"), cetakBpbController.processBatchCetakBpb);

/**
 * @route GET /api/cetak-bpb/template
 * @desc Download CSV template
 * @access Private
 */
router.get("/template", cetakBpbController.downloadTemplate);

/**
 * @route GET /api/cetak-bpb/download/:fileName
 * @desc Download a previously generated file
 * @access Private
 */
router.get("/download/:fileName", cetakBpbController.downloadFile);

export default router;
