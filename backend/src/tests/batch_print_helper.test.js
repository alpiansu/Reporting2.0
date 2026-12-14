import path from "path";
import fs from "fs";
import {
  parseBatchCsv,
  validateBatchRows,
  buildSummaryCsv,
  batchCsvTemplate,
  zipFilesToPath,
  zipFilesToBuffer,
  runWithLimit,
  batchStamp,
} from "../utils/batch-print.helper.js";

// toTableDate BPB: string YYYY-MM-DD → YYMMDD (null kalau invalid)
const toTableDate = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  return `${v.slice(2, 4)}${v.slice(5, 7)}${v.slice(8, 10)}`;
};

describe("parseBatchCsv", () => {
  it("membaca CSV dengan BOM, trim nilai, dan lewati baris kosong", async () => {
    const csv = "﻿KDTK, BUKTI_NO ,TANGGAL\nTW75,0000012,2026-08-01\n\n,0000013,2026-08-02\n";
    const rows = await parseBatchCsv(Buffer.from(csv));
    expect(rows).toEqual([
      { KDTK: "TW75", BUKTI_NO: "0000012", TANGGAL: "2026-08-01" },
      { KDTK: "", BUKTI_NO: "0000013", TANGGAL: "2026-08-02" },
    ]);
  });
});

describe("validateBatchRows", () => {
  it("OK untuk file valid sumber store (tanggal boleh kosong)", () => {
    const rows = [
      { KDTK: "TW75", BUKTI_NO: "1", TANGGAL: "" },
      { KDTK: "TW75", BUKTI_NO: "2", TANGGAL: "" },
    ];
    const { ok, errors } = validateBatchRows(rows, { toTableDate, source: "store", maxRows: 200 });
    expect(ok).toBe(true);
    expect(errors).toEqual([]);
  });

  it("WRC: tanggal invalid ditolak dengan pesan per baris", () => {
    const rows = [{ KDTK: "TW75", BUKTI_NO: "1", TANGGAL: "01/08/2026" }];
    const { ok, errors, rows: vrows } = validateBatchRows(rows, { toTableDate, source: "wrc", maxRows: 200 });
    expect(ok).toBe(false);
    expect(vrows[0].fail).toMatch(/TANGGAL/);
    expect(errors).toContain("Baris 2: TANGGAL wajib format YYYY-MM-DD (sumber WRC)");
  });

  it("Duplikat KDTK+BUKTI_NO ditolak, merujuk baris pertama", () => {
    const rows = [
      { KDTK: "TW75", BUKTI_NO: "1", TANGGAL: "2026-08-01" },
      { KDTK: "tw75", BUKTI_NO: "1", TANGGAL: "2026-08-02" },
    ];
    const { ok, rows: vrows } = validateBatchRows(rows, { toTableDate, source: "wrc", maxRows: 200 });
    expect(ok).toBe(false);
    expect(vrows[0].fail).toBeNull();
    expect(vrows[1].fail).toBe("Duplikat dengan baris 2");
  });

  it("Lewat cap 200 baris → pesan pecah file", () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({ KDTK: "T1", BUKTI_NO: String(i), TANGGAL: "2026-08-01" }));
    const { ok, errors } = validateBatchRows(rows, { toTableDate, source: "wrc", maxRows: 200 });
    expect(ok).toBe(false);
    expect(errors[0]).toMatch(/Maksimal 200 baris per file/);
  });

  it("File kosong ditolak", () => {
    const { ok, errors } = validateBatchRows([], { toTableDate, source: "wrc", maxRows: 200 });
    expect(ok).toBe(false);
    expect(errors).toContain("File CSV tidak memiliki baris data");
  });
});

describe("buildSummaryCsv", () => {
  it("escape kutip/koma dalam keterangan dan pakai BOM", () => {
    const out = buildSummaryCsv([
      { kdtk: "TW75", buktiNo: "1", tanggal: "2026-08-01", kdcab: "G157", status: "GAGAL", message: 'x, "y"' },
    ]);
    expect(out.startsWith("﻿")).toBe(true);
    expect(out).toContain('"x, ""y"""');
  });
});

describe("batchCsvTemplate / batchStamp", () => {
  it("template berisi header + contoh + BOM", () => {
    const t = batchCsvTemplate();
    expect(t.startsWith("﻿")).toBe(true);
    expect(t).toContain("KDTK,BUKTI_NO,TANGGAL");
    expect(t).toContain("TW75,0000012,2026-08-01");
  });

  it("stamp memakai 2 digit tanpa nulis manual", () => {
    expect(batchStamp(new Date(2026, 7, 1, 5, 6, 7))).toBe("260801_050607");
  });
});

describe("zipFilesToPath", () => {
  it("menghasilkan file ZIP yang valid", async () => {
    const tmp = path.join(__dirname, `test_batch_${Date.now()}.zip`);
    await zipFilesToPath(
      [
        { name: "BPB_TW75_1.pdf", buffer: Buffer.from("%PDF-1 fake") },
        { name: "Riwayat_Batch.csv", buffer: Buffer.from("KDTK\n") },
      ],
      tmp,
    );
    expect(fs.existsSync(tmp)).toBe(true);
    const head = fs.readFileSync(tmp).subarray(0, 2).toString();
    expect(head).toBe("PK"); // magic bytes ZIP
    fs.unlinkSync(tmp);
  });
});

describe("zipFilesToBuffer", () => {
  it("menerima Uint8Array (output pdf-lib save), bukan hanya Buffer", async () => {
    // pdfDoc.save() di Node mengembalikan Uint8Array — archiver append() menolak
    // non-Buffer/Stream ("input source must be valid Stream or Buffer instance").
    const buf = await zipFilesToBuffer([{ name: "a.pdf", buffer: new Uint8Array([1, 2, 3]) }]);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });

  it("tetap menerima Buffer biasa", async () => {
    const buf = await zipFilesToBuffer([{ name: "a.csv", buffer: Buffer.from("x") }]);
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });
});

describe("runWithLimit", () => {
  it("membatasi concurrency dan mempertahankan urutan hasil", async () => {
    let running = 0;
    let maxRunning = 0;
    const startedAt = [];
    const fn = async (item) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      startedAt.push(item);
      await new Promise((r) => setTimeout(r, 10));
      running--;
      return item * 2;
    };
    const items = [1, 2, 3, 4, 5, 6];
    const out = await runWithLimit(items, 2, fn);
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(maxRunning).toBeLessThanOrEqual(2);
  });

  it("menangani list kosong", async () => {
    await expect(runWithLimit([], 3, async (x) => x)).resolves.toEqual([]);
  });
});
