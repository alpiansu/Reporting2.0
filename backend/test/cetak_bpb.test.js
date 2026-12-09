import { PDFDocument } from "pdf-lib";
import mysql from "mysql2/promise";

jest.mock("../src/config/logger.js", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  },
}));

import cetakBpbService from "../src/modules/cetak_bpb/cetak_bpb.service.js";
import config from "../src/modules/cetak_bpb/cetak_bpb.config.js";
import WrcBulananService from "../src/services/wrc.service.js";

describe("Cetak BPB", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("converts valid calendar dates to WRC table suffixes", () => {
    expect(config.helpers.toTableDate("2026-12-08")).toBe("261208");
    expect(config.helpers.toTableDate("2024-02-29")).toBe("240229");
    expect(config.helpers.toTableDate("2026-02-29")).toBeNull();
    expect(config.helpers.toTableDate("2026-12-08T00:00:00.000Z")).toBeNull();
  });

  test("uses the WRC date partition and BPB record type in both queries", () => {
    const header = config.queries.wrcHeader("261208");
    const detail = config.queries.wrcDetail("261208");

    expect(header).toContain("FROM wt_261208");
    expect(header).toContain("m.RTYPE = 'B'");
    expect(detail).toContain("FROM wt_261208");
    expect(detail).toContain("JOIN pr_261208");
    expect(detail).toContain("m.RTYPE = 'B'");
    expect(detail).toContain("m.DISC05 AS DISC_05");
    expect(header).toContain("m.TGL2");
    expect(config.queries.header).toContain("m.bukti_no = ?");
    expect(config.queries.detail).toContain("m.bukti_no=?");
  });

  test("binds the WRC store and bukti number as query parameters", async () => {
    const buktiNo = "1' OR 1=1 --";
    const query = jest.fn()
      .mockResolvedValueOnce([[{ BUKTI_NO: buktiNo }], []])
      .mockResolvedValueOnce([[{ PLU: "100" }], []]);
    const pool = { query, end: jest.fn().mockResolvedValue(undefined) };

    jest.spyOn(WrcBulananService.prototype, "getConnWRC").mockResolvedValue({});
    jest.spyOn(mysql, "createPool").mockReturnValue(pool);

    await cetakBpbService.processWrcBpb("G001", "T001", buktiNo, "261208");

    expect(query).toHaveBeenNthCalledWith(1, config.queries.wrcHeader("261208"), [
      "T001",
      buktiNo,
      "T001",
    ]);
    expect(query).toHaveBeenNthCalledWith(2, config.queries.wrcDetail("261208"), [
      buktiNo,
      "T001",
    ]);
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  test("prints all detail rows across PDF pages", async () => {
    const details = Array.from({ length: 60 }, (_, index) => ({
      PLU: String(index + 1),
      DESKRIPSI: `Produk ${index + 1}`,
      TERIMA: 1,
      JUMLAH: 100,
      PPN: 0,
      TOTAL: 100,
      DISC_05: 0,
      SUB_BKP: "N",
    }));

    const bytes = await cetakBpbService.generatePdfFile("T001", "BPB001", {
      TOKO: "T001 - Toko",
      SUPCO: "S001",
      NAMA: "Supplier",
      INVNO: "INV001",
      INV_DATE: "2026-12-01",
      PO_NO: "PO001",
      PO_DATE: "2026-12-01",
    }, details);
    const pdf = await PDFDocument.load(bytes);

    expect(pdf.getPageCount()).toBeGreaterThan(1);
  });
});
