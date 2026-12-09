import mysql from "mysql2/promise";
import { PDFDocument, StandardFonts } from "pdf-lib";
import logger from "../../config/logger.js";
import config from "./cetak_bpb.config.js";
import dbStore from "../../config/db_store.js";
import storeService from "../store/storeService.js";
import WrcBulananService from "../../services/wrc.service.js";
import MCabangService from "../m_cabang/m_cabang.service.js";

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
      const wrcService = new WrcBulananService();
      const wrcConfig = await wrcService.getConnWRC(cabang);
      pool = mysql.createPool({ ...wrcConfig, connectionLimit: 3 });

      const [headerRows] = await pool.query(config.queries.wrcHeader(tableDate), [
        store,
        bukti_no,
        store,
      ]);
      if (!headerRows || headerRows.length === 0) {
        return { success: false, error: `Bukti No ${bukti_no} tidak ditemukan di WRC toko ${store}` };
      }

      const header = headerRows[0];
      // Nama counterparty non-supplier (kode cabang, awalan G) tidak ada di WRC —
      // ambil dari m_cabang milik kita (pola sama dengan cetak_nrb).
      if (!header.NAMA && header.SUPCO) {
        const cabang = await mCabangService.getCabangByCode(header.SUPCO);
        if (cabang) header.NAMA = cabang.namacab;
      }

      const [details] = await pool.query(config.queries.wrcDetail(tableDate), [bukti_no, store]);
      return { success: true, header, details: details || [] };
    } catch (error) {
      return { success: false, error: error.message };
    } finally {
      if (pool) await pool.end();
    }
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
