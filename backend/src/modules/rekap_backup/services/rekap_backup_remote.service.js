import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import dayjs from "dayjs";
import { Client as FtpClient } from "basic-ftp";
import logger from "../../../config/logger.js";
import config from "../../../config/index.js";
import stagingService from "./rekap_backup_staging.service.js";
import sshStorageService from "../../ceklist-prep-closing/services/ssh_storage.service.js";
import ceklistPanduanService from "../../ceklist_panduan/ceklist_panduan.service.js";

const { resilientDb } = config;

const CONFIG_FILE_NAME = "check_configs.json";
const UNSAFE_SHELL_CHARS = /[;&|`$><\r\n]/;
const HARIAN_PREFIX_TO_KDTK = { HR: "T", FR: "F", CR: "R" };
const HARIAN_FILE_RE = /^(HR|FR|CR)(\d{2})(\d{2})(\d{2})\.([A-Z0-9]{3})$/;
const BULANAN_FILE_RE = /^([A-Z0-9]{4})(\d{4})\.(IDT|TGAB|TFRC|TREG|IT|G|T)$/;

/**
 * Parse dan filter entry file fisik sesuai naming DTHR / Bulanan
 * dan hanya mengambil file untuk periode yang sedang dicek.
 */
export function parsePhysicalEntries(entries, { type, periodeInfo, targetKdtk = "" }) {
  const { year, month, yy, yymm, daysInMonth } = periodeInfo;
  const filterKdtk = String(targetKdtk || "").trim().toUpperCase();
  const parsed = [];

  for (const entry of entries) {
    const name = String(entry.name || "").trim();
    if (!name || name === "." || name === "..") continue;
    const upperName = name.toUpperCase();

    if (type === "harian") {
      const m = upperName.match(HARIAN_FILE_RE);
      if (!m) continue;

      const [, prefix, fileYy, fileMm, fileDd, ext3] = m;
      if (fileYy !== yy || fileMm !== month) continue;

      const matchedDay = Number(fileDd);
      if (!matchedDay || matchedDay < 1 || matchedDay > daysInMonth) continue;

      const kdtk = `${HARIAN_PREFIX_TO_KDTK[prefix]}${ext3}`;
      if (filterKdtk && kdtk !== filterKdtk) continue;

      parsed.push({
        kdtk,
        day: matchedDay,
        tanggal: `${year}-${month}-${fileDd}`,
        name,
        size: Number(entry.size) || 0,
        fullPath: entry.fullPath || name,
      });
    } else {
      const m = upperName.match(BULANAN_FILE_RE);
      if (!m) continue;

      const [, kdtk, fileYymm, jenisFile] = m;
      if (fileYymm !== yymm) continue;
      if (filterKdtk && kdtk !== filterKdtk) continue;

      parsed.push({
        kdtk,
        jenis_file: jenisFile,
        periode: periodeInfo.periode,
        name,
        size: Number(entry.size) || 0,
        fullPath: entry.fullPath || name,
      });
    }
  }

  return parsed;
}

function getEncryptionKey() {
  const secret = process.env.JWT_SECRET || process.env.DB_PASS || "reporting20-rekap-backup-key";
  return crypto.createHash("sha256").update(String(secret)).digest();
}

export function encryptSecret(plainText) {
  if (!plainText) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(cipherText) {
  if (!cipherText || !String(cipherText).includes(":")) return "";
  try {
    const [ivHex, tagHex, dataHex] = String(cipherText).split(":");
    const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}

export function validatePeriode(periode) {
  if (!periode || !/^\d{4}-\d{2}$/.test(String(periode).trim())) {
    throw new Error("Format periode harus YYYY-MM (contoh: 2026-09)");
  }
  const clean = String(periode).trim();
  const [year, month] = clean.split("-");
  const m = Number(month);
  if (m < 1 || m > 12) throw new Error(`Bulan pada periode tidak valid: ${periode}`);
  return {
    periode: clean,
    year,
    month,
    yy: year.slice(2, 4),
    yymm: `${year.slice(2, 4)}${month}`,
    yyyymm: `${year}${month}`,
    daysInMonth: dayjs(`${clean}-01`).daysInMonth(),
  };
}

export function sanitizeRemotePath(rawPath, label = "Path target") {
  const p = String(rawPath || "").trim();
  if (!p) throw new Error(`${label} wajib diisi`);
  if (UNSAFE_SHELL_CHARS.test(p)) {
    throw new Error(`${label} mengandung karakter tidak diizinkan`);
  }
  return p;
}

class RekapBackupRemoteService {
  getConfigFilePath() {
    return path.join(stagingService.dataDir, CONFIG_FILE_NAME);
  }

  async _readAllConfigs() {
    try {
      const content = await fs.readFile(this.getConfigFilePath(), "utf-8");
      const parsed = JSON.parse(content);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  async _writeAllConfigs(allConfigs) {
    await fs.mkdir(stagingService.dataDir, { recursive: true });
    await fs.writeFile(this.getConfigFilePath(), JSON.stringify(allConfigs, null, 2), "utf-8");
  }

  async getBranchConfig(cabang) {
    if (!cabang) throw new Error("Cabang wajib diisi");
    const cab = String(cabang).trim().toUpperCase();
    const all = await this._readAllConfigs();
    const saved = all[cab];

    if (saved) {
      return {
        cabang: cab,
        method: saved.method || "FTP",
        os: saved.os || "LINUX",
        host: saved.host || "",
        port: saved.port || (saved.method === "SSH" ? 22 : 21),
        username: saved.username || "",
        hasSavedPassword: Boolean(saved.passwordEnc),
        pathHarian: saved.pathHarian || "",
        pathBulanan: saved.pathBulanan || "",
        useSmb: saved.useSmb !== undefined ? Boolean(saved.useSmb) : Boolean(saved.smbPath),
        smbPath: saved.smbPath || "",
        smbUsername: saved.smbUsername || "",
        hasSavedSmbPassword: Boolean(saved.smbPasswordEnc),
        lastSuccessAt: saved.lastSuccessAt || null,
        source: "saved",
      };
    }

    // Prefill dari ceklist_panduan jika belum pernah disimpan
    try {
      const panduan = await ceklistPanduanService.getByKdcab(cab);
      if (panduan) {
        const isSsh =
          String(panduan.REMOTE_BULANAN || "").toUpperCase().includes("SSH") ||
          String(panduan.OS || "").toUpperCase() === "LINUX";
        return {
          cabang: cab,
          method: isSsh ? "SSH" : "FTP",
          os: String(panduan.OS || "LINUX").toUpperCase() === "WINDOWS" ? "WINDOWS" : "LINUX",
          host: panduan.IP_BULANAN || "",
          port: parseInt(panduan.PORT_BULANAN, 10) || (isSsh ? 22 : 21),
          username: panduan.USER_BULANAN || "",
          hasSavedPassword: Boolean(panduan.PASS_BULANAN),
          pathHarian: "",
          pathBulanan: "",
          useSmb: false,
          smbPath: "",
          smbUsername: "",
          hasSavedSmbPassword: false,
          lastSuccessAt: null,
          source: "panduan",
        };
      }
    } catch (err) {
      logger.warn(`[rekap_backup_remote] Gagal prefill panduan ${cab}: ${err.message}`);
    }

    return {
      cabang: cab,
      method: "FTP",
      os: "LINUX",
      host: "",
      port: 21,
      username: "",
      hasSavedPassword: false,
      pathHarian: "",
      pathBulanan: "",
      useSmb: false,
      smbPath: "",
      smbUsername: "",
      hasSavedSmbPassword: false,
      lastSuccessAt: null,
      source: "empty",
    };
  }

  async _resolveCredentials(cab, connection = {}) {
    const all = await this._readAllConfigs();
    const saved = all[cab];
    let password = connection.password || "";
    let smbPassword = connection.smbPassword || "";

    if (!password && saved?.passwordEnc) {
      password = decryptSecret(saved.passwordEnc);
    } else if (!password && !saved) {
      const panduan = await ceklistPanduanService.getByKdcab(cab).catch(() => null);
      if (panduan?.PASS_BULANAN) password = panduan.PASS_BULANAN;
    }

    if (!smbPassword && saved?.smbPasswordEnc) {
      smbPassword = decryptSecret(saved.smbPasswordEnc);
    }

    return { password, smbPassword };
  }

  async _saveSuccessfulConfig(cab, { method, os, host, port, username, password, type, remotePath, useSmb, smbPath, smbUsername, smbPassword }) {
    const all = await this._readAllConfigs();
    const prev = all[cab] || {};
    all[cab] = {
      method,
      os: os || prev.os || "LINUX",
      host,
      port: Number(port) || (method === "SSH" ? 22 : 21),
      username,
      passwordEnc: password ? encryptSecret(password) : prev.passwordEnc || "",
      pathHarian: type === "harian" ? (remotePath || prev.pathHarian || "") : prev.pathHarian || "",
      pathBulanan: type === "bulanan" ? (remotePath || prev.pathBulanan || "") : prev.pathBulanan || "",
      useSmb: Boolean(useSmb),
      smbPath: smbPath !== undefined ? smbPath : prev.smbPath || "",
      smbUsername: smbUsername !== undefined ? smbUsername : prev.smbUsername || "",
      smbPasswordEnc: smbPassword ? encryptSecret(smbPassword) : prev.smbPasswordEnc || "",
      lastSuccessAt: dayjs().format("YYYY-MM-DD HH:mm:ss"),
    };
    await this._writeAllConfigs(all);
  }

  async _scanViaFtp({ host, port = 21, username, password, remotePath, type }) {
    const client = new FtpClient(20000);
    client.ftp.verbose = false;
    const collected = [];

    try {
      await client.access({
        host,
        port: Number(port) || 21,
        user: username,
        password,
        secure: false,
      });

      const rootList = await client.list(remotePath);
      for (const item of rootList) {
        if (item.isFile) {
          collected.push({ name: item.name, size: item.size, folder: "", fullPath: path.posix.join(remotePath, item.name) });
        } else if (item.isDirectory && type === "harian" && /^\d{1,2}$/.test(item.name)) {
          // Support struktur folder per tanggal (01..31)
          const subPath = path.posix.join(remotePath, item.name);
          const subList = await client.list(subPath).catch(() => []);
          for (const sub of subList) {
            if (sub.isFile) {
              collected.push({ name: sub.name, size: sub.size, folder: item.name, fullPath: path.posix.join(subPath, sub.name) });
            }
          }
        }
      }
      return collected;
    } finally {
      client.close();
    }
  }

  async _scanViaSsh({ host, port = 22, username, password, os = "LINUX", remotePath, smbPath, smbUsername, smbPassword }) {
    const isWindows = String(os).toUpperCase() === "WINDOWS";
    let command;

    if (isWindows) {
      const target = smbPath ? sanitizeRemotePath(smbPath) : remotePath;
      const esc = s => String(s || "").replace(/'/g, "''");
      const psLines = ["$ErrorActionPreference = 'Stop'"];

      // Ephemeral SMB mount di sesi SSH agar UNC path bisa diakses dengan kredensial terpisah
      if (smbPath && smbUsername && smbPassword) {
        psLines.push(`net use '${esc(target)}' /user:'${esc(smbUsername)}' '${esc(smbPassword)}' | Out-Null`);
      }

      psLines.push("try {");
      psLines.push(
        `  $items = Get-ChildItem -LiteralPath '${esc(target)}' -File -Depth 1 -ErrorAction Stop | ForEach-Object { [PSCustomObject]@{ name = $_.Name; size = $_.Length; folder = $_.Directory.Name; fullPath = $_.FullName } }`,
      );
      psLines.push("  @($items) | ConvertTo-Json -Compress");
      psLines.push("} finally {");
      if (smbPath && smbUsername && smbPassword) {
        psLines.push(`  net use '${esc(target)}' /delete /y 2>$null | Out-Null`);
      }
      psLines.push("}");

      const encoded = Buffer.from(psLines.join("\n"), "utf16le").toString("base64");
      command = `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
    } else {
      // Linux: maxdepth 2 untuk support folder per tanggal (01..31) atau flat
      command = `find "${remotePath}" -maxdepth 2 -type f -printf "%f\\t%s\\t%h\\t%p\\n" 2>/dev/null`;
    }

    const { stdout, stderr, code } = await sshStorageService.executeSshCommand({
      ip: host,
      port: Number(port) || 22,
      username,
      password,
      command,
      timeoutMs: 30000,
    });

    if (code !== 0 && !stdout.trim()) {
      throw new Error(stderr.trim() || `SSH command gagal (exit code ${code})`);
    }

    if (isWindows) {
      const clean = stdout.trim();
      if (!clean) return [];
      const first = Math.min(
        clean.indexOf("[") === -1 ? Infinity : clean.indexOf("["),
        clean.indexOf("{") === -1 ? Infinity : clean.indexOf("{"),
      );
      if (!Number.isFinite(first)) return [];
      const raw = JSON.parse(clean.slice(first));
      return (Array.isArray(raw) ? raw : [raw]).map(r => ({
        name: r.name,
        size: Number(r.size) || 0,
        folder: r.folder || "",
        fullPath: r.fullPath || r.name,
      }));
    }

    return stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => {
        const [name, size, dirPath, fullPath] = line.split("\t");
        return {
          name,
          size: Number(size) || 0,
          folder: dirPath ? path.posix.basename(dirPath) : "",
          fullPath: fullPath || name,
        };
      });
  }

  async previewManualCheck({ cabang, type = "harian", periode, method = "FTP", connection = {}, targetKdtk = "", useSavedConfig = false }) {
    if (!cabang) throw new Error("Cabang wajib diisi");
    const cab = String(cabang).trim().toUpperCase();
    if (!["harian", "bulanan"].includes(type)) throw new Error("Tipe harus harian atau bulanan");

    const periodeInfo = validatePeriode(periode);
    const cleanTargetKdtk = String(targetKdtk || "").trim().toUpperCase();

    let effectiveMethod = method;
    let effectiveConn = { ...connection };
    if (useSavedConfig) {
      const all = await this._readAllConfigs();
      const saved = all[cab];
      if (!saved || !saved.host || !saved.username || !saved.passwordEnc) {
        throw new Error(`Konfigurasi FTP/SSH cabang ${cab} belum tersimpan. Jalankan Cek Mandiri dari tabel utama terlebih dahulu.`);
      }
      effectiveMethod = saved.method || "FTP";
      const savedUseSmb = saved.useSmb !== undefined ? Boolean(saved.useSmb) : Boolean(saved.smbPath);
      const overridePath = String(connection.path || "").trim();
      const overrideSmbPath = String(connection.smbPath || "").trim();
      effectiveConn = {
        host: saved.host,
        port: saved.port,
        username: saved.username,
        os: saved.os || "LINUX",
        useSmb: savedUseSmb,
        smbPath: overrideSmbPath || saved.smbPath || "",
        smbUsername: saved.smbUsername || "",
        path: overridePath || (type === "harian" ? saved.pathHarian || "" : saved.pathBulanan || ""),
      };
    }

    const cleanMethod = String(effectiveMethod).toUpperCase() === "SSH" ? "SSH" : "FTP";
    const host = String(effectiveConn.host || "").trim();
    const username = String(effectiveConn.username || "").trim();
    const port = Number(effectiveConn.port) || (cleanMethod === "SSH" ? 22 : 21);
    const os = String(effectiveConn.os || "LINUX").toUpperCase();
    const useSmb = cleanMethod === "SSH" && os === "WINDOWS" && Boolean(effectiveConn.useSmb);
    const smbPath = useSmb ? sanitizeRemotePath(effectiveConn.smbPath, "SMB / UNC Path") : "";
    const smbUsername = useSmb && effectiveConn.smbUsername ? String(effectiveConn.smbUsername).trim() : "";
    const remotePath = useSmb ? "" : sanitizeRemotePath(effectiveConn.path, "Path Folder Backup");

    if (!host || !username) throw new Error("Host/IP dan Username wajib diisi");

    const { password, smbPassword } = await this._resolveCredentials(cab, effectiveConn);
    if (!password) throw new Error("Password wajib diisi");

    // 1. Scan fisik via FTP atau SSH
    const rawEntries =
      cleanMethod === "FTP"
        ? await this._scanViaFtp({ host, port, username, password, remotePath, type })
        : await this._scanViaSsh({
            host,
            port,
            username,
            password,
            os,
            remotePath,
            smbPath,
            smbUsername,
            smbPassword: useSmb ? smbPassword : "",
          });

    // 2. Simpan konfigurasi koneksi jika scan berhasil (kecuali mode useSavedConfig)
    if (!useSavedConfig) {
      await this._saveSuccessfulConfig(cab, {
        method: cleanMethod,
        os,
        host,
        port,
        username,
        password: effectiveConn.password || "",
        type,
        remotePath: useSmb ? "" : remotePath,
        useSmb,
        smbPath: useSmb ? smbPath : undefined,
        smbUsername: useSmb ? smbUsername : undefined,
        smbPassword: useSmb ? (effectiveConn.smbPassword || "") : "",
      });
    }

    const physicalFiles = parsePhysicalEntries(rawEntries, { type, periodeInfo, targetKdtk: cleanTargetKdtk });

    // 3. Ambil data acuan existing dari server (DB Central)
    let sequelize = await resilientDb.getDatabase();
    if (!sequelize) sequelize = await resilientDb.forceReconnect();
    if (!sequelize) throw new Error("Database Central EDP tidak terhubung");

    const actualPath = useSmb ? smbPath : remotePath;
    const sourceMode = cleanMethod === "FTP" ? "FTP" : (useSmb ? "SSH_SMB" : "SSH_LOCAL");
    if (type === "harian") {
      return await this._buildHarianPreview({ sequelize, cab, periodeInfo, host, actualPath, sourceMode, targetKdtk: cleanTargetKdtk, physicalFiles });
    }
    return await this._buildBulananPreview({ sequelize, cab, periodeInfo, host, actualPath, sourceMode, targetKdtk: cleanTargetKdtk, physicalFiles });
  }

  async _buildHarianPreview({ sequelize, cab, periodeInfo, host, actualPath, sourceMode, targetKdtk = "", physicalFiles }) {
    const detailTable = `db_edp.backup_harian_${periodeInfo.year}`;
    let serverRows = [];
    try {
      const kdtkClause = targetKdtk ? "AND kdtk = :targetKdtk" : "";
      const [rows] = await sequelize.query(
        `SELECT kdtk, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, stat, jml_isi
         FROM ${detailTable}
         WHERE cabang = :cab AND tanggal LIKE :prd ${kdtkClause}`,
        { replacements: { cab, prd: `${periodeInfo.periode}%`, ...(targetKdtk ? { targetKdtk } : {}) } },
      );
      serverRows = rows;
    } catch (err) {
      logger.warn(`[rekap_backup_remote] Gagal baca ${detailTable}: ${err.message}`);
    }

    const [resumeRows] = await sequelize.query(
      `SELECT * FROM db_edp.rekap_backup_harian WHERE cabang = :cab AND periode = :prd LIMIT 1`,
      { replacements: { cab, prd: periodeInfo.periode } },
    );
    const existingResume = resumeRows[0] || null;

    // Deduplikasi fisik per (kdtk, tanggal)
    const physicalMap = new Map();
    for (const f of physicalFiles) {
      const key = `${f.kdtk}|${f.tanggal}`;
      if (!physicalMap.has(key)) physicalMap.set(key, f);
    }

    const serverMap = new Map();
    for (const r of serverRows) {
      serverMap.set(`${String(r.kdtk).trim()}|${r.tanggal}`, r);
    }

    const dailyComparison = [];
    const tgCounts = {};
    for (let d = 1; d <= 31; d++) tgCounts[`tg${d}`] = 0;

    for (let d = 1; d <= periodeInfo.daysInMonth; d++) {
      const dd = String(d).padStart(2, "0");
      const tgl = `${periodeInfo.periode}-${dd}`;
      let physCount = 0;
      let srvCount = 0;
      for (const f of physicalMap.values()) {
        if (f.tanggal === tgl) physCount++;
      }
      for (const r of serverMap.values()) {
        if (r.tanggal === tgl) srvCount++;
      }
      tgCounts[`tg${d}`] = physCount;
      dailyComparison.push({
        day: d,
        tanggal: tgl,
        physicalCount: physCount,
        serverCount: srvCount,
        diff: physCount - srvCount,
      });
    }

    let newCount = 0;
    let existingCount = 0;
    const detailRecords = [];
    const diffItems = [];

    for (const [key, f] of physicalMap.entries()) {
      const existingRow = serverMap.get(key);
      const isExisting = Boolean(existingRow);
      if (isExisting) existingCount++;
      else newCount++;

      const expectedIsi = f.size > 0 ? 1 : 0;
      const isStatOk = existingRow && ["OK", "TRUE"].includes(String(existingRow.stat || "").trim().toUpperCase());
      const isIsiOk = existingRow && (expectedIsi === 0 ? Number(existingRow.jml_isi) === 0 : Number(existingRow.jml_isi) > 0);
      const needsWrite = !existingRow || !isStatOk || !isIsiOk;

      if (needsWrite) {
        detailRecords.push({
          cabang: cab,
          kdtk: f.kdtk,
          tanggal: f.tanggal,
          stat: "OK",
          path: actualPath,
          jml_isi: expectedIsi,
          ip: host,
        });
      }

      diffItems.push({
        kdtk: f.kdtk,
        tanggal: f.tanggal,
        name: f.name,
        size: f.size,
        diffStatus: isExisting ? "SESUAI" : "BARU",
      });
    }

    for (const [key, r] of serverMap.entries()) {
      if (!physicalMap.has(key)) {
        diffItems.push({
          kdtk: String(r.kdtk).trim(),
          tanggal: r.tanggal,
          name: "— Tidak ditemukan di fisik —",
          size: 0,
          diffStatus: "KURANG",
        });
      }
    }

    const uniqueStores = new Set(Array.from(physicalMap.values(), f => f.kdtk));
    const proposedResume = {
      cabang: cab,
      periode: periodeInfo.periode,
      ...tgCounts,
      jml_cek: physicalMap.size,
      jml_toko_cek: uniqueStores.size,
      path: actualPath,
      ip: host,
    };

    await this._savePreviewSnapshot(cab, "harian", periodeInfo.yymm, { proposedResume, detailRecords }, targetKdtk);

    return {
      cabang: cab,
      type: "harian",
      periode: periodeInfo.periode,
      targetKdtk: targetKdtk || null,
      host,
      path: actualPath,
      sourceMode,
      summary: {
        physicalTotal: physicalMap.size,
        serverTotal: serverMap.size,
        uniqueStoresPhysical: uniqueStores.size,
        newCount,
        existingCount,
        missingFromPhysicalCount: Math.max(0, serverMap.size - existingCount),
      },
      existingResume,
      proposedResume,
      dailyComparison,
      diffItems,
    };
  }

  async _buildBulananPreview({ sequelize, cab, periodeInfo, host, actualPath, sourceMode, targetKdtk = "", physicalFiles }) {
    const detailTable = `db_edp.backup_bulanan_${periodeInfo.year}`;
    let serverRows = [];
    try {
      const kdtkClause = targetKdtk ? "AND kdtk = :targetKdtk" : "";
      const [rows] = await sequelize.query(
        `SELECT kdtk, periode, stat, jml_isi
         FROM ${detailTable}
         WHERE cabang = :cab AND (periode LIKE :prd1 OR periode LIKE :prd2) ${kdtkClause}`,
        { replacements: { cab, prd1: `${periodeInfo.periode}%`, prd2: `${periodeInfo.yymm}%`, ...(targetKdtk ? { targetKdtk } : {}) } },
      );
      serverRows = rows;
    } catch (err) {
      logger.warn(`[rekap_backup_remote] Gagal baca ${detailTable}: ${err.message}`);
    }

    const [resumeRows] = await sequelize.query(
      `SELECT * FROM db_edp.rekap_backup_bulanan WHERE cabang = :cab AND periode = :prd`,
      { replacements: { cab, prd: periodeInfo.periode } },
    );

    const physicalMap = new Map();
    const jenisCount = {};
    for (const f of physicalFiles) {
      jenisCount[f.jenis_file] = (jenisCount[f.jenis_file] || 0) + 1;
      if (!physicalMap.has(f.kdtk)) physicalMap.set(f.kdtk, f);
    }

    const serverMap = new Map();
    for (const r of serverRows) {
      if (r.kdtk) serverMap.set(String(r.kdtk).trim(), r);
    }

    let newCount = 0;
    let existingCount = 0;
    const detailRecords = [];
    const diffItems = [];

    for (const [kdtk, f] of physicalMap.entries()) {
      const existingRow = serverMap.get(kdtk);
      const isExisting = Boolean(existingRow);
      if (isExisting) existingCount++;
      else newCount++;

      const expectedIsi = f.size > 0 ? 1 : 0;
      const isStatOk = existingRow && ["OK", "TRUE"].includes(String(existingRow.stat || "").trim().toUpperCase());
      const isIsiOk = existingRow && (expectedIsi === 0 ? Number(existingRow.jml_isi) === 0 : Number(existingRow.jml_isi) > 0);
      const needsWrite = !existingRow || !isStatOk || !isIsiOk;

      if (needsWrite) {
        detailRecords.push({
          cabang: cab,
          kdtk,
          periode: periodeInfo.periode,
          stat: "OK",
          path: actualPath,
          jml_isi: expectedIsi,
          ip: host,
        });
      }

      diffItems.push({
        kdtk,
        jenis_file: f.jenis_file,
        periode: periodeInfo.periode,
        name: f.name,
        size: f.size,
        diffStatus: isExisting ? "SESUAI" : "BARU",
      });
    }

    for (const [kdtk] of serverMap.entries()) {
      if (!physicalMap.has(kdtk)) {
        diffItems.push({
          kdtk,
          jenis_file: "IDT",
          periode: periodeInfo.periode,
          name: "— Tidak ditemukan di fisik —",
          size: 0,
          diffStatus: "KURANG",
        });
      }
    }

    const proposedResume = {
      cabang: cab,
      periode: periodeInfo.periode,
      jenis_file: "IDT",
      jml_cek: jenisCount.IDT || physicalMap.size,
      jml_toko_cek: physicalMap.size,
      path: actualPath,
      ip: host,
    };

    await this._savePreviewSnapshot(cab, "bulanan", periodeInfo.yymm, { proposedResume, detailRecords }, targetKdtk);

    return {
      cabang: cab,
      type: "bulanan",
      periode: periodeInfo.periode,
      targetKdtk: targetKdtk || null,
      host,
      path: actualPath,
      sourceMode,
      summary: {
        physicalTotal: physicalMap.size,
        serverTotal: serverMap.size,
        uniqueStoresPhysical: physicalMap.size,
        newCount,
        existingCount,
        missingFromPhysicalCount: Math.max(0, serverMap.size - existingCount),
      },
      jenisBreakdown: Object.entries(jenisCount).map(([jenis_file, count]) => ({ jenis_file, count })),
      existingResume: resumeRows[0] || null,
      proposedResume,
      diffItems,
    };
  }

  _getPreviewSnapshotPath(cab, type, yymm, targetKdtk = "") {
    const suffix = targetKdtk ? `_${targetKdtk}` : "";
    return path.join(stagingService.dataDir, `manual_check_preview_${cab}_${type}_${yymm}${suffix}.json`);
  }

  async _savePreviewSnapshot(cab, type, yymm, payload, targetKdtk = "") {
    await fs.mkdir(stagingService.dataDir, { recursive: true });
    await fs.writeFile(this._getPreviewSnapshotPath(cab, type, yymm, targetKdtk), JSON.stringify(payload), "utf-8");
  }

  async commitManualCheck({ cabang, type = "harian", periode, targetKdtk = "" }) {
    if (!cabang) throw new Error("Cabang wajib diisi");
    const cab = String(cabang).trim().toUpperCase();
    const periodeInfo = validatePeriode(periode);
    if (!["harian", "bulanan"].includes(type)) throw new Error("Tipe tidak valid");
    const cleanTargetKdtk = String(targetKdtk || "").trim().toUpperCase();

    const snapshotPath = this._getPreviewSnapshotPath(cab, type, periodeInfo.yymm, cleanTargetKdtk);
    let snapshot;
    try {
      snapshot = JSON.parse(await fs.readFile(snapshotPath, "utf-8"));
    } catch {
      throw new Error("Snapshot hasil pengecekan tidak ditemukan atau sudah kedaluwarsa. Silakan klik Proses / Cek Data ulang.");
    }

    const { proposedResume, detailRecords = [] } = snapshot || {};
    if (!proposedResume) throw new Error("Data resume pada snapshot tidak valid");

    let sequelize = await resilientDb.getDatabase();
    if (!sequelize) sequelize = await resilientDb.forceReconnect();
    if (!sequelize) throw new Error("Database Central EDP tidak terhubung");

    const nowStr = dayjs().format("YYYY-MM-DD HH:mm:ss");
    const detailTable = type === "harian" ? `db_edp.backup_harian_${periodeInfo.year}` : `db_edp.backup_bulanan_${periodeInfo.year}`;
    logger.info(`[rekap_backup_remote] commitManualCheck ${cab} ${type} ${periodeInfo.periode}: upserting ${detailRecords.length} delta detail records`);

    await sequelize.transaction(async transaction => {
      // 1. Upsert detail per batch (tidak menghapus data existing)
      const batchSize = 500;
      for (let i = 0; i < detailRecords.length; i += batchSize) {
        const chunk = detailRecords.slice(i, i + batchSize);
        if (chunk.length === 0) continue;

        const replacements = { now: nowStr };
        const valueTuples = chunk.map((rec, idx) => {
          replacements[`cab${idx}`] = cab;
          replacements[`kdtk${idx}`] = String(rec.kdtk).trim();
          replacements[`prd${idx}`] = type === "harian" ? rec.tanggal : periodeInfo.periode;
          replacements[`stat${idx}`] = rec.stat || "OK";
          replacements[`path${idx}`] = rec.path || proposedResume.path || "";
          replacements[`isi${idx}`] = Number(rec.jml_isi) || 0;
          replacements[`ip${idx}`] = rec.ip || proposedResume.ip || "";
          return `(:cab${idx}, :kdtk${idx}, :prd${idx}, :stat${idx}, :path${idx}, :isi${idx}, :ip${idx}, :now)`;
        });

        const colPeriod = type === "harian" ? "tanggal" : "periode";
        await sequelize.query(
          `INSERT INTO ${detailTable} (cabang, kdtk, ${colPeriod}, stat, path, jml_isi, ip, updtime)
           VALUES ${valueTuples.join(", ")}
           ON DUPLICATE KEY UPDATE
             stat = VALUES(stat),
             path = VALUES(path),
             jml_isi = VALUES(jml_isi),
             ip = VALUES(ip),
             updtime = VALUES(updtime)`,
          { replacements, transaction },
        );
      }

      // 2. Upsert resume hanya untuk pengecekan penuh cabang (bukan single-store)
      if (!cleanTargetKdtk && type === "harian") {
        const tgCols = Array.from({ length: 31 }, (_, i) => `tg${i + 1}`);
        const tgParams = tgCols.map(c => `:${c}`);
        const tgUpdates = tgCols.map(c => `${c} = VALUES(${c})`).join(", ");
        const tgReplacements = {};
        for (const c of tgCols) tgReplacements[c] = Number(proposedResume[c]) || 0;

        await sequelize.query(
          `INSERT INTO db_edp.rekap_backup_harian
             (cabang, periode, jml_toko_cek, ${tgCols.join(", ")}, path, ip, jml_cek, updtime)
           VALUES
             (:cab, :prd, :jmlTokoCek, ${tgParams.join(", ")}, :path, :ip, :jmlCek, :now)
           ON DUPLICATE KEY UPDATE
             jml_toko_cek = VALUES(jml_toko_cek),
             ${tgUpdates},
             path = VALUES(path),
             ip = VALUES(ip),
             jml_cek = VALUES(jml_cek),
             updtime = VALUES(updtime)`,
          {
            replacements: {
              cab,
              prd: periodeInfo.periode,
              jmlTokoCek: Number(proposedResume.jml_toko_cek) || 0,
              ...tgReplacements,
              path: proposedResume.path || "",
              ip: proposedResume.ip || "",
              jmlCek: Number(proposedResume.jml_cek) || 0,
              now: nowStr,
            },
            transaction,
          },
        );
      } else if (!cleanTargetKdtk) {
        await sequelize.query(
          `INSERT INTO db_edp.rekap_backup_bulanan
             (cabang, periode, jenis_file, jml_toko_cek, path, ip, jml_cek, updtime)
           VALUES
             (:cab, :prd, :jenisFile, :jmlTokoCek, :path, :ip, :jmlCek, :now)
           ON DUPLICATE KEY UPDATE
             jml_toko_cek = VALUES(jml_toko_cek),
             path = VALUES(path),
             ip = VALUES(ip),
             jml_cek = VALUES(jml_cek),
             updtime = VALUES(updtime)`,
          {
            replacements: {
              cab,
              prd: periodeInfo.periode,
              jenisFile: proposedResume.jenis_file || "IDT",
              jmlTokoCek: Number(proposedResume.jml_toko_cek) || 0,
              path: proposedResume.path || "",
              ip: proposedResume.ip || "",
              jmlCek: Number(proposedResume.jml_cek) || 0,
              now: nowStr,
            },
            transaction,
          },
        );
      }
    });

    // 3. Sinkronkan staging JSON agar tampilan dashboard langsung terbarui & hapus snapshot sementara
    await stagingService.syncToJson(type, cab);
    await stagingService.syncSummaryJson();
    await fs.unlink(snapshotPath).catch(() => {});

    return {
      success: true,
      cabang: cab,
      type,
      periode: periodeInfo.periode,
      upsertedDetails: detailRecords.length,
    };
  }
}

export default new RekapBackupRemoteService();
