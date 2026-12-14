/**
 * Helper bersama untuk cetak batch BPB/NRB via CSV.
 * Format CSV: KDTK,BUKTI_NO,TANGGAL — source (WRC/Toko) ditentukan lewat form, bukan kolom.
 */
import { Readable } from "stream";
import fs from "fs";
import csvParser from "csv-parser";
import archiver from "archiver";

export const BATCH_CSV_HEADERS = ["KDTK", "BUKTI_NO", "TANGGAL"];

/**
 * Parse buffer CSV menjadi [{ KDTK, BUKTI_NO, TANGGAL }].
 * Header dinormalisasi ke uppercase, value di-trim, BOM (Excel) diabaikan.
 */
export function parseBatchCsv(buffer) {
  return new Promise((resolve, reject) => {
    const records = [];
    Readable.from(buffer)
      .pipe(
        csvParser({
          mapHeaders: ({ header }) => {
            let h = String(header || "").trim();
            if (h.charCodeAt(0) === 0xfeff) h = h.slice(1);
            return h.toUpperCase();
          },
          mapValues: ({ value }) => String(value ?? "").trim(),
        }),
      )
      .on("data", (data) => records.push(data))
      .on("error", (err) => reject(new Error(`Error parsing CSV: ${err.message}`)))
      // Baris kosong di tengah file diprodusikan csv-parser sebagai objek kosong — buang.
      .on("end", () => resolve(records.filter((r) => Object.values(r).some((v) => v !== ""))));
  });
}

/**
 * Validasi baris batch. Masalah struktural (cap, duplikat, field kosong, tanggal)
 * = hard stop — user wajib perbaiki file. Kegagalan data (bukti tak ditemukan di DB)
 * ditangani saat proses, bukan di sini.
 * @returns {ok, errors: string[], rows: [{line, kdtk, buktiNo, tanggal, fail}]}
 */
export function validateBatchRows(records, { toTableDate, source, maxRows }) {
  const errors = [];
  const rows = [];
  const seen = new Map();

  if (records.length === 0) errors.push("File CSV tidak memiliki baris data");
  if (records.length > maxRows) {
    errors.push(
      `Maksimal ${maxRows} baris per file (ditemukan ${records.length}). Pecah data menjadi beberapa file CSV.`,
    );
  }

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const line = i + 2; // baris 1 = header
    const kdtk = String(r.KDTK || "").trim().toUpperCase();
    const buktiNo = String(r.BUKTI_NO || "").trim();
    const tanggal = String(r.TANGGAL || "").trim();
    if (!kdtk && !buktiNo && !tanggal) continue; // baris kosong

    let fail = null;
    if (!kdtk) fail = "KDTK kosong";
    if (!buktiNo) fail = fail || "BUKTI_NO kosong";
    if (source === "wrc" && !toTableDate(tanggal)) {
      fail = fail || "TANGGAL wajib format YYYY-MM-DD (sumber WRC)";
    }
    if (!fail && seen.has(`${kdtk}|${buktiNo}`)) {
      fail = `Duplikat dengan baris ${seen.get(`${kdtk}|${buktiNo}`)}`;
    } else if (!fail) {
      seen.set(`${kdtk}|${buktiNo}`, line);
    }

    if (fail) errors.push(`Baris ${line}: ${fail}`);
    rows.push({ line, kdtk, buktiNo, tanggal, fail });
  }

  // Pesan error dibatasi agar respons tidak membludak saat banyak baris bermasalah.
  const shown = errors.slice(0, 10);
  if (errors.length > 10) shown.push(`... dan ${errors.length - 10} baris lainnya bermasalah`);

  return {
    ok: errors.length === 0,
    errors: shown,
    rows,
  };
}

/**
 * Worker pool kecil: jalankan fn per item dengan concurrency tetap.
 * Tanpa dependensi eksternal (p-limit ESM-only tidak bisa di-require babel-jest).
 */
export async function runWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const n = Math.max(1, Math.min(limit, items.length || 1));
  const workers = Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

const csvEscape = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Laporan per-baris untuk ditempelkan ke ZIP hasil. */
export function buildSummaryCsv(results) {
  const lines = [BATCH_CSV_HEADERS.concat(["KDCAB", "STATUS", "KETERANGAN"]).map(csvEscape).join(",")];
  for (const r of results) {
    lines.push([r.kdtk, r.buktiNo, r.tanggal, r.kdcab || "", r.status, r.message].map(csvEscape).join(","));
  }
  // BOM agar rapi saat dibuka Excel
  return "﻿" + lines.join("\r\n") + "\r\n";
}

/** Template CSV: header + 1 baris contoh. */
export function batchCsvTemplate() {
  const example = ["TW75", "0000012", "2026-08-01"];
  return "﻿" + [BATCH_CSV_HEADERS.map(csvEscape).join(","), example.map(csvEscape).join(",")].join("\n") + "\n";
}

// pdf-lib save() mengembalikan Uint8Array, sedangkan archiver append() hanya
// menerima Stream/Buffer asli — konversi di satu titik supaya semua jalur aman.
const toBuffer = (b) => (Buffer.isBuffer(b) ? b : Buffer.from(b));

/** Kumpulkan file [{name, buffer}] ke satu file ZIP di disk (streaming via archiver). */
export function zipFilesToPath(files, outPath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(outPath);
    const archive = archiver("zip", { zlib: { level: 9 } });
    out.on("close", () => resolve(outPath));
    archive.on("error", reject);
    archive.on("warning", (w) => {
      if (w.code !== "DATA_STREAM_END") reject(w);
    });
    archive.pipe(out);
    for (const f of files) archive.append(toBuffer(f.buffer), { name: f.name });
    archive.finalize();
  });
}

/** Varian in-memory: return Buffer ZIP (dipersist caller — service BPB return bytes, controller simpan). */
export function zipFilesToBuffer(files) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const archive = archiver("zip", { zlib: { level: 9 } });
    archive.on("data", (c) => chunks.push(c));
    archive.on("end", () => resolve(Buffer.concat(chunks)));
    archive.on("error", reject);
    archive.on("warning", (w) => {
      if (w.code !== "DATA_STREAM_END") reject(w);
    });
    for (const f of files) archive.append(toBuffer(f.buffer), { name: f.name });
    archive.finalize();
  });
}

/** Stempel nama file output: YYMMDD_HHMMSS */
export function batchStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
