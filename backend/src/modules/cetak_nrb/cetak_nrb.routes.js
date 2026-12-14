import express from "express";
import multer from "multer";
import * as cetakNrbController from "./cetak_nrb.controller.js";
import { authenticateJWT } from "../../middlewares/index.js";

const router = express.Router();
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

router.post("/process", cetakNrbController.processCetakNrb);
router.post("/process-batch", upload.single("file"), cetakNrbController.processBatchCetakNrb);
router.get("/template", cetakNrbController.downloadTemplate);
router.get("/download/:fileName", cetakNrbController.downloadFile);

export default router;
