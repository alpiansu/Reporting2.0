import mysql from "mysql2/promise";
import { PDFDocument, StandardFonts } from "pdf-lib";
import logger from "../../config/logger.js";
import config from "./cetak_bpb.config.js";
import dbStore from "../../config/db_store.js";
import storeService from "../store/storeService.js";
import WrcBulananService from "../../services/wrc.service.js";
import MCabangService from "../m_cabang/m_cabang.service.js";
import {
  parseBatchCsv,
  validateBatchRows,
  runWithLimit,
  buildSummaryCsv,
  zipFilesToBuffer,
  batchStamp,
} from "../../utils/batch-print.helper.js";

const wrcService = new WrcBulananService();
const mCabangService = new MCabangService();

class CetakBpbService {
  /**
   * Process BPB printing for exactly one store
   * @param {Object} params - { cabang, store, bukti_no, source, tanggal, username }
   */
  async processCetakBpb({ cabang, store, bukti_no, source = "wrc", tanggal, username }) {
    try {
      if (!store) {
        throw new Error("Store code must be specified");
      }
      if (!["store", "wrc"].includes(source)) {
        throw new Error("Source must be 'store' or 'wrc'");
      }

      const tableDate = source === "wrc" ? config.helpers.toTableDate(tanggal) : null;
      if (source === "wrc" && (!cabang || !tableDate)) {
        throw new Error("A valid cabang and transaction date are required for WRC source");
      }

      // 1. Identify target store
      const selectedStore = await storeService.getStoreByCode(store);

      if (!selectedStore) {
        throw new Error(`Store ${store} not found`);
      }

      logger.info(`Processing BPB print for store ${store} from ${source} by ${username}`);

      const result = source === "wrc"
        ? await this.processWrcBpb(cabang, selectedStore.storeCode, bukti_no, tableDate)
        : await this.processStoreBpb(selectedStore, bukti_no);
      
      if (!result.success) {
        throw new Error(result.error || "Failed to process BPB");
      }

      const pdfBytes = await this.generatePdfFile(
        selectedStore.storeCode,
        bukti_no,
        result.header,
        result.details,
      );

      return {
        success: true,
        pdfBytes,
        fileName: `BPB_${store}_${bukti_no}.pdf`,
      };
    } catch (error) {
      logger.error(`Failed to process Cetak BPB: ${error.message}`);
      throw error;
    }
  }

  /**
   * Process BPB for a single store
   */
  async processStoreBpb(store, bukti_no) {
    let pool;
    try {
      const storeInfo = await storeService.getStoreIPHost(store.storeCode);
      if (!storeInfo || !storeInfo.dbHost) {
        return { success: false, error: "Store IP not found" };
      }

      pool = await dbStore.createDbStore(storeInfo.dbHost);
      
      // Fetch Header
      const [headerRows] = await pool.query(config.queries.header, [bukti_no]);
      if (!headerRows || headerRows.length === 0) {
        return { success: false, error: `Bukti No ${bukti_no} tidak ditemukan di toko ${store.storeCode}` };
      }
      const header = headerRows[0];

      // Fetch Details
      const [details] = await pool.query(config.queries.detail, [bukti_no]);

      return { success: true, header, details: details || [] };
    } catch (error) {
      return { success: false, error: error.message };
    } finally {
      if (pool) await pool.end();
    }
  }

  async processWrcBpb(cabang, store, bukti_no, tableDate) {
    let pool;
    try {
      pool = await this.getWrcPool(cabang);
      const data = await this.queryWrcBpb(pool, store, bukti_no, tableDate);
      if (!data.header) return { success: false, error: `Bukti No ${bukti_no} tidak ditemukan di WRC toko ${store}` };
      return { success: true, ...data };
    } catch (error) {
      return { success: false, error: error.message };
    } finally {
      if (pool) await pool.end();
    }
  }

  /** Ambil pool WRC (dipakai alur single & batch, connectionLimit per group batch). */
  async getWrcPool(cabang, connectionLimit = 3) {
    const wrcConfig = await wrcService.getConnWRC(cabang);
    return mysql.createPool({ ...wrcConfig, connectionLimit });
  }

  /** Inti query WRC yang menerima pool — dipakai alur form (pool sendiri) dan batch (pool per group). */
  async queryWrcBpb(pool, store, bukti_no, tableDate) {
    const [headerRows] = await pool.query(config.queries.wrcHeader(tableDate), [
      store,
      bukti_no,
      store,
    ]);
    if (!headerRows || headerRows.length === 0) {
      return { header: null, details: [] };
    }

    const header = headerRows[0];
    // Nama counterparty non-supplier (kode cabang, awalan G) tidak ada di WRC —
    // ambil dari m_cabang milik kita (pola sama dengan cetak_nrb).
    if (!header.NAMA && header.SUPCO) {
      const cabang = await mCabangService.getCabangByCode(header.SUPCO);
      if (cabang) header.NAMA = cabang.namacab;
    }

    const [details] = await pool.query(config.queries.wrcDetail(tableDate), [bukti_no, store]);
    return { header, details: details || [] };
  }

