jest.mock("../config/logger.js", () => ({
  __esModule: true,
  default: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn(), http: jest.fn() },
}));

jest.mock("../config/index.js", () => ({
  __esModule: true,
  default: { resilientDb: { getDatabase: async () => null, forceReconnect: async () => null } },
}));

jest.mock("../modules/rekap_backup/services/rekap_backup_staging.service.js", () => ({
  __esModule: true,
  default: { dataDir: ".", syncToJson: jest.fn(), syncSummaryJson: jest.fn() },
}));

jest.mock("../modules/ceklist-prep-closing/services/ssh_storage.service.js", () => ({
  __esModule: true,
  default: { executeSshCommand: jest.fn() },
}));

jest.mock("../modules/ceklist_panduan/ceklist_panduan.service.js", () => ({
  __esModule: true,
  default: { getByKdcab: jest.fn(async () => null) },
}));

import remoteCheckService, {
  encryptSecret,
  decryptSecret,
  validatePeriode,
  sanitizeRemotePath,
  parsePhysicalEntries,
} from "../modules/rekap_backup/services/rekap_backup_remote.service.js";

describe("rekap_backup_remote.service", () => {
  test("encryptSecret and decryptSecret round-trip", () => {
    const cipher = encryptSecret("s3cr3t!@#");
    expect(cipher).not.toBe("s3cr3t!@#");
    expect(decryptSecret(cipher)).toBe("s3cr3t!@#");
  });

  test("sanitizeRemotePath rejects shell metacharacters", () => {
    expect(sanitizeRemotePath("/home/backup/202609")).toBe("/home/backup/202609");
    expect(sanitizeRemotePath("\\\\192.168.1.10\\backup\\2026\\9")).toBe("\\\\192.168.1.10\\backup\\2026\\9");
    expect(() => sanitizeRemotePath("/home/backup; rm -rf /")).toThrow();
    expect(() => sanitizeRemotePath("$(whoami)")).toThrow();
  });

  test("parsePhysicalEntries parses DTHR naming (HR->T, FR->F, CR->R) and filters target periode", () => {
    const periodeInfo = validatePeriode("2026-12");
    const entries = [
      { name: "HR261201.W75", size: 1024, folder: "" },
      { name: "FR261202.00E", size: 2048, folder: "" },
      { name: "CR261203.1A2", size: 512, folder: "" },
      { name: "HR261130.W75", size: 1024, folder: "" }, // periode lain -> harus tersaring
      { name: "README.txt", size: 100, folder: "" },     // bukan DTHR -> harus tersaring
    ];

    const parsed = parsePhysicalEntries(entries, { type: "harian", periodeInfo });
    expect(parsed).toHaveLength(3);
    expect(parsed.map(p => p.kdtk)).toEqual(["TW75", "F00E", "R1A2"]);
    expect(parsed.map(p => p.tanggal)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  });

  test("parsePhysicalEntries parses Bulanan naming ([KDTK][YYMM].IDT) and filters target periode", () => {
    const periodeInfo = validatePeriode("2026-12");
    const entries = [
      { name: "TW752612.IDT", size: 500, folder: "" },
      { name: "F00E2612.IDT", size: 600, folder: "" },
      { name: "TW752611.IDT", size: 500, folder: "" }, // periode lain -> harus tersaring
    ];

    const parsed = parsePhysicalEntries(entries, { type: "bulanan", periodeInfo });
    expect(parsed).toHaveLength(2);
    expect(parsed.map(p => p.kdtk)).toEqual(["TW75", "F00E"]);
    expect(parsed.every(p => p.jenis_file === "IDT")).toBe(true);
  });

  test("commitManualCheck throws clearly when preview snapshot is missing", async () => {
    await expect(
      remoteCheckService.commitManualCheck({
        cabang: "G999",
        type: "harian",
        periode: "2026-12",
      }),
    ).rejects.toThrow(/Snapshot hasil pengecekan tidak ditemukan/i);
  });

  test("parsePhysicalEntries filters by targetKdtk when specified", () => {
    const periodeInfo = validatePeriode("2026-12");
    const entries = [
      { name: "HR261201.W75", size: 1024, folder: "" },
      { name: "FR261202.00E", size: 2048, folder: "" },
    ];
    const parsed = parsePhysicalEntries(entries, { type: "harian", periodeInfo, targetKdtk: "TW75" });
    expect(parsed).toHaveLength(1);
    expect(parsed[0].kdtk).toBe("TW75");
  });

  test("previewManualCheck validates SMB path without requiring local path when useSmb is true", async () => {
    await expect(
      remoteCheckService.previewManualCheck({
        cabang: "G999",
        type: "harian",
        periode: "2026-12",
        method: "SSH",
        connection: {
          host: "192.168.1.10",
          username: "admin",
          password: "secret",
          os: "WINDOWS",
          useSmb: true,
          path: "",
          smbPath: "",
        },
      }),
    ).rejects.toThrow(/SMB \/ UNC Path wajib diisi/i);
  });

  test("single-store previewManualCheck (useSavedConfig + path override) and commitManualCheck work end-to-end", async () => {
    const fs = await import("fs/promises");
    const path = await import("path");
    const sshMod = await import("../modules/ceklist-prep-closing/services/ssh_storage.service.js");
    const cfgMod = await import("../config/index.js");

    // 1. Siapkan config tersimpan sementara untuk G888
    const cfgPath = path.join(".", "check_configs.json");
    await fs.writeFile(
      cfgPath,
      JSON.stringify({
        G888: {
          method: "SSH",
          os: "WINDOWS",
          host: "192.168.1.88",
          port: 22,
          username: "edp",
          passwordEnc: encryptSecret("pass123"),
          useSmb: true,
          smbPath: "\\\\192.168.1.89\\edp\\2611",
          smbUsername: "smbuser",
          smbPasswordEnc: encryptSecret("smbpass"),
        },
      }),
      "utf-8",
    );

    // 2. Mock hasil scan SSH berisi 2 toko (hanya TW75 yang harus diproses)
    sshMod.default.executeSshCommand.mockResolvedValueOnce({
      code: 0,
      stderr: "",
      stdout: JSON.stringify([
        { name: "HR261201.W75", size: 1024, folder: "2612", fullPath: "\\\\192.168.1.89\\edp\\2612\\HR261201.W75" },
        { name: "FR261201.00E", size: 2048, folder: "2612", fullPath: "\\\\192.168.1.89\\edp\\2612\\FR261201.00E" },
      ]),
    });

    const queries = [];
    const mockSeq = {
      query: jest.fn(async sql => {
        queries.push(sql);
        return [[]];
      }),
      transaction: jest.fn(async fn => fn({ id: "tx1" })),
    };
    cfgMod.default.resilientDb.getDatabase = async () => mockSeq;

    try {
      const preview = await remoteCheckService.previewManualCheck({
        cabang: "G888",
        type: "harian",
        periode: "2026-12",
        targetKdtk: "TW75",
        useSavedConfig: true,
        connection: { smbPath: "\\\\192.168.1.89\\edp\\2612" },
      });

      expect(preview.targetKdtk).toBe("TW75");
      expect(preview.path).toBe("\\\\192.168.1.89\\edp\\2612");
      expect(preview.summary.physicalTotal).toBe(1);
      expect(preview.summary.newCount).toBe(1);

      const committed = await remoteCheckService.commitManualCheck({
        cabang: "G888",
        type: "harian",
        periode: "2026-12",
        targetKdtk: "TW75",
      });

      expect(committed.success).toBe(true);
      expect(committed.upsertedDetails).toBe(1);
      expect(queries.some(q => q.includes("INSERT INTO db_edp.backup_harian_2026"))).toBe(true);
      expect(queries.some(q => q.includes("INSERT INTO db_edp.rekap_backup_harian"))).toBe(false);
    } finally {
      await fs.unlink(cfgPath).catch(() => {});
      await fs.unlink(path.join(".", "manual_check_preview_G888_harian_2612_TW75.json")).catch(() => {});
    }
  });
});
