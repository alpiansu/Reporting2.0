/**
 * Configuration for Cetak BPB module
 */

export default {
  taskProgressName: "CetakBPB",
  parallelProcessing: {
    concurrencyLimit: 5,
  },
  batchProcessing: {
    maxRows: 200,
    concurrencyLimit: 5,
  },
  helpers: {
    toTableDate(value) {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return null;
      }

      const timestamp = Date.parse(`${value}T00:00:00.000Z`);
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
        return null;
      }

      return `${value.slice(2, 4)}${value.slice(5, 7)}${value.slice(8, 10)}`;
    },
  },
  queries: {
    header: `
      SELECT 
          (SELECT CONCAT(kdtk,' - ',nama ) FROM toko) AS TOKO, 
          m.BUKTI_NO,
          m.SUPCO,
          (SELECT nama FROM supmast WHERE supco = m.supco) AS NAMA,
          m.INVNO,
          m.INV_DATE,
          m.PO_NO,
          CAST(IFNULL(m.PO_DATE,'0000-00-00') AS CHAR) AS PO_DATE
      FROM mstran m
      WHERE m.bukti_no = ?
        AND m.rtype = 'BPB'
      LIMIT 1;
    `,
    detail: `
      SELECT 
          m.PRDCD AS PLU,
          (SELECT singkatan FROM prodmast WHERE prdcd=m.prdcd) AS DESKRIPSI,
          (SELECT kemasan FROM prodmast WHERE prdcd=m.prdcd) AS KEMASAN,
          m.QTY AS TERIMA,
          m.PRICE,
          IF(m.BKP='Y' AND m.SUB_BKP<>'Y',0,m.PPN) AS PPN,
          m.GROSS AS JUMLAH,
          (m.PRICE*m.QTY) + IF(m.BKP='Y' AND m.SUB_BKP<>'Y',0,m.PPN) AS TOTAL,
          m.DISC_05,
          m.BKP,
          m.SUB_BKP,
          m.BUKTI_NO
      FROM mstran m
      WHERE m.bukti_no=?
        AND m.rtype='BPB';
    `,
    wrcHeader: (tableDate) => `
      SELECT
        (SELECT CONCAT(kode_toko, ' - ', nama_toko) FROM mstr_toko_all WHERE kode_toko = ?) AS TOKO,
        m.BUKTI_NO,
        m.TOKO AS SUPCO,
        m.ISTYPE,
        CASE WHEN m.ISTYPE = 'L' AND LEFT(m.TOKO, 1) = 'S'
             THEN (SELECT nama FROM supmast WHERE supco = m.TOKO)
             ELSE NULL END AS NAMA,
        m.INVNO,
        CAST(IFNULL(m.TGL2, '0000-00-00') AS CHAR) AS INV_DATE,
        m.KETERANGAN AS PO_NO,
        CAST(IFNULL(m.TGL1, '0000-00-00') AS CHAR) AS PO_DATE
      FROM wt_${tableDate} m
      WHERE m.BUKTI_NO = ?
        AND m.RTYPE = 'B'
        AND m.SHOP = ?
      LIMIT 1;
    `,
    wrcDetail: (tableDate) => `
      SELECT
        m.PRDCD AS PLU,
        p.SINGKATAN AS DESKRIPSI,
        m.QTY AS TERIMA,
        m.PRICE,
        IF(m.BKP = 'Y' AND m.SUB_BKP <> 'Y', 0, m.PPN) AS PPN,
        m.GROSS AS JUMLAH,
        (m.PRICE * m.QTY) + IF(m.BKP = 'Y' AND m.SUB_BKP <> 'Y', 0, m.PPN) AS TOTAL,
        m.DISC05 AS DISC_05,
        m.BKP,
        m.SUB_BKP,
        m.BUKTI_NO
      FROM wt_${tableDate} m
      LEFT JOIN pr_${tableDate} p ON p.PRDCD = m.PRDCD AND p.TOKO = m.SHOP
      WHERE m.BUKTI_NO = ?
        AND m.RTYPE = 'B'
        AND m.SHOP = ?;
    `,
  },
};