  /**
   * Cetak batch via CSV (sumber WRC atau DB toko, dipilih di form).
   * Baris gagal (bukti tak ditemukan) tetap graceful — masuk laporan, batch selesai.
   * @returns {Object} { fileName, total, success, failed, failures }
   */
  async processBatchCetakBpb(csvBuffer, { source = "wrc", username }) {
    const { maxRows, concurrencyLimit } = config.batchProcessing;
    const records = await parseBatchCsv(csvBuffer);

    const { ok, errors, rows } = validateBatchRows(records, {
      toTableDate: config.helpers.toTableDate,
      source,
      maxRows,
    });
    if (!ok) {
      throw new Error(errors.join(" | "));
    }

    // Resolve KDCAB per toko untuk sumber WRC; gagal resolve = baris-barisnya gagal.
    const wrcRows = source === "wrc" ? rows : [];
    const storeRows = source === "store" ? rows : [];
    const kdcabMap = new Map();
    if (wrcRows.length > 0) {
      const unique = [...new Set(wrcRows.map((r) => r.kdtk))];
      const stores = await storeService.getStoresByCodes(unique);
      for (const s of stores) {
        const b = String(s.branch || "").trim().toUpperCase();
        if (b) kdcabMap.set(s.storeCode, b);
      }
    }

    const results = new Map(); // row.line → hasil

    // Stage A: baris DB toko — koneksi per toko, concurrency = concurrencyLimit.
    for (const row of storeRows) {
      results.set(row.line, { ...row, kdcab: "", status: "SUKSES", message: "" });
    }
    await runWithLimit(storeRows, concurrencyLimit, async (row) => {
      const res = results.get(row.line);
      const storeObj = await storeService.getStoreByCode(row.kdtk);
      if (!storeObj) {
        res.status = "GAGAL";
        res.message = `Toko ${row.kdtk} tidak ditemukan`;
        return;
      }
      try {
        const storeInfo = await storeService.getStoreIPHost(storeObj.storeCode);
        if (!storeInfo || !storeInfo.dbHost) {
          res.status = "GAGAL";
          res.message = "Store IP not found";
          return;
        }
        const pool = await dbStore.createDbStore(storeInfo.dbHost);
        try {
          const [headerRows] = await pool.query(config.queries.header, [row.buktiNo]);
          if (!headerRows || headerRows.length === 0) {
            res.status = "GAGAL";
            res.message = `Bukti No ${row.buktiNo} tidak ditemukan di toko ${row.kdtk}`;
            return;
          }
          const [details] = await pool.query(config.queries.detail, [row.buktiNo]);
          const pdfBytes = await this.generatePdfFile(
            storeObj.storeCode,
            row.buktiNo,
            headerRows[0],
            details || [],
          );
          res.pdfFile = `BPB_${row.kdtk}_${row.buktiNo}.pdf`;
          res.pdfBytes = pdfBytes;
        } finally {
          await pool.end();
        }
      } catch (error) {
        res.status = "GAGAL";
        res.message = error.message;
      }
    });

    // Stage B: baris WRC — per group (kdcab, tanggal) satu pool connectionLimit:5,
    // isi group jalan paralel. Group selesai → pool di-close, group berikutnya.
    if (wrcRows.length > 0) {
      const groups = new Map();
      for (const row of wrcRows) {
        const kdcab = kdcabMap.get(row.kdtk);
        results.set(row.line, { ...row, kdcab: kdcab || "", status: "SUKSES", message: "" });
        if (!kdcab) {
          const res = results.get(row.line);
          res.status = "GAGAL";
          res.message = `Cabang (KDCAB) untuk toko ${row.kdtk} tidak ditemukan di master`;
          continue;
        }
        const tableDate = config.helpers.toTableDate(row.tanggal);
        const key = `${kdcab}|${tableDate}`;
        if (!groups.has(key)) groups.set(key, { kdcab, tableDate, rows: [] });
        groups.get(key).rows.push(row);
      }

      for (const group of groups.values()) {
        let pool;
        try {
          pool = await this.getWrcPool(group.kdcab, 5);
        } catch (error) {
          // Kegagalan koneksi WRC level group (cabang tanpa konfig WRC / EDP down)
          // tidak boleh menjatuhkan seluruh batch — semua baris group ini ditandai gagal, group lanjut.
          logger.error(`[cetak_bpb] WRC group ${group.kdcab} gagal buka pool: ${error.message}`);
          for (const row of group.rows) {
            const res = results.get(row.line);
            res.status = "GAGAL";
            res.message = `Gagal koneksi WRC cabang ${group.kdcab}: ${error.message}`;
          }
          continue;
        }
        try {
          await runWithLimit(group.rows, 5, async (row) => {
            const res = results.get(row.line);
            try {
              const data = await this.queryWrcBpb(pool, row.kdtk, row.buktiNo, group.tableDate);
              if (!data.header) {
                res.status = "GAGAL";
                res.message = `Bukti No ${row.buktiNo} tidak ditemukan di WRC toko ${row.kdtk}`;
                return;
              }
              const pdfBytes = await this.generatePdfFile(
                row.kdtk,
                row.buktiNo,
                data.header,
                data.details,
              );
              res.pdfFile = `BPB_${row.kdtk}_${row.buktiNo}.pdf`;
              res.pdfBytes = pdfBytes;
            } catch (error) {
              res.status = "GAGAL";
              res.message = error.message;
            }
          });
        } finally {
          if (pool) await pool.end();
        }
      }
    }

    const allResults = [...results.values()];
    const successCount = allResults.filter((r) => r.status === "SUKSES" && r.pdfFile).length;
    // Baris SUKSES tanpa PDF = bug internal, anggap gagal agar tidak hilang dari laporan.
    for (const r of allResults) {
      if (r.status === "SUKSES" && !r.pdfFile) {
        r.status = "GAGAL";
        r.message = r.message || "PDF tidak berhasil dibuat";
      }
    }

    const files = allResults
      .filter((r) => r.pdfBytes)
      .map((r) => ({ name: r.pdfFile, buffer: r.pdfBytes }));
    files.push({ name: "Riwayat_Batch.csv", buffer: Buffer.from(buildSummaryCsv(allResults)) });

    const zipBuffer = await zipFilesToBuffer(files);

    logger.info(
      `[cetak_bpb] Batch done by ${username}: ${successCount}/${allResults.length} sukses`,
    );

    return {
      fileName: `BPB_BATCH_${batchStamp()}.zip`,
      zipBuffer,
      total: allResults.length,
      success: successCount,
      failed: allResults.length - successCount,
      failures: allResults
        .filter((r) => r.status === "GAGAL")
        .map((r) => ({ line: r.line, kdtk: r.kdtk, buktiNo: r.buktiNo, reason: r.message })),
    };
  }

