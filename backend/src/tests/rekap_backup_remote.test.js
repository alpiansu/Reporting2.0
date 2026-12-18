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
});