  /**
   * PDF Generation logic
   */
  async generatePdfFile(kdtk, bukti_no, header, details) {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const formatDate = (d) => {
      if (!d) return "";
      const s = typeof d === "string" ? d.substring(0, 10) : d.toISOString().substring(0, 10);
      const [y, m, day] = s.split("-");
      return `${day}/${m}/${y}`;
    };

    // Calculate totals
    let totalBKP = 0, totalNonBKP = 0, totalDisc5 = 0, totalDPP = 0, totalPPN = 0, totalDPPPPN = 0;
    for (const d of details) {
      const jumlah = Number(d.JUMLAH) || 0;
      const ppn = Number(d.PPN) || 0;
      const total = Number(d.TOTAL) || 0;
      const disc5 = Number(d.DISC_05) || 0;
      if (d.SUB_BKP === "Y") totalBKP += jumlah;
      else totalNonBKP += jumlah;
      totalDisc5 += disc5;
      totalDPP += jumlah;
      totalPPN += ppn;
      totalDPPPPN += total;
    }

    const now = new Date();

    let page;
    let currentY;
    const drawPageHeader = () => {
      page = pdfDoc.addPage([595.28, 841.89]);
      const { width, height } = page.getSize();
      const topY = height - 50;
      page.drawText("BUKTI PENGIRIMAN/PENERIMAAN BARANG", {
        x: 146, y: height - 17, size: 12, font: fontBold,
      });
      page.drawText(header.TOKO || "", { x: 20, y: topY, size: 9, font: fontBold });
      page.drawText(`Kode - Nama Supplier  : ${header.SUPCO || ""}`, { x: 20, y: topY - 15, size: 9, font });
      page.drawText(`NamaSupplier               : ${(header.NAMA || "").slice(0, 30)}`, { x: 20, y: topY - 30, size: 9, font });

      const drawRightLabel = (label, value, yOffset, valueX = 326) => {
        page.drawText(label, { x: 264, y: topY - yOffset, size: 9, font });
        page.drawText(`: ${value}`, { x: valueX, y: topY - yOffset, size: 9, font });
      };

      page.drawText("No. Ref Ba SK", { x: 264, y: topY, size: 9, font });
      page.drawText(":", { x: 326, y: topY, size: 9, font });
      page.drawText("/", { x: 387, y: topY, size: 9, font });
      drawRightLabel("No. Ref PB", `${header.INVNO || ""} / ${formatDate(header.INV_DATE)}`, 15);
      drawRightLabel("No. Ref SJ", `${header.PO_NO || ""} ${header.PO_DATE && header.PO_DATE !== "0000-00-00" ? "/ " + formatDate(header.PO_DATE) : ""}`, 30);
      drawRightLabel("No.", bukti_no || "", 45);
      page.drawText(`Tgl Cetak : ${formatDate(now)}`, { x: 466, y: topY, size: 9, font });
      page.drawText(`Pk. Cetak : ${now.toTimeString().substring(0, 8)}`, { x: 466, y: topY - 15, size: 9, font });
      page.drawLine({ start: { x: 20, y: topY - 55 }, end: { x: width - 30, y: topY - 55 }, thickness: 1.2 });
      page.drawText("Dengan Rincian Sbb:", { x: 25, y: topY - 70, size: 9, font });

      currentY = topY - 85;
      page.drawText("No", { x: 25, y: currentY, size: 9, font });
      page.drawText("Prdcd - Nama Barang", { x: 50, y: currentY, size: 9, font });
      page.drawText("Kuantitas", { x: 360, y: currentY, size: 9, font });
      page.drawText("Jumlah", { x: 450, y: currentY, size: 9, font });
      currentY -= 12;
    };

    drawPageHeader();

    // Table Content
    let no = 1;
    for (const d of details) {
      if (currentY < 330) {
        page.drawText("...lanjutan", { x: 510, y: currentY, size: 7, font });
        drawPageHeader();
      }

      page.drawText(String(no), { x: 25, y: currentY, size: 9, font });
      page.drawText(`${d.PLU || ""} - ${(d.DESKRIPSI || "").toUpperCase()}`, { x: 50, y: currentY, size: 9, font });
      
      const qtyStr = String(d.TERIMA || 0);
      const jmlStr = (Number(d.JUMLAH) || 0).toLocaleString("id-ID");
      
      page.drawText(qtyStr, { x: 400 - font.widthOfTextAtSize(qtyStr, 9), y: currentY, size: 9, font });
      page.drawText(jmlStr, { x: 483 - font.widthOfTextAtSize(jmlStr, 9), y: currentY, size: 9, font });

      currentY -= 12;
      no++;
    }

    // Footer Totals
    const { width } = page.getSize();
    currentY -= 6;
    page.drawText("Total:", { x: 25, y: currentY, size: 9, font });
    const totalTerima = details.reduce((a, c) => a + (Number(c.TERIMA) || 0), 0);
    const totalJmlStr = details.reduce((a, c) => a + (Number(c.JUMLAH) || 0), 0).toLocaleString("id-ID");
    
    page.drawText(String(totalTerima), { x: 400 - font.widthOfTextAtSize(String(totalTerima), 9), y: currentY, size: 9, font });
    page.drawText(totalJmlStr, { x: 483 - font.widthOfTextAtSize(totalJmlStr, 9), y: currentY, size: 9, font });

    currentY -= 3;
    page.drawLine({ start: { x: 20, y: currentY }, end: { x: width - 30, y: currentY }, thickness: 1 });

    // Summary Section
    const sumY = currentY - 20;
    const drawSumLine = (label, value, offset) => {
      const valStr = value.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      page.drawText(label, { x: 20, y: sumY - offset, size: 9, font });
      page.drawText(":", { x: 75, y: sumY - offset, size: 9, font });
      page.drawText(valStr, { x: 145 - font.widthOfTextAtSize(valStr, 9), y: sumY - offset, size: 9, font });
    };

    drawSumLine("BKP", totalBKP, 0);
    drawSumLine("Non BKP", totalNonBKP, 14);
    drawSumLine("Discount", totalDisc5, 28);
    drawSumLine("DPP", totalDPP, 42);
    drawSumLine("PPN", totalPPN, 56);
    drawSumLine("DPP + PPN", totalDPPPPN, 70);

    // Signature
    currentY = sumY - 95;
    page.drawText("Chief of Store/SSL", { x: 87, y: currentY, size: 9, font });
    page.drawText("Supplier/Delivery Driver", { x: 381, y: currentY, size: 9, font });
    
    currentY -= 70;
    page.drawLine({ start: { x: 68, y: currentY }, end: { x: 180, y: currentY }, thickness: 0.5 });
    page.drawLine({ start: { x: 373, y: currentY }, end: { x: 488, y: currentY }, thickness: 0.5 });

    // Footer Footnote
    currentY -= 15;
    page.drawLine({ start: { x: 20, y: currentY }, end: { x: width - 30, y: currentY }, thickness: 1 });
    page.drawText("Bukti Penerimaan/Pengiriman Barang dan Berita Acara Selisih Kurang (jika ada) Wajib Dilampirkan Pada Saat Penagihan", {
      x: 52, y: currentY - 15, size: 9, font,
    });

    // Save
    return pdfDoc.save();
  }
}

export default new CetakBpbService();
